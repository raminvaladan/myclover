using System.Globalization;
using System.Text;

namespace Clover.Core.Games.Backgammon;

/// <summary>
/// A backgammon position: 24 points, both bars, both trays. Pure data plus the rules of *geometry* —
/// where a checker is and what moving it does. Which moves are LEGAL lives in <see cref="BackgammonRules"/>.
///
/// <para><b>Storage is absolute; every rule is written in mover-relative terms.</b> The array holds one
/// signed count per point, numbered 1–24 in side A's direction: positive counts are A's checkers,
/// negative are B's. A moves 24 → 1 and bears off from 1–6; B moves 1 → 24 and bears off from 19–24.</para>
///
/// <para>Nothing outside this class ever indexes that array. Rules code asks for
/// <see cref="MyCount"/>/<see cref="TheirCount"/> at a point numbered <i>from the mover's own home</i>,
/// where 1 is always the point nearest bearing off and 24 always the farthest. The whole of backgammon
/// then has ONE direction — a checker on point <c>p</c> moving <c>d</c> lands on <c>p - d</c> for both
/// players — so every rule below is written once instead of twice, mirrored. Writing them twice is the
/// classic way to end up with a bear-off that is subtly wrong for exactly one colour, in a game that
/// settles real money.</para>
///
/// <para>The mapping is the single line <see cref="ToAbsolute"/>: A's relative <c>p</c> is absolute
/// <c>p</c>; B's relative <c>p</c> is absolute <c>25 - p</c>.</para>
///
/// Mutable, with <see cref="Clone"/>, because move generation explores thousands of positions per turn;
/// every public operation that changes the board returns a new instance.
/// </summary>
public sealed class BoardState
{
    public const int PointCount = 24;
    public const int CheckersPerSide = 15;
    /// <summary>Pseudo-point a checker enters FROM. Entering with die <c>d</c> is <c>25 - d</c>, which is
    /// the same arithmetic as any other move — that is why the bar is numbered 25 rather than special-cased.</summary>
    public const int BarPoint = 25;
    /// <summary>Pseudo-point a checker bears off TO — likewise <c>p - d</c> falling to 0 or below.</summary>
    public const int OffPoint = 0;
    /// <summary>The home board is relative points 1–6, for both sides.</summary>
    public const int HomeHigh = 6;

    private readonly sbyte[] _points;   // [1..24] absolute; >0 = A's checkers, <0 = B's. [0] unused.
    private readonly int[] _bar;        // indexed by (int)Side
    private readonly int[] _off;

    private BoardState(sbyte[] points, int[] bar, int[] off)
    {
        _points = points;
        _bar = bar;
        _off = off;
    }

    /// <summary>An empty board — every checker off. Useful for building test positions explicitly.</summary>
    public static BoardState Empty() => new(new sbyte[PointCount + 1], [0, 0], [0, 0]);

    /// <summary>
    /// The standard opening position: 2 on the 24-point, 5 on the 13, 3 on the 8, 5 on the 6 — stated
    /// once in mover-relative terms and applied to both sides, so it cannot be mirrored wrongly.
    /// </summary>
    public static BoardState Starting()
    {
        var b = Empty();
        foreach (var side in new[] { Side.A, Side.B })
        {
            b.SetMine(24, 2, side);
            b.SetMine(13, 5, side);
            b.SetMine(8, 3, side);
            b.SetMine(6, 5, side);
        }
        return b;
    }

    public BoardState Clone() => new((sbyte[])_points.Clone(), (int[])_bar.Clone(), (int[])_off.Clone());

    /* ───────────────────────── coordinates ───────────────────────── */

    /// <summary>Mover-relative point → absolute point. The only place the two coordinate systems meet.</summary>
    public static int ToAbsolute(int relativePoint, Side side)
        => side == Side.A ? relativePoint : PointCount + 1 - relativePoint;

    /// <summary>Absolute point → the given side's relative numbering. Its own inverse.</summary>
    public static int ToRelative(int absolutePoint, Side side) => ToAbsolute(absolutePoint, side);

    /* ───────────────────────── reading ───────────────────────── */

    /// <summary>How many of <paramref name="side"/>'s checkers sit on their own point <paramref name="relativePoint"/>.</summary>
    public int MyCount(int relativePoint, Side side)
    {
        int v = _points[ToAbsolute(relativePoint, side)];
        return side == Side.A ? Math.Max(v, 0) : Math.Max(-v, 0);
    }

    /// <summary>How many of the OPPONENT's checkers sit on <paramref name="side"/>'s point <paramref name="relativePoint"/>.</summary>
    public int TheirCount(int relativePoint, Side side)
    {
        int v = _points[ToAbsolute(relativePoint, side)];
        return side == Side.A ? Math.Max(-v, 0) : Math.Max(v, 0);
    }

    public int Bar(Side side) => _bar[(int)side];
    public int Off(Side side) => _off[(int)side];

    /// <summary>Signed count at an ABSOLUTE point (positive = A). For serialization and tests only.</summary>
    public int SignedAt(int absolutePoint) => _points[absolutePoint];

    /// <summary>
    /// True when a landing is blocked: the opponent holds the point with two or more checkers. Exactly
    /// one opponent checker is a blot — legal to land on, and it is hit.
    /// </summary>
    public bool IsBlocked(int relativePoint, Side side) => TheirCount(relativePoint, side) >= 2;

    /// <summary>
    /// Every one of this side's checkers is home (relative 1–6) or already borne off, and none is on the
    /// bar. The precondition for bearing off at all.
    /// </summary>
    public bool AllHome(Side side)
    {
        if (Bar(side) > 0) return false;
        for (var p = HomeHigh + 1; p <= PointCount; p++)
            if (MyCount(p, side) > 0) return false;
        return true;
    }

    /// <summary>
    /// The highest-numbered relative point this side still occupies, or 0 if none. During a bear-off this
    /// is the point the "you may bear off from a lower point only when nothing is behind it" rule tests.
    /// </summary>
    public int HighestOccupied(Side side)
    {
        for (var p = PointCount; p >= 1; p--)
            if (MyCount(p, side) > 0) return p;
        return 0;
    }

    /// <summary>Checkers still in play (on the board or the bar) — the trays hold the rest.</summary>
    public int CheckersInPlay(Side side)
    {
        var total = Bar(side);
        for (var p = 1; p <= PointCount; p++) total += MyCount(p, side);
        return total;
    }

    /// <summary>Total pips this side must still travel to bear everything off. Not a rule — a UI/metric read.</summary>
    public int PipCount(Side side)
    {
        var pips = Bar(side) * BarPoint;
        for (var p = 1; p <= PointCount; p++) pips += MyCount(p, side) * p;
        return pips;
    }

    public bool HasBorneOffAll(Side side) => Off(side) >= CheckersPerSide;

    /* ───────────────────────── building (tests, fixtures, deserialization) ───────────────────────── */

    /// <summary>
    /// Place exactly <paramref name="count"/> of <paramref name="side"/>'s checkers on their relative point,
    /// clearing whatever was there. Mutates in place — used only while constructing a position.
    /// </summary>
    public BoardState SetMine(int relativePoint, int count, Side side)
    {
        if (relativePoint is < 1 or > PointCount) throw new ArgumentOutOfRangeException(nameof(relativePoint));
        if (count is < 0 or > CheckersPerSide) throw new ArgumentOutOfRangeException(nameof(count));
        _points[ToAbsolute(relativePoint, side)] = (sbyte)(side == Side.A ? count : -count);
        return this;
    }

    public BoardState SetBar(int count, Side side)
    {
        _bar[(int)side] = count;
        return this;
    }

    public BoardState SetOff(int count, Side side)
    {
        _off[(int)side] = count;
        return this;
    }

    /* ───────────────────────── applying a move ───────────────────────── */

    /// <summary>
    /// Apply one checker move and return the resulting board. The caller is responsible for legality —
    /// <see cref="BackgammonRules"/> only ever hands over moves it generated, and this method is what the
    /// generator itself uses to explore. It does enforce the physical preconditions (a checker must be
    /// where the move says it is) so a malformed move fails loudly instead of corrupting the position.
    /// </summary>
    public BoardState Apply(CheckerMove move, Side side)
    {
        var next = Clone();
        next.ApplyInPlace(move, side);
        return next;
    }

    internal void ApplyInPlace(CheckerMove move, Side side)
    {
        // lift the checker
        if (move.IsEnteringFromBar)
        {
            if (_bar[(int)side] <= 0) throw new InvalidOperationException("No checker on the bar to enter.");
            _bar[(int)side]--;
        }
        else
        {
            if (MyCount(move.From, side) <= 0)
                throw new InvalidOperationException($"No checker of side {side} on point {move.From}.");
            Add(move.From, -1, side);
        }

        // set it down
        if (move.IsBearingOff)
        {
            _off[(int)side]++;
            return;
        }

        // ⚠️ This is the ONE place where both sides' coordinate frames name the same physical point, and
        // therefore the one place a relative point number must not be passed around loosely. Resolve the
        // destination to an ABSOLUTE point once and use it for both checkers: the mover's point `t` is the
        // opponent's point `25 - t`, so removing the blot with the MOVER's number clears a different point
        // — deleting one checker and leaving a phantom on the board. The fuzz harness caught exactly that
        // ("side A has 14 checkers, expected 15") on the first run; hand-written cases had not.
        var abs = ToAbsolute(move.To, side);

        var opponents = TheirCount(move.To, side);
        if (opponents >= 2) throw new InvalidOperationException($"Point {move.To} is blocked by {opponents} opposing checkers.");
        if (opponents == 1)
        {
            // A hit: the blot goes to the opponent's bar. Clear the point before landing on it, so the
            // signed representation never has to hold two colours at once.
            AddAbsolute(abs, -1, side.Opponent());
            _bar[(int)side.Opponent()]++;
        }
        AddAbsolute(abs, 1, side);
    }

    /// <summary>Apply a whole turn in order, returning the resulting board.</summary>
    public BoardState Apply(TurnPlay play, Side side)
    {
        var next = Clone();
        foreach (var m in play.Moves) next.ApplyInPlace(m, side);
        return next;
    }

    private void Add(int relativePoint, int delta, Side side)
        => AddAbsolute(ToAbsolute(relativePoint, side), delta, side);

    /// <summary>Change one side's checker count at an ABSOLUTE point. The sign convention lives here alone.</summary>
    private void AddAbsolute(int absolutePoint, int delta, Side side)
        => _points[absolutePoint] = (sbyte)(_points[absolutePoint] + (side == Side.A ? delta : -delta));

    /* ───────────────────────── invariants ───────────────────────── */

    /// <summary>
    /// The properties that must hold after every legal move, checked every ply by the fuzz harness:
    /// each side owns exactly 15 checkers, no point holds both colours, and no count is negative.
    /// Returns null when the position is sound, or the reason it is not.
    /// </summary>
    public string? Validate()
    {
        foreach (var side in new[] { Side.A, Side.B })
        {
            var total = CheckersInPlay(side) + Off(side);
            if (total != CheckersPerSide)
                return $"side {side} has {total} checkers, expected {CheckersPerSide}";
            if (Bar(side) < 0) return $"side {side} has a negative bar count";
            if (Off(side) < 0) return $"side {side} has a negative off count";
        }
        for (var p = 1; p <= PointCount; p++)
        {
            var v = _points[p];
            if (Math.Abs((int)v) > CheckersPerSide)
                return $"absolute point {p} holds {Math.Abs((int)v)} checkers";
        }
        // "No point holds both colours" is structural here rather than checked: a single signed count
        // cannot represent a mixed point at all. It is stated so the guarantee is not lost if the
        // representation is ever changed to two arrays.
        return null;
    }

    /* ───────────────────────── canonical serialization ───────────────────────── */

    /// <summary>
    /// The exact byte string a position hashes to. Absolute point order, only occupied points listed, one
    /// signed count each, then the bars and trays — every field an integer in invariant form, no floats,
    /// no locale, nothing optional.
    ///
    /// <para>Example (opening position):
    /// <c>pts=1:-2,6:5,8:3,12:-5,13:5,17:-3,19:-5,24:2|barA=0|barB=0|offA=0|offB=0</c></para>
    ///
    /// <para>This is a public contract, not an implementation detail: the Phase 4 TypeScript verifier
    /// reproduces it character for character, and any edit invalidates every transcript already recorded
    /// under the old text. The same discipline as <c>ProvablyFairDraw.Canonical</c> ↔ <c>draw-verify.ts</c>,
    /// for the same reason — a hash that two languages compute differently proves nothing.</para>
    /// </summary>
    public string Canonical()
    {
        var sb = new StringBuilder();
        sb.Append("pts=");
        var first = true;
        for (var p = 1; p <= PointCount; p++)
        {
            var v = _points[p];
            if (v == 0) continue;
            if (!first) sb.Append(',');
            first = false;
            sb.Append(p.ToString(CultureInfo.InvariantCulture)).Append(':').Append(((int)v).ToString(CultureInfo.InvariantCulture));
        }
        sb.Append("|barA=").Append(_bar[(int)Side.A].ToString(CultureInfo.InvariantCulture));
        sb.Append("|barB=").Append(_bar[(int)Side.B].ToString(CultureInfo.InvariantCulture));
        sb.Append("|offA=").Append(_off[(int)Side.A].ToString(CultureInfo.InvariantCulture));
        sb.Append("|offB=").Append(_off[(int)Side.B].ToString(CultureInfo.InvariantCulture));
        return sb.ToString();
    }

    /// <summary>
    /// Rebuild a board from <see cref="Canonical"/>. Round-tripping is asserted by the test suite: a
    /// serializer the verifier cannot invert is a serializer nobody can check.
    /// </summary>
    public static BoardState ParseCanonical(string canonical)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(canonical);
        var board = Empty();
        foreach (var field in canonical.Split('|'))
        {
            var eq = field.IndexOf('=');
            if (eq < 0) throw new FormatException($"Malformed field '{field}'.");
            var key = field[..eq];
            var value = field[(eq + 1)..];
            switch (key)
            {
                case "pts":
                    if (value.Length == 0) break;
                    foreach (var entry in value.Split(','))
                    {
                        var colon = entry.IndexOf(':');
                        if (colon < 0) throw new FormatException($"Malformed point '{entry}'.");
                        var abs = int.Parse(entry[..colon], CultureInfo.InvariantCulture);
                        var count = int.Parse(entry[(colon + 1)..], CultureInfo.InvariantCulture);
                        if (abs is < 1 or > PointCount) throw new FormatException($"Point {abs} out of range.");
                        board._points[abs] = (sbyte)count;
                    }
                    break;
                case "barA": board._bar[(int)Side.A] = int.Parse(value, CultureInfo.InvariantCulture); break;
                case "barB": board._bar[(int)Side.B] = int.Parse(value, CultureInfo.InvariantCulture); break;
                case "offA": board._off[(int)Side.A] = int.Parse(value, CultureInfo.InvariantCulture); break;
                case "offB": board._off[(int)Side.B] = int.Parse(value, CultureInfo.InvariantCulture); break;
                default: throw new FormatException($"Unknown field '{key}'.");
            }
        }
        return board;
    }

    public override string ToString() => Canonical();
}
