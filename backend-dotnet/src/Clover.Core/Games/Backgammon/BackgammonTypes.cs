using System.Text;

namespace Clover.Core.Games.Backgammon;

/// <summary>
/// The two seats at the table. <see cref="Side.A"/> is <c>game_matches.player_a</c> (the challenger),
/// <see cref="Side.B"/> is <c>player_b</c> — the same letters the transcript stores in
/// <c>game_moves.side</c>, so a row read out of the database maps to an engine value without a lookup.
/// </summary>
public enum Side : byte { A = 0, B = 1 }

public static class SideExtensions
{
    public static Side Opponent(this Side side) => side == Side.A ? Side.B : Side.A;

    /// <summary>The lowercase token used in canonical strings and in <c>game_moves.side</c>.</summary>
    public static string Token(this Side side) => side == Side.A ? "a" : "b";
}

/// <summary>
/// How a game ended, as the ENGINE sees it. Deliberately narrower than the database's
/// <c>game_matches.result_kind</c>: <c>timeout</c>, <c>resign</c>, <c>forfeit_abandon</c> and
/// <c>void</c> are match-level facts owned by the clock, the players and the admin queue — the engine
/// has no opinion about them and must not grow one. It reports only what the board can prove.
/// </summary>
public enum BackgammonResult
{
    /// <summary>The loser bore off at least one checker.</summary>
    Normal,
    /// <summary>The loser bore off nothing, but has escaped the winner's home board and the bar.</summary>
    Gammon,
    /// <summary>The loser bore off nothing AND still has a checker on the bar or in the winner's home board.</summary>
    Backgammon,
}

/// <summary>
/// One roll of the two dice, as rolled. Order is preserved rather than normalised: the Phase 4
/// commit-reveal derives <c>(d1, d2)</c> in that order from the seed, so a verifier that re-derives the
/// roll compares against what was recorded, not against a tidied-up version of it.
/// </summary>
public readonly record struct DiceRoll(int D1, int D2)
{
    public bool IsDouble => D1 == D2;
    public int High => Math.Max(D1, D2);
    public int Low => Math.Min(D1, D2);

    public bool IsValid => D1 is >= 1 and <= 6 && D2 is >= 1 and <= 6;

    /// <summary>
    /// The dice available to spend this turn: two values normally, <b>four</b> on a double.
    /// </summary>
    public IReadOnlyList<int> Pips() => IsDouble ? [D1, D1, D1, D1] : [D1, D2];

    public string Canonical() => $"{D1},{D2}";

    public override string ToString() => Canonical();
}

/// <summary>
/// One checker moving once, in the MOVER'S OWN coordinates (see <see cref="BoardState"/>): points run
/// 1–24 with 1 nearest to bearing off, <see cref="BoardState.BarPoint"/> (25) means "entering from the
/// bar" and <see cref="BoardState.OffPoint"/> (0) means "borne off".
///
/// <para><see cref="Die"/> is stored rather than derived from <c>From - To</c>, because on a bear-off
/// with a larger die than the point number those two disagree: a checker on point 3 borne off with a 5
/// has <c>From-To = 3</c> and <c>Die = 5</c>. Deriving it would silently record the wrong die in the
/// transcript exactly where the rules are subtlest.</para>
/// </summary>
public readonly record struct CheckerMove(int From, int To, int Die, bool Hit)
{
    public bool IsEnteringFromBar => From == BoardState.BarPoint;
    public bool IsBearingOff => To == BoardState.OffPoint;

    /// <summary>
    /// Standard backgammon notation: <c>13/7</c>, <c>bar/22</c>, <c>6/off</c>, and <c>*</c> for a hit
    /// (<c>8/5*</c>). This exact text goes into the canonical stream, so the TypeScript verifier built
    /// in Phase 4 must emit it character for character.
    /// </summary>
    public string Canonical()
    {
        var from = IsEnteringFromBar ? "bar" : From.ToString(System.Globalization.CultureInfo.InvariantCulture);
        var to = IsBearingOff ? "off" : To.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return Hit ? $"{from}/{to}*" : $"{from}/{to}";
    }

    public override string ToString() => Canonical();
}

/// <summary>
/// A complete turn: every checker move made with one roll, in the order they were made.
///
/// <para>Order is part of the identity, not a presentation detail. The same two moves played in the
/// other order can hit a different blot — or be illegal — so two plays with the same moves in different
/// sequences are different plays and hash differently.</para>
///
/// <para>An empty play is a legal, ordinary outcome: the roll had no legal move and the turn passes.</para>
/// </summary>
public sealed class TurnPlay : IEquatable<TurnPlay>
{
    public static readonly TurnPlay Pass = new([]);

    public IReadOnlyList<CheckerMove> Moves { get; }

    public TurnPlay(IReadOnlyList<CheckerMove> moves) => Moves = moves;

    public int DiceUsed => Moves.Count;
    public bool IsPass => Moves.Count == 0;

    /// <summary>Space-separated move notation, or <c>pass</c> when the roll was unplayable.</summary>
    public string Canonical()
    {
        if (Moves.Count == 0) return "pass";
        var sb = new StringBuilder();
        for (var i = 0; i < Moves.Count; i++)
        {
            if (i > 0) sb.Append(' ');
            sb.Append(Moves[i].Canonical());
        }
        return sb.ToString();
    }

    /// <summary>Value equality by canonical text — two plays are the same play iff they serialize alike.</summary>
    public bool Equals(TurnPlay? other) => other is not null && Canonical() == other.Canonical();
    public override bool Equals(object? obj) => obj is TurnPlay p && Equals(p);
    public override int GetHashCode() => Canonical().GetHashCode(StringComparison.Ordinal);
    public override string ToString() => Canonical();
}
