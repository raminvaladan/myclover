using Clover.Api.Services;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Every 60s, asks the chain what actually happened to every payout that has been broadcast but not yet
/// confirmed, and finalizes it — see <see cref="DrawService.ReconcileConfirmingPayoutsAsync"/> for the
/// reasoning and the rules.
///
/// This is the second half of the payout: <see cref="DrawService"/> only ever records a transfer as SENT
/// ('confirming'), and nothing else in the system is allowed to write <c>paid_at</c>. So if this scheduler
/// is not running, prizes are never marked paid — they are not lost (the money is on-chain and the winner
/// rows carry the hash), but they stay unconfirmed until it runs again. Runs on the single worker
/// instance, alongside the draw lifecycle it completes.
/// </summary>
public sealed class PayoutReconcilerScheduler(IServiceScopeFactory scopeFactory, ILogger<PayoutReconcilerScheduler> logger)
    // Offset from LotteryDrawScheduler's first tick so a restart doesn't fire both at once against the
    // same lotteries. 60s is well under the ~30-min window in which a dropped transfer would be escalated.
    : IntervalService(TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(20), logger)
{
    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var draws = scope.ServiceProvider.GetRequiredService<DrawService>();
        await draws.ReconcileConfirmingPayoutsAsync(ct);
    }
}
