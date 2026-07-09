using System.Text.Json;
using Clover.Api.Services;
using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Creator Access P5 — the plan lifecycle sweep. Every 5 minutes:
///  • EXPIRE: flip any active creator_subscriptions past their expires_at to 'expired' (which reverts the
///    creator to the free "starter" cap — the quota reads already ignore expired-by-time rows, so this is
///    hygiene + it frees the one-active-per-user index for a fresh purchase) and notify each owner;
///  • EXPIRING-SOON: for active plans within 3 days of expiry that haven't been reminded, set the
///    <c>expiring_notified_at</c> marker (at-most-once) and nudge the owner to renew.
/// The status flip / marker column are the idempotency guards, so a redelivered/re-run tick never
/// double-notifies. A renewal creates a NEW active row (marker NULL), which naturally re-arms the reminder.
/// </summary>
public sealed class CreatorSubscriptionScheduler(IServiceScopeFactory scopeFactory, ILogger<CreatorSubscriptionScheduler> logger)
    : IntervalService(TimeSpan.FromMinutes(5), TimeSpan.FromSeconds(20), logger)
{
    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Db>();
        var notifications = scope.ServiceProvider.GetRequiredService<NotificationService>();

        await using var conn = await db.OpenAsync(ct);

        // ── EXPIRE (active → expired; the status flip is the idempotency guard) ──
        var expired = (await conn.QueryAsync<(Guid UserId, string PlanCode)>(new CommandDefinition(
            """
            update creator_subscriptions set status = 'expired', updated_at = now()
            where status = 'active' and expires_at <= now()
            returning user_id, plan_code
            """, cancellationToken: ct))).ToList();

        foreach (var row in expired)
        {
            try
            {
                await notifications.SendAsync(new NotificationService.Payload(
                    UserId: row.UserId.ToString(), Type: "creator_plan_expired",
                    Title: "Your creator plan expired",
                    Body: "Your plan has ended — you're back on the free Starter limit. Renew anytime to raise it again.",
                    DataJson: JsonSerializer.Serialize(new { plan_code = row.PlanCode })), ct);
            }
            catch { /* best-effort */ }
        }

        // ── EXPIRING SOON (within 3 days; the marker makes it at-most-once) ──
        var expiring = (await conn.QueryAsync<(Guid UserId, string PlanCode, DateTime ExpiresAt)>(new CommandDefinition(
            """
            update creator_subscriptions set expiring_notified_at = now(), updated_at = now()
            where status = 'active'
              and expires_at > now()
              and expires_at <= now() + interval '3 days'
              and expiring_notified_at is null
            returning user_id, plan_code, expires_at
            """, cancellationToken: ct))).ToList();

        foreach (var row in expiring)
        {
            var days = Math.Max(1, (int)Math.Ceiling((row.ExpiresAt - DateTime.UtcNow).TotalDays));
            try
            {
                await notifications.SendAsync(new NotificationService.Payload(
                    UserId: row.UserId.ToString(), Type: "creator_plan_expiring",
                    Title: "Your creator plan is ending soon",
                    Body: $"Your plan expires in {days} day{(days == 1 ? "" : "s")}. Renew to keep your higher monthly lottery limit.",
                    DataJson: JsonSerializer.Serialize(new { plan_code = row.PlanCode, expires_at = row.ExpiresAt })), ct);
            }
            catch { /* best-effort */ }
        }

        if (expired.Count > 0 || expiring.Count > 0)
            logger.LogInformation("Creator plans: {Expired} expired, {Expiring} expiring-soon reminded", expired.Count, expiring.Count);
    }
}
