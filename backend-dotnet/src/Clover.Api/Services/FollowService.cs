using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>FollowService</c> — the social graph in <c>follows</c> plus public-profile
/// reads. Read endpoints ship JSON built in Postgres (see <see cref="RawJson"/>) so nested user
/// objects and timestamps stay byte-parity with the PostgREST originals. Follower/following counts
/// are maintained by existing DB triggers, so they update identically regardless of caller.
/// </summary>
public sealed class FollowService(Db db, NotificationService notifications)
{
    private const string ZeroUuid = "00000000-0000-0000-0000-000000000000";

    // ─── Follow ──────────────────────────────────────────────────────────────
    public async Task FollowAsync(string followerId, string followingId, CancellationToken ct = default)
    {
        if (followerId == followingId)
            throw new BadRequestException("نمی‌تونی خودت رو دنبال کنی");

        await using var conn = await db.OpenAsync(ct);

        var target = await conn.QuerySingleOrDefaultAsync<(Guid Id, string? Username)?>(new CommandDefinition(
            "select id, username from users where id = @followingId::uuid",
            new { followingId }, cancellationToken: ct));
        if (target is null)
            throw new NotFoundException("کاربر پیدا نشد");

        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "insert into follows (follower_id, following_id) values (@followerId::uuid, @followingId::uuid)",
                new { followerId, followingId }, cancellationToken: ct));
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            throw new ConflictException("قبلاً این کاربر رو دنبال کردی");
        }
        catch (PostgresException e)
        {
            throw new BadRequestException($"خطا در دنبال کردن: {e.MessageText}");
        }

        // Best-effort "new follower" notification — never blocks the follow (NestJS wraps in try/catch).
        try
        {
            var followerUsername = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select username from users where id = @followerId::uuid",
                new { followerId }, cancellationToken: ct));
            if (followerUsername is not null)
            {
                var dataJson = JsonSerializer.Serialize(new { follower_id = followerId, username = followerUsername });
                await notifications.SendAsync(new NotificationService.Payload(
                    UserId: followingId,
                    Type: "new_follower",
                    Title: "👤 New Follower",
                    Body: $"@{followerUsername} started following you.",
                    DataJson: dataJson), ct);
            }
        }
        catch (Exception)
        {
            // notification failure is non-fatal
        }
    }

    // ─── Unfollow ────────────────────────────────────────────────────────────
    public async Task UnfollowAsync(string followerId, string followingId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        int affected;
        try
        {
            affected = await conn.ExecuteAsync(new CommandDefinition(
                "delete from follows where follower_id = @followerId::uuid and following_id = @followingId::uuid",
                new { followerId, followingId }, cancellationToken: ct));
        }
        catch (PostgresException)
        {
            throw new BadRequestException("خطا در unfollow");
        }
        if (affected == 0)
            throw new NotFoundException("این کاربر رو دنبال نمی‌کنی");
    }

    // ─── Public profile (viewer optional) ──────────────────────────────────────
    public async Task<string> GetProfileJsonAsync(string username, string? viewerId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.QuerySingleOrDefaultAsync<string>(new CommandDefinition(
            """
            select (
              to_jsonb(p)
              || jsonb_build_object(
                   'bio', (select bio from users where id = p.id),
                   'is_following', case
                        when @viewer::uuid is not null and @viewer::uuid <> p.id
                        then exists (select 1 from follows where follower_id = @viewer::uuid and following_id = p.id)
                        else false end,
                   'is_self', coalesce(@viewer::uuid = p.id, false),
                   -- Marketplace A5 — the seller record, so `/u/[username]` IS the seller page.
                   --
                   -- 🩸 Deliberately NOT a new `/seller/[id]` route. One person with two public pages
                   -- is two pages that disagree the moment either is edited, and this profile already
                   -- carries their name, their avatar and what they have hosted.
                   --
                   -- ⚠️ Two records, side by side, and that pairing is the point. `seller_fulfilment_stats`
                   -- is the OBJECTIVE one (delivered / failed / disputed / strikes / in flight);
                   -- `seller_review_stats` is the SUBJECTIVE one. Stars never replace the record —
                   -- P2's `hasTrackRecord()` scar: a new seller and a seller who failed everything
                   -- both read 0, so an empty five-star row is an accusation the data does not make.
                   -- `average` stays NULL when there are no reviews for exactly that reason.
                   --
                   -- No feature switch, on purpose: a fulfilment is opened by BOTH product lines, and
                   -- the product-prize lottery has been live since P1. The seller's LISTINGS are a
                   -- different question and go through the auction list endpoint, which is where the
                   -- `auctions_enabled` switch lives.
                   'seller_record', (select json_build_object(
                        'delivered', f.delivered, 'failed', f.failed,
                        'disputed_lost', f.disputed_lost, 'strikes', f.strikes, 'in_flight', f.in_flight,
                        'review_count', r.res_count, 'review_average', r.res_average,
                        'five', r.res_five, 'four', r.res_four, 'three', r.res_three,
                        'two', r.res_two, 'one', r.res_one)
                      from public.seller_fulfilment_stats(p.id) f,
                           public.seller_review_stats(p.id) r),
                   'hosted_lotteries', coalesce((
                        select json_agg(json_build_object(
                            'id', l.id, 'title', l.title, 'description', l.description,
                            'status', l.status, 'type', l.type,
                            'ticket_price', l.ticket_price, 'tickets_sold', l.tickets_sold,
                            'total_collected', l.total_collected, 'target_amount', l.target_amount,
                            'winner_count', l.winner_count, 'cover_image', l.cover_image,
                            'ends_at', l.ends_at, 'native_symbol', public.native_symbol_for(l.network)
                          ) order by l.created_at desc)
                        from (
                            select * from lotteries
                            where creator_id = p.id and status <> 'draft'
                            order by created_at desc limit 24
                        ) l
                   ), '[]'::json)
                 )
            )
            from user_public_profiles p
            where p.username = @username
            """,
            new { username, viewer = viewerId }, cancellationToken: ct));

        if (json is null)
            throw new NotFoundException("کاربر پیدا نشد");
        return json;
    }

    // ─── Search users (viewer optional) ────────────────────────────────────────
    public async Task<string> SearchUsersJsonAsync(string query, string? viewerId, int limit, CancellationToken ct = default)
    {
        var trimmed = (query ?? string.Empty).Trim();
        if (trimmed.Length < 1) return "[]";

        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select coalesce(json_agg(obj order by fc desc), '[]'::json) from (
              select json_build_object(
                  'id', u.id, 'username', u.username, 'display_name', u.display_name, 'avatar_url', u.avatar_url,
                  'role', u.role, 'followers_count', u.followers_count, 'following_count', u.following_count,
                  'social_platform', u.social_platform, 'social_handle', u.social_handle,
                  'is_following', case
                       when @viewer::uuid is not null
                       then exists (select 1 from follows f where f.follower_id = @viewer::uuid and f.following_id = u.id)
                       else false end
              ) as obj, u.followers_count as fc
              from users u
              where u.username ilike @pattern and u.id <> @viewerOrZero::uuid
              order by u.followers_count desc
              limit @limit
            ) s
            """,
            new
            {
                viewer = viewerId,
                viewerOrZero = viewerId ?? ZeroUuid,
                pattern = $"%{trimmed}%",
                limit,
            },
            cancellationToken: ct));
        return json ?? "[]";
    }

    // ─── Followers list ─────────────────────────────────────────────────────────
    public Task<string> GetFollowersJsonAsync(string userId, int page, int limit, CancellationToken ct = default)
        => PagedFollowJsonAsync(userId, page, limit, joinOnFollower: true, ct);

    // ─── Following list ───────────────────────────────────────────────────────────
    public Task<string> GetFollowingJsonAsync(string userId, int page, int limit, CancellationToken ct = default)
        => PagedFollowJsonAsync(userId, page, limit, joinOnFollower: false, ct);

    /// <summary>
    /// Shared paged edge query. <paramref name="joinOnFollower"/> selects the direction: followers
    /// = users who follow <paramref name="userId"/> (join on <c>follower_id</c>, filter
    /// <c>following_id</c>); following = the reverse. Returns { data, total, page, limit }.
    /// </summary>
    private async Task<string> PagedFollowJsonAsync(string userId, int page, int limit, bool joinOnFollower, CancellationToken ct)
    {
        var offset = (page - 1) * limit;
        var edgeCol = joinOnFollower ? "follower_id" : "following_id";   // the user we return
        var filterCol = joinOnFollower ? "following_id" : "follower_id"; // = @uid

        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            $"""
            with pg as (
              select u.id, u.username, u.display_name, u.avatar_url, u.role,
                     u.followers_count, u.following_count, fr.created_at as _ord
              from follows fr
              join users u on u.id = fr.{edgeCol}
              where fr.{filterCol} = @uid::uuid
              order by fr.created_at desc
              offset @offset limit @limit
            )
            select json_build_object(
              'data', coalesce((
                 select json_agg(json_build_object(
                     'id', id, 'username', username, 'display_name', display_name, 'avatar_url', avatar_url,
                     'role', role, 'followers_count', followers_count, 'following_count', following_count
                   ) order by _ord desc) from pg), '[]'::json),
              'total', (select count(*) from follows where {filterCol} = @uid::uuid),
              'page', @page,
              'limit', @limit
            )
            """,
            new { uid = userId, offset, limit, page }, cancellationToken: ct));
        // json_build_object always yields one non-null row; fallback keeps the { data, total, page, limit } shape.
        return json ?? $$"""{"data":[],"total":0,"page":{{page}},"limit":{{limit}}}""";
    }
}
