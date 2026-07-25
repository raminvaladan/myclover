using Clover.Api.Services;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Games;

/// <summary>
/// The thing that turns a settled match into money in a wallet. Games Phase 5.
///
/// <para><b>A sweeper, not a queue job, and that is the same argument as the clock's.</b> Settlement is
/// a fact about rows in the database — "this match is settled and its coin has not landed" — so the
/// component that acts on it should read that fact rather than depend on a message having been
/// published at the right moment. A queue entry can be lost by the very crash that makes settlement
/// interesting; a query cannot. It also means the recovery story and the happy path are the same code,
/// which is the only way the recovery story is ever actually tested.</para>
///
/// <para>Three things happen on a tick, in this order, and the order is deliberate:</para>
/// <list type="number">
/// <item><b>Reconcile</b> what is already in flight, so a leg that confirmed a moment ago unlocks the
/// next one on THIS tick rather than the next.</item>
/// <item><b>Disburse</b> — advance each settled match by at most one transfer.</item>
/// <item><b>Audit</b> — periodically ask the database whether any staked match's money fails to add up,
/// including matches that ended without ever being settled. The invariant is asserted at write time, so
/// this can only find what did NOT go through the settlement functions — which is exactly the class of
/// problem nothing else would notice.</item>
/// </list>
///
/// <para>It runs in the API process alongside <see cref="MatchClockSweeper"/> because
/// <c>clover-api</c> is a single PM2 <c>fork</c>. If that ever becomes several instances, two sweepers
/// would race — and lose harmlessly: every leg is claimed by a conditional write under the match's row
/// lock, so the second one finds the leg taken and sends nothing.</para>
/// </summary>
public sealed class GameSettlementSweeper(
    IServiceScopeFactory scopes,
    ILogger<GameSettlementSweeper> log) : BackgroundService
{
    /// <summary>
    /// Twenty seconds. A settlement is not a race — the first leg has to wait for the chain anyway, and
    /// on TRON that is ~19 blocks. Polling faster would only ask the same question more often.
    /// </summary>
    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(20);

    /// <summary>How often the invariant is re-asked. Cheap, but it is a full scan of staked matches.</summary>
    private static readonly TimeSpan AuditEvery = TimeSpan.FromMinutes(15);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // The first audit runs at startup, not fifteen minutes in: "the process restarted mid-settlement"
        // is precisely the scenario worth checking, and it is the one a delayed first pass would miss.
        var nextAudit = DateTimeOffset.UtcNow;

        using var timer = new PeriodicTimer(Tick);
        while (await SafeWaitAsync(timer, stoppingToken))
        {
            try
            {
                using var scope = scopes.CreateScope();
                var escrow = scope.ServiceProvider.GetRequiredService<GameEscrowService>();

                await escrow.ReconcileAsync(stoppingToken);

                foreach (var match in await escrow.ListDisbursableAsync(stoppingToken))
                {
                    // One match's failure must never stop the others — every one of them is somebody's
                    // money, and they are entirely independent of each other.
                    try { await escrow.DisburseAsync(match, stoppingToken); }
                    catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { throw; }
                    catch (Exception e) { log.LogError(e, "Games: settlement step failed for match {Match}", match.MatchId); }
                }

                if (DateTimeOffset.UtcNow >= nextAudit)
                {
                    await AuditAsync(scope.ServiceProvider, stoppingToken);
                    nextAudit = DateTimeOffset.UtcNow + AuditEvery;
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // Shutting down.
            }
            catch (Exception e)
            {
                // A sweeper that dies stops paying winners, silently. Log and keep ticking.
                log.LogError(e, "Games: settlement sweep failed");
            }
        }
    }

    /// <summary>
    /// Ask Postgres whether any staked match's money fails to add up, and raise a crit alert per match
    /// if so.
    ///
    /// <para>Normally this finds nothing, and that is the point of running it: the invariant is asserted
    /// inside <c>settle_game_match</c> and <c>refund_game_match</c>, so a row that fails here got its
    /// money some other way — a hand-edited ledger, a half-applied migration, or a settlement path added
    /// later that skipped the functions. None of those would announce themselves.</para>
    /// </summary>
    private async Task AuditAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<Db>();
        var alerts = services.GetRequiredService<AlertsService>();

        await using var conn = await db.OpenAsync(ct);
        var problems = (await conn.QueryAsync<AuditRow>(new CommandDefinition("""
            select match_id      as MatchId,
                   status        as Status,
                   stake_sun     as StakeSun,
                   locked_sun    as LockedSun,
                   disbursed_sun as DisbursedSun,
                   problem       as Problem
              from public.game_settlement_audit()
            """, cancellationToken: ct))).ToList();

        if (problems.Count == 0)
        {
            log.LogDebug("Games: settlement audit clean");
            return;
        }

        log.LogError("Games: settlement audit found {Count} match(es) whose money does not add up", problems.Count);
        foreach (var p in problems)
        {
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "payout", Title = "Game ledger out of balance",
                Detail = $"Backgammon match {p.MatchId} ({p.Status}) fails the settlement invariant: {p.Problem}. Stakes locked {p.LockedSun / 1e6:0.######} TRX, disbursed {p.DisbursedSun / 1e6:0.######} TRX. Every settlement path asserts this before committing, so this row did not go through one.",
                Data = new { match_id = p.MatchId, status = p.Status, locked_sun = p.LockedSun, disbursed_sun = p.DisbursedSun, problem = p.Problem },
                DedupKey = $"game_ledger_unbalanced_{p.MatchId}", Source = "games",
            }, ct);
        }
    }

    private static async Task<bool> SafeWaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }

    private sealed class AuditRow
    {
        public Guid MatchId { get; init; }
        public string? Status { get; init; }
        public long StakeSun { get; init; }
        public long LockedSun { get; init; }
        public long DisbursedSun { get; init; }
        public string? Problem { get; init; }
    }
}
