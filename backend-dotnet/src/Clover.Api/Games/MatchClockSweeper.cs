using System.Collections.Concurrent;
using System.Globalization;
using Clover.Api.Services;
using Microsoft.AspNetCore.SignalR;

namespace Clover.Api.Games;

/// <summary>
/// The thing that makes the clock real. Games Phase 3.
///
/// <para>Without it, a clock only ever runs out at the moment the loser next sends a message — so a
/// player who closes the tab never loses, and their opponent waits forever in a game that cannot end.
/// This sweeper is what turns "your time ran out" from a rule into an event.</para>
///
/// <para><b>It keeps deadlines in memory and touches the database only when one passes.</b> The
/// alternative — a query every tick — pays for every second no match is finishing, forever. Here the
/// tick is a dictionary scan; a DB round trip happens exactly when a flag might have fallen. The cost
/// is that memory can be wrong (a restart empties it), so <see cref="ResyncAsync"/> rebuilds it from
/// <c>game_matches</c> at startup and periodically after that, and the flag itself is decided inside
/// the row lock by <see cref="GameMatchService.FlagTimeoutAsync"/>, never from the cached value. The
/// cache decides WHEN TO LOOK; Postgres decides what happened.</para>
///
/// <para><c>clover-api</c> runs as a single PM2 <c>fork</c>, so one sweeper sees every match. If that
/// ever becomes several instances, two sweepers would race to flag the same match — and lose harmlessly,
/// because the row lock plus <c>UNIQUE (match_id, ply)</c> means the second one's write is refused
/// rather than duplicated. Re-check <c>pm2 list</c> before relying on either sentence.</para>
/// </summary>
public sealed class MatchClockSweeper(
    IServiceScopeFactory scopes,
    IHubContext<GameHub> hub,
    ILogger<MatchClockSweeper> log) : BackgroundService
{
    /// <summary>
    /// Half a second. The clock is displayed to a tenth, so a whole second of slop would be visible as
    /// "0:00 and still my turn"; polling faster buys nothing a human can see and costs a wake-up.
    /// </summary>
    private static readonly TimeSpan Tick = TimeSpan.FromMilliseconds(500);

    /// <summary>How often the in-memory view is rebuilt from the database — the restart/drift backstop.</summary>
    private static readonly TimeSpan ResyncEvery = TimeSpan.FromMinutes(1);

    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _deadlines = new();

    /// <summary>
    /// Learn from a snapshot the hub just sent. A running match is watched until its deadline; anything
    /// else is dropped. Called on every broadcast, so the watch list follows the game for free instead of
    /// needing its own bookkeeping.
    /// </summary>
    public void Observe(MatchSnapshot snapshot)
    {
        if (!Guid.TryParse(snapshot.MatchId, out var id)) return;

        if (snapshot.Status != "in_progress" || snapshot.Clock is null || snapshot.Turn is null)
        {
            _deadlines.TryRemove(id, out _);
            return;
        }
        _deadlines[id] = DeadlineOf(snapshot);
    }

    /// <summary>
    /// When the side ON THE CLOCK flags, computed from the SERVER's own numbers in the snapshot: the
    /// per-move time still unspent plus that side's remaining reserve, measured from the server's clock
    /// reading.
    ///
    /// <para>🩸 <b>Not <c>snapshot.Turn</c>: with a double on the table the ANSWERER is the one
    /// thinking</b>, and it is their reserve that decides when the flag falls — the same question
    /// <c>GameMatchService.OnClock</c> answers for every other clock path, asked here of the snapshot
    /// because that is all this class sees. Match play Phase 8 routed the server's paths through
    /// <c>OnClock</c> and missed this one, because it reads a projection rather than the state.</para>
    ///
    /// <para>Getting it wrong is not cosmetic in either direction. Reading the doubler's reserve when
    /// theirs is the SMALLER of the two wakes this loop early, <see cref="GameMatchService.FlagTimeoutAsync"/>
    /// correctly refuses to flag, <see cref="Observe"/> re-registers the same past deadline, and the
    /// pair repeat every tick until the double is answered. When theirs is the LARGER, the answerer is
    /// not flagged on their own clock at all — they get their opponent's reserve as extra thinking time,
    /// and <see cref="ResyncAsync"/> cannot correct it because it only fills gaps.</para>
    ///
    /// <para>Public because it is a pure function of a snapshot and it is worth a test — the failure
    /// modes above are both invisible from the outside of this class.</para>
    /// </summary>
    public static DateTimeOffset DeadlineOf(MatchSnapshot snapshot)
    {
        var clock = snapshot.Clock!;
        var onClock = snapshot.Cube?.Answerer ?? snapshot.Turn;
        var reserve = onClock == "a" ? clock.ReserveMsA : clock.ReserveMsB;
        var serverNow = DateTimeOffset.Parse(clock.ServerNow, CultureInfo.InvariantCulture,
            DateTimeStyles.RoundtripKind | DateTimeStyles.AdjustToUniversal);
        return serverNow.AddMilliseconds(clock.PerMoveRemainingMs + reserve);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await ResyncAsync(stoppingToken);
        var nextResync = DateTimeOffset.UtcNow + ResyncEvery;

        using var timer = new PeriodicTimer(Tick);
        while (await SafeWaitAsync(timer, stoppingToken))
        {
            var now = DateTimeOffset.UtcNow;

            foreach (var (matchId, deadline) in _deadlines)
            {
                if (now <= deadline) continue;
                // Drop it before acting: whatever the DB decides, this cached deadline is spent. If the
                // match is still running (a move landed first), the broadcast below re-registers the new
                // one — so the entry is never left behind to fire again in a tight loop.
                _deadlines.TryRemove(matchId, out _);
                await FlagAsync(matchId, stoppingToken);
            }

            if (now >= nextResync)
            {
                await ResyncAsync(stoppingToken);
                nextResync = now + ResyncEvery;
            }
        }
    }

    private async Task FlagAsync(Guid matchId, CancellationToken ct)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var matches = scope.ServiceProvider.GetRequiredService<GameMatchService>();

            // Returns null when the flag did NOT fall — a move landed inside the lock, or the match had
            // already ended. That is the ordinary case for a close finish, not an error.
            var snapshot = await matches.FlagTimeoutAsync(matchId, ct);
            if (snapshot is null)
            {
                var current = await matches.GetForBroadcastAsync(matchId, ct);
                if (current is not null) Observe(current);
                return;
            }

            log.LogInformation("Games: match {Match} ended on time", matchId);
            await hub.Clients.Group($"match:{matchId}").SendAsync("matchState", snapshot, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Shutting down.
        }
        catch (Exception e)
        {
            // A sweeper that dies takes every live match's clock with it. Log and keep ticking.
            log.LogError(e, "Games: clock sweep failed for match {Match}", matchId);
        }
    }

    /// <summary>Rebuild the watch list from the database — the answer to "the process restarted mid-game".</summary>
    private async Task ResyncAsync(CancellationToken ct)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var matches = scope.ServiceProvider.GetRequiredService<GameMatchService>();
            var running = await matches.ListRunningDeadlinesAsync(ct);

            foreach (var (matchId, deadline) in running) _deadlines.TryAdd(matchId, deadline);

            // Forget anything the database no longer calls in progress, so a finished match cannot leave
            // an entry behind that wakes this loop for the lifetime of the process.
            var live = running.Select(r => r.MatchId).ToHashSet();
            foreach (var id in _deadlines.Keys.Where(k => !live.Contains(k))) _deadlines.TryRemove(id, out _);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
        }
        catch (Exception e)
        {
            log.LogError(e, "Games: clock resync failed");
        }
    }

    /// <summary>Await the next tick, treating shutdown as "stop" rather than as an exception.</summary>
    private static async Task<bool> SafeWaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }
}
