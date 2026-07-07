using Clover.Api.Services;
using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Every 60s enqueues lottery SETTLEMENT — draws and (Phase 5) refunds:
///  • time_based past its end time → draw;
///  • target_based that hit <c>total_collected ≥ target_amount</c> → draw (safety net for the immediate
///    draw-on-hit the ticket handler fires);
///  • target_based past its deadline WITHOUT hitting the target → refund all buyers;
///  • stuck <c>drawing</c> / <c>refunding</c> → re-enter that path (crash recovery).
/// Both <c>EnqueueDrawAsync</c> and <c>EnqueueRefundAsync</c> are atomic + idempotent (they win a claim and
/// queue a durable pgmq job that survives restarts; the claim only re-takes a STALE in-flight row, so a
/// genuinely running settlement is left alone — no duplicate work).
/// </summary>
public sealed class LotteryDrawScheduler(IServiceScopeFactory scopeFactory, ILogger<LotteryDrawScheduler> logger)
    : IntervalService(TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(2), logger)
{
    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Db>();
        var draws = scope.ServiceProvider.GetRequiredService<DrawService>();
        var refunds = scope.ServiceProvider.GetRequiredService<RefundService>();

        List<Candidate> candidates;
        await using (var conn = await db.OpenAsync(ct))
        {
            candidates = (await conn.QueryAsync<Candidate>(new CommandDefinition(
                """
                select id as Id, title as Title, status::text as Status, type::text as Type,
                       total_collected as TotalCollected, coalesce(target_amount, 0) as TargetAmount
                from lotteries
                where status = 'drawing'::lottery_status
                   or status = 'refunding'::lottery_status
                   or (status = 'active'::lottery_status and (
                         (type = 'time_based'::lottery_type and ends_at <= now())
                         or (type = 'target_based'::lottery_type and (
                               (target_amount is not null and total_collected >= target_amount)
                               or (ends_at is not null and ends_at <= now())
                         ))
                   ))
                """, cancellationToken: ct))).ToList();
        }
        if (candidates.Count == 0) return;

        int drawsQueued = 0, refundsQueued = 0;
        foreach (var c in candidates)
        {
            try
            {
                // Refund a target-based lottery that ran out of time WITHOUT hitting its target, or one stuck
                // mid-refund (recovery). Everything else settles by drawing (time-based end, target hit, or a
                // stuck draw). Hitting the target always wins over the deadline → draw, not refund.
                var refund = c.Status == "refunding"
                    || (c.Status == "active" && c.Type == "target_based" && c.TargetAmount > 0 && c.TotalCollected < c.TargetAmount);

                if (refund)
                {
                    if (await refunds.EnqueueRefundAsync(c.Id.ToString(), ct))
                    {
                        refundsQueued++;
                        logger.LogInformation("Queued refund for \"{Title}\" (target missed / recovery)", c.Title);
                    }
                }
                else if (await draws.EnqueueDrawAsync(c.Id.ToString(), ct))
                {
                    drawsQueued++;
                    logger.LogInformation("Queued draw for \"{Title}\" (was {Status})", c.Title, c.Status);
                }
            }
            catch (Exception e)
            {
                logger.LogError("Failed to enqueue settlement for {Id}: {Message}", c.Id, e.Message);
            }
        }
        if (drawsQueued > 0 || refundsQueued > 0)
            logger.LogInformation("Enqueued {D} draw(s) + {R} refund(s) this tick", drawsQueued, refundsQueued);
    }

    private sealed record Candidate(Guid Id, string Title, string Status, string Type, long TotalCollected, long TargetAmount);
}
