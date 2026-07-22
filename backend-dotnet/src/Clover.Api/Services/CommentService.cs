using System.Globalization;
using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>CommentService</c> — lottery comment threads with timed-ban + content-filter
/// moderation. Read/insert JSON is built in Postgres and returned verbatim (byte-parity technique),
/// but with a <b>flat</b> <c>json_build_object</c> in the exact NestJS key order (a <c>jsonb ||</c>
/// merge would re-sort keys — verified divergence). Notifications are best-effort (never block a comment).
/// </summary>
public sealed class CommentService(Db db, NotificationService notifications)
{
    // A lottery is commentable once it is PUBLIC — i.e. ANY status except an unpublished draft. Do NOT
    // enumerate the commentable statuses: that allow-list silently went stale when 'sealed'/'refunding'
    // were added, which is exactly why commenting on a sealed (ended) lottery 400'd. State the rule.
    private static readonly string[] NonCommentableStatuses = ["draft"];

    // Process-local 60s TTL cache of moderation rules (mirrors NestJS rulesCache — per-process on purpose).
    private static readonly object RulesLock = new();
    private static CommentModeration.ModerationRules? _cachedRules;
    private static long _cachedAtMs;

    // ── GET /lotteries/:lotteryId/comments ──────────────────────────────────────
    public async Task<string> GetCommentsJsonAsync(string lotteryId, CancellationToken ct = default)
    {
        // NestJS: bad/missing lottery → 404 (the .single() lookup yields null). A non-uuid must NOT 400.
        if (!Guid.TryParse(lotteryId, out _)) throw new NotFoundException("Lottery not found");

        await using var conn = await db.OpenAsync(ct);
        var creatorId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "select creator_id from lotteries where id = @lotteryId::uuid", new { lotteryId }, cancellationToken: ct));
        if (creatorId is null) throw new NotFoundException("Lottery not found");

        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            with c as (
              select lc.id, lc.lottery_id, lc.user_id, lc.parent_id, lc.body, lc.created_at, lc.updated_at,
                     json_build_object('username', u.username, 'display_name', u.display_name, 'avatar_url', u.avatar_url) as users
              from lottery_comments lc
              join users u on u.id = lc.user_id
              where lc.lottery_id = @lotteryId::uuid and lc.deleted_at is null
              order by lc.created_at asc
            )
            select coalesce(json_agg(
              json_build_object(
                'id', t.id, 'lottery_id', t.lottery_id, 'user_id', t.user_id, 'parent_id', t.parent_id,
                'body', t.body, 'created_at', t.created_at, 'updated_at', t.updated_at, 'users', t.users,
                'replies', coalesce((
                  select json_agg(json_build_object(
                    'id', r.id, 'lottery_id', r.lottery_id, 'user_id', r.user_id, 'parent_id', r.parent_id,
                    'body', r.body, 'created_at', r.created_at, 'updated_at', r.updated_at, 'users', r.users
                  ) order by r.created_at asc)
                  from c r where r.parent_id = t.id), '[]'::json),
                'lottery_creator_id', @creatorId::uuid
              ) order by t.created_at asc), '[]'::json)
            from c t where t.parent_id is null
            """,
            new { lotteryId, creatorId }, cancellationToken: ct));
        return json ?? "[]";
    }

    // ── POST /lotteries/:lotteryId/comments ─────────────────────────────────────
    // Returns the created-comment JSON (201). rawBody is the untrimmed request body (moderation runs on it).
    public async Task<string> CreateCommentJsonAsync(string lotteryId, string userId, string rawBody, string? parentId, CancellationToken ct = default)
    {
        if (!Guid.TryParse(lotteryId, out _)) throw new NotFoundException("Lottery not found");

        await using var conn = await db.OpenAsync(ct);

        var status = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select status::text from lotteries where id = @lotteryId::uuid", new { lotteryId }, cancellationToken: ct));
        if (status is null) throw new NotFoundException("Lottery not found");
        if (NonCommentableStatuses.Contains(status)) throw new BadRequestException("Cannot comment on a draft lottery");

        // Moderation: timed ban first, then content filter (block & warn) — on the RAW body.
        await AssertCanCommentAsync(conn, userId, rawBody, ct);

        if (parentId is not null)
        {
            var parent = await conn.QuerySingleOrDefaultAsync<ParentRow>(new CommandDefinition(
                "select id as Id, lottery_id as LotteryId, parent_id as ParentId from lottery_comments where id = @parentId::uuid and deleted_at is null",
                new { parentId }, cancellationToken: ct));
            if (parent is null) throw new NotFoundException("Parent comment not found");
            if (parent.LotteryId != Guid.Parse(lotteryId))
                throw new BadRequestException("Parent comment belongs to different lottery");
            if (parent.ParentId is not null) throw new BadRequestException("Nested replies are not allowed");
        }

        var insertedJson = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            with ins as (
              insert into lottery_comments (lottery_id, user_id, body, parent_id)
              values (@lotteryId::uuid, @userId::uuid, @bodyTrimmed, @parentId::uuid)
              returning id, lottery_id, user_id, parent_id, body, created_at
            )
            select json_build_object(
              'id', ins.id, 'lottery_id', ins.lottery_id, 'user_id', ins.user_id, 'parent_id', ins.parent_id,
              'body', ins.body, 'created_at', ins.created_at,
              'users', json_build_object('username', u.username, 'display_name', u.display_name, 'avatar_url', u.avatar_url)
            )
            from ins join users u on u.id = ins.user_id
            """,
            new { lotteryId, userId, bodyTrimmed = rawBody.Trim(), parentId }, cancellationToken: ct));

        // Fire-and-forget notifications (never block/throw — NestJS wraps the whole block in try/catch).
        try
        {
            using var doc = JsonDocument.Parse(insertedJson!);
            var commentId = doc.RootElement.GetProperty("id").GetString()!;
            var username = doc.RootElement.GetProperty("users").TryGetProperty("username", out var un) && un.ValueKind == JsonValueKind.String
                ? un.GetString()! : "Someone";

            var lot = await conn.QuerySingleOrDefaultAsync<LotRow>(new CommandDefinition(
                "select title as Title, creator_id as CreatorId from lotteries where id = @lotteryId::uuid", new { lotteryId }, cancellationToken: ct));

            if (parentId is not null)
            {
                var parentUserId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                    "select user_id from lottery_comments where id = @parentId::uuid", new { parentId }, cancellationToken: ct));
                if (parentUserId is not null && parentUserId.Value.ToString() != userId && lot is not null)
                    await notifications.NotifyCommentReplyAsync(parentUserId.Value.ToString(), username, lotteryId, commentId, rawBody, ct);
            }
            else if (lot is not null && lot.CreatorId.ToString() != userId)
            {
                await notifications.NotifyCommentPostedAsync(lot.CreatorId.ToString(), username, lot.Title ?? "", lotteryId, commentId, rawBody, ct);
            }
        }
        catch (Exception) { /* notification failure must never block the comment */ }

        return insertedJson!;
    }

    // ── DELETE /lotteries/:lotteryId/comments/:commentId ─────────────────────────
    public async Task DeleteCommentAsync(string commentId, string userId, CancellationToken ct = default)
    {
        if (!Guid.TryParse(commentId, out _)) throw new NotFoundException("Comment not found");

        await using var conn = await db.OpenAsync(ct);
        var comment = await conn.QuerySingleOrDefaultAsync<CommentRow>(new CommandDefinition(
            "select user_id as UserId, deleted_at as DeletedAt, lottery_id as LotteryId from lottery_comments where id = @commentId::uuid",
            new { commentId }, cancellationToken: ct));
        if (comment is null) throw new NotFoundException("Comment not found");
        if (comment.DeletedAt is not null) throw new BadRequestException("Comment already deleted");

        var isOwner = comment.UserId.ToString() == userId;
        if (!isOwner)
        {
            var creatorId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                "select creator_id from lotteries where id = @lotteryId::uuid",
                new { lotteryId = comment.LotteryId }, cancellationToken: ct));
            if (creatorId?.ToString() != userId)
                throw new ForbiddenException("Only the comment owner or lottery creator can delete this comment");
        }

        await conn.ExecuteAsync(new CommandDefinition(
            "update lottery_comments set deleted_at = now() where id = @commentId::uuid",
            new { commentId }, cancellationToken: ct));
    }

    // ── moderation helpers ───────────────────────────────────────────────────────
    private async Task AssertCanCommentAsync(NpgsqlConnection conn, string userId, string rawBody, CancellationToken ct)
    {
        var until = await conn.ExecuteScalarAsync<DateTimeOffset?>(new CommandDefinition(
            "select comment_banned_until from users where id = @userId::uuid", new { userId }, cancellationToken: ct));
        if (until is not null && until.Value.ToUniversalTime() > DateTimeOffset.UtcNow)
            throw new ForbiddenException($"You're muted from commenting until {FormatUntil(until.Value)}.");

        var rules = await GetModerationRulesAsync(conn, ct);
        var violation = CommentModeration.FindFirstViolation(rawBody, rules);
        if (violation is not null)
            throw new BadRequestException(CommentModeration.UserFriendlyMessage(violation.Kind));
    }

    private async Task<CommentModeration.ModerationRules> GetModerationRulesAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        var now = Environment.TickCount64;
        lock (RulesLock)
        {
            if (_cachedRules is not null && now - _cachedAtMs < 60_000) return _cachedRules;
        }
        var raw = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select value from platform_settings where key = 'comment_moderation'", cancellationToken: ct));
        var rules = CommentModeration.NormalizeRules(raw);
        lock (RulesLock)
        {
            _cachedRules = rules;
            _cachedAtMs = Environment.TickCount64;
        }
        return rules;
    }

    // en-GB UTC "dd MMM yyyy, HH:mm UTC" — mirrors NestJS toLocaleString('en-GB', …, timeZone:'UTC') + ' UTC'.
    private static string FormatUntil(DateTimeOffset until)
        => until.UtcDateTime.ToString("dd MMM yyyy, HH:mm", CultureInfo.GetCultureInfo("en-GB")) + " UTC";

    // Column aliases in the SQL are lowercased by Postgres and matched case-insensitively by Dapper.
    private sealed record ParentRow(Guid Id, Guid LotteryId, Guid? ParentId);
    // DeletedAt is DateTime? (not DateTimeOffset?): Npgsql returns a `timestamptz` column as
    // System.DateTime and Dapper's positional-record constructor matching is strict, so DateTimeOffset?
    // would throw InvalidOperationException on materialization (same bug that broke ticket-status polling).
    private sealed record CommentRow(Guid UserId, DateTime? DeletedAt, Guid LotteryId);
    private sealed record LotRow(string? Title, Guid CreatorId);
}
