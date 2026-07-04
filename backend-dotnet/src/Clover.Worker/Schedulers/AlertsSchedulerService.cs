using Clover.Api.Services;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Port of NestJS <c>AlertsScheduler</c> — every 3 minutes runs the DB-derived admin health checks
/// (<c>admin_run_alert_checks</c>) and sweeps stale RBAC approval-queue rows
/// (<c>expire_stale_action_requests</c>). Gas/treasury balance checks live in the treasury scheduler
/// (they need the Go wallet service); this one only touches the DB.
/// </summary>
public sealed class AlertsSchedulerService(IServiceScopeFactory scopeFactory, ILogger<AlertsSchedulerService> logger)
    : IntervalService(TimeSpan.FromSeconds(180), TimeSpan.FromSeconds(15), logger)
{
    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var alerts = scope.ServiceProvider.GetRequiredService<AlertsService>();
        await alerts.RunDbChecksAsync(ct);
        await alerts.ExpireStaleRequestsAsync(ct);
    }
}
