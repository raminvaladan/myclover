using Clover.Api.Services;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Port of NestJS <c>TreasuryScheduler</c> — every 5 minutes drives the treasury automations
/// (<see cref="AdminFinanceService.RunAutomationsAsync"/>): always-on gas / wallet-service / fee alerts,
/// plus opt-in auto-sweep when the admin has enabled it. Manual treasury controls work regardless.
/// </summary>
public sealed class TreasurySchedulerService(IServiceScopeFactory scopeFactory, ILogger<TreasurySchedulerService> logger)
    : IntervalService(TimeSpan.FromSeconds(300), TimeSpan.FromSeconds(10), logger)
{
    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var svc = scope.ServiceProvider.GetRequiredService<AdminFinanceService>();
        await svc.RunAutomationsAsync(ct);
    }
}
