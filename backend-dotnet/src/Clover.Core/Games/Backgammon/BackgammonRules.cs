namespace Clover.Core.Games.Backgammon;

/// <summary>
/// Legal move generation — the rules of backgammon, and the only authority on what a player may do.
/// Pure and deterministic: same position + same dice ⇒ same set of plays, in the same order.
///
/// <para><b>The whole turn is generated, not one move at a time, and that is the design decision that
/// makes the hard rules fall out instead of being special-cased.</b> Backgammon says you must use both
/// dice if any legal sequence uses both; if only one can be played you must play the higher. Those are
/// not properties of a single move — a move that looks fine can strand the other die. So the generator
/// enumerates every sequence of moves the roll permits, keeps only the longest, and then, when the
/// longest is a single die, keeps only those playing the higher one. Two filters, and every "must use
/// both" case the rulebook lists is covered, including the ones nobody thinks to test.</para>
///
/// <para>Interactive play is served from the same source of truth: <see cref="LegalNextMoves"/> returns
/// the next moves of the maximal sequences that begin with what the player has already done. A move that
/// leads only to a shorter sequence is therefore never offered, so a player cannot walk into a position
/// where the engine has to take a move back.</para>
/// </summary>
public static class BackgammonRules
{
    /// <summary>
    /// Guard against a pathological blow-up in the sequence search. Real backgammon positions produce
    /// thousands of sequences at most (doubles with many spare checkers are the worst case); this ceiling
    /// exists so a bug can never turn one turn into an unbounded computation on a live game server. It is
    /// far above any real position — the fuzz harness asserts it is never approached.
    /// </summary>
    public const int MaxSequences = 20_000;

    /// <summary>
    /// Every legal complete play for this roll. Always non-empty: when nothing can be moved the single
    /// result is <see cref="TurnPlay.Pass"/>, because "you lose your turn" is an outcome of the rules, not
    /// an absence of one, and the transcript must record it as a ply like any other.
    /// </summary>
    public static IReadOnlyList<TurnPlay> LegalPlays(BoardState board, Side side, DiceRoll dice)
    {
        if (!dice.IsValid) throw new ArgumentOutOfRangeException(nameof(dice), $"Dice must be 1–6, got {dice}.");

        var sequences = new List<List<CheckerMove>>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        Search(board, side, Counts(dice), [], sequences, seen);

        if (sequences.Count == 0) return [TurnPlay.Pass];

        // Filter 1 — "use as many dice as you can". Anything shorter than the best is illegal, not merely
        // unwise, so it is removed rather than ranked.
        var maxUsed = sequences.Max(s => s.Count);
        var best = sequences.Where(s => s.Count == maxUsed).ToList();

        // Filter 2 — "if only one number can be played, play the larger". Applies only to a non-double
        // roll that yields exactly one move: on a double both dice are the same number, so there is
        // nothing to choose between.
        if (maxUsed == 1 && !dice.IsDouble)
        {
            var withHigh = best.Where(s => s[0].Die == dice.High).ToList();
            if (withHigh.Count > 0) best = withHigh;
        }

        return best.Select(s => new TurnPlay(s)).ToList();
    }

    /// <summary>
    /// The moves a player may make RIGHT NOW, having already played <paramref name="played"/> this turn.
    /// Computed from the maximal plays of the whole roll, so every option offered is on a path that uses
    /// the maximum number of dice.
    ///
    /// <para><paramref name="turnStartBoard"/> is the position as it was when the dice were rolled, not
    /// the current one — the maximal-usage rule is a property of the turn, and judging it from a partially
    /// played position is exactly how an engine ends up permitting a move that strands a die.</para>
    /// </summary>
    public static IReadOnlyList<CheckerMove> LegalNextMoves(
        BoardState turnStartBoard, Side side, DiceRoll dice, IReadOnlyList<CheckerMove> played)
    {
        var plays = LegalPlays(turnStartBoard, side, dice);
        var next = new List<CheckerMove>();
        var seen = new HashSet<string>(StringComparer.Ordinal);

        foreach (var play in plays)
        {
            if (play.Moves.Count <= played.Count) continue;
            var matches = true;
            for (var i = 0; i < played.Count; i++)
                if (!play.Moves[i].Equals(played[i])) { matches = false; break; }
            if (!matches) continue;

            var candidate = play.Moves[played.Count];
            if (seen.Add(candidate.Canonical())) next.Add(candidate);
        }
        return next;
    }

    /// <summary>
    /// Is this exact sequence of moves a legal complete play for the roll? The check a server performs
    /// before writing a ply: the client proposes, and this is the only thing that decides.
    /// </summary>
    public static bool IsLegalPlay(BoardState board, Side side, DiceRoll dice, TurnPlay play)
        => LegalPlays(board, side, dice).Any(p => p.Equals(play));

    /// <summary>
    /// The single moves available with one specific die value, ignoring the rest of the turn. Exposed for
    /// the UI's drag hints and for tests; it is NOT the legality authority, because on its own it cannot
    /// know whether a move strands the other die. Use <see cref="LegalNextMoves"/> to decide anything.
    /// </summary>
    public static IReadOnlyList<CheckerMove> SingleMovesWithDie(BoardState board, Side side, int die)
    {
        var moves = new List<CheckerMove>();
        AddSingleMoves(board, side, die, moves);
        return moves;
    }

    /* ───────────────────────── the search ───────────────────────── */

    /// <summary>Dice available to spend, as a value → remaining-count map (a double contributes four).</summary>
    private static Dictionary<int, int> Counts(DiceRoll dice)
    {
        var counts = new Dictionary<int, int>(2);
        foreach (var d in dice.Pips())
            counts[d] = counts.TryGetValue(d, out var c) ? c + 1 : 1;
        return counts;
    }

    /// <summary>
    /// Depth-first over every ordering of the dice, recording only the LEAVES — positions from which no
    /// further move is possible. A sequence that could be extended is by definition not maximal, so
    /// recording only leaves loses nothing and keeps the result set small. Dead ends that used fewer dice
    /// than another branch are recorded too, and the caller's max filter discards them.
    /// </summary>
    private static void Search(
        BoardState board, Side side, Dictionary<int, int> remaining,
        List<CheckerMove> current, List<List<CheckerMove>> results, HashSet<string> seen)
    {
        if (results.Count >= MaxSequences) return;

        var extended = false;
        // Iterate die VALUES in a fixed order so the generated list is deterministic across runs — a
        // dictionary's enumeration order is not a contract, and this output is hashed downstream.
        foreach (var die in remaining.Keys.OrderBy(k => k).ToList())
        {
            if (remaining[die] <= 0) continue;

            var moves = new List<CheckerMove>();
            AddSingleMoves(board, side, die, moves);
            if (moves.Count == 0) continue;

            extended = true;
            remaining[die]--;
            foreach (var move in moves)
            {
                current.Add(move);
                Search(board.Apply(move, side), side, remaining, current, results, seen);
                current.RemoveAt(current.Count - 1);
                if (results.Count >= MaxSequences) { remaining[die]++; return; }
            }
            remaining[die]++;
        }

        if (!extended && current.Count > 0)
        {
            // De-duplicate identical sequences reached by different die orderings (a 3 then a 1 that moves
            // two different checkers is one play however the search stumbled onto it). Order is preserved
            // in the key, because two orderings that hit different blots really are different plays.
            var key = string.Join(" ", current.Select(m => m.Canonical()));
            if (seen.Add(key)) results.Add([.. current]);
        }
    }

    /// <summary>
    /// Every legal move of a single checker with one die, from this exact position. This is where the
    /// rulebook's clauses live; everything above is composition.
    /// </summary>
    private static void AddSingleMoves(BoardState board, Side side, int die, List<CheckerMove> into)
    {
        // ── the bar comes first, and alone ──
        // With a checker on the bar nothing else may move, so this returns instead of falling through.
        // Entering with die d lands on point 25-d — the same p-d arithmetic as any move, because the bar
        // is numbered 25.
        if (board.Bar(side) > 0)
        {
            var entry = BoardState.BarPoint - die;
            if (!board.IsBlocked(entry, side))
                into.Add(new CheckerMove(BoardState.BarPoint, entry, die, board.TheirCount(entry, side) == 1));
            return;
        }

        var allHome = board.AllHome(side);
        var highest = allHome ? board.HighestOccupied(side) : 0;

        for (var from = 1; from <= BoardState.PointCount; from++)
        {
            if (board.MyCount(from, side) == 0) continue;
            var to = from - die;

            if (to >= 1)
            {
                // An ordinary move, including moves inside the home board during a bear-off.
                if (!board.IsBlocked(to, side))
                    into.Add(new CheckerMove(from, to, die, board.TheirCount(to, side) == 1));
                continue;
            }

            // ── bearing off ──
            if (!allHome) continue;   // every checker must be home, and none on the bar

            if (to == BoardState.OffPoint)
            {
                // Exact: the die equals the point number. Always legal once all checkers are home.
                into.Add(new CheckerMove(from, BoardState.OffPoint, die, false));
            }
            else if (from == highest)
            {
                // Overshoot: the die is larger than the point. Legal only from the HIGHEST occupied point
                // — with a checker further back you must move that one instead. Testing `from == highest`
                // rather than "no checker above" is the same condition stated once, and it cannot drift
                // out of step with itself.
                into.Add(new CheckerMove(from, BoardState.OffPoint, die, false));
            }
        }
    }
}
