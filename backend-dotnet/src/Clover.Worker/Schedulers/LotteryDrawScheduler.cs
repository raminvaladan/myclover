using Clover.Api.Services;
using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Every 60s advances lottery SETTLEMENT through the provably-fair "Live Glass Draw" lifecycle:
///  • active + closed (time_based or product_prize past its end, OR target_based that hit its target) →
///    SEAL (freeze the participants + start the live countdown; a safety net for the immediate
///    seal-on-hit the ticket handler fires);
///  • sealed whose countdown elapsed (<c>draw_scheduled_at ≤ now()</c>) → REVEAL (run the draw + payout);
///  • target_based past its deadline WITHOUT hitting the target → refund all buyers;
///  • stuck <c>drawing</c> / <c>refunding</c> → re-enter that path (crash recovery).
/// SealAsync is atomic + idempotent; EnqueueDrawAsync/EnqueueRefundAsync win a claim and queue a durable
/// pgmq job that survives restarts (the claim only re-takes a STALE in-flight row, so a genuinely running
/// settlement is left alone — no duplicate work).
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

        // Drain any pending platform/creator FEE claims first (independent of the draw lifecycle, so it runs
        // even on a tick with no draw candidates): a transient on-chain hiccup during a draw records the fee
        // as pending instead of stranding it in the lottery wallet, and this retries it until it lands.
        // Cheap index-only probe (idx_fee_claims_pending); usually 0 rows.
        await DrainPendingFeesAsync(db, draws, scope.ServiceProvider.GetRequiredService<AlertsService>(), ct);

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
                   or (status = 'sealed'::lottery_status and draw_scheduled_at is not null and draw_scheduled_at <= now())
                   or (status = 'active'::lottery_status and (
                         -- Marketplace P1: a product lottery closes on its end date and nothing else.
                         -- It is deliberately the time-based rule rather than a third one — a target
                         -- would mean "draw early once enough money is in", and the thing being given
                         -- away is one physical object whose value does not change with the takings.
                         (type in ('time_based'::lottery_type, 'product_prize'::lottery_type)
                          and ends_at <= now())
                         or (type = 'target_based'::lottery_type and (
                               (target_amount is not null and total_collected >= target_amount)
                               or (ends_at is not null and ends_at <= now())
                         ))
                   ))
                """, cancellationToken: ct))).ToList();
        }
        if (candidates.Count == 0) return;

        int sealedCount = 0, drawsQueued = 0, refundsQueued = 0;
        foreach (var c in candidates)
        {
            try
            {
                // Refund a target-based lottery that ran out of time WITHOUT hitting its target, or one stuck
                // mid-refund (recovery). Hitting the target always wins over the deadline → seal, not refund.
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
                else if (c.Status == "active")
                {
                    // A closed lottery (time-based end, or target hit) → SEAL it: freeze the participants,
                    // publish the commitment, pick the beacon block, start the countdown. The reveal fires
                    // on a later tick once the countdown elapses. SealAsync is idempotent (no-op if not active).
                    await draws.SealAsync(c.Id.ToString(), ct);
                    sealedCount++;
                    logger.LogInformation("Sealed \"{Title}\" — live draw countdown started", c.Title);
                }
                else if (await draws.EnqueueDrawAsync(c.Id.ToString(), ct))
                {
                    // A sealed lottery whose countdown elapsed → reveal; or a crash-stuck 'drawing' → recover.
                    drawsQueued++;
                    logger.LogInformation("Queued reveal for \"{Title}\" (was {Status})", c.Title, c.Status);
                }
            }
            catch (Exception e)
            {
                logger.LogError("Failed to advance settlement for {Id}: {Message}", c.Id, e.Message);
            }
        }
        if (sealedCount > 0 || drawsQueued > 0 || refundsQueued > 0)
            logger.LogInformation("This tick: {S} sealed + {D} reveal(s) + {R} refund(s)", sealedCount, drawsQueued, refundsQueued);
    }

    /// <summary>
    /// How many times the scheduler will retry a fee claim before it stops trying and asks for a human.
    ///
    /// <para>🩸 There was no bound, and two claims reached <b>6,400 attempts over five days</b> — one
    /// every 60 seconds, each one a failed on-chain call, each one overwriting <c>last_error</c> with the
    /// same sentence. The retry was not converging on anything: the money it was trying to send had
    /// already left the lottery wallet, so no number of attempts could have worked.</para>
    ///
    /// <para>The value of a bound is not the saved requests — it is that <b>a loop which never stops
    /// never says it is stuck.</b> An unbounded retry looks exactly like a working one from the outside,
    /// and that is precisely how this went unnoticed for five days.</para>
    ///
    /// <para>Past the bound the claim moves to <c>stalled</c>: not retried, not re-alerted, and visibly
    /// not "pending" on the screens that show it. Only the admin retry brings it back.</para>
    /// </summary>
    private const int MaxAutoFeeRetries = 20;

    // Retry pending platform/creator fee claims for every lottery that has one. Best-effort + isolated:
    // one lottery's failure never blocks the others or the draw lifecycle.
    private async Task DrainPendingFeesAsync(Db db, DrawService draws, AlertsService alerts, CancellationToken ct)
    {
        try
        {
            List<Guid> feeLotteries;
            await using (var conn = await db.OpenAsync(ct))
            {
                feeLotteries = (await conn.QueryAsync<Guid>(new CommandDefinition(
                    "select distinct lottery_id from fee_claims where status = 'pending' and attempts < @max",
                    new { max = MaxAutoFeeRetries }, cancellationToken: ct))).ToList();

                // 🩸 ALERT ON THE TRANSITION, NEVER ON THE STATE.
                //
                // The first version of this selected every claim already past the cap and raised an alert
                // for each, every tick. The condition is PERMANENT, so the alert came back within a minute
                // of being resolved — three copies in three hours, twice cleared by hand. An alert that
                // re-raises after a human resolves it makes the Resolve button a lie, and teaches people
                // to ignore the list that has to work on the day something real fires.
                //
                // A permanent condition cannot be the trigger. The MOVE into it happens exactly once, so
                // the UPDATE is the trigger: `returning` yields only the rows this call actually changed,
                // and a second tick finds nothing left to change and says nothing.
                var justStalled = (await conn.QueryAsync<(Guid Id, Guid LotteryId, string FeeType, long Amount, string? LastError)>(new CommandDefinition(
                    """
                    update fee_claims set status = 'stalled', updated_at = now()
                     where status = 'pending' and attempts >= @max
                    returning id, lottery_id, fee_type, amount, last_error
                    """,
                    new { max = MaxAutoFeeRetries }, cancellationToken: ct))).ToList();

                foreach (var g in justStalled)
                {
                    await alerts.RaiseAsync(new RaiseAlert
                    {
                        Level = "warn", Category = "payout", Title = $"{g.FeeType} needs a human",
                        Detail = $"The {g.FeeType} for lottery {g.LotteryId} ({g.Amount / 1e6:0.######} native) failed {MaxAutoFeeRetries} automatic retries and has been parked as STALLED — it will not be retried on a timer and this alert will not come back. Last error: {g.LastError}. Check the lottery wallet's on-chain balance; the admin retry on that lottery revives the claim once the cause is fixed.",
                        Data = new { claim_id = g.Id, lottery_id = g.LotteryId, fee_type = g.FeeType, amount_sun = g.Amount },
                        DedupKey = $"fee_claim_exhausted_{g.Id}", Source = "draw",
                    }, ct);
                    logger.LogWarning("Fee claim {Id} ({Type}) parked as stalled after {N} attempts", g.Id, g.FeeType, MaxAutoFeeRetries);
                }
            }
            foreach (var lid in feeLotteries)
            {
                try { await draws.RetryPendingFeePayoutsAsync(lid.ToString(), ct); }
                catch (Exception e) { logger.LogError("Fee retry for {Id} failed: {Message}", lid, e.Message); }
            }
        }
        catch (Exception e) { logger.LogError("Pending-fee drain failed: {Message}", e.Message); }
    }

    private sealed record Candidate(Guid Id, string Title, string Status, string Type, long TotalCollected, long TargetAmount);
}
