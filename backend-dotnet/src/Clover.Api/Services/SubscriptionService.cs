using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Creator lottery-quota status + the monthly create gate. Under the Creator Access policy the old
/// USDT "Pro" purchase is gone; a creator's monthly lottery cap now comes from their active
/// <c>creator_subscriptions</c> plan (falling back to the free "starter" cap in <c>creator_plans</c>;
/// a NULL cap = unlimited). Reads build their JSON in Postgres.
/// </summary>
public sealed class SubscriptionService(Db db)
{
    // GET /subscription/status → the caller's creator/quota status. Kept at this route for webapp
    // back-compat (dashboard/create read it). `is_pro` is retained as a deprecated always-false field
    // so any legacy reader keeps working while the old Pro badge fades out.
    public async Task<string> GetStatusJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select json_build_object(
              'is_creator', a.is_creator,
              'is_pro', false,
              'plan', case when a.has_active then a.active_plan_code when a.is_creator then 'starter' else 'none' end,
              'subscription', a.active_sub,
              'lottery_count_this_month', a.cnt,
              'lottery_limit', case when not a.is_creator then 0 when a.has_active then a.active_cap else a.starter_cap end,
              'can_create_lottery', a.is_creator and (
                  case when a.has_active and a.active_cap is null then true
                       else a.cnt < coalesce(case when a.has_active then a.active_cap else a.starter_cap end, a.starter_cap) end),
              'lotteries_remaining', case
                  when not a.is_creator then 0
                  when a.has_active and a.active_cap is null then null
                  else greatest(0, coalesce(case when a.has_active then a.active_cap else a.starter_cap end, a.starter_cap) - a.cnt) end
            )::text
            from (
              select
                coalesce((select role::text in ('creator','admin') from users where id = @uid::uuid), false) as is_creator,
                coalesce(lottery_count_this_month(@uid::uuid), 0) as cnt,
                (select to_jsonb(cs) from creator_subscriptions cs
                   where cs.user_id = @uid::uuid and cs.status = 'active' and cs.expires_at > @now::timestamptz
                   order by cs.expires_at desc limit 1) as active_sub,
                (select cs.plan_code from creator_subscriptions cs
                   where cs.user_id = @uid::uuid and cs.status = 'active' and cs.expires_at > @now::timestamptz
                   order by cs.expires_at desc limit 1) as active_plan_code,
                (select cp.monthly_lottery_cap from creator_subscriptions cs
                   join creator_plans cp on cp.code = cs.plan_code
                   where cs.user_id = @uid::uuid and cs.status = 'active' and cs.expires_at > @now::timestamptz
                   order by cs.expires_at desc limit 1) as active_cap,
                exists(select 1 from creator_subscriptions cs
                   where cs.user_id = @uid::uuid and cs.status = 'active' and cs.expires_at > @now::timestamptz) as has_active,
                (select monthly_lottery_cap from creator_plans where code = 'starter') as starter_cap
            ) a
            """,
            new { uid = userId, now = DateTimeOffset.UtcNow }, cancellationToken: ct));
        return json ?? """{"is_creator":false,"is_pro":false,"plan":"none","subscription":null,"lottery_count_this_month":0,"lottery_limit":0,"can_create_lottery":false,"lotteries_remaining":0}""";
    }

    // Creator monthly-quota gate — called at publish, AFTER the CreatorGuard (EnsureCreatorAsync). The
    // cap is the active creator_subscriptions plan's monthly_lottery_cap, else the free "starter" cap;
    // a NULL cap = unlimited. Throws 400 when a creator has used up their monthly allowance.
    public async Task EnsureCanCreateLotteryAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var canCreate = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            """
            select case
              when has_active and active_cap is null then true
              else coalesce(lottery_count_this_month(@uid::uuid), 0)
                   < coalesce(case when has_active then active_cap else starter_cap end, starter_cap)
            end
            from (
              select
                exists(select 1 from creator_subscriptions
                       where user_id = @uid::uuid and status = 'active' and expires_at > @now::timestamptz) as has_active,
                (select cp.monthly_lottery_cap from creator_subscriptions cs
                   join creator_plans cp on cp.code = cs.plan_code
                   where cs.user_id = @uid::uuid and cs.status = 'active' and cs.expires_at > @now::timestamptz
                   order by cs.expires_at desc limit 1) as active_cap,
                (select monthly_lottery_cap from creator_plans where code = 'starter') as starter_cap
            ) q
            """,
            new { uid = userId, now = DateTimeOffset.UtcNow }, cancellationToken: ct));
        if (!canCreate)
            throw new BadRequestException(
                "You've reached your monthly lottery limit. Upgrade your creator plan for a higher limit.");
    }
}
