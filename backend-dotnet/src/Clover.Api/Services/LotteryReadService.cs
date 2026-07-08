using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of the READ surface of NestJS <c>LotteryService</c> (list/detail/tickets/creator reads +
/// the idempotent upgrade-to-creator write). Money/write routes (buy, publish, draw, step1/2, cancel)
/// stay on NestJS via YARP. Rows are shipped as Postgres-built JSON (parity technique); embeds
/// (category/creator) use <c>to_jsonb(row) || jsonb_build_object(...)</c> with a CASE so a missing
/// category serializes as <c>null</c> exactly like the PostgREST left-join embed.
/// </summary>
public sealed class LotteryReadService(Db db)
{
    // GET /lottery — filtered/paginated list → { data, total, page, limit }.
    public async Task<string> GetLotteriesJsonAsync(string? status, string? category, int page, int limit, CancellationToken ct = default)
    {
        var offset = (page - 1) * limit;
        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with filtered as (
                  select l.* from lotteries l
                  where l.type = 'time_based' and l.hidden = false
                    and (@status is null or l.status = @status::lottery_status)
                    and (@category is null or l.category_id = @category::uuid)
                ),
                pg as (
                  select * from filtered
                  order by pinned desc, pinned_at desc nulls last, created_at desc
                  offset @offset limit @limit
                )
                select json_build_object(
                  'data', coalesce((
                     select json_agg(
                       to_jsonb(p) || jsonb_build_object(
                         'category', (select case when c.id is null then null else json_build_object('name', c.name, 'slug', c.slug, 'icon', c.icon) end
                                      from lottery_categories c where c.id = p.category_id),
                         'creator',  (select json_build_object('username', u.username) from users u where u.id = p.creator_id)
                       )
                       order by p.pinned desc, p.pinned_at desc nulls last, p.created_at desc)
                     from pg p), '[]'::json),
                  'total', (select count(*) from filtered),
                  'page', @page,
                  'limit', @limit
                )
                """,
                new { status, category, offset, limit, page }, cancellationToken: ct)) ?? "{\"data\":[],\"total\":0}";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // GET /lottery/:id — single lottery + category/creator embeds. Bad/missing id → 404.
    public async Task<string> GetLotteryJsonAsync(string id, CancellationToken ct = default)
    {
        if (!Guid.TryParse(id, out _)) throw new NotFoundException("Lottery not found");
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            """
            select (
              to_jsonb(l) || jsonb_build_object(
                'category', (select case when c.id is null then null else json_build_object('name', c.name, 'slug', c.slug, 'icon', c.icon) end
                             from lottery_categories c where c.id = l.category_id),
                'creator',  (select json_build_object('username', u.username) from users u where u.id = l.creator_id)
              )
            )::text
            from lotteries l where l.id = @id::uuid
            """,
            new { id }, cancellationToken: ct));
        if (json is null) throw new NotFoundException("Lottery not found");
        return json;
    }

    // GET /lottery/me/tickets — the caller's tickets + embedded lottery summary, newest first.
    public async Task<string> GetMyTicketsJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select coalesce(json_agg(
              to_jsonb(t) || jsonb_build_object('lottery',
                (select json_build_object('id', l.id, 'title', l.title, 'status', l.status, 'ends_at', l.ends_at, 'type', l.type)
                 from lotteries l where l.id = t.lottery_id))
              order by t.purchased_at desc), '[]'::json)::text
            from lottery_tickets t where t.user_id = @userId::uuid
            """,
            new { userId }, cancellationToken: ct)) ?? "[]";
    }

    // GET /lottery/ticket/:ticketId/status — { status:'gone' } | { status, ticket_number, ticket_code,
    // lottery_id, + when active: tx_hash, amount (batch total, native smallest), currency, network, confirmed_at }.
    // The tx fields let the buy popup render the on-chain receipt (QR / PDF) the moment the ticket settles.
    public async Task<object> GetTicketStatusAsync(string userId, string ticketId, CancellationToken ct = default)
    {
        if (!Guid.TryParse(ticketId, out _)) return new { status = "gone" };
        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<TicketStatusRow>(new CommandDefinition(
            """
            select t.status as Status, t.ticket_number as TicketNumber, t.ticket_code as TicketCode, t.lottery_id as LotteryId,
                   tx.tx_hash as TxHash, tx.amount as Amount, tx.currency as Currency, tx.network as Network, tx.confirmed_at as ConfirmedAt
            from lottery_tickets t
            left join transactions tx on tx.id = t.transaction_id
            where t.id = @ticketId::uuid and t.user_id = @userId::uuid
            """,
            new { ticketId, userId }, cancellationToken: ct));
        if (row is null) return new { status = "gone" };
        if (row.Status != "active")
            return new { status = "processing", ticket_number = row.TicketNumber, ticket_code = row.TicketCode, lottery_id = row.LotteryId };
        return new
        {
            status = "active",
            ticket_number = row.TicketNumber,
            ticket_code = row.TicketCode,
            lottery_id = row.LotteryId,
            tx_hash = row.TxHash,
            amount = row.Amount,          // batch total in native smallest units
            currency = row.Currency,
            network = row.Network,
            confirmed_at = row.ConfirmedAt,
        };
    }

    // POST /lottery/upgrade-to-creator — idempotent promotion → { id, username, role, creator_verified_at }.
    public async Task<string> UpgradeToCreatorJsonAsync(string userId, string? socialPlatform, string? socialHandle, int? socialFollowers, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            var role = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select role::text from users where id = @userId::uuid", new { userId }, cancellationToken: ct));

            if (role is "creator" or "admin")
            {
                return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                    "select json_build_object('id', id, 'username', username, 'role', role, 'creator_verified_at', creator_verified_at) from users where id = @userId::uuid",
                    new { userId }, cancellationToken: ct)) ?? throw new BadRequestException("Upgrade failed");
            }

            var updated = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                """
                update users set
                  role = 'creator'::user_role,
                  social_platform = @socialPlatform,
                  social_handle = @socialHandle,
                  social_followers = coalesce(@socialFollowers, 0),
                  creator_verified_at = now(),
                  updated_at = now()
                where id = @userId::uuid
                returning json_build_object('id', id, 'username', username, 'role', role, 'creator_verified_at', creator_verified_at)
                """,
                new { userId, socialPlatform, socialHandle, socialFollowers }, cancellationToken: ct));
            return updated ?? throw new BadRequestException("Upgrade failed");
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // GET /lottery/creator/my-lotteries — the creator's lotteries + category embed (NO creator embed).
    public async Task<string> GetMyLotteriesJsonAsync(string creatorId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select coalesce(json_agg(
              to_jsonb(l) || jsonb_build_object('category',
                (select case when c.id is null then null else json_build_object('name', c.name, 'slug', c.slug, 'icon', c.icon) end
                 from lottery_categories c where c.id = l.category_id))
              order by l.created_at desc), '[]'::json)::text
            from lotteries l where l.creator_id = @creatorId::uuid
            """,
            new { creatorId }, cancellationToken: ct)) ?? "[]";
    }

    // GET /lottery/creator/:id/tickets — tickets for the creator's OWN lottery (assertOwner first).
    public async Task<string> GetLotteryTicketsJsonAsync(string creatorId, string lotteryId, CancellationToken ct = default)
    {
        // assertOwner: a bad/foreign/missing lottery id → 403 (NestJS .single() error/no-row → Forbidden).
        if (!Guid.TryParse(lotteryId, out _)) throw new ForbiddenException("Lottery not found or access denied");
        await using var conn = await db.OpenAsync(ct);
        var owns = await conn.ExecuteScalarAsync<int?>(new CommandDefinition(
            "select 1 from lotteries where id = @lotteryId::uuid and creator_id = @creatorId::uuid",
            new { lotteryId, creatorId }, cancellationToken: ct));
        if (owns is null) throw new ForbiddenException("Lottery not found or access denied");

        return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select coalesce(json_agg(
              to_jsonb(t) || jsonb_build_object('user',
                (select json_build_object('username', u.username, 'email', u.email) from users u where u.id = t.user_id))
              order by t.ticket_number asc), '[]'::json)::text
            from lottery_tickets t where t.lottery_id = @lotteryId::uuid
            """,
            new { lotteryId }, cancellationToken: ct)) ?? "[]";
    }

    /// <summary>
    /// CreatorGuard replica: allow if the JWT role is creator/admin, else fall back to a fresh DB read
    /// (a just-upgraded user still holds an old JWT with role=user). 403 otherwise — exact NestJS message.
    /// </summary>
    public async Task EnsureCreatorAsync(string userId, string jwtRole, CancellationToken ct = default)
    {
        if (jwtRole is "creator" or "admin") return;
        await using var conn = await db.OpenAsync(ct);
        var role = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select role::text from users where id = @userId::uuid", new { userId }, cancellationToken: ct));
        if (role is not ("creator" or "admin"))
            throw new ForbiddenException("Only creators can perform this action");
    }

    // NOTE: ConfirmedAt is DateTime? (not DateTimeOffset?). Npgsql surfaces a `timestamptz` column as
    // System.DateTime (Kind=Utc), and Dapper's POSITIONAL-record constructor matching is strict: a
    // DateTimeOffset? parameter does NOT match a DateTime column, so materialization threw
    // InvalidOperationException ("a constructor matching signature … System.DateTime confirmedat … is
    // required") on every status poll → the buy popup always showed "Something went wrong". DateTime?
    // matches the column exactly; System.Text.Json still emits it as an ISO-8601 'Z' string.
    private sealed record TicketStatusRow(
        string Status, int TicketNumber, string TicketCode, Guid LotteryId,
        string? TxHash, long? Amount, string? Currency, string? Network, DateTime? ConfirmedAt);
}
