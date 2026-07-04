using Clover.Api.Services;
using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Port of NestJS <c>LotteryScheduler</c> — every 60s enqueues draws for (a) active lotteries past
/// their end time and (b) lotteries stuck in <c>drawing</c> (crash recovery). <c>EnqueueDrawAsync</c>
/// is atomic + idempotent (it wins the claim and queues a durable pgmq job that survives restarts;
/// <c>claim_lottery_for_draw</c> only re-claims a STALE <c>drawing</c>, so a genuinely in-flight draw is
/// left alone — no duplicate work).
/// </summary>
public sealed class LotteryDrawScheduler(IServiceScopeFactory scopeFactory, ILogger<LotteryDrawScheduler> logger)
    : IntervalService(TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(2), logger)
{
    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Db>();
        var draws = scope.ServiceProvider.GetRequiredService<DrawService>();

        List<(Guid Id, string Title, string Status)> candidates;
        await using (var conn = await db.OpenAsync(ct))
        {
            candidates = (await conn.QueryAsync<(Guid, string, string)>(new CommandDefinition(
                """
                select id, title, status::text from lotteries
                where status = 'active'::lottery_status and ends_at <= now()
                union all
                select id, title, status::text from lotteries where status = 'drawing'::lottery_status
                """, cancellationToken: ct))).ToList();
        }
        if (candidates.Count == 0) return;

        var queued = 0;
        foreach (var (id, title, status) in candidates)
        {
            try
            {
                if (await draws.EnqueueDrawAsync(id.ToString(), ct))
                {
                    queued++;
                    logger.LogInformation("Queued draw for \"{Title}\" (was {Status})", title, status);
                }
            }
            catch (Exception e)
            {
                logger.LogError("Failed to enqueue draw for {Id}: {Message}", id, e.Message);
            }
        }
        if (queued > 0) logger.LogInformation("Enqueued {N} draw(s) this tick", queued);
    }
}
