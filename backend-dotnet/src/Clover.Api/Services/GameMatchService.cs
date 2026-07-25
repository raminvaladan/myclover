using System.Globalization;
using System.Security.Cryptography;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Clover.Core.Games;
using Clover.Core.Games.Backgammon;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The match: matchmaking, the turn loop, the clock, and the transcript. Games Phase 3.
///
/// <para><b>The client proposes; this decides.</b> Every mutation re-derives what is legal from
/// <see cref="Clover.Core.Games.Backgammon"/> and the stored position, and writes the result itself.
/// A browser cannot roll, cannot choose which dice it got, cannot make a move the engine did not
/// offer, and cannot stop its own clock. The hub is a transport in front of this class and holds no
/// game state of its own — which is also why a reconnect is free: the truth was never in the socket.</para>
///
/// <para><b>Two independent guards make a double-submit impossible</b>, and they are independent on
/// purpose. Every mutating path opens a transaction and takes <c>SELECT … FOR UPDATE</c> on the match
/// row, so two actions on one match serialize. And the transcript carries
/// <c>UNIQUE (match_id, ply)</c>, so even if the lock were somehow lost, the second writer's INSERT is
/// refused by the database rather than producing a match with two ply 7s. A game that settles money
/// should not depend on a single mechanism being right.</para>
///
/// <para><b>Phase 3 is free play only.</b> A non-zero stake is refused here rather than quietly
/// accepted, because the escrow that would make it safe is Phase 5. The stake path is not "not built
/// yet" in the sense of missing UI — it is deliberately closed at the door.</para>
/// </summary>
public sealed class GameMatchService(Db db, ILogger<GameMatchService> log)
{
    /// <summary>The only game with an engine today. Phase 7's admin panel and chess will generalise this.</summary>
    public const string BackgammonSlug = "backgammon";

    /// <summary>Statuses a player can still be sitting in — one at a time, per game.</summary>
    private const string ActiveStatuses = "'open_challenge','matched','in_progress'";

    /* ═══════════════════════════ matchmaking ═══════════════════════════ */

    /// <summary>
    /// Get this player into a game: resume the one they are already in, else take the oldest open
    /// challenge, else post one and wait.
    ///
    /// <para><b>The whole thing runs under one advisory lock keyed on the game.</b> Without it, two
    /// players pressing "play" in the same instant both look, both find nothing, and both post a
    /// challenge — two people waiting for each other in a lobby that has exactly the opponent each of
    /// them wanted. <c>FOR UPDATE SKIP LOCKED</c> alone does not fix that: it stops two joiners taking
    /// the SAME challenge, not two creators taking none. Matchmaking happens a handful of times a
    /// minute at most, so serializing it costs nothing and removes the case entirely.</para>
    /// </summary>
    public async Task<MatchSnapshot> QuickMatchAsync(string userId, string slug, long stakeSun, CancellationToken ct = default)
    {
        if (stakeSun != 0)
            throw new BadRequestException("Staked matches are not open yet — this game is free play only.");

        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var game = await LoadPlayableGameAsync(conn, tx, uid, slug, ct);

        // Serialize matchmaking for this game. Transaction-scoped, so it is released on commit/rollback
        // whatever happens below — there is no unlock to forget.
        await conn.ExecuteAsync(new CommandDefinition(
            "select pg_advisory_xact_lock(hashtext('clover:matchmaking:' || @gameId::text))",
            new { gameId = game.Id }, tx, cancellationToken: ct));

        // Already in something? Resume it. A player with two live matches has two clocks running and
        // can only answer one of them, so "one at a time" is a fairness rule, not a UI convenience.
        var mine = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition($"""
            select id from public.game_matches
            where game_id = @gameId and status in ({ActiveStatuses}) and (player_a = @uid or player_b = @uid)
            order by created_at desc limit 1
            """, new { gameId = game.Id, uid }, tx, cancellationToken: ct));

        if (mine is { } existing)
        {
            var resumed = await LoadAsync(conn, tx, existing, ct);
            await tx.CommitAsync(ct);
            return await SnapshotAsync(resumed!, ct);
        }

        // Take the oldest waiting challenge from someone else at the same stake.
        var claimed = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition($"""
            update public.game_matches m
               set player_b = @uid, status = 'matched'
             where m.id = (
                     select c.id from public.game_matches c
                      where c.game_id = @gameId
                        and c.status = 'open_challenge'
                        and c.player_b is null
                        and c.player_a <> @uid
                        and c.stake_sun = @stakeSun
                      order by c.created_at
                      limit 1
                      for update skip locked
                   )
            returning m.id
            """, new { gameId = game.Id, uid, stakeSun }, tx, cancellationToken: ct));

        var matchId = claimed ?? await conn.QuerySingleAsync<Guid>(new CommandDefinition("""
            insert into public.game_matches (game_id, player_a, stake_sun, status, settings)
            values (@gameId, @uid, @stakeSun, 'open_challenge', @settings::jsonb)
            returning id
            """, new { gameId = game.Id, uid, stakeSun, settings = game.Settings.ToJson() }, tx, cancellationToken: ct));

        var row = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);

        log.LogInformation("Games: {User} {Action} match {Match} ({Slug})",
            uid, claimed is null ? "opened" : "joined", matchId, slug);

        return await SnapshotAsync(row!, ct);
    }

    /// <summary>Withdraw an open challenge nobody has taken. Anything further along is a game, not an offer.</summary>
    public async Task<MatchSnapshot> CancelAsync(Guid matchId, string userId, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct) ?? throw new NotFoundException("Match not found");
        RequirePlayer(row, uid);
        if (row.Status != "open_challenge")
            throw new ConflictException("This match has already started.");

        await conn.ExecuteAsync(new CommandDefinition(
            "update public.game_matches set status = 'cancelled' where id = @matchId",
            new { matchId }, tx, cancellationToken: ct));

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        return await SnapshotAsync(after!, ct);
    }

    /* ═══════════════════════════ reads ═══════════════════════════ */

    /// <summary>One match, for a player in it. Anyone else is told it does not exist.</summary>
    public async Task<MatchSnapshot> GetAsync(Guid matchId, string userId, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        var row = await LoadAsync(conn, null, matchId, ct) ?? throw new NotFoundException("Match not found");
        // Not ForbiddenException: a match id is a guessable-shaped uuid, and "exists but not yours" is a
        // free confirmation that a given id is real. Same reasoning as the registry's hidden games.
        if (row.PlayerA != uid && row.PlayerB != uid) throw new NotFoundException("Match not found");
        return await SnapshotAsync(row, ct);
    }

    /// <summary>
    /// A snapshot with NO caller check, for pushing to a hub group. Safe because the group is built from
    /// <see cref="GetAsync"/>, which already refused everyone who is not a player — this is the same
    /// audience, re-served. It is deliberately not reachable from a controller.
    /// </summary>
    internal async Task<MatchSnapshot?> GetForBroadcastAsync(Guid matchId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var row = await LoadAsync(conn, null, matchId, ct);
        return row is null ? null : await SnapshotAsync(row, ct);
    }

    /// <summary>The match this player is currently in for a game, or null. Drives "resume" on page load.</summary>
    public async Task<MatchSnapshot?> GetActiveAsync(string userId, string slug, CancellationToken ct = default)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        var id = await conn.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition($"""
            select m.id from public.game_matches m
              join public.games g on g.id = m.game_id
             where g.slug = @slug and m.status in ({ActiveStatuses}) and (m.player_a = @uid or m.player_b = @uid)
             order by m.created_at desc limit 1
            """, new { slug, uid }, cancellationToken: ct));

        if (id is null) return null;
        var row = await LoadAsync(conn, null, id.Value, ct);
        return row is null ? null : await SnapshotAsync(row, ct);
    }

    /* ═══════════════════════════ the turn loop ═══════════════════════════ */

    /// <summary>
    /// Both seats are connected — deal the position and start the clock. Idempotent: called on every
    /// join, and does nothing once the match is already running.
    ///
    /// <para>The clock starts HERE, not when the challenge was accepted, because a player who has not
    /// loaded the board yet is not thinking — they are downloading. Starting it any earlier would let a
    /// fast connection take time off a slow one before either had seen a checker.</para>
    /// </summary>
    public async Task<MatchSnapshot?> StartIfReadyAsync(Guid matchId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.Status != "matched" || row.PlayerB is null)
        {
            await tx.RollbackAsync(ct);
            return null;
        }

        var now = DateTimeOffset.UtcNow;
        var settings = MatchSettings.FromJson(row.Settings);
        // Who opens. Real backgammon opens with a single die each and the higher plays that roll; v1
        // draws for it instead and records the draw as ply 0, so the transcript still answers "why did
        // A start?" without a rule the UI has no way to show yet.
        var first = RandomNumberGenerator.GetInt32(0, 2) == 0 ? Side.A : Side.B;
        var state = BackgammonMatchState.New(first);
        var clock = MatchClock.Start(settings.PerMoveMs, settings.ReserveMs, now);

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches
               set status = 'in_progress', started_at = @now, state = @state::jsonb, clock = @clock::jsonb, ply_count = 1
             where id = @matchId
            """, new { matchId, now = now.UtcDateTime, state = state.ToJson(), clock = clock.ToJson() },
            tx, cancellationToken: ct));

        await WritePlyAsync(conn, tx, matchId, 0, "system", null, "system", null,
            new { @event = "start", first = first.Token() }, state.Game.StateHash(), ct);

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        log.LogInformation("Games: match {Match} started, {First} opens", matchId, first.Token());
        return await SnapshotAsync(after!, ct);
    }

    /// <summary>
    /// Roll the dice for the side on roll.
    ///
    /// <para>Phase 4 replaces the SOURCE of these two numbers with the commit-reveal derivation, not the
    /// shape of this method: the roll is written to the transcript as its own ply, before the player has
    /// chosen anything, which is what makes "the server did not re-roll until it liked the result"
    /// checkable rather than promised.</para>
    /// </summary>
    public Task<MatchSnapshot> RollAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            if (!ctx.State.CanRoll) throw new ConflictException("The dice are already rolled.");

            var dice = new DiceRoll(RandomNumberGenerator.GetInt32(1, 7), RandomNumberGenerator.GetInt32(1, 7));
            ctx.State = ctx.State.WithRoll(dice);
            ctx.Plies.Add(new PendingPly("roll", dice, null, ctx.State.Game.StateHash()));

            // A roll with nothing playable is a real, ordinary outcome — the turn passes. Committing it
            // here rather than making the player press something means they are never asked to
            // acknowledge a move they cannot make while their own clock runs.
            if (ctx.State.TurnComplete) ctx.CommitTurn();
        }, ct);

    /// <summary>
    /// Play one checker. The turn commits itself the moment the engine has nothing left to offer.
    ///
    /// <para><b>The client names a square, not a move.</b> It sends from/to/die and the server picks the
    /// matching move out of what the engine just offered — so the <c>hit</c> flag, which decides whether
    /// a checker goes to the bar, is derived from the real position rather than accepted from the
    /// browser. A client that could assert "this was not a hit" could quietly un-hit its opponent.</para>
    ///
    /// <para><paramref name="die"/> may be 0 for "whichever works". Only bear-offs are ever ambiguous
    /// (a 6 and a 5 can both take a checker off the 4-point), and there the lower die is chosen, which is
    /// the courteous default — every option here is already on a maximal path, so none of them is a
    /// rules violation.</para>
    /// </summary>
    public Task<MatchSnapshot> MoveAsync(
        Guid matchId, string userId, int from, int to, int die, CancellationToken ct = default)
        => MutateAsync(matchId, userId, ctx =>
        {
            if (ctx.State.Dice is null) throw new ConflictException("Roll before moving.");

            var chosen = ctx.State.LegalNextMoves()
                .Where(m => m.From == from && m.To == to && (die == 0 || m.Die == die))
                .OrderBy(m => m.Die)
                .Cast<CheckerMove?>()
                .FirstOrDefault()
                ?? throw new BadRequestException($"Illegal move {from}/{to}.");

            ctx.State = ctx.State.WithMove(chosen);
            if (ctx.State.TurnComplete) ctx.CommitTurn();
        }, ct);

    /// <summary>
    /// Take back the last checker of an unfinished turn. Safe by construction: nothing about a turn
    /// reaches the transcript until it is complete, so there is nothing to un-write. Once the last die
    /// is spent the turn commits and this stops being possible — which is the same moment a player
    /// picks up the dice on a real board.
    /// </summary>
    public Task<MatchSnapshot> UndoAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            if (ctx.State.Played.Count == 0) throw new ConflictException("Nothing to take back.");
            ctx.State = ctx.State.Undo();
        }, ct);

    /// <summary>Concede. Recorded as a ply so the transcript explains the result without a footnote.</summary>
    public Task<MatchSnapshot> ResignAsync(Guid matchId, string userId, CancellationToken ct = default)
        => MutateAsync(matchId, userId, static (ctx) =>
        {
            ctx.Plies.Add(new PendingPly("resign", null, null, ctx.State.Game.StateHash()));
            ctx.Finish(ctx.Mover.Opponent(), "resign");
        }, ct, requireTurn: false);

    /// <summary>
    /// The clock ran out. Called by <see cref="MatchClockSweeper"/>, never by a player — so it takes the
    /// row lock and re-checks the deadline itself rather than trusting the caller's reading of it. If a
    /// move landed in the meantime, the flag simply does not fall and this returns null.
    /// </summary>
    public async Task<MatchSnapshot?> FlagTimeoutAsync(Guid matchId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct);
        if (row is null || row.Status != "in_progress") { await tx.RollbackAsync(ct); return null; }

        var state = ReadState(row);
        var clock = MatchClock.FromJson(row.Clock);
        var now = DateTimeOffset.UtcNow;
        if (clock is null || !clock.HasFlagged(state.Turn, now)) { await tx.RollbackAsync(ct); return null; }

        var loser = state.Turn;
        var winnerId = loser == Side.A ? row.PlayerB!.Value : row.PlayerA;
        await WritePlyAsync(conn, tx, matchId, row.PlyCount, loser.Token(), PlayerIdOf(row, loser),
            "timeout", null, new { @event = "timeout" }, state.Game.StateHash(), ct);
        await FinishAsync(conn, tx, matchId, row.PlyCount + 1, state, clock.EndTurn(loser, now), winnerId, "timeout", now, ct);

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        log.LogInformation("Games: match {Match} — {Loser} flagged", matchId, loser.Token());
        return await SnapshotAsync(after!, ct);
    }

    /// <summary>Matches whose clock the sweeper must watch. Read once at startup and after every restart.</summary>
    public async Task<IReadOnlyList<(Guid MatchId, DateTimeOffset Deadline)>> ListRunningDeadlinesAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var rows = await conn.QueryAsync<(Guid Id, string State, string Clock)>(new CommandDefinition("""
            select id as Id, state::text as State, clock::text as Clock
              from public.game_matches where status = 'in_progress'
            """, cancellationToken: ct));

        var live = new List<(Guid, DateTimeOffset)>();
        foreach (var r in rows)
        {
            try
            {
                var clock = MatchClock.FromJson(r.Clock);
                if (clock is null) continue;
                live.Add((r.Id, clock.DeadlineFor(BackgammonMatchState.FromJson(r.State).Turn)));
            }
            catch (FormatException e)
            {
                // A match whose state will not parse cannot be clocked. Phase 6 owns voiding these; the
                // sweeper's job is to not pretend it is watching something it cannot read.
                log.LogError(e, "Games: match {Match} has unreadable state — not being clocked", r.Id);
            }
        }
        return live;
    }

    /* ═══════════════════════ the shared mutation path ═══════════════════════ */

    /// <summary>
    /// Everything a player does goes through here, so the guards are written once: lock the row, check
    /// the match is running, check it is the caller's turn, and — before anything else — check whether
    /// their clock had already run out.
    ///
    /// <para><b>The clock is checked first and it wins.</b> A move that arrives after the flag has
    /// fallen is not a move, and the difference between "the sweeper got there first" and "the packet
    /// got here first" must not decide a game. Both paths reach the same verdict from the same stored
    /// deadline, so the result does not depend on who looked.</para>
    /// </summary>
    private async Task<MatchSnapshot> MutateAsync(
        Guid matchId, string userId, Action<TurnContext> mutate, CancellationToken ct, bool requireTurn = true)
    {
        var uid = ParseUserId(userId);
        await using var conn = await db.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);

        var row = await LoadAsync(conn, tx, matchId, ct) ?? throw new NotFoundException("Match not found");
        RequirePlayer(row, uid);
        if (row.Status != "in_progress") throw new ConflictException("This match is not in progress.");

        var state = ReadState(row);
        var clock = MatchClock.FromJson(row.Clock) ?? throw new ConflictException("This match has no readable clock.");
        var now = DateTimeOffset.UtcNow;
        var caller = SideOf(row, uid);

        if (clock.HasFlagged(state.Turn, now))
        {
            var loser = state.Turn;
            await WritePlyAsync(conn, tx, matchId, row.PlyCount, loser.Token(), PlayerIdOf(row, loser),
                "timeout", null, new { @event = "timeout" }, state.Game.StateHash(), ct);
            await FinishAsync(conn, tx, matchId, row.PlyCount + 1, state, clock.EndTurn(loser, now),
                loser == Side.A ? row.PlayerB!.Value : row.PlayerA, "timeout", now, ct);
            var flagged = await LoadAsync(conn, tx, matchId, ct);
            await tx.CommitAsync(ct);
            return await SnapshotAsync(flagged!, ct);
        }

        if (requireTurn && caller != state.Turn) throw new ConflictException("It is not your turn.");

        var ctx = new TurnContext(state, clock, caller, now);
        mutate(ctx);

        var ply = row.PlyCount;
        foreach (var pending in ctx.Plies)
        {
            await WritePlyAsync(conn, tx, matchId, ply++, ctx.Mover.Token(), PlayerIdOf(row, ctx.Mover),
                pending.Kind, pending.Dice, pending.Payload ?? new { }, pending.StateHash, ct);
        }

        if (ctx.WinnerSide is { } winnerSide)
        {
            await FinishAsync(conn, tx, matchId, ply, ctx.State, ctx.Clock,
                PlayerIdOf(row, winnerSide)!.Value, ctx.ResultKind!, now, ct);
        }
        else
        {
            await conn.ExecuteAsync(new CommandDefinition("""
                update public.game_matches
                   set state = @state::jsonb, clock = @clock::jsonb, ply_count = @ply
                 where id = @matchId
                """, new { matchId, state = ctx.State.ToJson(), clock = ctx.Clock.ToJson(), ply },
                tx, cancellationToken: ct));
        }

        var after = await LoadAsync(conn, tx, matchId, ct);
        await tx.CommitAsync(ct);
        return await SnapshotAsync(after!, ct);
    }

    /// <summary>
    /// The mutable scratchpad one player action works on. It exists so the individual actions above read
    /// as the rule they implement instead of as five copies of the same load/validate/save.
    /// </summary>
    private sealed class TurnContext(BackgammonMatchState state, MatchClock clock, Side mover, DateTimeOffset now)
    {
        public BackgammonMatchState State { get; set; } = state;
        public MatchClock Clock { get; private set; } = clock;
        public Side Mover { get; } = mover;
        public List<PendingPly> Plies { get; } = [];
        public Side? WinnerSide { get; private set; }
        public string? ResultKind { get; private set; }

        /// <summary>
        /// Close the turn: run the accumulated moves through the engine as one play, record it, charge
        /// the clock and hand over. If the play ended the game the engine says how — normal, gammon or
        /// backgammon — and that is what the match records.
        /// </summary>
        public void CommitTurn()
        {
            var dice = State.Dice!.Value;
            var (next, play) = State.Commit();
            Plies.Add(new PendingPly(
                play.IsPass ? "pass" : "move",
                dice,
                new { play = play.Canonical(), moves = play.Moves.Select(m => new { f = m.From, t = m.To, d = m.Die, h = m.Hit }) },
                next.Game.StateHash()));

            State = next;
            Clock = Clock.EndTurn(Mover, now);
            if (next.Game.IsOver)
                Finish(next.Game.Winner!.Value, BackgammonGame.ResultToken(next.Game.Result!.Value));
        }

        /// <summary>End the match. The clock stops where it is — a finished match's clock is evidence.</summary>
        public void Finish(Side winner, string resultKind)
        {
            WinnerSide = winner;
            ResultKind = resultKind;
        }
    }

    private sealed record PendingPly(string Kind, DiceRoll? Dice, object? Payload, string StateHash);

    /* ═══════════════════════════ persistence helpers ═══════════════════════════ */

    private static async Task WritePlyAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid matchId, int ply, string side, Guid? player,
        string kind, DiceRoll? dice, object move, string? stateHash, CancellationToken ct)
    {
        await conn.ExecuteAsync(new CommandDefinition("""
            insert into public.game_moves (match_id, ply, side, player, kind, dice, move, state_hash_after)
            values (@matchId, @ply, @side, @player, @kind, @dice::jsonb, @move::jsonb, @stateHash)
            """, new
        {
            matchId,
            ply,
            side,
            player,
            kind,
            dice = dice is null ? null : GameJson.Serialize(new[] { dice.Value.D1, dice.Value.D2 }),
            move = GameJson.Serialize(move),
            stateHash,
        }, tx, cancellationToken: ct));
    }

    private static Task FinishAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid matchId, int plyCount,
        BackgammonMatchState state, MatchClock clock, Guid winnerId, string resultKind,
        DateTimeOffset now, CancellationToken ct)
        => conn.ExecuteAsync(new CommandDefinition("""
            update public.game_matches
               set status = 'finished', winner = @winnerId, result_kind = @resultKind,
                   state = @state::jsonb, clock = @clock::jsonb, ply_count = @plyCount, finished_at = @now
             where id = @matchId
            """, new
        {
            matchId,
            winnerId,
            resultKind,
            state = state.ToJson(),
            clock = clock.ToJson(),
            plyCount,
            now = now.UtcDateTime,
        }, tx, cancellationToken: ct));

    private static async Task<MatchRow?> LoadAsync(
        NpgsqlConnection conn, NpgsqlTransaction? tx, Guid matchId, CancellationToken ct)
        // `for update of m` and not a bare `for update`: the join also names public.games, and locking
        // the registry row on every move of every match would make an admin toggling a game's visibility
        // queue behind live play.
        => await conn.QuerySingleOrDefaultAsync<MatchRow>(new CommandDefinition($"""
            select m.id            as Id,
                   m.status        as Status,
                   m.player_a      as PlayerA,
                   m.player_b      as PlayerB,
                   m.stake_sun     as StakeSun,
                   m.state::text   as State,
                   m.clock::text   as Clock,
                   m.settings::text as Settings,
                   m.ply_count     as PlyCount,
                   m.winner        as Winner,
                   m.result_kind   as ResultKind,
                   g.slug          as GameSlug
              from public.game_matches m
              join public.games g on g.id = m.game_id
             where m.id = @matchId
             {(tx is null ? "" : "for update of m")}
            """, new { matchId }, tx, cancellationToken: ct));

    /// <summary>
    /// The registry row, checked for playability by THIS viewer — the same rule
    /// <see cref="GamesService"/> reads with, restated because every tier here connects as
    /// <c>postgres</c> and bypasses RLS. Without it, a dark game would be playable by anyone who
    /// guessed the slug, which is exactly the hole a dark launch is supposed to close.
    /// </summary>
    private static async Task<PlayableGame> LoadPlayableGameAsync(
        NpgsqlConnection conn, NpgsqlTransaction tx, Guid uid, string slug, CancellationToken ct)
    {
        var row = await conn.QuerySingleOrDefaultAsync<GameRow>(new CommandDefinition("""
            select g.id       as Id,
                   g.status   as Status,
                   g.rake_bps as RakeBps,
                   g.hidden_for_groups @> to_jsonb(
                     case when u.role = 'creator' then 'creator' else 'authenticated' end
                   )          as HiddenForMe,
                   coalesce(u.role = 'admin', false) as IsAdmin,
                   coalesce(
                     (select (value ->> 'enabled')::boolean from public.platform_settings where key = 'games_settings'),
                     false
                   )          as SectionEnabled,
                   coalesce(
                     (select value::text from public.platform_settings where key = 'games_settings'),
                     '{}'
                   )          as SettingsJson
              from public.games g
              left join public.users u on u.id = @uid
             where g.slug = @slug
            """, new { slug, uid }, tx, cancellationToken: ct))
            ?? throw new NotFoundException("Game not found");

        // Stated as a RULE, never as a list of "playable" statuses: the moment someone adds a status the
        // list would go stale silently, which is how sealed lotteries once fell off the public grid.
        var playable = row.Status is not ("hidden" or "coming_soon");
        var visible = row.IsAdmin || (row.SectionEnabled && playable && !row.HiddenForMe);
        if (!visible)
            throw new NotFoundException("Game not found");

        return new PlayableGame(row.Id, MatchSettings.FromPlatform(row.SettingsJson, row.RakeBps));
    }

    /* ═══════════════════════════ projection ═══════════════════════════ */

    /// <summary>
    /// What a client is told. Both players get the SAME payload — backgammon is a perfect-information
    /// game, so there is nothing here one seat may see and the other may not, and sending one message
    /// removes a whole class of "the two boards disagree" bug. The board is drawn from each player's own
    /// seat by the client; which seat that is, is the one thing the two differ on and it is a prop.
    /// </summary>
    private async Task<MatchSnapshot> SnapshotAsync(MatchRow row, CancellationToken ct)
    {
        BackgammonMatchState? state = null;
        MatchClock? clock = null;
        string? problem = null;
        try
        {
            if (row.State is not (null or "" or "{}")) state = BackgammonMatchState.FromJson(row.State);
            clock = MatchClock.FromJson(row.Clock);
        }
        catch (FormatException e)
        {
            // Reported, never repaired. A snapshot that quietly showed an opening position for a match
            // 40 plies in would be the worst possible answer here.
            problem = "This match's state could not be read.";
            log.LogError(e, "Games: unreadable state on match {Match}", row.Id);
        }

        var players = await LoadPlayersAsync(row, ct);
        var now = DateTimeOffset.UtcNow;
        var legal = state?.LegalNextMoves() ?? [];

        return new MatchSnapshot
        {
            MatchId = row.Id.ToString(),
            GameSlug = row.GameSlug,
            Status = row.Status,
            StakeSun = row.StakeSun,
            PlayerA = players.GetValueOrDefault(row.PlayerA),
            PlayerB = row.PlayerB is { } b ? players.GetValueOrDefault(b) : null,
            Board = (state?.DisplayBoard() ?? BoardState.Starting()).Canonical(),
            Turn = state?.Turn.Token(),
            Ply = state?.Game.Ply ?? 0,
            Over = state?.IsOver ?? false,
            Winner = row.Winner is { } w ? (w == row.PlayerA ? "a" : "b") : null,
            ResultKind = row.ResultKind,
            Dice = state?.Dice is { } d ? [d.D1, d.D2] : null,
            DiceSpent = [.. state?.DiceSpent() ?? []],
            Played = [.. (state?.Played ?? []).Select(m => new MatchMoveDto(m.From, m.To, m.Die, m.Hit))],
            CanRoll = row.Status == "in_progress" && (state?.CanRoll ?? false),
            LegalMoves = [.. legal.Select(m => new MatchMoveDto(m.From, m.To, m.Die, m.Hit))],
            Clock = clock is null ? null : Project(clock, state?.Turn ?? Side.A, row.Status == "in_progress", now),
            Problem = problem,
        };
    }

    /// <summary>
    /// The clock as the UI shows it. A match that is not running is frozen at
    /// <c>TurnStartedAt</c> rather than at <c>now</c> — otherwise a finished game's loser would appear to
    /// keep bleeding reserve every time anyone re-opened the result, and a challenge nobody has accepted
    /// yet would show a clock ticking down before the opponent exists.
    /// </summary>
    private static MatchClockView Project(MatchClock clock, Side onRoll, bool running, DateTimeOffset now)
    {
        var at = running ? now : clock.TurnStartedAt;
        return new MatchClockView(
            clock.PerMoveMs,
            clock.PerMoveRemainingMs(at),
            clock.ReserveRemainingMs(Side.A, onRoll, at),
            clock.ReserveRemainingMs(Side.B, onRoll, at),
            clock.TurnStartedAt.ToString("O", CultureInfo.InvariantCulture),
            now.ToString("O", CultureInfo.InvariantCulture));
    }

    private async Task<Dictionary<Guid, MatchPlayer>> LoadPlayersAsync(MatchRow row, CancellationToken ct)
    {
        var ids = row.PlayerB is { } b ? new[] { row.PlayerA, b } : [row.PlayerA];
        await using var conn = await db.OpenAsync(ct);
        var users = await conn.QueryAsync<MatchPlayerRow>(new CommandDefinition("""
            select id as Id, username as Username, display_name as DisplayName, avatar_url as AvatarUrl
              from public.users where id = any(@ids)
            """, new { ids }, cancellationToken: ct));

        return users.ToDictionary(
            u => u.Id,
            u => new MatchPlayer(u.Id.ToString(), u.Username, u.DisplayName, u.AvatarUrl));
    }

    /* ═══════════════════════════ small helpers ═══════════════════════════ */

    private static Guid ParseUserId(string userId)
        => Guid.TryParse(userId, out var id) ? id : throw new UnauthorizedException("Invalid user id.");

    /// <summary>
    /// The position, or a refusal. Only <c>in_progress</c> matches have one — a row still at
    /// <c>open_challenge</c> holds the schema default <c>{}</c> — so a missing state on a path that needs
    /// one is a broken match, not an empty board to start playing on.
    /// </summary>
    private static BackgammonMatchState ReadState(MatchRow row)
        => string.IsNullOrEmpty(row.State) || row.State == "{}"
            ? throw new ConflictException("This match has not been dealt yet.")
            : BackgammonMatchState.FromJson(row.State);

    private static void RequirePlayer(MatchRow row, Guid uid)
    {
        if (row.PlayerA != uid && row.PlayerB != uid) throw new NotFoundException("Match not found");
    }

    private static Side SideOf(MatchRow row, Guid uid) => row.PlayerA == uid ? Side.A : Side.B;

    private static Guid? PlayerIdOf(MatchRow row, Side side) => side == Side.A ? row.PlayerA : row.PlayerB;

    /// <summary>
    /// Columns are aliased one by one in every query above rather than relying on Dapper's name
    /// matching — snake_case does not map to PascalCase by default in this codebase, and the failure
    /// mode is a silently-null field rather than an error.
    ///
    /// <para>A class with named properties, not a positional record: Npgsql hands a <c>timestamptz</c>
    /// back as <c>DateTime</c>, and a positional record's constructor match is strict enough that a
    /// <c>DateTimeOffset</c> parameter throws at runtime. This row therefore carries no timestamps at
    /// all — nothing in the turn loop needs them, and the ones the UI wants come from the clock.</para>
    /// </summary>
    private sealed class MatchRow
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
        public Guid PlayerA { get; init; }
        public Guid? PlayerB { get; init; }
        public long StakeSun { get; init; }
        public string? State { get; init; }
        public string? Clock { get; init; }
        public string? Settings { get; init; }
        public int PlyCount { get; init; }
        public Guid? Winner { get; init; }
        public string? ResultKind { get; init; }
        public string GameSlug { get; init; } = "";
    }

    private sealed class GameRow
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
        public int RakeBps { get; init; }
        public bool HiddenForMe { get; init; }
        public bool IsAdmin { get; init; }
        public bool SectionEnabled { get; init; }
        public string SettingsJson { get; init; } = "{}";
    }

    private sealed class MatchPlayerRow
    {
        public Guid Id { get; init; }
        public string? Username { get; init; }
        public string? DisplayName { get; init; }
        public string? AvatarUrl { get; init; }
    }

    private sealed record PlayableGame(Guid Id, MatchSettings Settings);
}
