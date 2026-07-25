using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Clover.Core.Games.Backgammon;

/// <summary>
/// A game in progress: the position, whose turn it is, and how it ended. Immutable — every transition
/// returns a new instance, so a caller can hold on to any earlier state (the transcript replay in
/// Phase 6's crash recovery depends on exactly that).
///
/// <para>This type deliberately knows nothing about clocks, stakes, connections or players' identities.
/// Those belong to the match, not the game; keeping them out is what lets the whole engine be tested
/// without a server, a database or a socket, and lets the Phase 4 verifier replay a finished match in a
/// browser from nothing but the transcript.</para>
/// </summary>
public sealed class BackgammonGame
{
    /// <summary>
    /// Bumped only for a change that alters the canonical byte stream. Every transcript ever written
    /// carries the version it was produced under, so an old match stays verifiable after a format change
    /// instead of silently failing — the same contract the draw engine keeps with <c>CanonicalVersion</c>.
    /// </summary>
    public const int CanonicalVersion = 1;

    public BoardState Board { get; }
    /// <summary>Whose turn it is. Meaningless once <see cref="IsOver"/> — kept as the side that moved last.</summary>
    public Side Turn { get; }
    /// <summary>Plies recorded so far. Also the <c>ply</c> column of the next transcript row.</summary>
    public int Ply { get; }
    public bool IsOver { get; }
    /// <summary>The winner, or null while the game is running.</summary>
    public Side? Winner { get; }
    /// <summary>How it ended, or null while the game is running.</summary>
    public BackgammonResult? Result { get; }

    private BackgammonGame(BoardState board, Side turn, int ply, bool isOver, Side? winner, BackgammonResult? result)
    {
        Board = board;
        Turn = turn;
        Ply = ply;
        IsOver = isOver;
        Winner = winner;
        Result = result;
    }

    /// <summary>A new game from the standard opening position, with <paramref name="first"/> on roll.</summary>
    public static BackgammonGame New(Side first = Side.A)
        => new(BoardState.Starting(), first, 0, false, null, null);

    /// <summary>Resume from an arbitrary position — used by tests, fixtures, and transcript replay.</summary>
    public static BackgammonGame From(BoardState board, Side turn, int ply = 0)
    {
        var (over, winner, result) = Evaluate(board);
        return new BackgammonGame(board, turn, ply, over, winner, result);
    }

    /* ───────────────────────── playing ───────────────────────── */

    /// <summary>Every legal complete play for <paramref name="dice"/> by the side on roll.</summary>
    public IReadOnlyList<TurnPlay> LegalPlays(DiceRoll dice)
        => IsOver ? [] : BackgammonRules.LegalPlays(Board, Turn, dice);

    /// <summary>The moves available now, given what has already been played this turn.</summary>
    public IReadOnlyList<CheckerMove> LegalNextMoves(DiceRoll dice, IReadOnlyList<CheckerMove> played)
        => IsOver ? [] : BackgammonRules.LegalNextMoves(Board, Turn, dice, played);

    /// <summary>
    /// Apply a complete turn and hand the dice to the opponent. Rejects an illegal play rather than
    /// clamping or repairing it: on a staked match the right answer to "the client sent something
    /// impossible" is to refuse it, never to guess what it meant.
    ///
    /// <para>When the play ends the game the turn is NOT passed — <see cref="Turn"/> keeps naming the
    /// side that just won, which is what a replay wants to show.</para>
    /// </summary>
    public BackgammonGame Play(DiceRoll dice, TurnPlay play)
    {
        if (IsOver) throw new InvalidOperationException("The game is over.");
        if (!BackgammonRules.IsLegalPlay(Board, Turn, dice, play))
            throw new InvalidOperationException($"Illegal play '{play.Canonical()}' for dice {dice.Canonical()}.");

        var next = Board.Apply(play, Turn);
        var (over, winner, result) = Evaluate(next);
        return new BackgammonGame(next, over ? Turn : Turn.Opponent(), Ply + 1, over, winner, result);
    }

    /// <summary>
    /// Play the roll when the caller does not care WHICH maximal play is chosen — it takes the first in
    /// the generator's deterministic order. For fixtures and the fuzz harness only; a real game always
    /// plays what the player chose.
    /// </summary>
    public BackgammonGame PlayFirstLegal(DiceRoll dice) => Play(dice, LegalPlays(dice)[0]);

    /* ───────────────────────── ending ───────────────────────── */

    /// <summary>
    /// Decide whether the position is a finished game and, if so, how badly. The distinction the rules
    /// draw is about what the LOSER managed:
    /// <list type="bullet">
    ///   <item>bore off at least one checker → <see cref="BackgammonResult.Normal"/>;</item>
    ///   <item>bore off none, but is clear of the bar and of the winner's home board → <see cref="BackgammonResult.Gammon"/>;</item>
    ///   <item>bore off none and still has a checker on the bar or in the winner's home board → <see cref="BackgammonResult.Backgammon"/>.</item>
    /// </list>
    /// The winner's home board is the loser's points 19–24 in their own numbering: the two home boards sit
    /// at opposite ends, so the loser's far quadrant IS the winner's home. Stating it relatively means
    /// this holds for both sides without a mirrored second branch.
    ///
    /// <para>v1 pays a flat pot and does not multiply for gammon — but the distinction is recorded from
    /// the first game, so turning multipliers on later is a payout decision, not a schema migration and a
    /// year of games that cannot say what they were.</para>
    /// </summary>
    private static (bool Over, Side? Winner, BackgammonResult? Result) Evaluate(BoardState board)
    {
        foreach (var side in new[] { Side.A, Side.B })
        {
            if (!board.HasBorneOffAll(side)) continue;

            var loser = side.Opponent();
            if (board.Off(loser) > 0) return (true, side, BackgammonResult.Normal);

            var trapped = board.Bar(loser) > 0;
            if (!trapped)
                for (var p = BoardState.PointCount - BoardState.HomeHigh + 1; p <= BoardState.PointCount; p++)
                    if (board.MyCount(p, loser) > 0) { trapped = true; break; }

            return (true, side, trapped ? BackgammonResult.Backgammon : BackgammonResult.Gammon);
        }
        return (false, null, null);
    }

    /* ───────────────────────── canonical serialization ───────────────────────── */

    /// <summary>
    /// The exact byte string this game state hashes to, and the value written to
    /// <c>game_moves.state_hash_after</c>.
    ///
    /// <para><c>v1|&lt;board&gt;|turn=a|ply=3|over=0</c>, with the result appended once the game is
    /// finished: <c>|winner=a|result=gammon</c>.</para>
    ///
    /// <para>Every field is an integer or a fixed lowercase token in invariant form. There are no floats,
    /// no timestamps and no locale-sensitive text anywhere in the stream — a hash that depends on the
    /// machine that computed it cannot be checked by a stranger's browser, which is the entire point of
    /// publishing it.</para>
    /// </summary>
    public string Canonical()
    {
        var sb = new StringBuilder();
        sb.Append('v').Append(CanonicalVersion.ToString(CultureInfo.InvariantCulture));
        sb.Append('|').Append(Board.Canonical());
        sb.Append("|turn=").Append(Turn.Token());
        sb.Append("|ply=").Append(Ply.ToString(CultureInfo.InvariantCulture));
        sb.Append("|over=").Append(IsOver ? '1' : '0');
        if (IsOver)
        {
            sb.Append("|winner=").Append(Winner!.Value.Token());
            sb.Append("|result=").Append(ResultToken(Result!.Value));
        }
        return sb.ToString();
    }

    /// <summary>SHA-256 of <see cref="Canonical"/>, lowercase hex — the transcript's per-ply state hash.</summary>
    public string StateHash() => Sha256Hex(Canonical());

    /// <summary>
    /// Rebuild a game from <see cref="Canonical"/>. Added in Phase 3, when a live match started keeping
    /// its state in <c>game_matches.state</c> and had to read it back on every reconnect and after every
    /// restart.
    ///
    /// <para>It is a READER only: it does not touch what <see cref="Canonical"/> emits, so no transcript
    /// already recorded can be invalidated by it. The alternative — parsing the engine's private format
    /// somewhere else — puts a second, unversioned understanding of the byte stream in the codebase,
    /// which is the exact failure the canonical contract exists to prevent.</para>
    ///
    /// <para><b>The ending is re-derived from the board and then checked against the text.</b> It would be
    /// easier to trust the <c>winner=</c>/<c>result=</c> fields, and that is precisely why not: those
    /// fields decide who is paid. Recomputing them from the position and refusing a string whose claimed
    /// result its own board does not support means a row edited in the database cannot hand anybody a
    /// win — the position has to actually be won.</para>
    /// </summary>
    public static BackgammonGame ParseCanonical(string canonical)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(canonical);
        var parts = canonical.Split('|');
        if (parts.Length < 2 || parts[0].Length < 2 || parts[0][0] != 'v')
            throw new FormatException("Missing canonical version prefix.");

        var version = int.Parse(parts[0][1..], CultureInfo.InvariantCulture);
        if (version != CanonicalVersion)
            throw new FormatException($"Canonical version {version} is not readable by this build (v{CanonicalVersion}).");

        // The board occupies every field up to `turn=`; splitting there rather than at a fixed index keeps
        // this correct if the board format ever grows a field. Mirrors parseGame() in backgammon-board.ts.
        var turnIndex = Array.FindIndex(parts, p => p.StartsWith("turn=", StringComparison.Ordinal));
        if (turnIndex < 0) throw new FormatException("Missing turn field.");

        var board = BoardState.ParseCanonical(string.Join('|', parts[1..turnIndex]));

        var tail = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var field in parts[turnIndex..])
        {
            var eq = field.IndexOf('=');
            if (eq < 0) throw new FormatException($"Malformed field '{field}'.");
            tail[field[..eq]] = field[(eq + 1)..];
        }

        var turn = ParseSide(tail.GetValueOrDefault("turn"));
        var ply = int.Parse(tail.GetValueOrDefault("ply") ?? "0", CultureInfo.InvariantCulture);
        var game = From(board, turn, ply);

        // Re-derived truth vs. what the string claims. Disagreement is corruption, not a rounding detail.
        var claimedOver = tail.GetValueOrDefault("over") == "1";
        if (claimedOver != game.IsOver)
            throw new FormatException($"Canonical claims over={(claimedOver ? 1 : 0)}, but the position says otherwise.");
        if (game.IsOver)
        {
            if (ParseSide(tail.GetValueOrDefault("winner")) != game.Winner)
                throw new FormatException("Canonical names a winner the position does not support.");
            if (tail.GetValueOrDefault("result") != ResultToken(game.Result!.Value))
                throw new FormatException("Canonical names a result the position does not support.");
        }
        return game;
    }

    private static Side ParseSide(string? token) => token switch
    {
        "a" => Side.A,
        "b" => Side.B,
        _ => throw new FormatException($"Unknown side token '{token}'."),
    };

    /// <summary>
    /// The canonical text of one recorded ply: what was rolled, what was played, and the resulting state
    /// hash. This is the line the Phase 4 verifier rebuilds from a <c>game_moves</c> row and compares.
    /// </summary>
    public static string CanonicalPly(int ply, Side side, DiceRoll dice, TurnPlay play, string stateHashAfter)
        => $"{ply.ToString(CultureInfo.InvariantCulture)}|{side.Token()}|{dice.Canonical()}|{play.Canonical()}|{stateHashAfter}";

    /// <summary>The tokens stored in <c>game_matches.result_kind</c> for engine-decided endings.</summary>
    public static string ResultToken(BackgammonResult result) => result switch
    {
        BackgammonResult.Normal => "normal",
        BackgammonResult.Gammon => "gammon",
        BackgammonResult.Backgammon => "backgammon",
        _ => throw new ArgumentOutOfRangeException(nameof(result)),
    };

    private static string Sha256Hex(string input)
        => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)));

    public override string ToString() => Canonical();
}
