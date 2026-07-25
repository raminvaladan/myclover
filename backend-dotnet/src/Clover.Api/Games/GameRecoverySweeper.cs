using Clover.Api.Services;
using Microsoft.AspNetCore.SignalR;

namespace Clover.Api.Games;

/// <summary>
/// The answer to "the server restarted mid-match" and "nobody ever came back". Games Phase 6.
///
/// <para><b>The rule it enforces: nothing with money on it may sit still forever.</b> Phase 5 made a
/// match able to hold a stake, and a hold that nothing releases is indistinguishable from taking the
/// money. Every non-terminal state therefore needs something that moves it forward — the clock sweeper
/// covers matches that are running, and this covers the ones that are not.</para>
///
/// <para>Three jobs, in ascending order of how much they cost to get wrong:</para>
/// <list type="number">
/// <item><b>Expire the stale.</b> Challenges nobody took, and matches claimed but never opened. Neither
/// ever locked a stake — the escrow is taken in the transaction that deals the board — so cancelling
/// them is free, and the database function refuses to touch one that somehow did hold something.</item>
/// <item><b>Rebuild the unreadable.</b> A match whose stored position will not parse cannot be clocked,
/// so it would hang with both stakes held. It is replayed from its own append-only transcript and
/// repaired if the replay reproduces the recorded position.</item>
/// <item><b>Void what cannot be rebuilt.</b> Only then, and loudly: both stakes back, an alert raised.
/// This is the one branch that decides a game nobody finished, so it is deliberately the last resort
/// rather than the first — a staked match must not be refunded because a JSON field moved in a deploy.</item>
/// </list>
///
/// <para><b>It runs at startup before anything else, and that is the point.</b> "The process restarted
/// mid-match" is precisely the scenario a delayed first pass would miss — the matches are already
/// broken by the time this class is constructed.</para>
/// </summary>
public sealed class GameRecoverySweeper(
    IServiceScopeFactory scopes,
    IHubContext<GameHub> hub,
    ILogger<GameRecoverySweeper> log) : BackgroundService
{
    /// <summary>
    /// A minute. Everything here is about matches that are already stuck, so nothing is urgent — and
    /// the two queries it runs are both partial-index lookups over a set that is normally empty.
    /// </summary>
    private static readonly TimeSpan Tick = TimeSpan.FromMinutes(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Startup pass first, then settle into the interval.
        await SweepAsync(stoppingToken);

        using var timer = new PeriodicTimer(Tick);
        while (await SafeWaitAsync(timer, stoppingToken))
            await SweepAsync(stoppingToken);
    }

    private async Task SweepAsync(CancellationToken ct)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var matches = scope.ServiceProvider.GetRequiredService<GameMatchService>();
            var escrow = scope.ServiceProvider.GetRequiredService<GameEscrowService>();
            var alerts = scope.ServiceProvider.GetRequiredService<AlertsService>();

            var (openSeconds, matchedSeconds) = await escrow.ReadStaleKnobsAsync(ct);
            await escrow.ExpireStaleAsync(openSeconds, matchedSeconds, ct);

            foreach (var matchId in await matches.ListUnreadableAsync(ct))
            {
                // One broken match must never stop the others — each is somebody else's money.
                try { await RecoverOneAsync(matchId, matches, escrow, alerts, ct); }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
                catch (Exception e) { log.LogError(e, "Games: recovery failed for match {Match}", matchId); }
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Shutting down.
        }
        catch (Exception e)
        {
            // A sweeper that dies stops unsticking matches, silently. Log and keep ticking.
            log.LogError(e, "Games: recovery sweep failed");
        }
    }

    private async Task RecoverOneAsync(
        Guid matchId, GameMatchService matches, GameEscrowService escrow, AlertsService alerts, CancellationToken ct)
    {
        var outcome = await matches.RecoverAsync(matchId, ct);

        if (outcome == "rebuilt")
        {
            // Tell both seats: the position they are looking at may be the stale one their client kept
            // through the outage, and the clock has just been restarted from now.
            var snapshot = await matches.GetForBroadcastAsync(matchId, ct);
            if (snapshot is not null)
                await hub.Clients.Group($"match:{matchId}").SendAsync("matchState", snapshot, ct);
            return;
        }
        if (!outcome.StartsWith("unrebuildable", StringComparison.Ordinal)) return;

        // The last resort. Nobody won, so nobody is paid and both stakes go back — which on this
        // platform costs no on-chain transfer at all, because a staked match holds coin where it sits
        // rather than moving it. See GameEscrowService.
        var refunded = await escrow.RefundAsync(matchId, "The match could not be recovered after a fault.", ct);
        var why = outcome["unrebuildable:".Length..];

        var snapshotAfter = await matches.GetForBroadcastAsync(matchId, ct);
        if (snapshotAfter is not null)
            await hub.Clients.Group($"match:{matchId}").SendAsync("matchState", snapshotAfter, ct);

        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "health", Title = "Backgammon match voided — could not be recovered",
            Detail = $"Match {matchId} had an unreadable position and its transcript could not be replayed back to the recorded state ({why}). It has been voided and both stakes returned ({refunded}); no coin ever moved, so nothing is lost — but the transcript is worth looking at, because this is the one path on which a game ends with no winner.",
            Data = new { match_id = matchId, outcome, refund = refunded },
            DedupKey = $"game_unrecoverable_{matchId}", Source = "games",
        }, ct);
    }

    private static async Task<bool> SafeWaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }
}
