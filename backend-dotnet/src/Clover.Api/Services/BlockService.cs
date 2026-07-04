using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>BlockService</c> — user↔user blocks in <c>user_blocks</c>. Errors map to the
/// same HTTP statuses/messages via <see cref="AppException"/>. <see cref="AreBlockedAsync"/> is kept
/// (unused today) because the message module — ported later — gates sending on it.
/// </summary>
public sealed class BlockService(Db db)
{
    // Block a user (idempotent): self-block → 400, missing target → 404, duplicate (23505) → success.
    public async Task BlockAsync(string blockerId, string blockedId, CancellationToken ct = default)
    {
        if (blockerId == blockedId)
            throw new BadRequestException("نمی‌تونی خودت رو بلاک کنی");

        await using var conn = await db.OpenAsync(ct);

        var exists = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "select id from users where id = @blockedId::uuid", new { blockedId }, cancellationToken: ct));
        if (exists is null)
            throw new NotFoundException("کاربر پیدا نشد");

        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "insert into user_blocks (blocker_id, blocked_id) values (@blockerId::uuid, @blockedId::uuid)",
                new { blockerId, blockedId }, cancellationToken: ct));
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            // 23505 = already blocked → idempotent success.
        }
        catch (PostgresException)
        {
            throw new BadRequestException("خطا در بلاک کردن");
        }
    }

    // Unblock (delete is a no-op if not blocked; still returns success like NestJS).
    public async Task UnblockAsync(string blockerId, string blockedId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "delete from user_blocks where blocker_id = @blockerId::uuid and blocked_id = @blockedId::uuid",
                new { blockerId, blockedId }, cancellationToken: ct));
        }
        catch (PostgresException)
        {
            throw new BadRequestException("خطا در آنبلاک کردن");
        }
    }

    // Users I've blocked → [{ id, username, display_name, avatar_url, blocked_at }], newest first.
    public async Task<string> ListBlockedJsonAsync(string blockerId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                select coalesce(json_agg(json_build_object(
                    'id', u.id,
                    'username', u.username,
                    'display_name', u.display_name,
                    'avatar_url', u.avatar_url,
                    'blocked_at', b.created_at
                  ) order by b.created_at desc), '[]'::json)
                from user_blocks b
                join users u on u.id = b.blocked_id
                where b.blocker_id = @blockerId::uuid
                """,
                new { blockerId }, cancellationToken: ct)) ?? "[]";
        }
        catch (PostgresException)
        {
            throw new BadRequestException("خطا در دریافت لیست بلاک‌ها");
        }
    }

    // Block status between me and another user → { blocking, blocked_by }.
    // Empty result set (incl. me == other) yields both false, matching the NestJS short-circuit.
    public async Task<string> GetStatusJsonAsync(string meId, string otherId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select json_build_object(
              'blocking',   coalesce(bool_or(blocker_id = @me::uuid  and blocked_id = @other::uuid), false),
              'blocked_by', coalesce(bool_or(blocker_id = @other::uuid and blocked_id = @me::uuid), false)
            )
            from user_blocks
            where (blocker_id = @me::uuid and blocked_id = @other::uuid)
               or (blocker_id = @other::uuid and blocked_id = @me::uuid)
            """,
            new { me = meId, other = otherId }, cancellationToken: ct));
        // The aggregate query always returns exactly one row, so json is never null in practice;
        // the fallback keeps the shape correct and silences the nullable-return warning.
        return json ?? """{"blocking":false,"blocked_by":false}""";
    }

    // Typed block status between me and another user (blocking = I blocked them; blocked_by = they
    // blocked me). Used by the message module to pick the right 403 message. Empty result → both false.
    public async Task<(bool Blocking, bool BlockedBy)> GetStatusAsync(string meId, string otherId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleAsync<(bool Blocking, bool BlockedBy)>(new CommandDefinition(
            """
            select
              coalesce(bool_or(blocker_id = @me::uuid    and blocked_id = @other::uuid), false) as "Blocking",
              coalesce(bool_or(blocker_id = @other::uuid and blocked_id = @me::uuid),    false) as "BlockedBy"
            from user_blocks
            where (blocker_id = @me::uuid and blocked_id = @other::uuid)
               or (blocker_id = @other::uuid and blocked_id = @me::uuid)
            """,
            new { me = meId, other = otherId }, cancellationToken: ct));
        return row;
    }

    // True if a block exists in EITHER direction (gates messaging — used by the message module).
    public async Task<bool> AreBlockedAsync(string a, string b, CancellationToken ct = default)
    {
        if (a == b) return false;
        await using var conn = await db.OpenAsync(ct);
        var count = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            """
            select count(*) from user_blocks
            where (blocker_id = @a::uuid and blocked_id = @b::uuid)
               or (blocker_id = @b::uuid and blocked_id = @a::uuid)
            """,
            new { a, b }, cancellationToken: ct));
        return count > 0;
    }
}
