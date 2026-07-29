using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace Clover.Api.Games;

/// <summary>
/// The realtime surface of a match. Games Phase 3.
///
/// <para><b>A transport, not a game.</b> Every method here does three things: work out who is calling,
/// hand the request to <see cref="GameMatchService"/>, and push what came back to both seats. It holds
/// no position, no clock and no turn — which is precisely why a dropped connection costs nothing to
/// recover from, and why a second server instance would need no coordination beyond a backplane.</para>
///
/// <para><b>Mounted under <c>/api/v1/</c> on purpose.</b> The box routes that prefix to this process and
/// everything else to Next.js, so a hub at <c>/hubs/game</c> would be answered by the web tier and
/// 404. See <c>docs/games-backgammon-plan.md</c> — Phase 3.</para>
///
/// <para><b>Authorization is the service's, not a separate copy.</b> Nothing here checks whether the
/// caller is a player in the match: <see cref="GameMatchService"/> already answers "not found" to
/// anyone who is not, on every single call, and it is the thing holding the row. A second check in the
/// hub would be a second thing to keep in step, and the one that drifts is always the copy.</para>
/// </summary>
[Authorize]
public sealed class GameHub(
    GameMatchService matches,
    MatchPresence presence,
    MatchClockSweeper sweeper,
    ILogger<GameHub> log) : Hub
{
    /// <summary>The client method every snapshot arrives on, for both the caller and their opponent.</summary>
    private const string StateEvent = "matchState";

    private static string GroupOf(Guid matchId) => $"match:{matchId}";

    /* ═══════════════════════════ joining ═══════════════════════════ */

    /// <summary>
    /// Take a seat and get the full picture. Called on first load AND on every reconnect — they are the
    /// same operation, because the snapshot is complete: position, dice, clock, whose turn, what is
    /// legal. There is no delta stream to have missed.
    /// </summary>
    public async Task<MatchSnapshot> JoinMatch(string matchId)
    {
        var (id, uid) = Identify(matchId);

        // Membership check first — this throws "not found" for anyone who is not a player, so a stranger
        // never gets added to the group and never learns the id was real.
        var snapshot = await Guarded(() => matches.GetAsync(id, uid.ToString(), Context.ConnectionAborted));

        var superseded = presence.Join(id, uid, Context.ConnectionId);
        await Groups.AddToGroupAsync(Context.ConnectionId, GroupOf(id), Context.ConnectionAborted);

        if (superseded is not null)
        {
            // A second tab took the seat. Tell the old one why it is going, then close it — leaving both
            // open means the same player can send the same move twice.
            await Clients.Client(superseded).SendAsync("superseded", Context.ConnectionAborted);
            log.LogInformation("Games: match {Match} seat {User} superseded an earlier connection", id, uid);
        }

        // Deal and start the clock only once BOTH seats have a live socket — a fairness rule, not an
        // optimisation: a player who has not loaded the board yet is not thinking, they are
        // downloading, and starting the clock any earlier lets a fast connection take time off a slow
        // one before either has seen a checker. The service cannot make this call — presence is a fact
        // about THIS process's connections and lives here. Idempotent, so whoever joins second triggers
        // it and the other's join is a no-op.
        if (BothPresent(id, snapshot))
        {
            var started = await Guarded(() => matches.StartIfReadyAsync(id, Context.ConnectionAborted));
            if (started is not null) snapshot = started;
        }

        await BroadcastAsync(id, snapshot);
        return Decorate(id, snapshot);
    }

    /// <summary>Leave the table without resigning — the clock keeps running, which is the whole policy.</summary>
    public async Task LeaveMatch(string matchId)
    {
        var (id, uid) = Identify(matchId);
        presence.Leave(id, uid, Context.ConnectionId);
        await Groups.RemoveFromGroupAsync(Context.ConnectionId, GroupOf(id), Context.ConnectionAborted);
        await BroadcastPresenceAsync(id);
    }

    /* ═══════════════════════════ playing ═══════════════════════════ */

    public Task<MatchSnapshot> Roll(string matchId)
        => ActAsync(matchId, (id, uid) => matches.RollAsync(id, uid, Context.ConnectionAborted));

    /// <summary>
    /// Play one checker. <paramref name="from"/>/<paramref name="to"/> are in the MOVER's own numbering
    /// (25 = the bar, 0 = borne off) — the same coordinates the engine, the transcript and the verifier
    /// use, so no frame conversion happens on the wire where it could be got wrong in one direction only.
    /// </summary>
    public Task<MatchSnapshot> Move(string matchId, int from, int to, int die)
        => ActAsync(matchId, (id, uid) => matches.MoveAsync(id, uid, from, to, die, Context.ConnectionAborted));

    public Task<MatchSnapshot> Undo(string matchId)
        => ActAsync(matchId, (id, uid) => matches.UndoAsync(id, uid, Context.ConnectionAborted));

    /// <summary>Concede the whole match. Unchanged meaning — "I give up" has always ended everything.</summary>
    public Task<MatchSnapshot> Resign(string matchId)
        => ActAsync(matchId, (id, uid) => matches.ResignAsync(id, uid, Context.ConnectionAborted));

    /// <summary>
    /// Concede this game only; the match plays on. A SECOND method rather than an optional argument on
    /// <see cref="Resign"/>: SignalR binds hub arguments positionally, so adding a parameter to a method
    /// clients already call is a compatibility question nobody needs to have.
    /// </summary>
    public Task<MatchSnapshot> ResignGame(string matchId)
        => ActAsync(matchId, (id, uid) => matches.ResignGameAsync(id, uid, Context.ConnectionAborted));

    /* ═══════════════════════════ the doubling cube (match play, Phase 8) ═══════════════════════ */
    //
    // Three methods rather than one `Cube(action)`, for the reason ResignGame is its own method:
    // SignalR binds arguments positionally, and a single entry point taking a string would put the
    // difference between "I accept four points" and "I decline" inside a value the client types.
    //
    // No parameters beyond the match id — the server knows whose cube it is, whose turn it is and what
    // the cube is worth. A client that could name the value could name the wrong one.

    /// <summary>Offer a double. The value doubles only if it is TAKEN; the clock passes to the answerer.</summary>
    public Task<MatchSnapshot> Double(string matchId)
        => ActAsync(matchId, (id, uid) => matches.DoubleAsync(id, uid, Context.ConnectionAborted));

    /// <summary>Accept: the value doubles and the cube becomes yours alone to turn next.</summary>
    public Task<MatchSnapshot> Take(string matchId)
        => ActAsync(matchId, (id, uid) => matches.TakeAsync(id, uid, Context.ConnectionAborted));

    /// <summary>Decline: the game ends and the doubler takes it at the value BEFORE the double.</summary>
    public Task<MatchSnapshot> Drop(string matchId)
        => ActAsync(matchId, (id, uid) => matches.DropAsync(id, uid, Context.ConnectionAborted));

    /* ═══════════════════════════ lifecycle ═══════════════════════════ */

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        foreach (var (matchId, userId) in presence.SeatsOf(Context.ConnectionId))
        {
            presence.Leave(matchId, userId, Context.ConnectionId);

            // Best-effort throughout: the socket is already gone, and nothing in a teardown path may
            // turn into an unobserved exception. Losing a grace floor to a transient DB error costs a
            // player 30 seconds; throwing here would break the whole disconnect handler.
            try
            {
                // Games Phase 6 — spend the match's one reconnection floor, if this drop is the kind
                // that warrants it. The service decides (on roll? reserve nearly gone? grace unused?);
                // the hub only knows the socket went away, which is the fact it owns.
                //
                // CancellationToken.None on purpose: Context.ConnectionAborted is already cancelled by
                // the time this runs, so passing it would abort the very write that protects the player.
                var armed = await matches.ArmGraceAsync(matchId, userId, CancellationToken.None);
                if (armed is not null)
                {
                    sweeper.Observe(armed);
                    await Clients.Group(GroupOf(matchId)).SendAsync(StateEvent, Decorate(matchId, armed), CancellationToken.None);
                    continue;   // that broadcast already carried the new presence
                }
            }
            catch (Exception e) { log.LogWarning(e, "Games: could not arm the grace floor for match {Match}", matchId); }

            try { await BroadcastPresenceAsync(matchId); }
            catch (Exception e) { log.LogWarning(e, "Games: presence broadcast failed for match {Match}", matchId); }
        }
        await base.OnDisconnectedAsync(exception);
    }

    /* ═══════════════════════════ plumbing ═══════════════════════════ */

    /// <summary>Run an action, push the result to both seats, and hand it back to the caller.</summary>
    private async Task<MatchSnapshot> ActAsync(string matchId, Func<Guid, string, Task<MatchSnapshot>> action)
    {
        var (id, uid) = Identify(matchId);
        var snapshot = await Guarded(() => action(id, uid.ToString()));
        await BroadcastAsync(id, snapshot);
        return Decorate(id, snapshot);
    }

    /// <summary>
    /// Push a snapshot to everyone at the table and keep the clock sweeper's view of it current.
    ///
    /// <para>The opponent is told by the same message the actor gets back, rather than by a second
    /// "opponent moved" event. One event means the two clients cannot end up believing different
    /// things — there is no second code path to fall out of step.</para>
    /// </summary>
    private async Task BroadcastAsync(Guid matchId, MatchSnapshot snapshot)
    {
        sweeper.Observe(snapshot);
        await Clients.Group(GroupOf(matchId)).SendAsync(StateEvent, Decorate(matchId, snapshot), Context.ConnectionAborted);
    }

    /// <summary>Re-send the current state purely so the seats' presence flags update.</summary>
    private async Task BroadcastPresenceAsync(Guid matchId)
    {
        var snapshot = await matches.GetForBroadcastAsync(matchId, CancellationToken.None);
        if (snapshot is null) return;
        await Clients.Group(GroupOf(matchId)).SendAsync(StateEvent, Decorate(matchId, snapshot), CancellationToken.None);
    }

    private bool BothPresent(Guid matchId, MatchSnapshot snapshot)
        => presence.IsPresent(matchId, TryGuid(snapshot.PlayerA?.Id))
        && presence.IsPresent(matchId, TryGuid(snapshot.PlayerB?.Id));

    /// <summary>Presence is the hub's fact, so it is stamped on here rather than inside the service.</summary>
    private MatchSnapshot Decorate(Guid matchId, MatchSnapshot snapshot) => snapshot with
    {
        Presence = new PresenceView(
            presence.IsPresent(matchId, TryGuid(snapshot.PlayerA?.Id)),
            presence.IsPresent(matchId, TryGuid(snapshot.PlayerB?.Id))),
    };

    private (Guid MatchId, Guid UserId) Identify(string matchId)
    {
        if (!Guid.TryParse(matchId, out var id)) throw new HubException("Unknown match.");
        var uid = TryGuid(Context.User?.UserId()) ?? throw new HubException("Not signed in.");
        return (id, uid);
    }

    private static Guid? TryGuid(string? value) => Guid.TryParse(value, out var g) ? g : null;

    /// <summary>
    /// Turn the service's typed HTTP exceptions into <see cref="HubException"/>, which is the only
    /// exception type SignalR sends to a client with its message intact. Without this, "it is not your
    /// turn" reaches the browser as "An unexpected error occurred" — and the alternative fix,
    /// <c>EnableDetailedErrors</c>, would ship stack traces to everyone to achieve it.
    /// </summary>
    private static async Task<T> Guarded<T>(Func<Task<T>> action)
    {
        try { return await action(); }
        catch (AppException e) { throw new HubException(e.Message); }
    }
}
