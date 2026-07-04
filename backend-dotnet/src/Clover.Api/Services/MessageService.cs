using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>MessageService</c> — 1:1 direct messaging over <c>conversations</c>/<c>messages</c>
/// with per-user "delete for me" (<c>message_hidden</c>) and "delete chat" (<c>conversation_clears</c>)
/// overlays. Reads ship JSON built in Postgres (parity technique). Block gating reuses
/// <see cref="BlockService"/>. Ordering/limit/hide semantics are reproduced exactly (fetch newest 40,
/// hide, then reverse to ascending) so payloads stay byte-parity with the PostgREST originals.
/// </summary>
public sealed class MessageService(Db db, BlockService blocks)
{
    private const int MaxBulk = 200;

    // GET /messages/conversations → [{ id, other_user:{id,username}, last_message, last_message_at,
    // created_at, unread_count }], newest first, with cleared conversations hidden until a newer message.
    public async Task<string> GetMyConversationsJsonAsync(string myId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select coalesce(json_agg(t order by t.last_message_at desc nulls last), '[]'::json)::text
            from (
              select
                c.id,
                json_build_object('id', o.id, 'username', o.username) as other_user,
                c.last_message,
                c.last_message_at,
                c.created_at,
                coalesce((
                  select count(*) from messages m
                  where m.conversation_id = c.id and m.is_read = false and m.sender_id <> @me::uuid
                ), 0)::int as unread_count
              from conversations c
              join users o on o.id = (case when c.participant1 = @me::uuid then c.participant2 else c.participant1 end)
              left join conversation_clears cl on cl.conversation_id = c.id and cl.user_id = @me::uuid
              where (c.participant1 = @me::uuid or c.participant2 = @me::uuid)
                and (cl.cleared_at is null or (c.last_message_at is not null and c.last_message_at > cl.cleared_at))
            ) t
            """,
            new { me = myId }, cancellationToken: ct));
        return json ?? "[]";
    }

    // POST /messages/conversations/:userId → the existing or newly-created conversation row (full row).
    public async Task<string> GetOrCreateConversationJsonAsync(string myId, string otherUserId, CancellationToken ct = default)
    {
        if (myId == otherUserId)
            throw new BadRequestException("نمی‌تونی با خودت چت کنی");

        // Bad uuid → NestJS .single() error → null → NotFoundException (never a 400 here).
        if (!Guid.TryParse(otherUserId, out _))
            throw new NotFoundException("کاربر پیدا نشد");

        await using var conn = await db.OpenAsync(ct);

        var exists = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            "select exists(select 1 from users where id = @other::uuid)",
            new { other = otherUserId }, cancellationToken: ct));
        if (!exists)
            throw new NotFoundException("کاربر پیدا نشد");

        // Block gate: neither side may open a conversation while a block exists.
        var status = await blocks.GetStatusAsync(myId, otherUserId, ct);
        if (status.Blocking)
            throw new ForbiddenException("این کاربر رو بلاک کردی. برای پیام دادن اول از بلاک خارجش کن.");
        if (status.BlockedBy)
            throw new ForbiddenException("این کاربر اجازهٔ پیام دادن به تو رو نداده.");

        var existing = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            """
            select to_jsonb(c)::text
            from conversations c
            where (c.participant1 = @me::uuid and c.participant2 = @other::uuid)
               or (c.participant1 = @other::uuid and c.participant2 = @me::uuid)
            limit 1
            """,
            new { me = myId, other = otherUserId }, cancellationToken: ct));
        if (existing is not null)
            return existing;

        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with ins as (
                  insert into conversations (participant1, participant2)
                  values (@me::uuid, @other::uuid)
                  returning *
                )
                select to_jsonb(ins)::text from ins
                """,
                new { me = myId, other = otherUserId }, cancellationToken: ct)) ?? "null";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // GET /messages/:conversationId → up-to-40 newest messages (after any clear/cursor), hidden ones
    // removed, returned ascending. Side effect: marks the OTHER party's unread messages read.
    public async Task<string> GetMessagesJsonAsync(string myId, string conversationId, string? cursor, CancellationToken ct = default)
    {
        await AssertParticipantAsync(myId, conversationId, ct);

        await using var conn = await db.OpenAsync(ct);

        var clearedAt = await conn.ExecuteScalarAsync<DateTime?>(new CommandDefinition(
            "select cleared_at from conversation_clears where user_id = @me::uuid and conversation_id = @conv::uuid",
            new { me = myId, conv = conversationId }, cancellationToken: ct));

        string json;
        try
        {
            json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                select coalesce(json_agg(t order by t.created_at asc), '[]'::json)::text
                from (
                  select x.id, x.body, x.sender_id, x.is_read, x.edited_at, x.deleted_at, x.created_at
                  from (
                    select m.id, m.body, m.sender_id, m.is_read, m.edited_at, m.deleted_at, m.created_at
                    from messages m
                    where m.conversation_id = @conv::uuid
                      and (@clearedAt::timestamptz is null or m.created_at > @clearedAt::timestamptz)
                      and (@cursor::timestamptz is null or m.created_at < @cursor::timestamptz)
                    order by m.created_at desc
                    limit 40
                  ) x
                  where not exists (
                    select 1 from message_hidden h where h.user_id = @me::uuid and h.message_id = x.id
                  )
                ) t
                """,
                new { me = myId, conv = conversationId, clearedAt, cursor }, cancellationToken: ct)) ?? "[]";
        }
        catch (PostgresException e)
        {
            // NestJS: `if (error) throw new BadRequestException(error.message)` on the messages read.
            throw new BadRequestException(e.MessageText);
        }

        // Mark the other party's messages read AFTER reading (so the returned rows keep their prior
        // is_read values, exactly like the NestJS ordering).
        await conn.ExecuteAsync(new CommandDefinition(
            """
            update messages set is_read = true
            where conversation_id = @conv::uuid and is_read = false and sender_id <> @me::uuid
            """,
            new { me = myId, conv = conversationId }, cancellationToken: ct));

        return json;
    }

    // POST /messages/:conversationId → the created message row (201). Block-gated.
    public async Task<string> SendMessageJsonAsync(string myId, string conversationId, string? body, CancellationToken ct = default)
    {
        var otherId = await AssertParticipantAsync(myId, conversationId, ct);

        var trimmed = body?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Length > 2000)
            throw new BadRequestException("متن پیام نامعتبر است");

        if (otherId is not null && await blocks.AreBlockedAsync(myId, otherId, ct))
            throw new ForbiddenException("این گفتگو بسته شده — یکی از طرفین دیگری رو بلاک کرده.");

        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with ins as (
                  insert into messages (conversation_id, sender_id, body)
                  values (@conv::uuid, @me::uuid, @body)
                  returning *
                )
                select to_jsonb(ins)::text from ins
                """,
                new { me = myId, conv = conversationId, body = trimmed }, cancellationToken: ct)) ?? "null";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // PATCH /messages/msg/:messageId → the edited message row (200). Owner-only, not-deleted.
    public async Task<string> EditMessageJsonAsync(string myId, string messageId, string? body, CancellationToken ct = default)
    {
        var isDeleted = await AssertOwnerAsync(myId, messageId, ct);
        if (isDeleted)
            throw new BadRequestException("پیام حذف شده است");

        var trimmed = body?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Length > 2000)
            throw new BadRequestException("متن پیام نامعتبر است");

        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with upd as (
                  update messages set body = @body, edited_at = now() where id = @id::uuid returning *
                )
                select to_jsonb(upd)::text from upd
                """,
                new { id = messageId, body = trimmed }, cancellationToken: ct)) ?? "null";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // DELETE /messages/msg/:messageId → the soft-deleted message row (200). Owner-only.
    public async Task<string> DeleteMessageJsonAsync(string myId, string messageId, CancellationToken ct = default)
    {
        await AssertOwnerAsync(myId, messageId, ct);

        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with upd as (
                  update messages set deleted_at = now(), body = '🗑 Deleted message'
                  where id = @id::uuid returning *
                )
                select to_jsonb(upd)::text from upd
                """,
                new { id = messageId }, cancellationToken: ct)) ?? "null";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // POST /messages/bulk/hide → { hidden }. "Delete for me": hide messages from my own view only,
    // limited to conversations I participate in. Idempotent (on conflict do nothing).
    public async Task<int> BulkHideAsync(string myId, string[]? ids, CancellationToken ct = default)
    {
        var clean = Clean(ids);
        if (clean.Length == 0) return 0;

        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<int>(new CommandDefinition(
                """
                with ids as (
                  select distinct (v)::uuid as message_id from json_array_elements_text(@idsJson::json) as v
                ),
                allowed as (
                  select distinct m.id
                  from messages m
                  join ids on ids.message_id = m.id
                  join conversations c on c.id = m.conversation_id
                  where c.participant1 = @me::uuid or c.participant2 = @me::uuid
                ),
                ins as (
                  insert into message_hidden (user_id, message_id)
                  select @me::uuid, id from allowed
                  on conflict (user_id, message_id) do nothing
                  returning message_id
                )
                select count(*)::int from allowed
                """,
                new { me = myId, idsJson = JsonSerializer.Serialize(clean) }, cancellationToken: ct));
        }
        catch (PostgresException)
        {
            throw new BadRequestException("خطا در حذف پیام‌ها");
        }
    }

    // POST /messages/bulk/unsend → { unsent }. "Unsend for everyone": soft-delete MY own messages.
    public async Task<int> BulkUnsendAsync(string myId, string[]? ids, CancellationToken ct = default)
    {
        var clean = Clean(ids);
        if (clean.Length == 0) return 0;

        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<int>(new CommandDefinition(
                """
                with ids as (
                  select distinct (v)::uuid as id from json_array_elements_text(@idsJson::json) as v
                ),
                upd as (
                  update messages set deleted_at = now(), body = '🗑 Deleted message'
                  where id in (select id from ids) and sender_id = @me::uuid and deleted_at is null
                  returning id
                )
                select count(*)::int from upd
                """,
                new { me = myId, idsJson = JsonSerializer.Serialize(clean) }, cancellationToken: ct));
        }
        catch (PostgresException)
        {
            throw new BadRequestException("خطا در حذف پیام‌ها");
        }
    }

    // POST /messages/bulk/clear-conversations → { cleared }. "Delete chat" for me: hide conversations
    // from my own inbox (until a newer message arrives), limited to ones I participate in.
    public async Task<int> ClearConversationsAsync(string myId, string[]? ids, CancellationToken ct = default)
    {
        var clean = Clean(ids);
        if (clean.Length == 0) return 0;

        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<int>(new CommandDefinition(
                """
                with ids as (
                  select distinct (v)::uuid as conversation_id from json_array_elements_text(@idsJson::json) as v
                ),
                allowed as (
                  select distinct c.id
                  from conversations c
                  join ids on ids.conversation_id = c.id
                  where c.participant1 = @me::uuid or c.participant2 = @me::uuid
                ),
                ins as (
                  insert into conversation_clears (user_id, conversation_id, cleared_at)
                  select @me::uuid, id, now() from allowed
                  on conflict (user_id, conversation_id) do update set cleared_at = excluded.cleared_at
                  returning conversation_id
                )
                select count(*)::int from allowed
                """,
                new { me = myId, idsJson = JsonSerializer.Serialize(clean) }, cancellationToken: ct));
        }
        catch (PostgresException)
        {
            throw new BadRequestException("خطا در حذف گفتگوها");
        }
    }

    // GET /messages/unread/count → { count } across all my conversations (other party's unread).
    public async Task<long> GetUnreadCountAsync(string myId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            """
            select count(*) from messages m
            where m.is_read = false and m.sender_id <> @me::uuid
              and m.conversation_id in (
                select id from conversations where participant1 = @me::uuid or participant2 = @me::uuid
              )
            """,
            new { me = myId }, cancellationToken: ct));
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    // Assert the user is a participant; return the OTHER participant's id (or null when self-conv,
    // which cannot happen). Bad uuid or non-participant → 403 (NestJS: maybeSingle null → Forbidden).
    private async Task<string?> AssertParticipantAsync(string userId, string convId, CancellationToken ct)
    {
        if (!Guid.TryParse(convId, out _))
            throw new ForbiddenException("دسترسی ندارید");

        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<(Guid P1, Guid P2)?>(new CommandDefinition(
            """
            select participant1, participant2 from conversations
            where id = @conv::uuid and (participant1 = @me::uuid or participant2 = @me::uuid)
            """,
            new { me = userId, conv = convId }, cancellationToken: ct));
        if (row is null)
            throw new ForbiddenException("دسترسی ندارید");

        var (p1, p2) = row.Value;
        return p1.ToString() == userId ? p2.ToString() : p1.ToString();
    }

    // Assert the message exists and I own it; return whether it is already soft-deleted.
    // Bad uuid or missing → 404; not owner → 403 (NestJS: maybeSingle null → NotFound, mismatch → Forbidden).
    private async Task<bool> AssertOwnerAsync(string userId, string messageId, CancellationToken ct)
    {
        if (!Guid.TryParse(messageId, out _))
            throw new NotFoundException("پیام پیدا نشد");

        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<(Guid Sender, bool IsDeleted)?>(new CommandDefinition(
            "select sender_id, (deleted_at is not null) from messages where id = @id::uuid",
            new { id = messageId }, cancellationToken: ct));
        if (row is null)
            throw new NotFoundException("پیام پیدا نشد");

        var (sender, isDeleted) = row.Value;
        if (sender.ToString() != userId)
            throw new ForbiddenException("فقط صاحب پیام می‌تونه این کار رو بکنه");
        return isDeleted;
    }

    // Dedup + drop empties + cap at 200 — byte-identical to NestJS `[...new Set(ids.filter(Boolean))].slice(0,200)`.
    private static string[] Clean(string[]? ids)
        => (ids ?? [])
            .Where(s => !string.IsNullOrEmpty(s))
            .Distinct()
            .Take(MaxBulk)
            .ToArray();
}
