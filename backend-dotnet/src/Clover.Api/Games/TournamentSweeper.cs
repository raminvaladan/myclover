using Clover.Api.Infrastructure;
using Clover.Api.Services;

namespace Clover.Api.Games;

/// <summary>
/// The clock a tournament runs on. Tournaments Phase 3.
///
/// <para>Everything a tournament has to do after registration opens happens because time passed, not
/// because somebody pressed something: the deadline arrives, the beacon block becomes final, a
/// presence window closes, a round completes. Phases 1 and 2 gave the creator buttons for the first
/// two so the feature could be operated before this existed; <b>a field of sixty-four people cannot
/// depend on the host being awake</b>, and this is what makes that true.</para>
///
/// <para>Three jobs, and the first two are calls that already existed:</para>
/// <list type="number">
/// <item><b>Seal</b> at the registration deadline — or cancel and release the field if it is under
///   <c>min_players</c>. <see cref="TournamentDrawService.SealAsync"/>, idempotent by status.</item>
/// <item><b>Draw</b> once the committed block is final. It refuses politely while the chain has not
///   got there yet, which is the guarantee working, not a failure — so a refusal is logged at debug
///   and retried, never escalated.</item>
/// <item><b>Advance</b> a running tournament: reconcile the boards, carry winners forward, open the
///   next round, seat what can be seated, and decide what could not. All of that is
///   <see cref="TournamentEngineService.AdvanceAsync"/>.</item>
/// </list>
///
/// <para>It runs in the API process alongside the match sweepers because <c>clover-api</c> is a single
/// PM2 <c>fork</c>. If that ever becomes several instances, two sweepers would race — and lose
/// harmlessly: seal and draw are idempotent by status under a row lock, every node transition is a
/// conditional write that asserts it wrote, and a board created for a node that has already been
/// seated is released rather than left holding two players' seats.</para>
///
/// <para><b>It keeps nothing in memory.</b> Unlike <see cref="MatchClockSweeper"/>, which caches
/// deadlines because it ticks twice a second, this asks the database every time. There are a handful
/// of tournaments in flight at once and each tick is two partial-index reads; caching would buy
/// nothing and would introduce the one failure mode this must not have — a restart that silently
/// stops advancing a bracket somebody is standing in.</para>
/// </summary>
public sealed class TournamentSweeper(
    IServiceScopeFactory scopes,
    ILogger<TournamentSweeper> log) : BackgroundService
{
    /// <summary>
    /// Ten seconds. The finest thing it measures is a presence window of minutes, so a slower tick
    /// would be indistinguishable to a player — but a round that completes should open the next one
    /// while the winners are still looking at the screen, and ten seconds is the point where "the
    /// bracket moved on" reads as immediate rather than as a page that needs refreshing.
    /// </summary>
    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(10);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // The startup pass is not an optimisation: "the process restarted mid-tournament" is exactly
        // the scenario a delayed first tick would leave standing, and there may be a field waiting on a
        // round that completed while nothing was running.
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
            var engine = scope.ServiceProvider.GetRequiredService<TournamentEngineService>();
            var draws = scope.ServiceProvider.GetRequiredService<TournamentDrawService>();

            foreach (var t in await engine.ListInFlightAsync(ct))
            {
                if (ct.IsCancellationRequested) return;

                // One tournament's failure must never stop the others — they are entirely independent
                // events with entirely independent fields waiting on them.
                try { await StepAsync(t, engine, draws, ct); }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
                catch (ConflictException e)
                {
                    // The ordinary "not yet": the beacon block is not final, the chain is unreachable,
                    // a status moved under us. All are retried on the next tick by design and none of
                    // them is worth an error line every ten seconds.
                    log.LogDebug("Tournament {Id} not ready: {Message}", t.Id, e.Message);
                }
                catch (Exception e)
                {
                    log.LogError(e, "Tournament {Id}: sweep step failed", t.Id);
                }
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Shutting down.
        }
        catch (Exception e)
        {
            // A sweeper that dies stops every bracket on the platform, silently. Log and keep ticking.
            log.LogError(e, "Tournament sweep failed");
        }
    }

    private static Task StepAsync(
        TournamentEngineService.InFlight t, TournamentEngineService engine, TournamentDrawService draws,
        CancellationToken ct)
        => t.Status switch
        {
            // 🚨 A null caller means THIS process, and it is authorized by construction rather than by
            // a service account: the route that also reaches SealAsync requires authentication, so null
            // cannot arrive from outside. Sealing may cancel the tournament instead, when the field came
            // in under min_players — that is the same branch the creator's button takes.
            "registration" => draws.SealAsync(null, t.Id, ct),
            "drawing" => draws.DrawAsync(t.Id, ct),
            "running" => engine.AdvanceAsync(t.Id, ct),
            _ => Task.CompletedTask,
        };

    private static async Task<bool> SafeWaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }
}
