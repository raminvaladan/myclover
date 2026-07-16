using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Creator lottery-quota status + the monthly create gate. Under the Creator Access policy the old
/// USDT "Pro" purchase is gone; a creator's allowance is:
///
///   plan cap   — the active <c>creator_subscriptions</c> plan's <c>monthly_lottery_cap</c>, else the
///                free "starter" tier in <c>creator_plans</c>. NULL = unlimited. Resets each calendar
///                month (<c>lottery_count_this_month</c>).
///   + bonus    — live rows in <c>creator_lottery_grants</c>: an admin gift, or the automatic
///                new-creator welcome bonus. Each carries its own expiry and used-counter.
///
/// The plan cap is always spent FIRST; a bonus unit is only consumed once the cap is gone, which is
/// what keeps a rolling-window gift from being re-spendable at every month boundary. Reads build
/// their JSON in Postgres.
/// </summary>
public sealed class SubscriptionService(Db db)
{
    /// <summary>
    /// The caller's effective plan cap, month-to-date count and live bonus balance.
    /// <para>
    /// <c>creator_subscriptions.plan_code</c> is FK-bound to <c>creator_plans(code)</c>, so an active
    /// subscription always resolves to a real plan row and a NULL cap unambiguously means unlimited —
    /// including for the starter tier. The previous <c>coalesce(active_cap, starter_cap)</c> shape
    /// could not tell "unlimited" from "missing" and returned SQL NULL when an admin flipped starter
    /// to unlimited, which <c>ExecuteScalarAsync&lt;bool&gt;</c> reads as false — the dashboard
    /// advertised "Unlimited" while publish refused every free creator.
    /// </para>
    /// </summary>
    private const string QuotaCte =
        """
        with sub as (
          select cs.plan_code
            from creator_subscriptions cs
           where cs.user_id = @uid::uuid and cs.status = 'active' and cs.expires_at > @now::timestamptz
           order by cs.expires_at desc
           limit 1
        ),
        q as (
          select
            coalesce((select role::text in ('creator','admin') from users where id = @uid::uuid), false) as is_creator,
            exists (select 1 from sub) as has_active,
            coalesce((select plan_code from sub), 'starter') as plan_code,
            (select cp.monthly_lottery_cap from creator_plans cp
              where cp.code = coalesce((select plan_code from sub), 'starter')) as cap,
            coalesce(lottery_count_this_month(@uid::uuid), 0) as cnt,
            coalesce((select sum(g.extra_lotteries - g.used_lotteries)::int
                        from creator_lottery_grants g
                       where g.user_id = @uid::uuid
                         and g.revoked_at is null
                         and g.expires_at > @now::timestamptz), 0) as bonus
        )
        """;

    // GET /subscription/status → the caller's creator/quota status. Kept at this route for webapp
    // back-compat (dashboard/create read it). `is_pro` is retained as a deprecated always-false field
    // so any legacy reader keeps working while the old Pro badge fades out.
    //
    // lottery_limit stays == cnt + lotteries_remaining at all times, so the dashboard's used/limit bar
    // doesn't lurch as bonus units are spent: a 5-cap creator holding a 25-lottery gift reads 30 at
    // 0 used, and still 30 at 6 used (5 cap + 1 bonus, 24 bonus left). Both are null when unlimited.
    public async Task<string> GetStatusJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            $"""
            {QuotaCte}
            select json_build_object(
              'is_creator', q.is_creator,
              'is_pro', false,
              'plan', case when q.is_creator then q.plan_code else 'none' end,
              'subscription', (select to_jsonb(cs) from creator_subscriptions cs
                                where cs.user_id = @uid::uuid and cs.status = 'active'
                                  and cs.expires_at > @now::timestamptz
                                order by cs.expires_at desc limit 1),
              'lottery_count_this_month', q.cnt,
              'bonus_lotteries', case when q.is_creator then q.bonus else 0 end,
              'lottery_limit', case
                  when not q.is_creator then 0
                  when q.cap is null then null
                  else q.cnt + greatest(0, q.cap - q.cnt) + q.bonus end,
              'can_create_lottery', q.is_creator and (q.cap is null or q.cnt < q.cap or q.bonus > 0),
              'lotteries_remaining', case
                  when not q.is_creator then 0
                  when q.cap is null then null
                  else greatest(0, q.cap - q.cnt) + q.bonus end
            )::text
            from q
            """,
            new { uid = userId, now = DateTimeOffset.UtcNow }, cancellationToken: ct));
        return json ?? """{"is_creator":false,"is_pro":false,"plan":"none","subscription":null,"lottery_count_this_month":0,"bonus_lotteries":0,"lottery_limit":0,"can_create_lottery":false,"lotteries_remaining":0}""";
    }

    // Creator monthly-quota gate — called at publish, AFTER the CreatorGuard (EnsureCreatorAsync).
    // Allows when the plan is unlimited or the monthly cap still has room; otherwise SPENDS one bonus
    // lottery and allows on that. Throws 400 when neither is available.
    //
    // One statement so the check and the spend can't interleave. `pick` carries the cap-is-spent
    // condition in its own WHERE because a data-modifying CTE runs whether or not its result is read.
    // FOR UPDATE (not SKIP LOCKED) is deliberate: contention here is one creator publishing to
    // themselves, and a blocking lock re-checks the row afterwards so a concurrent publish still gets
    // the next unit, where SKIP LOCKED would refuse it outright. Oldest-expiring grant is spent first.
    public async Task EnsureCanCreateLotteryAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var allowed = await conn.ExecuteScalarAsync<bool?>(new CommandDefinition(
            $"""
            {QuotaCte},
            pick as (
              select g.id
                from creator_lottery_grants g, q
               where q.is_creator
                 and q.cap is not null
                 and q.cnt >= q.cap
                 and g.user_id = @uid::uuid
                 and g.revoked_at is null
                 and g.expires_at > @now::timestamptz
                 and g.used_lotteries < g.extra_lotteries
               order by g.expires_at
               limit 1
               for update of g
            ),
            spent as (
              update creator_lottery_grants g
                 set used_lotteries = g.used_lotteries + 1, updated_at = now()
                from pick
               where g.id = pick.id
              returning g.id
            )
            select q.is_creator
               and (q.cap is null or q.cnt < q.cap or exists (select 1 from spent))
              from q
            """,
            new { uid = userId, now = DateTimeOffset.UtcNow }, cancellationToken: ct));
        if (allowed != true)
            throw new BadRequestException(
                "You've reached your monthly lottery limit. Upgrade your creator plan or ask an admin for extra lotteries.");
    }
}
