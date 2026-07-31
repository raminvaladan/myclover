using Clover.Api.Games;
using Clover.Core.Data;
using Clover.Core.Games;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// The part that PLAYS the bracket. Tournaments Phase 3.
///
/// <para>Phases 0–2 end with a drawn tree that then sits there. This is what walks it: it opens a
/// round, creates the board for each pairing, walks over whoever does not turn up inside their window,
/// carries the winners into the next round, and finishes the tournament with a champion.</para>
///
/// <para><b>It teaches the game nothing.</b> A tournament match is an ordinary free match — same
/// table, same rules engine, same clock, same forfeit path, same replay. Everything here reads
/// <c>game_matches</c> and writes <c>game_tournament_matches</c>; the two methods that create and
/// release a board live in <see cref="GameMatchService"/> so they go through the platform-wide
/// one-seat locks rather than around them.</para>
///
/// <para><b>It never derives a pairing.</b> <see cref="TournamentDraw"/> owns that, under a
/// cross-language contract, and this file advances winners with
/// <see cref="TournamentDraw.FeedFrom"/> — the same call the draw itself uses to walk byes forward.
/// Two copies of a topology rule is how a bracket ends up pairing the wrong two people in a
/// semifinal, and nobody notices until it has been played.</para>
///
/// <para><b>The one design question, answered.</b> One seat per player is platform-wide, so a player
/// sitting in a casual game when their round opens cannot be given their tournament board. The rule:
/// <list type="number">
///   <item><b>Prevent</b> — a player holding a live bracket node cannot sit down at a casual table
///     (<c>GameMatchService.RequireNoTournamentRoundDueAsync</c>).</item>
///   <item><b>Never evict</b> — a node whose players are not both free stays <c>pending</c> and is
///     retried. A tournament does not throw somebody out of a game they are in the middle of.</item>
///   <item><b>Bound it</b> — the presence window is what stops (2) waiting forever. Being at another
///     table is the player's own doing and is exactly what a no-show is, so at the window they walk
///     over. If BOTH are elsewhere the better SEED advances: it comes from the published
///     provably-fair draw, so even the tie-break is one a stranger can recompute.</item>
/// </list>
/// And the line that shape is drawn along: <b>the clock never runs against a player the server would
/// not seat.</b> If a window closes on a pairing where neither player is at another table, that is
/// this platform failing to deal a board — the window is extended and an alert is raised, because
/// nobody should lose a match to a bug.</para>
/// </summary>
public sealed class TournamentEngineService(
    Db db,
    GameMatchService matches,
    MatchPresence presence,
    NotificationService notifications,
    AlertsService alerts,
    ILogger<TournamentEngineService> log)
{
    /* ═══════════════════════════════ what the sweeper asks for ═══════════════════════════════ */

    /// <summary>
    /// Every tournament that needs a look: registration past its deadline (seal it), sealed (draw it),
    /// or running (advance it). Ordered oldest deadline first so a backlog drains in the order the
    /// fields were promised, and capped so one tick can never become unbounded work.
    /// </summary>
    public async Task<IReadOnlyList<InFlight>> ListInFlightAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return (await conn.QueryAsync<InFlight>(new CommandDefinition("""
            select t.id as Id, t.status as Status
              from public.game_tournaments t
             where t.status in ('registration','drawing','running')
               -- A tournament still taking entries is only interesting once its deadline has passed.
               -- Stated as a rule about the deadline rather than by listing statuses elsewhere: a
               -- registration row with no deadline at all is a draft that got published wrong, and it
               -- must not be sealed by a clock that decided the absence meant "now".
               and (t.status <> 'registration'
                    or (t.registration_closes_at is not null and t.registration_closes_at <= now()))
             order by t.registration_closes_at nulls last, t.created_at
             limit 100
            """, cancellationToken: ct))).AsList();
    }

    public sealed class InFlight
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
    }

    /* ═══════════════════════════════ one running tournament, one tick ═══════════════════════════ */

    /// <summary>
    /// Move one <c>running</c> tournament as far forward as it will go right now.
    ///
    /// <para>The order of the five steps is deliberate. Boards are reconciled first so a match that
    /// finished a second ago completes its round on THIS tick rather than the next; the round is
    /// advanced before anything is seated so a completed round's successor opens immediately; and
    /// walkovers come last so a pairing that was seated moments ago is judged on the board it now has
    /// rather than on the absence it had a moment before.</para>
    ///
    /// <para>Every step is idempotent and every write asserts that it wrote. The sweeper calls this on
    /// a timer with no memory between ticks, so "run it again" has to be the whole recovery story.</para>
    /// </summary>
    public async Task AdvanceAsync(Guid id, CancellationToken ct = default)
    {
        var t = await LoadAsync(id, ct);
        if (t is null || t.Status != "running" || t.BracketSize < 2) return;

        var settings = TournamentSettings.FromPlatform(t.PlatformJson);

        await ReflectBoardsAsync(t, settings, ct);          // 1. what the tables decided
        var current = await AdvanceRoundAsync(t, settings, ct);  // 2. carry winners forward, or finish
        if (current is null) return;                        // the tournament ended on this tick

        await OpenRoundAsync(t, settings, current.Value, ct);    // 3. start the window, once
        await RemindAsync(t, settings, ct);                 // 3b. scheduled only: the appointment nears
        await SeatAsync(t, settings, ct);                   // 4. deal the boards that can be dealt
        await WalkOversAsync(t, settings, ct);              // 5. and decide the ones that cannot
    }

    /* ─────────────────────────── 1. what the tables decided ─────────────────────────── */

    /// <summary>
    /// Copy each seated node's board state upward: started, won, or ended with no result.
    ///
    /// <para>⚠️ A match under <c>adjudicating</c> is deliberately absent from all three statements. A
    /// disputed tournament match SHOULD stall its bracket until an admin rules — guessing a winner to
    /// keep the tree moving is the one thing a dispute queue exists to prevent.</para>
    /// </summary>
    private async Task ReflectBoardsAsync(Row t, TournamentSettings settings, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        // The board was dealt. Purely cosmetic for the engine — it is what lets the bracket page show
        // a node as live rather than merely ready — but it also takes the node out of the walkover
        // scan, which is the point: once the clock is running, MatchClockSweeper owns the result.
        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches n
               set status = 'in_progress', started_at = coalesce(n.started_at, m.started_at, now())
              from public.game_matches m
             where m.id = n.match_id and n.tournament_id = @id
               and n.status = 'ready' and m.status = 'in_progress'
            """, new { t.Id }, cancellationToken: ct));

        // Somebody won. Including by forfeit: a player who abandons a tournament match is flagged by
        // the ordinary clock sweeper and the match finishes with a winner like any other, which is why
        // this needs no forfeit branch of its own.
        var finished = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches n
               set status = 'finished', winner = m.winner,
                   started_at = coalesce(n.started_at, m.started_at),
                   finished_at = coalesce(m.finished_at, now())
              from public.game_matches m
             where m.id = n.match_id and n.tournament_id = @id
               and n.status in ('ready','in_progress')
               and m.status = 'finished' and m.winner is not null
            """, new { t.Id }, cancellationToken: ct));

        // The board ended with NO result — voided by the recovery sweeper, or cancelled. Nobody won, so
        // nobody may advance: the node goes back to `pending` with a fresh window and the pairing is
        // dealt again. That is the honest outcome, and it costs nothing here because a tournament match
        // holds no stake — there is no money to unwind, only a game to replay.
        var replays = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches n
               set status = 'pending', match_id = null, started_at = null,
                   scheduled_at = now(),
                   window_ends_at = now() + make_interval(secs => @window)
              from public.game_matches m
             where m.id = n.match_id and n.tournament_id = @id
               and n.status in ('ready','in_progress')
               and m.status in ('voided','cancelled')
            """, new { t.Id, window = (double)settings.PresenceWindowSeconds }, cancellationToken: ct));

        if (finished > 0) log.LogInformation("Tournament {Id}: {N} node(s) took a result", t.Id, finished);
        if (replays > 0)
            log.LogWarning("Tournament {Id}: {N} node(s) had their board end with no result and will be replayed",
                t.Id, replays);
    }

    /* ─────────────────────────── 2. carry the winners forward ─────────────────────────── */

    /// <summary>
    /// Work out which round is live, feed the previous round's winners into it, write the placements of
    /// everyone that round knocked out, and — when nothing is left — finish the tournament.
    ///
    /// <para>Returns the live round, or null when the tournament has just ended.</para>
    ///
    /// <para>"Live" is derived, never stored: it is the lowest round holding a node that is not
    /// terminal. A stored current-round column is an index that can disagree with the rows, which is
    /// the same argument Phase 0 used for not storing the bracket topology.</para>
    /// </summary>
    private async Task<int?> AdvanceRoundAsync(Row t, TournamentSettings settings, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        var live = await conn.ExecuteScalarAsync<int?>(new CommandDefinition("""
            select min(n.round)::int from public.game_tournament_matches n
             where n.tournament_id = @id and n.status not in ('finished','walkover','bye')
            """, new { t.Id }, cancellationToken: ct));

        if (live is null)
        {
            await FinishAsync(conn, t, settings, ct);
            return null;
        }

        // Everything below `live` is terminal by construction, so the round that just completed is the
        // one before it. Feeding is guarded on the destination seat being empty, so re-running this on
        // every tick of a long round is one cheap read and no writes.
        if (live > 1) await FeedForwardAsync(conn, t, live.Value - 1, settings, ct);

        return live;
    }

    /// <summary>
    /// Write round <paramref name="from"/>'s winners into round <c>from+1</c>, and the placement of
    /// everyone it eliminated.
    ///
    /// <para>🔒 The destination comes from <see cref="TournamentDraw.FeedFrom"/> and from nowhere else.
    /// A set-based UPDATE joining <c>slot / 2</c> would be faster and would also be a second copy of
    /// the topology rule, which is precisely what the plan forbids.</para>
    /// </summary>
    private async Task FeedForwardAsync(
        Npgsql.NpgsqlConnection conn, Row t, int from, TournamentSettings settings, CancellationToken ct)
    {
        // Short-circuit: if every seat of the next round is filled there is nothing to do, and this is
        // the branch taken on all but one tick per round.
        var missing = await conn.ExecuteScalarAsync<int>(new CommandDefinition("""
            select count(*) from public.game_tournament_matches n
             where n.tournament_id = @id and n.round = @round
               and (n.player_a is null or n.player_b is null)
            """, new { t.Id, round = from + 1 }, cancellationToken: ct));

        if (missing > 0)
        {
            var winners = (await conn.QueryAsync<NodeWinner>(new CommandDefinition("""
                select n.slot::int as Slot, n.winner as Winner
                  from public.game_tournament_matches n
                 where n.tournament_id = @id and n.round = @round
                   and n.status in ('finished','walkover','bye') and n.winner is not null
                 order by n.slot
                """, new { t.Id, round = from }, cancellationToken: ct))).AsList();

            foreach (var w in winners)
            {
                var feed = TournamentDraw.FeedFrom(from, w.Slot);
                var seated = await conn.ExecuteAsync(new CommandDefinition($"""
                    update public.game_tournament_matches
                       set {feed.Column} = @winner
                     where tournament_id = @id and round = @round and slot = @slot
                       and {feed.Column} is null
                    """, new { t.Id, round = feed.Round, slot = feed.Slot, winner = w.Winner },
                    cancellationToken: ct));

                // 🎯 The `is null` guard makes this write happen exactly once per player per round, so
                // it is the natural place to hang the announcement — no stamp column, nothing for a
                // sweeper with no memory between ticks to get wrong. Tournaments Phase 7.
                if (seated == 1) await AnnounceAdvanceAsync(t, from, w.Winner, ct);
            }

            log.LogInformation("Tournament {Id}: round {From} → {To}, {N} winner(s) carried forward",
                t.Id, from, from + 1, winners.Count);
        }

        await WritePlacementsAsync(conn, t, from, ct);
    }

    /// <summary>
    /// Tell a player they are through, and how much of the field is left. Tournaments Phase 7.
    ///
    /// <para><b>The gap this fills is a scheduled tournament's, and it is enormous.</b> A player who
    /// wins their round-of-64 match on Monday morning is carried forward here — and then hears nothing
    /// at all until the WHOLE round completes at its deadline and the next one opens, which can be two
    /// days later. In a live tournament the same gap is the inter-round break and needs no message;
    /// sending one in both cases costs a live player one line and saves a scheduled player from
    /// wondering whether they are still in it.</para>
    ///
    /// <para>It deliberately carries no TIME. When the next round is played is decided when that round
    /// opens, and <c>tournament_round_scheduled</c> / <c>tournament_match_ready</c> carry it then. A
    /// guess here would be the one thing worse than saying nothing.</para>
    /// </summary>
    private async Task AnnounceAdvanceAsync(Row t, int fromRound, Guid winner, CancellationToken ct)
    {
        try
        {
            var rounds = TournamentSettings.RoundsFor(t.BracketSize);
            await notifications.NotifyTournamentAdvancedAsync(
                winner.ToString(), t.Title,
                TournamentSettings.RoundName(fromRound + 1, rounds),
                TournamentSettings.RemainingAfterRound(t.BracketSize, fromRound),
                t.Id.ToString(), ct);
        }
        catch (Exception e)
        {
            log.LogWarning(e, "Tournament {Id}: could not tell {Winner} they advanced", t.Id, winner);
        }
    }

    /// <summary>
    /// Everyone knocked out in a round shares one placement — see
    /// <see cref="TournamentSettings.PlacementForRoundLoser"/> for why it is a band and what Phase 4
    /// therefore owes. A bye has no loser, which is why only played and walked-over nodes are read.
    ///
    /// <para>Tournaments Phase 7 hangs the elimination message off the RETURNING clause of this write.
    /// The <c>placement is null</c> guard already makes it fire exactly once per player — the same
    /// property <see cref="AnnounceAdvanceAsync"/> relies on — so nothing has to remember anything
    /// between ticks.</para>
    /// </summary>
    private async Task<int> WritePlacementsAsync(
        Npgsql.NpgsqlConnection conn, Row t, int round, CancellationToken ct)
    {
        var placement = TournamentSettings.PlacementForRoundLoser(t.BracketSize, round);

        var out_ = (await conn.QueryAsync<Guid>(new CommandDefinition("""
            update public.game_tournament_entries e
               set placement = @placement, eliminated_in_round = @round
              from public.game_tournament_matches n
             where n.tournament_id = @id and e.tournament_id = @id
               and n.round = @round
               and n.status in ('finished','walkover')
               and n.winner is not null
               and e.user_id = case when n.player_a = n.winner then n.player_b else n.player_a end
               -- Never overwritten: the value is deterministic, so a second pass would write the same
               -- number, but a placement that can be rewritten is one a later bug can rewrite WRONG.
               and e.placement is null
            returning e.user_id
            """, new { t.Id, round, placement }, cancellationToken: ct))).AsList();

        // 🚫 Not for the FINAL's loser. They are placement 2, and `tournament_finished` — which
        // AnnounceFinishAsync sends to the whole field seconds later — already tells them where they
        // came, in better words. "You are out of the tournament" followed immediately by "the
        // tournament is over, you finished 2nd" is two messages for one fact. Every EARLIER round's
        // loser is the one with nothing else coming.
        if (out_.Count > 0 && round < TournamentSettings.RoundsFor(t.BracketSize))
            await AnnounceEliminationsAsync(conn, t, round, placement, out_, ct);

        return out_.Count;
    }

    /// <summary>
    /// Tell everyone this round knocked out that they are out, and where they finished.
    /// Tournaments Phase 7.
    ///
    /// <para>Until now the only word an eliminated player got was <c>tournament_finished</c>, which
    /// fires when the whole bracket ends. That is fine for a live tournament; for a scheduled one it
    /// means somebody knocked out on Monday hears nothing until Thursday, and the last thing they were
    /// told was "your match is ready".</para>
    ///
    /// <para>🎯 <b>Whether the place is paid is asked of the BAND, not of the placement.</b> Placements
    /// tie, so a band of <c>n</c> players at placement <c>p</c> covers places <c>p … p+n−1</c> and is
    /// paid if the split names ANY of them — the reader-side twin of the pooling
    /// <c>settle_game_tournament</c> does. Counting the band from the rows rather than deriving it from
    /// the bracket size is what keeps this right when byes made the round smaller than a full one.</para>
    ///
    /// <para>It never names an AMOUNT. What a place is worth is divided from what the ledger says
    /// arrived, not from the advertised pool, and the receipt is a separate message that fires when the
    /// coin actually lands.</para>
    /// </summary>
    private async Task AnnounceEliminationsAsync(
        Npgsql.NpgsqlConnection conn, Row t, int round, int placement, IReadOnlyList<Guid> users,
        CancellationToken ct)
    {
        try
        {
            var band = await conn.ExecuteScalarAsync<int>(new CommandDefinition("""
                select count(*)::int from public.game_tournament_entries
                 where tournament_id = @id and placement = @placement
                """, new { t.Id, placement }, cancellationToken: ct));

            var inTheMoney = t.BuyInSun > 0 && PaysAnyOf(t.PrizeSplitJson, placement, Math.Max(1, band));
            var roundName = TournamentSettings.RoundName(round, TournamentSettings.RoundsFor(t.BracketSize));

            foreach (var u in users)
                await notifications.NotifyTournamentEliminatedAsync(
                    u.ToString(), t.Title, roundName, placement, inTheMoney, t.Id.ToString(), ct);
        }
        catch (Exception e)
        {
            log.LogWarning(e, "Tournament {Id}: could not announce round {Round}'s eliminations", t.Id, round);
        }
    }

    /// <summary>
    /// Does the frozen prize split pay any place in the band <c>[placement, placement+band−1]</c>?
    ///
    /// <para>Reads the tournament's OWN <c>prize_split</c> column — the terms locked at creation by
    /// <c>game_tournaments_guard()</c> — and not the platform settings, because a split renamed or
    /// retuned by an operator after this tournament was published must not change what its field was
    /// promised. Anything unreadable answers <b>false</b>: telling somebody they are in the money is a
    /// claim about their money, and a claim like that must fail closed.</para>
    /// </summary>
    private static bool PaysAnyOf(string? prizeSplitJson, int placement, int band)
    {
        if (string.IsNullOrWhiteSpace(prizeSplitJson)) return false;
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(prizeSplitJson);
            if (doc.RootElement.ValueKind != System.Text.Json.JsonValueKind.Array) return false;

            foreach (var slice in doc.RootElement.EnumerateArray())
            {
                if (!slice.TryGetProperty("place", out var p) || !p.TryGetInt32(out var place)) continue;
                if (place >= placement && place <= placement + band - 1) return true;
            }
        }
        catch (System.Text.Json.JsonException)
        {
            return false;
        }
        return false;
    }

    /* ─────────────────────────── the end ─────────────────────────── */

    /// <summary>
    /// Every node is terminal: write the last round's placements, crown the champion, and flip the
    /// tournament. Ordered so a failure between the statements leaves a tournament that is still
    /// <c>running</c> and will simply be finished on the next tick — never one that says
    /// <c>finished</c> above a field with no placements.
    /// </summary>
    private async Task FinishAsync(Npgsql.NpgsqlConnection conn, Row t, TournamentSettings settings, CancellationToken ct)
    {
        var rounds = TournamentSettings.RoundsFor(t.BracketSize);

        // The final's loser is placement 2 by the same band rule as every other round — bracketSize /
        // 2^rounds + 1 = 2 — so the final needs no special case, only to be included.
        await WritePlacementsAsync(conn, t, rounds, ct);

        var champion = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition("""
            select n.winner from public.game_tournament_matches n
             where n.tournament_id = @id and n.round = @round and n.slot = 0
            """, new { t.Id, round = rounds }, cancellationToken: ct));

        if (champion is null)
        {
            // Structurally impossible — a terminal node carries a winner by CHECK constraint — so if it
            // happens the tree is not what this code thinks it is, and finishing anyway would crown
            // nobody and strand a field. Stall loudly instead.
            log.LogError("Tournament {Id}: every node is terminal but the final has no winner", t.Id);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "health", Title = "Tournament finished with no champion",
                Detail = $"Tournament {t.Id} (“{t.Title}”) has no non-terminal node left, but its final ({rounds}, slot 0) carries no winner. The bracket cannot be closed and the field is waiting. Nothing has been paid or placed.",
                Data = new { tournament_id = t.Id, rounds },
                DedupKey = $"tournament_no_champion_{t.Id}", Source = "games",
            }, ct);
            return;
        }

        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_entries
               set placement = 1
             where tournament_id = @id and user_id = @champion and placement is null
            """, new { t.Id, champion }, cancellationToken: ct));

        // `status` and `finished_at` move together — the schema's finished_stamped CHECK is what makes
        // a half-written ending impossible rather than merely unlikely.
        var done = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournaments
               set status = 'finished', finished_at = now()
             where id = @id and status = 'running'
            """, new { t.Id }, cancellationToken: ct));

        if (done != 1)
        {
            log.LogWarning("Tournament {Id}: could not flip to finished — it is no longer running", t.Id);
            return;
        }

        log.LogInformation("Tournament {Id} finished — champion {Champion}", t.Id, champion);
        await AnnounceFinishAsync(conn, t, ct);
    }

    /// <summary>Tell everyone who played where they came. After the commit, and never able to break it.</summary>
    private async Task AnnounceFinishAsync(Npgsql.NpgsqlConnection conn, Row t, CancellationToken ct)
    {
        try
        {
            var placed = await conn.QueryAsync<Placed>(new CommandDefinition("""
                select e.user_id::text as UserId, e.placement as Placement
                  from public.game_tournament_entries e
                 where e.tournament_id = @id and e.status = 'confirmed' and e.placement is not null
                 order by e.placement
                """, new { t.Id }, cancellationToken: ct));

            foreach (var p in placed)
                await notifications.NotifyTournamentFinishedAsync(
                    p.UserId, t.Title, p.Placement, t.Id.ToString(), ct);
        }
        catch (Exception e)
        {
            // A courtesy that can break the thing it announces is not one — the same posture every
            // notification on this platform takes.
            log.LogWarning(e, "Tournament {Id}: could not announce the result", t.Id);
        }
    }

    /* ─────────────────────────── 3. open the round ─────────────────────────── */

    /// <summary>
    /// Give every node in the live round a time to be seated at, once.
    ///
    /// <para><b>Live (Type A).</b> Round 1 opens immediately — its field has already been waiting
    /// through registration and the draw — and every later round opens after a short break, so a
    /// player who has just won is not instantly on a clock in a match they have not seen.</para>
    ///
    /// <para><b>Scheduled (Type B), Tournaments Phase 6.</b> <c>scheduled_at</c> is an APPOINTMENT and
    /// it defaults to the round DEADLINE: the round opens now, and a pairing that agrees nothing plays
    /// in <c>round_window_hours</c> hours. The two players may bring it forward
    /// (<see cref="TournamentScheduleService"/>); nothing can move it later, so the window is a real
    /// deadline rather than a suggestion.</para>
    ///
    /// <para>🩸 <b>Why the appointment is the deadline and not the round opening.</b> A dealt board is
    /// <c>game_matches.status = 'matched'</c>, which is one of GameMatchService's running statuses — it
    /// HOLDS BOTH PLAYERS' ONE SEAT platform-wide. Seating a scheduled pairing when its round opened
    /// would lock two people out of every table on this platform for up to 48 hours. So the board is
    /// dealt AT the appointment and decided minutes later, and <c>window_ends_at</c> means the same
    /// thing for both types: the moment an unplayed pairing is walked over. Everything downstream —
    /// <see cref="SeatAsync"/>, <see cref="WalkOversAsync"/> — is therefore type-blind, which is the
    /// point.</para>
    ///
    /// <para>The window is stamped on the whole round in ONE statement, so both players in every
    /// pairing are on the same clock to the microsecond. Opening node by node would give the last
    /// pairing in a 32-node round a measurably later deadline than the first, for no reason anybody
    /// could explain to the player it cost.</para>
    /// </summary>
    private async Task OpenRoundAsync(Row t, TournamentSettings settings, int round, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        // Seconds from now until the appointment. Live: the inter-round break (none before round 1).
        // Scheduled: the whole round window — an hours knob the DB guarantees is present, because
        // `game_tournaments_window_is_scheduled` refuses one on a live row and CreateAsync requires
        // one on a scheduled row. The coalesce is the belt: a scheduled row that somehow carries no
        // window falls back to the live break rather than to an appointment of "now", which would
        // deal every board in a 1024 field at once.
        var scheduled = t.Type == TournamentSettings.ScheduledType;
        var delaySeconds = scheduled
            ? (t.RoundWindowHours is > 0 ? t.RoundWindowHours.Value * 3600d : settings.RoundBreakSeconds)
            : (round <= 1 ? 0d : settings.RoundBreakSeconds);

        var opened = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches
               set scheduled_at   = now() + make_interval(secs => @delay),
                   window_ends_at = now() + make_interval(secs => @delay + @window)
             where tournament_id = @id and round = @round
               and status in ('pending','ready')
               and scheduled_at is null
            """, new
        {
            t.Id, round,
            delay = delaySeconds,
            window = (double)settings.PresenceWindowSeconds,
        }, cancellationToken: ct));

        if (opened > 0)
        {
            log.LogInformation(
                "Tournament {Id} ({Type}): round {Round} opened — {N} pairing(s), seated in {Delay}s then a {Window}s window",
                t.Id, t.Type, round, opened, delaySeconds, settings.PresenceWindowSeconds);

            // 🚨 A scheduled appointment is up to 48 hours away and nobody chose it, so it is only
            // fair if it is announced. A live round needs no such message — its board arrives in the
            // same breath and `tournament_match_ready` carries it.
            if (scheduled) await AnnounceRoundScheduledAsync(conn, t, round, ct);
        }
    }

    /// <summary>
    /// Tell every player in a freshly opened SCHEDULED round when they are due, and that they may
    /// agree an earlier time. Tournaments Phase 6.
    ///
    /// <para>Best-effort like every other announcement here: a courtesy that breaks the thing it
    /// announces is not one. The reminder nearer the time (<see cref="RemindAsync"/>) is the second
    /// chance this deliberately has.</para>
    /// </summary>
    private async Task AnnounceRoundScheduledAsync(
        Npgsql.NpgsqlConnection conn, Row t, int round, CancellationToken ct)
    {
        try
        {
            var due = (await conn.QueryAsync<Pairing>(new CommandDefinition("""
                select n.player_a as PlayerA, n.player_b as PlayerB, n.scheduled_at as ScheduledAt
                  from public.game_tournament_matches n
                 where n.tournament_id = @id and n.round = @round
                   and n.status = 'pending'
                   and n.player_a is not null and n.player_b is not null
                   and n.scheduled_at is not null
                """, new { t.Id, round }, cancellationToken: ct))).AsList();

            foreach (var p in due)
            {
                var nameA = await NameOfAsync(conn, p.PlayerA, ct);
                var nameB = await NameOfAsync(conn, p.PlayerB, ct);
                await notifications.NotifyTournamentRoundScheduledAsync(
                    p.PlayerA.ToString(), t.Title, nameB, p.ScheduledAt, t.Id.ToString(), ct);
                await notifications.NotifyTournamentRoundScheduledAsync(
                    p.PlayerB.ToString(), t.Title, nameA, p.ScheduledAt, t.Id.ToString(), ct);
            }
        }
        catch (Exception e)
        {
            log.LogWarning(e, "Tournament {Id}: could not announce round {Round}'s appointments", t.Id, round);
        }
    }

    /* ─────────────────────────── 3b. the reminder ─────────────────────────── */

    /// <summary>
    /// Remind both players that a scheduled appointment is approaching, once. Tournaments Phase 6.
    ///
    /// <para>🚨 <b>This is what makes an automatic appointment fair.</b> A live tournament's window
    /// opens while the player is already watching it; a scheduled one puts somebody on a forfeit clock
    /// up to 48 hours later at a time they did not choose. Phase 3 has already paid once for a window
    /// nobody was told about — and there the window was five minutes.</para>
    ///
    /// <para>The stamp is written FIRST and the send follows, which is this codebase's standing rule
    /// about claim rows and side effects: a notification that arrives twice is noise, but a stamp
    /// written after a send that failed halfway is a reminder that repeats every ten seconds forever.
    /// The write is conditional, so two sweepers cannot both claim the same node.</para>
    /// </summary>
    private async Task RemindAsync(Row t, TournamentSettings settings, CancellationToken ct)
    {
        if (t.Type != TournamentSettings.ScheduledType) return;

        await using var conn = await db.OpenAsync(ct);

        var due = (await conn.QueryAsync<Pairing>(new CommandDefinition("""
            update public.game_tournament_matches n
               set reminder_sent_at = now()
             where n.tournament_id = @id
               and n.status = 'pending'
               and n.reminder_sent_at is null
               and n.player_a is not null and n.player_b is not null
               and n.scheduled_at is not null
               -- Inside the lead time, and not already past: reminding somebody about an appointment
               -- that has arrived is not a reminder, it is a second copy of the board notification.
               and n.scheduled_at > now()
               and n.scheduled_at <= now() + make_interval(secs => @leadSeconds)
            returning n.player_a as PlayerA, n.player_b as PlayerB, n.scheduled_at as ScheduledAt
            """,
            // 🩸 `secs`, NOT `mins`, and the difference is a live-run scar. Postgres declares
            // make_interval(years int, months int, weeks int, days int, hours int, mins int,
            // secs double precision) — every field is an INT except `secs`. Dapper sends a C# double
            // as `double precision`, so `mins => @lead` resolves to a signature that does not exist
            // and the whole statement throws 42883 at runtime. It cost the entire sweep step for
            // every scheduled tournament, on every tick.
            //
            // 🔬 And the SQL probe did not catch it, which is the part worth remembering: a probe
            // replays these statements with LITERALS, and `make_interval(mins => 60)` is perfectly
            // legal because 60 is an integer literal. The bug lives in the seam between the SQL and
            // the parameter's CLR type — the same seam that hid the unaliased `min_players` in
            // Phase 3. Passing seconds sidesteps the distinction entirely and matches every other
            // make_interval call in this file.
            new { t.Id, leadSeconds = settings.ReminderLeadMinutes * 60d }, cancellationToken: ct))).AsList();

        foreach (var p in due)
        {
            if (ct.IsCancellationRequested) return;
            try
            {
                var nameA = await NameOfAsync(conn, p.PlayerA, ct);
                var nameB = await NameOfAsync(conn, p.PlayerB, ct);
                await notifications.NotifyTournamentMatchReminderAsync(
                    p.PlayerA.ToString(), t.Title, nameB, p.ScheduledAt, t.Id.ToString(), ct);
                await notifications.NotifyTournamentMatchReminderAsync(
                    p.PlayerB.ToString(), t.Title, nameA, p.ScheduledAt, t.Id.ToString(), ct);
            }
            catch (Exception e)
            {
                log.LogWarning(e, "Tournament {Id}: could not remind a pairing due at {At}", t.Id, p.ScheduledAt);
            }
        }
    }

    /* ─────────────────────────── 4. deal the boards ─────────────────────────── */

    /// <summary>
    /// Create a board for every pairing whose window is open and whose players are both free.
    ///
    /// <para>A pairing that cannot be seated is left exactly as it is and tried again next tick — see
    /// the class summary for why "not now" is an ordinary answer here and not an error.</para>
    /// </summary>
    private async Task SeatAsync(Row t, TournamentSettings settings, CancellationToken ct)
    {
        List<Seatable> due;
        await using (var conn = await db.OpenAsync(ct))
        {
            due = (await conn.QueryAsync<Seatable>(new CommandDefinition("""
                select n.id as NodeId, n.round::int as Round, n.slot::int as Slot, n.match_to::int as MatchTo,
                       n.player_a as PlayerA, n.player_b as PlayerB
                  from public.game_tournament_matches n
                 where n.tournament_id = @id
                   and n.status = 'pending'
                   and n.match_id is null
                   and n.player_a is not null and n.player_b is not null
                   and n.scheduled_at is not null and n.scheduled_at <= now()
                   -- Not past the window: a pairing whose time is already up belongs to the walkover
                   -- step, and seating it here would deal a board and forfeit it in the same tick.
                   and (n.window_ends_at is null or n.window_ends_at > now())
                 order by n.round, n.slot
                """, new { t.Id }, cancellationToken: ct))).AsList();
        }

        foreach (var node in due)
        {
            if (ct.IsCancellationRequested) return;
            try { await SeatOneAsync(t, settings, node, ct); }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception e)
            {
                // One pairing's failure must never stop the others — they are independent people
                // waiting on independent boards.
                log.LogError(e, "Tournament {Id}: could not seat round {Round} slot {Slot}",
                    t.Id, node.Round, node.Slot);
            }
        }
    }

    private async Task SeatOneAsync(Row t, TournamentSettings settings, Seatable node, CancellationToken ct)
    {
        var matchId = await matches.SeatTournamentPairingAsync(
            t.Slug, node.PlayerA, node.PlayerB, t.Speed, t.CubeEnabled, node.MatchTo, ct);

        if (matchId is null) return;   // somebody is still at another table. Next tick.

        await using var conn = await db.OpenAsync(ct);

        // Conditional on the node still being unseated. If it is not — two sweepers, or a retry that
        // overlapped — the board just created belongs to nobody and is released rather than left
        // holding two players' seats against the one-seat rule.
        var claimed = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches
               set status = 'ready', match_id = @matchId
             where id = @nodeId and status = 'pending' and match_id is null
            """, new { node.NodeId, matchId }, cancellationToken: ct));

        if (claimed != 1)
        {
            log.LogWarning("Tournament {Id}: node {Node} was seated by someone else — releasing match {Match}",
                t.Id, node.NodeId, matchId);
            await matches.ReleaseUnplayedTournamentMatchAsync(
                matchId.Value, "A duplicate board was created for this pairing and released.", ct);
            return;
        }

        await AnnounceSeatAsync(conn, t, settings, node, matchId.Value, ct);
    }

    /// <summary>
    /// Tell both players their board exists — <b>the message the presence window makes necessary.</b>
    /// The round opened without either of them pressing anything, and a clock nobody announced is a
    /// forfeit waiting to happen.
    /// </summary>
    private async Task AnnounceSeatAsync(
        Npgsql.NpgsqlConnection conn, Row t, TournamentSettings settings, Seatable node, Guid matchId,
        CancellationToken ct)
    {
        try
        {
            var minutes = Math.Max(1, settings.PresenceWindowSeconds / 60);
            var nameA = await NameOfAsync(conn, node.PlayerA, ct);
            var nameB = await NameOfAsync(conn, node.PlayerB, ct);

            await notifications.NotifyTournamentMatchReadyAsync(
                node.PlayerA.ToString(), t.Title, nameB, minutes, t.Id.ToString(), matchId.ToString(), ct);
            await notifications.NotifyTournamentMatchReadyAsync(
                node.PlayerB.ToString(), t.Title, nameA, minutes, t.Id.ToString(), matchId.ToString(), ct);
        }
        catch (Exception e)
        {
            log.LogWarning(e, "Tournament {Id}: could not announce the board for node {Node}", t.Id, node.NodeId);
        }
    }

    /* ─────────────────────────── 5. and decide the ones that could not ─────────────────────── */

    /// <summary>
    /// The window has closed on a pairing that never started. Somebody has to advance, and who it is
    /// depends on the honest reason nobody played.
    ///
    /// <para>A node that HAS a board is judged on presence at that board; a node that never got one is
    /// judged on whether each player was at another table. And when neither explanation holds — no
    /// board, nobody elsewhere — the fault is this platform's, so nothing is forfeited: the window is
    /// extended and an alert is raised. The clock does not run against a player the server would not
    /// seat.</para>
    /// </summary>
    private async Task WalkOversAsync(Row t, TournamentSettings settings, CancellationToken ct)
    {
        List<Expired> expired;
        await using (var conn = await db.OpenAsync(ct))
        {
            expired = (await conn.QueryAsync<Expired>(new CommandDefinition("""
                select n.id as NodeId, n.round::int as Round, n.slot::int as Slot, n.status as Status,
                       n.match_id as MatchId, n.player_a as PlayerA, n.player_b as PlayerB,
                       (select e.seed from public.game_tournament_entries e
                         where e.tournament_id = n.tournament_id and e.user_id = n.player_a) as SeedA,
                       (select e.seed from public.game_tournament_entries e
                         where e.tournament_id = n.tournament_id and e.user_id = n.player_b) as SeedB
                  from public.game_tournament_matches n
                 where n.tournament_id = @id
                   and n.status in ('pending','ready')
                   and n.player_a is not null and n.player_b is not null
                   and n.window_ends_at is not null and n.window_ends_at <= now()
                 order by n.round, n.slot
                """, new { t.Id }, cancellationToken: ct))).AsList();
        }

        foreach (var node in expired)
        {
            if (ct.IsCancellationRequested) return;
            try { await WalkOverOneAsync(t, settings, node, ct); }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception e)
            {
                log.LogError(e, "Tournament {Id}: could not decide round {Round} slot {Slot} at its window",
                    t.Id, node.Round, node.Slot);
            }
        }
    }

    private async Task WalkOverOneAsync(Row t, TournamentSettings settings, Expired node, CancellationToken ct)
    {
        Guid winner;
        string reason;

        if (node.Status == "ready" && node.MatchId is { } matchId)
        {
            var aHere = presence.IsPresent(matchId, node.PlayerA);
            var bHere = presence.IsPresent(matchId, node.PlayerB);

            // Both at the board with the clock not yet running is a start that has not landed, not a
            // no-show: GameHub deals as soon as the second socket arrives. Leave it — next tick either
            // finds it in progress or finds one of them gone.
            if (aHere && bHere) return;
            if (!aHere && !bHere)
            {
                winner = BetterSeed(node);
                reason = "Neither player was at the board when the window closed — the better seed from the provably-fair draw advances.";
            }
            else
            {
                winner = aHere ? node.PlayerA : node.PlayerB;
                reason = "Their opponent did not take their seat inside the window.";
            }

            // Release the board FIRST. An uncancelled match keeps holding both players' seats under the
            // one-seat rule, so a walkover written above a live row would advance somebody who then
            // cannot be paired in the next round — the tournament would stall on a match nobody played.
            if (!await matches.ReleaseUnplayedTournamentMatchAsync(matchId, reason, ct))
            {
                // It started between the read and now. The players are playing; that outranks the clock.
                log.LogInformation("Tournament {Id}: node {Node} started as its window closed — left to play",
                    t.Id, node.NodeId);
                return;
            }
        }
        else
        {
            // Never seated. The only thing that can keep this platform from dealing a board to two
            // people whose round is open is one of them already sitting at another one.
            var aBusy = await matches.IsSeatedAsync(node.PlayerA, ct);
            var bBusy = await matches.IsSeatedAsync(node.PlayerB, ct);

            if (!aBusy && !bBusy)
            {
                await ExtendAsync(t, settings, node, ct);
                return;
            }

            if (aBusy && bBusy)
            {
                winner = BetterSeed(node);
                reason = "Both players were at another table when the window closed — the better seed from the provably-fair draw advances.";
            }
            else
            {
                winner = aBusy ? node.PlayerB : node.PlayerA;
                reason = "Their opponent was at another table when the window closed.";
            }
        }

        await using var conn = await db.OpenAsync(ct);
        var written = await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches
               set status = 'walkover', winner = @winner, walkover_reason = @reason,
                   match_id = null, finished_at = now()
             where id = @nodeId and status = @status
            """, new { node.NodeId, node.Status, winner, reason }, cancellationToken: ct));

        // A write that decides who is out of a tournament must say so if it decided nothing.
        if (written != 1)
        {
            log.LogWarning("Tournament {Id}: node {Node} moved before its walkover could be written",
                t.Id, node.NodeId);
            return;
        }

        log.LogInformation("Tournament {Id}: round {Round} slot {Slot} walked over to {Winner} — {Reason}",
            t.Id, node.Round, node.Slot, winner, reason);
    }

    /// <summary>
    /// The better seed: the SMALLER number, because seed 1 is the top of the draw. An entry with no
    /// seed at all cannot win a tie-break — it should not be in a drawn bracket, and treating "unknown"
    /// as "best" would let a broken row take somebody's match.
    /// </summary>
    private static Guid BetterSeed(Expired node)
        => (node.SeedA ?? int.MaxValue) <= (node.SeedB ?? int.MaxValue) ? node.PlayerA : node.PlayerB;

    /// <summary>
    /// Nobody could be blamed, so nobody is: give the pairing another window and tell an operator.
    ///
    /// <para>This is the branch that keeps the whole design honest. Everything else here forfeits a
    /// player who chose to be elsewhere; this is the case where the platform simply failed to deal a
    /// board — a dark game, a database refusing the insert — and a player must never lose a match to
    /// that. It repeats until somebody fixes it, and it is loud so that somebody does.</para>
    /// </summary>
    private async Task ExtendAsync(Row t, TournamentSettings settings, Expired node, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition("""
            update public.game_tournament_matches
               set window_ends_at = now() + make_interval(secs => @window)
             where id = @nodeId and status = 'pending'
            """, new { node.NodeId, window = (double)settings.PresenceWindowSeconds }, cancellationToken: ct));

        log.LogError(
            "Tournament {Id}: round {Round} slot {Slot} never got a board and neither player is elsewhere — window extended",
            t.Id, node.Round, node.Slot);

        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "warn", Category = "health", Title = "Tournament pairing could not be seated",
            Detail = $"Tournament {t.Id} (“{t.Title}”) round {node.Round} slot {node.Slot} passed its presence window with no board, and neither player is at another table — so this is the platform failing to deal, not a no-show. Nobody has been forfeited and the window was extended by {settings.PresenceWindowSeconds}s. Check that the game is not hidden and that game_matches accepts inserts.",
            Data = new { tournament_id = t.Id, round = node.Round, slot = node.Slot },
            DedupKey = $"tournament_unseatable_{node.NodeId}", Source = "games",
        }, ct);
    }

    /* ═══════════════════════════════ shared ═══════════════════════════════ */

    private async Task<Row?> LoadAsync(Guid id, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.QuerySingleOrDefaultAsync<Row>(new CommandDefinition("""
            select t.id                as Id,
                   t.status            as Status,
                   t.title             as Title,
                   t.speed             as Speed,
                   t.cube_enabled      as CubeEnabled,
                   -- 🩸 ALIASED, like every other snake_case column here. An unaliased
                   -- `tournament_type` maps to nothing and arrives as null, which would silently make
                   -- every scheduled tournament behave like a live one — Phase 3 lost a whole
                   -- cancel+refund branch to exactly this on `min_players`.
                   t.tournament_type   as Type,
                   t.round_window_hours as RoundWindowHours,
                   t.buy_in_sun        as BuyInSun,
                   -- Phase 7's elimination message asks this whether the place it names is a PAID one.
                   -- The tournament's own frozen terms, never the platform settings: a split an
                   -- operator retunes tomorrow must not change what this field was promised today.
                   t.prize_split::text as PrizeSplitJson,
                   coalesce(t.bracket_size, 0) as BracketSize,
                   (select g.slug from public.games g where g.id = t.game_id) as Slug,
                   coalesce((select s.value::text from public.platform_settings s
                              where s.key = 'games_settings'), '{}') as PlatformJson
              from public.game_tournaments t
             where t.id = @id
            """, new { id }, cancellationToken: ct));
    }

    private static async Task<string> NameOfAsync(Npgsql.NpgsqlConnection conn, Guid userId, CancellationToken ct)
        => await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select coalesce(nullif(username,''), 'a player') from public.users where id = @userId",
            new { userId }, cancellationToken: ct)) ?? "a player";

    /* ═══════════════════════════════ rows ═══════════════════════════════ */
    //
    // Classes of init properties, never positional records: Dapper matches a record POSITIONALLY and
    // strictly, and this project has been bitten three times by that.

    private sealed class Row
    {
        public Guid Id { get; init; }
        public string Status { get; init; } = "";
        public string Title { get; init; } = "";
        public string? Speed { get; init; }
        public bool CubeEnabled { get; init; }
        /// <summary>Tournaments Phase 6: `live` or `scheduled`. Decides when a round's boards are dealt.</summary>
        public string? Type { get; init; }
        /// <summary>Phase 6, scheduled only. Null on a live row — the DB CHECK guarantees it.</summary>
        public int? RoundWindowHours { get; init; }
        /// <summary>Phase 7: a free tournament has no pool, so no place in it can be "in the money".</summary>
        public long BuyInSun { get; init; }
        /// <summary>Phase 7: the terms frozen at creation, read as text and parsed rather than mapped.</summary>
        public string? PrizeSplitJson { get; init; }
        public int BracketSize { get; init; }
        public string Slug { get; init; } = "";
        public string? PlatformJson { get; init; }
    }

    /// <summary>
    /// Two players and when they are due. Phase 6's announcements and reminders read this.
    ///
    /// <para>⚠️ <c>DateTime</c>, never <c>DateTimeOffset</c>: Npgsql hands a <c>timestamptz</c> back as
    /// a <c>DateTime</c> with <c>Kind=Utc</c>, and Dapper does not convert. This codebase has been
    /// bitten by that four times, and in a background service the throw is swallowed — the feature
    /// simply never runs. See <c>DapperColumnMappingTests</c>.</para>
    /// </summary>
    private sealed class Pairing
    {
        public Guid PlayerA { get; init; }
        public Guid PlayerB { get; init; }
        public DateTime ScheduledAt { get; init; }
    }

    private sealed class NodeWinner
    {
        public int Slot { get; init; }
        public Guid Winner { get; init; }
    }

    private sealed class Seatable
    {
        public Guid NodeId { get; init; }
        public int Round { get; init; }
        public int Slot { get; init; }
        public int MatchTo { get; init; }
        public Guid PlayerA { get; init; }
        public Guid PlayerB { get; init; }
    }

    private sealed class Expired
    {
        public Guid NodeId { get; init; }
        public int Round { get; init; }
        public int Slot { get; init; }
        public string Status { get; init; } = "";
        public Guid? MatchId { get; init; }
        public Guid PlayerA { get; init; }
        public Guid PlayerB { get; init; }
        public int? SeedA { get; init; }
        public int? SeedB { get; init; }
    }

    private sealed class Placed
    {
        public string UserId { get; init; } = "";
        public int Placement { get; init; }
    }
}
