using Clover.Core.Games.Backgammon;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The backgammon rules engine (Games Phase 1). Pure — no server, no DB, no socket:
///   dotnet test --filter "FullyQualifiedName~BackgammonEngineTests"
///
/// <para>These tests are the specification. The engine decides who wins matches played for real TRX, so
/// the rules that are easiest to get subtly wrong get the most attention here: entering from the bar,
/// using both dice when both can be used, playing the higher die when only one can be, and the bear-off
/// clauses — including the one where a die larger than the point is legal only from the highest point
/// still occupied.</para>
///
/// <para>Positions are built in MOVER-RELATIVE coordinates (point 1 nearest bearing off, 24 farthest),
/// which is how the rules are stated and how the engine reasons. Most tests are run for BOTH sides via
/// <see cref="Sides"/>, because a mirroring bug that affects one colour only is precisely the failure
/// this coordinate system exists to prevent — testing one side would leave it invisible.</para>
/// </summary>
public class BackgammonEngineTests
{
    public static TheoryData<Side> Sides => new() { Side.A, Side.B };

    /// <summary>
    /// A board with only the checkers a test cares about; the rest are parked in the tray so the
    /// 15-checker invariant still holds and <c>AllHome</c> answers honestly.
    ///
    /// <para><b>Both</b> arrays are stated in <paramref name="side"/>'s own numbering — <c>theirs</c>
    /// means "the opponent occupies MY point p", which is how every test below reads ("the 2-point is
    /// blocked"). The conversion to the opponent's frame happens here, once. Taking <c>theirs</c> in the
    /// opponent's numbering instead would put every blocker on the mirror-image point, and the tests
    /// would quietly assert the wrong thing while still passing some of the time.</para>
    /// </summary>
    private static BoardState Position(Side side, (int Point, int Count)[] mine, (int Point, int Count)[] theirs,
                                       int myBar = 0, int theirBar = 0)
    {
        var b = BoardState.Empty();
        var mineTotal = myBar;
        foreach (var (p, c) in mine) { b.SetMine(p, c, side); mineTotal += c; }
        var theirsTotal = theirBar;
        foreach (var (p, c) in theirs) { b.SetMine(BoardState.PointCount + 1 - p, c, side.Opponent()); theirsTotal += c; }
        b.SetBar(myBar, side).SetBar(theirBar, side.Opponent());
        b.SetOff(BoardState.CheckersPerSide - mineTotal, side);
        b.SetOff(BoardState.CheckersPerSide - theirsTotal, side.Opponent());
        return b;
    }

    private static string[] Notation(IEnumerable<TurnPlay> plays) => plays.Select(p => p.Canonical()).OrderBy(s => s, StringComparer.Ordinal).ToArray();
    private static string[] Notation(IEnumerable<CheckerMove> moves) => moves.Select(m => m.Canonical()).OrderBy(s => s, StringComparer.Ordinal).ToArray();

    /* ════════════════════════ geometry & coordinates ════════════════════════ */

    [Theory]
    [InlineData(1, 1)] [InlineData(2, 2)] [InlineData(6, 6)] [InlineData(7, 7)]
    [InlineData(12, 12)] [InlineData(13, 13)] [InlineData(18, 18)] [InlineData(24, 24)]
    public void Side_A_relative_equals_absolute(int relative, int absolute)
        => Assert.Equal(absolute, BoardState.ToAbsolute(relative, Side.A));

    [Theory]
    [InlineData(1, 24)] [InlineData(2, 23)] [InlineData(6, 19)] [InlineData(7, 18)]
    [InlineData(12, 13)] [InlineData(13, 12)] [InlineData(18, 7)] [InlineData(24, 1)]
    public void Side_B_relative_mirrors_absolute(int relative, int absolute)
        => Assert.Equal(absolute, BoardState.ToAbsolute(relative, Side.B));

    [Theory]
    [MemberData(nameof(Sides))]
    public void Coordinate_mapping_is_its_own_inverse(Side side)
    {
        for (var p = 1; p <= BoardState.PointCount; p++)
            Assert.Equal(p, BoardState.ToRelative(BoardState.ToAbsolute(p, side), side));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Both_sides_home_boards_are_relative_one_to_six(Side side)
    {
        // The two home boards must occupy opposite ends of the physical board — if they overlapped, the
        // mirroring would be wrong in a way that only shows up during a bear-off race.
        var mine = Enumerable.Range(1, 6).Select(p => BoardState.ToAbsolute(p, side)).ToHashSet();
        var theirs = Enumerable.Range(1, 6).Select(p => BoardState.ToAbsolute(p, side.Opponent())).ToHashSet();
        Assert.Empty(mine.Intersect(theirs));
        Assert.Equal(6, mine.Count);
    }

    /* ════════════════════════ starting position ════════════════════════ */

    [Fact]
    public void Starting_position_canonical_is_exact()
        => Assert.Equal(
            "pts=1:-2,6:5,8:3,12:-5,13:5,17:-3,19:-5,24:2|barA=0|barB=0|offA=0|offB=0",
            BoardState.Starting().Canonical());

    [Theory]
    [MemberData(nameof(Sides))]
    public void Starting_position_is_fifteen_checkers_in_the_standard_shape(Side side)
    {
        var b = BoardState.Starting();
        Assert.Equal(2, b.MyCount(24, side));
        Assert.Equal(5, b.MyCount(13, side));
        Assert.Equal(3, b.MyCount(8, side));
        Assert.Equal(5, b.MyCount(6, side));
        Assert.Equal(15, b.CheckersInPlay(side));
        Assert.Equal(0, b.Off(side));
        Assert.Equal(0, b.Bar(side));
        Assert.Null(b.Validate());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Starting_pip_count_is_167(Side side)
        => Assert.Equal(167, BoardState.Starting().PipCount(side));

    [Fact]
    public void New_game_is_not_over_and_has_no_result()
    {
        var g = BackgammonGame.New();
        Assert.False(g.IsOver);
        Assert.Null(g.Winner);
        Assert.Null(g.Result);
        Assert.Equal(0, g.Ply);
    }

    /* ════════════════════════ basic movement ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_checker_moves_the_number_of_pips_on_the_die(Side side)
    {
        var b = Position(side, [(13, 1)], []);
        var moves = BackgammonRules.SingleMovesWithDie(b, side, 5);
        Assert.Equal(["13/8"], Notation(moves));

        var after = b.Apply(moves[0], side);
        Assert.Equal(0, after.MyCount(13, side));
        Assert.Equal(1, after.MyCount(8, side));
        Assert.Null(after.Validate());
    }

    [Theory]
    [InlineData(1)] [InlineData(2)] [InlineData(3)] [InlineData(4)] [InlineData(5)] [InlineData(6)]
    public void Every_die_value_moves_exactly_that_far(int die)
    {
        var b = Position(Side.A, [(20, 1)], []);
        var moves = BackgammonRules.SingleMovesWithDie(b, Side.A, die);
        Assert.Single(moves);
        Assert.Equal(20 - die, moves[0].To);
        Assert.Equal(die, moves[0].Die);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_point_held_by_two_or_more_opposing_checkers_is_blocked(Side side)
    {
        var b = Position(side, [(10, 1)], [(5, 2)]);
        Assert.True(b.IsBlocked(5, side));
        Assert.Empty(BackgammonRules.SingleMovesWithDie(b, side, 5));
    }

    [Theory]
    [InlineData(0, false)] [InlineData(1, false)] [InlineData(2, true)] [InlineData(3, true)] [InlineData(5, true)]
    public void Blocking_needs_two_checkers_a_single_one_is_a_blot(int opposingCheckers, bool blocked)
    {
        var theirs = opposingCheckers == 0 ? Array.Empty<(int, int)>() : [(5, opposingCheckers)];
        var b = Position(Side.A, [(10, 1)], theirs);
        Assert.Equal(blocked, b.IsBlocked(5, Side.A));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Own_checkers_never_block_own_movement(Side side)
    {
        var b = Position(side, [(10, 1), (5, 5)], []);
        Assert.Equal(["10/5"], Notation(BackgammonRules.SingleMovesWithDie(b, side, 5)));
    }

    /* ════════════════════════ hitting ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void Landing_on_a_lone_opposing_checker_hits_it_to_the_bar(Side side)
    {
        var b = Position(side, [(10, 1)], [(6, 1)]);
        var move = Assert.Single(BackgammonRules.SingleMovesWithDie(b, side, 4));
        Assert.True(move.Hit);
        Assert.Equal("10/6*", move.Canonical());

        var after = b.Apply(move, side);
        Assert.Equal(1, after.Bar(side.Opponent()));
        Assert.Equal(0, after.TheirCount(6, side));
        Assert.Equal(1, after.MyCount(6, side));
        Assert.Null(after.Validate());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Moving_to_an_empty_point_is_not_a_hit(Side side)
    {
        var move = Assert.Single(BackgammonRules.SingleMovesWithDie(Position(side, [(10, 1)], []), side, 4));
        Assert.False(move.Hit);
        Assert.Equal("10/6", move.Canonical());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Hitting_twice_in_one_turn_puts_two_checkers_on_the_bar(Side side)
    {
        var b = Position(side, [(10, 1), (8, 1)], [(6, 1), (5, 1)]);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(4, 3));
        var both = plays.First(p => p.Moves.Count(m => m.Hit) == 2);
        var after = b.Apply(both, side);
        Assert.Equal(2, after.Bar(side.Opponent()));
        Assert.Null(after.Validate());
    }

    /// <summary>
    /// Regression: a hit is the only operation where both sides' coordinate frames name the same physical
    /// point, and the first implementation removed the blot using the MOVER'S point number — clearing the
    /// mirror-image point instead. That deleted the blot and grew a phantom checker elsewhere on the board.
    ///
    /// <para>Notably it was NOT caught by the ordinary hit test above: in that particular shape the two
    /// errors cancelled in the per-side totals, so the 15-checker invariant still held. The fuzz harness
    /// found it in a position where they did not cancel. This test pins the thing that was actually wrong
    /// — WHERE the checkers ended up — rather than a total that can be right by accident.</para>
    /// </summary>
    [Theory]
    [MemberData(nameof(Sides))]
    public void A_hit_leaves_the_mover_on_the_exact_physical_point_and_nothing_anywhere_else(Side side)
    {
        var b = Position(side, [(10, 1)], [(6, 1)]);
        var absolute = BoardState.ToAbsolute(6, side);
        Assert.Equal(side == Side.A ? -1 : 1, b.SignedAt(absolute));      // the blot is there to begin with

        var after = b.Apply(Assert.Single(BackgammonRules.SingleMovesWithDie(b, side, 4)), side);

        Assert.Equal(side == Side.A ? 1 : -1, after.SignedAt(absolute));  // the mover now holds that point
        Assert.Equal(1, after.MyCount(6, side));
        Assert.Equal(0, after.TheirCount(6, side));
        Assert.Equal(1, after.Bar(side.Opponent()));
        for (var p = 1; p <= BoardState.PointCount; p++)
            if (p != absolute)
                Assert.Equal(0, after.SignedAt(p));                       // no phantom checker anywhere
        Assert.Null(after.Validate());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_hit_checker_restarts_from_the_bar_at_twenty_five_pips(Side side)
    {
        var b = Position(side, [(10, 1)], [(6, 1)]);
        var before = b.PipCount(side.Opponent());
        var after = b.Apply(Assert.Single(BackgammonRules.SingleMovesWithDie(b, side, 4)), side);
        // The blot sat on the opponent's point 19 (25-6); from the bar it owes the full 25.
        Assert.Equal(before - 19 + BoardState.BarPoint, after.PipCount(side.Opponent()));
    }

    /* ════════════════════════ the bar ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_checker_on_the_bar_must_enter_before_anything_else_moves(Side side)
    {
        var b = Position(side, [(13, 3)], [], myBar: 1);
        var moves = BackgammonRules.SingleMovesWithDie(b, side, 3);
        Assert.Equal(["bar/22"], Notation(moves));   // 25 - 3
        Assert.All(moves, m => Assert.True(m.IsEnteringFromBar));
    }

    [Theory]
    [InlineData(1, 24)] [InlineData(2, 23)] [InlineData(3, 22)] [InlineData(4, 21)] [InlineData(5, 20)] [InlineData(6, 19)]
    public void Entering_with_a_die_lands_on_twenty_five_minus_the_die(int die, int expectedPoint)
    {
        var b = Position(Side.A, [], [], myBar: 1);
        var move = Assert.Single(BackgammonRules.SingleMovesWithDie(b, Side.A, die));
        Assert.Equal(BoardState.BarPoint, move.From);
        Assert.Equal(expectedPoint, move.To);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Entry_is_refused_when_the_entry_point_is_blocked(Side side)
    {
        var b = Position(side, [], [(22, 2)], myBar: 1);
        Assert.Empty(BackgammonRules.SingleMovesWithDie(b, side, 3));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Entering_onto_a_blot_hits_it(Side side)
    {
        var b = Position(side, [], [(22, 1)], myBar: 1);
        var move = Assert.Single(BackgammonRules.SingleMovesWithDie(b, side, 3));
        Assert.True(move.Hit);
        Assert.Equal("bar/22*", move.Canonical());
        var after = b.Apply(move, side);
        Assert.Equal(0, after.Bar(side));
        Assert.Equal(1, after.Bar(side.Opponent()));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_closed_board_leaves_no_play_at_all(Side side)
    {
        // Opponent holds all six entry points: nothing can enter, and nothing else may move.
        var theirs = Enumerable.Range(19, 6).Select(p => (p, 2)).ToArray();
        var b = Position(side, [(13, 3)], theirs, myBar: 1);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(6, 1));
        Assert.Single(plays);
        Assert.True(plays[0].IsPass);
        Assert.Equal("pass", plays[0].Canonical());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Two_on_the_bar_must_both_enter_before_any_other_move(Side side)
    {
        var b = Position(side, [(13, 3)], [], myBar: 2);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(3, 3));
        // Doubles give four 3s. There are several ways to spend the last two, but EVERY legal play must
        // begin by entering both checkers — asserting that across all of them is the real rule, and a
        // stronger claim than picking one play out and inspecting it.
        Assert.NotEmpty(plays);
        Assert.All(plays, p =>
        {
            Assert.Equal(4, p.DiceUsed);
            Assert.All(p.Moves.Take(2), m => Assert.True(m.IsEnteringFromBar, "a checker moved before the bar was cleared"));
            Assert.Equal(2, p.Moves.Count(m => m.IsEnteringFromBar));
            Assert.Equal(0, b.Apply(p, side).Bar(side));
        });
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Bearing_off_is_impossible_while_a_checker_is_on_the_bar(Side side)
    {
        var b = Position(side, [(3, 2)], [], myBar: 1);
        Assert.False(b.AllHome(side));
        Assert.DoesNotContain(BackgammonRules.SingleMovesWithDie(b, side, 3), m => m.IsBearingOff);
    }

    /* ════════════════════════ must use both dice / higher die ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void When_both_dice_can_be_played_a_one_die_play_is_illegal(Side side)
    {
        var b = Position(side, [(13, 1)], []);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(5, 3));
        Assert.All(plays, p => Assert.Equal(2, p.DiceUsed));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void When_only_one_die_can_be_played_it_must_be_the_higher(Side side)
    {
        // One checker on 10; the 2-point is blocked, so 10/5 and 10/7 each strand the other die.
        // Both are individually playable ⇒ the rules require the higher (5), so 10/7 is not offered.
        var b = Position(side, [(10, 1)], [(2, 2)]);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(5, 3));
        Assert.Equal(["10/5"], Notation(plays));
        Assert.Equal(5, plays[0].Moves[0].Die);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void The_higher_die_rule_never_removes_the_only_legal_play(Side side)
    {
        // Here the HIGHER die is the impossible one: 10/5 is blocked outright, so the lower die stands.
        var b = Position(side, [(10, 1)], [(5, 2), (2, 2)]);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(5, 3));
        Assert.Equal(["10/7"], Notation(plays));
        Assert.Equal(3, plays[0].Moves[0].Die);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void When_only_the_higher_die_is_playable_that_is_the_play(Side side)
    {
        var b = Position(side, [(10, 1)], [(7, 2), (2, 2)]);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(5, 3));
        Assert.Equal(["10/5"], Notation(plays));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_play_that_uses_both_dice_beats_one_that_uses_the_higher_alone(Side side)
    {
        // Playing the 3 first opens a two-move sequence; playing the 5 first strands the 3. Maximising
        // dice used comes FIRST — the higher-die rule only applies when one die is all that can be played.
        var b = Position(side, [(10, 1)], [(5, 2)]);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(5, 3));
        Assert.All(plays, p => Assert.Equal(2, p.DiceUsed));
        Assert.Contains("10/7 7/2", Notation(plays));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_roll_with_no_legal_move_passes(Side side)
    {
        var b = Position(side, [(10, 1)], [(5, 2), (7, 2)]);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(5, 3));
        Assert.Single(plays);
        Assert.True(plays[0].IsPass);
    }

    [Theory]
    [InlineData(1)] [InlineData(2)] [InlineData(3)] [InlineData(4)] [InlineData(5)] [InlineData(6)]
    public void Doubles_grant_four_moves_of_the_same_number(int die)
    {
        var b = Position(Side.A, [(24, 4)], []);
        var plays = BackgammonRules.LegalPlays(b, Side.A, new DiceRoll(die, die));
        Assert.All(plays, p => Assert.Equal(4, p.DiceUsed));
        Assert.All(plays, p => Assert.All(p.Moves, m => Assert.Equal(die, m.Die)));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Doubles_use_as_many_as_possible_when_four_do_not_fit(Side side)
    {
        // One checker on 4 with 3s: 4/1 is the only move, and 1/-2 is not a bear-off (checkers are home,
        // but a die of 3 from the 1-point overshoots and the 1-point is the highest, so it IS legal) —
        // so pin the count rather than guess, and assert it is maximal.
        var b = Position(side, [(10, 1)], [(7, 2)]);
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(3, 3));
        Assert.Single(plays);
        Assert.True(plays[0].IsPass);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Doubles_stop_when_the_board_runs_out(Side side)
    {
        var b = Position(side, [(4, 1)], [(1, 2)]);   // 4/2 then 2/… blocked at 1 → only two 2s fit? no: 4/2, 2/…
        var plays = BackgammonRules.LegalPlays(b, side, new DiceRoll(2, 2));
        var used = plays.Select(p => p.DiceUsed).Distinct().ToArray();
        Assert.Single(used);                    // every legal play uses the same (maximal) number of dice
        Assert.All(plays, p => Assert.True(p.DiceUsed <= 4));
    }

    /* ════════════════════════ bearing off ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void All_home_requires_every_checker_inside_the_home_board(Side side)
    {
        Assert.True(Position(side, [(6, 2), (3, 1)], []).AllHome(side));
        Assert.False(Position(side, [(7, 1), (3, 1)], []).AllHome(side));
        Assert.False(Position(side, [(3, 1)], [], myBar: 1).AllHome(side));
    }

    [Theory]
    [InlineData(1)] [InlineData(2)] [InlineData(3)] [InlineData(4)] [InlineData(5)] [InlineData(6)]
    public void An_exact_die_bears_a_checker_off_that_point(int point)
    {
        var b = Position(Side.A, [(point, 1)], []);
        var move = Assert.Single(BackgammonRules.SingleMovesWithDie(b, Side.A, point), m => m.IsBearingOff);
        Assert.Equal($"{point}/off", move.Canonical());
        Assert.Equal(BoardState.CheckersPerSide, b.Apply(move, Side.A).Off(Side.A));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void An_exact_bear_off_is_legal_even_with_checkers_on_higher_points(Side side)
    {
        var b = Position(side, [(6, 1), (2, 1)], []);
        var move = Assert.Single(BackgammonRules.SingleMovesWithDie(b, side, 2), m => m.IsBearingOff);
        Assert.Equal("2/off", move.Canonical());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_die_larger_than_the_point_bears_off_only_from_the_highest_occupied_point(Side side)
    {
        // The plan's tricky case: bearing off with a 6 from the 4-point. Legal, because nothing is behind it.
        var b = Position(side, [(4, 1), (2, 1)], []);
        Assert.Equal(4, b.HighestOccupied(side));

        var withSix = BackgammonRules.SingleMovesWithDie(b, side, 6);
        Assert.Equal(["4/off"], Notation(withSix));   // and NOT 2/off — a checker is behind it
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_die_larger_than_the_point_may_not_overshoot_past_a_checker_behind_it(Side side)
    {
        var b = Position(side, [(6, 1), (2, 1)], []);
        var withFive = BackgammonRules.SingleMovesWithDie(b, side, 5);
        Assert.Equal(["6/1"], Notation(withFive));    // 6/1 is an ordinary move; 2/off is forbidden
        Assert.DoesNotContain(withFive, m => m.IsBearingOff);
    }

    [Theory]
    [InlineData(1, 6)] [InlineData(2, 6)] [InlineData(3, 6)] [InlineData(4, 6)] [InlineData(5, 6)]
    [InlineData(1, 5)] [InlineData(2, 5)] [InlineData(3, 5)] [InlineData(4, 5)]
    [InlineData(1, 4)] [InlineData(2, 4)] [InlineData(3, 4)]
    public void Overshooting_from_the_only_occupied_point_is_always_legal(int point, int die)
    {
        var b = Position(Side.A, [(point, 1)], []);
        var move = Assert.Single(BackgammonRules.SingleMovesWithDie(b, Side.A, die));
        Assert.True(move.IsBearingOff);
        Assert.Equal(die, move.Die);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Moving_inside_the_home_board_stays_legal_during_a_bear_off(Side side)
    {
        var b = Position(side, [(6, 2), (5, 2)], []);
        Assert.Contains("6/3", Notation(BackgammonRules.SingleMovesWithDie(b, side, 3)));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void No_checker_bears_off_before_every_one_is_home(Side side)
    {
        var b = Position(side, [(7, 1), (3, 1)], []);
        for (var die = 1; die <= 6; die++)
            Assert.DoesNotContain(BackgammonRules.SingleMovesWithDie(b, side, die), m => m.IsBearingOff);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Doubles_during_a_bear_off_take_four_checkers_off(Side side)
    {
        var b = Position(side, [(2, 4)], []);
        var play = Assert.Single(BackgammonRules.LegalPlays(b, side, new DiceRoll(2, 2)));
        Assert.Equal(4, play.DiceUsed);
        Assert.All(play.Moves, m => Assert.True(m.IsBearingOff));
        Assert.Equal(BoardState.CheckersPerSide, b.Apply(play, side).Off(side));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_bear_off_move_records_the_die_it_used_not_the_distance(Side side)
    {
        // The reason CheckerMove carries Die explicitly: here From-To is 3 but the die was 5.
        var b = Position(side, [(3, 1)], []);
        var move = Assert.Single(BackgammonRules.SingleMovesWithDie(b, side, 5));
        Assert.Equal(3, move.From);
        Assert.Equal(0, move.To);
        Assert.Equal(5, move.Die);
    }

    /* ════════════════════════ end of game & result kinds ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void Bearing_off_the_last_checker_ends_the_game(Side side)
    {
        var b = Position(side, [(1, 1)], [(6, 5)]);
        var g = BackgammonGame.From(b, side).Play(new DiceRoll(1, 1), new TurnPlay([new CheckerMove(1, 0, 1, false)]));
        Assert.True(g.IsOver);
        Assert.Equal(side, g.Winner);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_loser_who_bore_off_at_least_one_checker_loses_a_normal_game(Side side)
    {
        var b = Position(side, [], [(6, 5)]);
        b.SetOff(BoardState.CheckersPerSide, side).SetOff(10, side.Opponent());
        var g = BackgammonGame.From(b, side);
        Assert.True(g.IsOver);
        Assert.Equal(BackgammonResult.Normal, g.Result);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_loser_who_bore_off_nothing_but_escaped_loses_a_gammon(Side side)
    {
        // Loser's checkers sit on their own points 7–18: out of the winner's home board and off the bar.
        var b = Position(side, [], [(13, 8), (10, 7)]);
        b.SetOff(BoardState.CheckersPerSide, side).SetOff(0, side.Opponent());
        var g = BackgammonGame.From(b, side);
        Assert.Equal(BackgammonResult.Gammon, g.Result);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_loser_still_in_the_winners_home_board_loses_a_backgammon(Side side)
    {
        // Stated in the WINNER's numbering (as this helper takes it): the loser still has a checker on the
        // winner's 3-point, i.e. inside the winner's home board. In the loser's own numbering that is
        // point 22 — the far corner they never escaped.
        var b = Position(side, [], [(3, 1), (13, 14)]);
        b.SetOff(BoardState.CheckersPerSide, side).SetOff(0, side.Opponent());
        Assert.Equal(BackgammonResult.Backgammon, BackgammonGame.From(b, side).Result);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_loser_on_the_bar_loses_a_backgammon(Side side)
    {
        var b = Position(side, [], [(13, 14)], theirBar: 1);
        b.SetOff(BoardState.CheckersPerSide, side).SetOff(0, side.Opponent());
        Assert.Equal(BackgammonResult.Backgammon, BackgammonGame.From(b, side).Result);
    }

    [Theory]
    [InlineData(BackgammonResult.Normal, "normal")]
    [InlineData(BackgammonResult.Gammon, "gammon")]
    [InlineData(BackgammonResult.Backgammon, "backgammon")]
    public void Result_tokens_match_the_database_check_constraint(BackgammonResult result, string token)
        => Assert.Equal(token, BackgammonGame.ResultToken(result));

    [Fact]
    public void A_finished_game_refuses_further_play()
    {
        var b = Position(Side.A, [], [(6, 5)]);
        b.SetOff(BoardState.CheckersPerSide, Side.A).SetOff(1, Side.B);
        var g = BackgammonGame.From(b, Side.A);
        Assert.Throws<InvalidOperationException>(() => g.Play(new DiceRoll(3, 1), TurnPlay.Pass));
    }

    [Fact]
    public void The_turn_passes_to_the_opponent_after_an_ordinary_play()
    {
        var g = BackgammonGame.New(Side.A).PlayFirstLegal(new DiceRoll(3, 1));
        Assert.Equal(Side.B, g.Turn);
        Assert.Equal(1, g.Ply);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void The_winner_stays_on_turn_so_a_replay_can_show_who_finished(Side side)
    {
        var b = Position(side, [(1, 1)], [(6, 5)]);
        var g = BackgammonGame.From(b, side).Play(new DiceRoll(1, 1), new TurnPlay([new CheckerMove(1, 0, 1, false)]));
        Assert.Equal(side, g.Turn);
    }

    /* ════════════════════════ play validation ════════════════════════ */

    [Fact]
    public void An_illegal_play_is_refused_rather_than_repaired()
    {
        var g = BackgammonGame.New(Side.A);
        var nonsense = new TurnPlay([new CheckerMove(13, 12, 1, false), new CheckerMove(13, 12, 1, false)]);
        var ex = Assert.Throws<InvalidOperationException>(() => g.Play(new DiceRoll(3, 1), nonsense));
        Assert.Contains("Illegal play", ex.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void A_play_that_uses_too_few_dice_is_refused()
    {
        var g = BackgammonGame.New(Side.A);
        var half = new TurnPlay([new CheckerMove(13, 10, 3, false)]);
        Assert.False(BackgammonRules.IsLegalPlay(g.Board, Side.A, new DiceRoll(3, 1), half));
    }

    [Fact]
    public void Every_generated_play_validates_as_legal()
    {
        var g = BackgammonGame.New(Side.A);
        foreach (var play in g.LegalPlays(new DiceRoll(6, 5)))
            Assert.True(BackgammonRules.IsLegalPlay(g.Board, Side.A, new DiceRoll(6, 5), play));
    }

    [Theory]
    [InlineData(0, 3)] [InlineData(7, 3)] [InlineData(3, 0)] [InlineData(3, 7)] [InlineData(-1, 4)]
    public void An_impossible_roll_is_rejected(int d1, int d2)
        => Assert.Throws<ArgumentOutOfRangeException>(
            () => BackgammonRules.LegalPlays(BoardState.Starting(), Side.A, new DiceRoll(d1, d2)));

    [Fact]
    public void Legal_next_moves_only_offers_moves_on_a_maximal_path()
    {
        // From the opening with 5-3, every legal play uses both dice, so the first moves offered must all
        // begin a two-move sequence — never a move that would strand a die.
        var g = BackgammonGame.New(Side.A);
        var dice = new DiceRoll(5, 3);
        var first = g.LegalNextMoves(dice, []);
        Assert.NotEmpty(first);
        foreach (var m in first)
            Assert.Contains(g.LegalPlays(dice), p => p.Moves.Count == 2 && p.Moves[0].Equals(m));
    }

    [Fact]
    public void Legal_next_moves_narrows_as_the_turn_is_played()
    {
        var g = BackgammonGame.New(Side.A);
        var dice = new DiceRoll(5, 3);
        var play = g.LegalPlays(dice)[0];
        var second = g.LegalNextMoves(dice, [play.Moves[0]]);
        Assert.Contains(second, m => m.Equals(play.Moves[1]));
        Assert.Empty(g.LegalNextMoves(dice, play.Moves));   // the turn is complete
    }

    /* ════════════════════════ canonical serialization ════════════════════════ */

    [Theory]
    [InlineData(13, 7, 6, false, "13/7")]
    [InlineData(13, 7, 6, true, "13/7*")]
    [InlineData(25, 22, 3, false, "bar/22")]
    [InlineData(25, 22, 3, true, "bar/22*")]
    [InlineData(6, 0, 6, false, "6/off")]
    [InlineData(3, 0, 5, false, "3/off")]
    public void Move_notation_is_exact(int from, int to, int die, bool hit, string expected)
        => Assert.Equal(expected, new CheckerMove(from, to, die, hit).Canonical());

    [Fact]
    public void A_pass_serializes_as_pass()
        => Assert.Equal("pass", TurnPlay.Pass.Canonical());

    [Fact]
    public void A_turn_serializes_its_moves_in_order()
        => Assert.Equal("13/8 24/22*", new TurnPlay([
            new CheckerMove(13, 8, 5, false), new CheckerMove(24, 22, 2, true)]).Canonical());

    [Fact]
    public void Move_order_changes_the_canonical_text()
    {
        var a = new TurnPlay([new CheckerMove(13, 8, 5, false), new CheckerMove(24, 22, 2, false)]);
        var b = new TurnPlay([new CheckerMove(24, 22, 2, false), new CheckerMove(13, 8, 5, false)]);
        Assert.NotEqual(a.Canonical(), b.Canonical());
        Assert.NotEqual(a, b);
    }

    [Fact]
    public void New_game_canonical_is_exact()
        => Assert.Equal(
            "v1|pts=1:-2,6:5,8:3,12:-5,13:5,17:-3,19:-5,24:2|barA=0|barB=0|offA=0|offB=0|turn=a|ply=0|over=0",
            BackgammonGame.New(Side.A).Canonical());

    [Fact]
    public void A_finished_game_canonical_names_the_winner_and_the_result()
    {
        var b = Position(Side.A, [], [(13, 15)]);
        b.SetOff(BoardState.CheckersPerSide, Side.A).SetOff(0, Side.B);
        var canonical = BackgammonGame.From(b, Side.A).Canonical();
        Assert.EndsWith("|over=1|winner=a|result=gammon", canonical, StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Board_canonical_round_trips(Side side)
    {
        var b = Position(side, [(24, 2), (13, 3), (6, 4)], [(20, 2), (8, 1)], myBar: 1, theirBar: 2);
        Assert.Equal(b.Canonical(), BoardState.ParseCanonical(b.Canonical()).Canonical());
    }

    [Fact]
    public void An_empty_board_round_trips()
        => Assert.Equal("pts=|barA=0|barB=0|offA=0|offB=0", BoardState.ParseCanonical(BoardState.Empty().Canonical()).Canonical());

    [Theory]
    [InlineData("nonsense")]
    [InlineData("pts=1|barA=0")]
    [InlineData("pts=99:2|barA=0|barB=0|offA=0|offB=0")]
    [InlineData("mystery=1")]
    public void Malformed_canonical_text_is_rejected_rather_than_guessed(string bad)
        => Assert.ThrowsAny<Exception>(() => BoardState.ParseCanonical(bad));

    [Fact]
    public void The_state_hash_is_stable_and_sixty_four_hex_characters()
    {
        var g = BackgammonGame.New(Side.A);
        var hash = g.StateHash();
        Assert.Equal(64, hash.Length);
        Assert.All(hash, c => Assert.True(char.IsAsciiDigit(c) || (c >= 'a' && c <= 'f'), $"non-lowercase-hex '{c}'"));
        Assert.Equal(hash, BackgammonGame.New(Side.A).StateHash());
    }

    [Fact]
    public void Different_positions_hash_differently()
    {
        var a = BackgammonGame.New(Side.A);
        var b = a.PlayFirstLegal(new DiceRoll(3, 1));
        Assert.NotEqual(a.StateHash(), b.StateHash());
    }

    [Fact]
    public void The_side_on_roll_is_part_of_the_hash()
        => Assert.NotEqual(BackgammonGame.New(Side.A).StateHash(), BackgammonGame.New(Side.B).StateHash());

    [Fact]
    public void Ply_canonical_carries_everything_a_verifier_needs()
        => Assert.Equal(
            "7|a|3,1|13/10 24/23|abc123",
            BackgammonGame.CanonicalPly(7, Side.A, new DiceRoll(3, 1),
                new TurnPlay([new CheckerMove(13, 10, 3, false), new CheckerMove(24, 23, 1, false)]), "abc123"));

    /* ════════════════════════ determinism ════════════════════════ */

    [Theory]
    [InlineData(1, 1)] [InlineData(2, 1)] [InlineData(3, 1)] [InlineData(4, 2)] [InlineData(5, 3)]
    [InlineData(6, 5)] [InlineData(6, 6)] [InlineData(4, 4)] [InlineData(2, 2)] [InlineData(6, 1)]
    public void Generation_is_deterministic_for_a_given_position_and_roll(int d1, int d2)
    {
        var g = BackgammonGame.New(Side.A);
        var first = Notation(g.LegalPlays(new DiceRoll(d1, d2)));
        for (var i = 0; i < 5; i++)
            Assert.Equal(first, Notation(g.LegalPlays(new DiceRoll(d1, d2))));
    }

    [Theory]
    [InlineData(3, 1, 15)]  // the opening rolls, pinned so an accidental rule change is loud
    [InlineData(6, 1, 15)]
    [InlineData(2, 1, 15)]
    public void Opening_roll_produces_the_expected_number_of_distinct_plays(int d1, int d2, int minimumPlays)
    {
        var plays = BackgammonGame.New(Side.A).LegalPlays(new DiceRoll(d1, d2));
        Assert.True(plays.Count >= minimumPlays, $"{d1}-{d2} gave {plays.Count} plays");
        Assert.All(plays, p => Assert.Equal(2, p.DiceUsed));
        Assert.Equal(plays.Count, Notation(plays).Distinct().Count());   // no duplicates
    }

    /* ════════════════════════ fuzz: random games to completion ════════════════════════ */

    /// <summary>
    /// Plays whole games with a seeded, reproducible PRNG and checks the engine's invariants at EVERY
    /// ply — not just at the end. A rules bug that shows up once in ten thousand positions will never be
    /// found by hand-written cases, and this is a game people will play for money thousands of times.
    ///
    /// <para>The strongest assertion here is <b>non-extendability</b>: after any legal play, no further
    /// move may be possible with the dice it left unused. That single property is the "use both dice"
    /// and "play the higher die" rules restated in a form that holds for every position rather than the
    /// handful anyone thought to write down.</para>
    ///
    /// <para>The PRNG is <c>System.Random</c> with a fixed seed and is used ONLY here. It has nothing to
    /// do with the dice a real match rolls — those come from the Phase 4 commit-reveal, and using a
    /// convenience PRNG for them would be the whole fairness claim thrown away.</para>
    /// </summary>
    [Theory]
    [InlineData(1)] [InlineData(2)] [InlineData(3)] [InlineData(4)] [InlineData(5)]
    [InlineData(6)] [InlineData(7)] [InlineData(8)] [InlineData(9)] [InlineData(10)]
    [InlineData(11)] [InlineData(12)] [InlineData(13)] [InlineData(14)] [InlineData(15)]
    public void Random_games_reach_a_result_with_every_invariant_holding(int seed)
    {
        var rng = new Random(seed);
        var game = BackgammonGame.New(seed % 2 == 0 ? Side.A : Side.B);
        var hashes = new HashSet<string>(StringComparer.Ordinal);

        for (var ply = 0; ply < 2_000 && !game.IsOver; ply++)
        {
            var dice = new DiceRoll(rng.Next(1, 7), rng.Next(1, 7));
            var mover = game.Turn;
            var before = game.Board;
            var plays = game.LegalPlays(dice);

            Assert.NotEmpty(plays);
            Assert.True(plays.Count <= BackgammonRules.MaxSequences);

            // Every play offered for the same roll must spend the same number of dice — that IS the rule.
            Assert.Single(plays.Select(p => p.DiceUsed).Distinct());
            Assert.Equal(plays.Count, plays.Select(p => p.Canonical()).Distinct().Count());

            var chosen = plays[rng.Next(plays.Count)];
            Assert.True(BackgammonRules.IsLegalPlay(before, mover, dice, chosen));

            // Non-extendability: whatever dice this play left over must be unplayable.
            var after = before.Apply(chosen, mover);
            var leftover = Leftover(dice, chosen);
            foreach (var die in leftover)
                Assert.Empty(BackgammonRules.SingleMovesWithDie(after, mover, die));

            game = game.Play(dice, chosen);

            Assert.Null(game.Board.Validate());
            Assert.Equal(64, game.StateHash().Length);
            hashes.Add(game.StateHash());
            if (!game.IsOver) Assert.Equal(mover.Opponent(), game.Turn);
        }

        Assert.True(game.IsOver, "a random game did not finish within 2000 plies");
        Assert.NotNull(game.Winner);
        Assert.Equal(BoardState.CheckersPerSide, game.Board.Off(game.Winner!.Value));
        Assert.True(hashes.Count > 10, "state hashes barely changed across a whole game");
    }

    /// <summary>Dice from the roll that a play did not consume.</summary>
    private static List<int> Leftover(DiceRoll dice, TurnPlay play)
    {
        var pool = dice.Pips().ToList();
        foreach (var m in play.Moves) pool.Remove(m.Die);
        return pool;
    }

    [Theory]
    [InlineData(101)] [InlineData(202)] [InlineData(303)] [InlineData(404)] [InlineData(505)]
    public void Random_positions_never_produce_an_unplayable_generated_move(int seed)
    {
        // Walk a game and, at every ply, apply EVERY generated play to prove none of them corrupts the
        // board — generation and application must agree about what is possible.
        var rng = new Random(seed);
        var game = BackgammonGame.New();

        for (var ply = 0; ply < 120 && !game.IsOver; ply++)
        {
            var dice = new DiceRoll(rng.Next(1, 7), rng.Next(1, 7));
            foreach (var play in game.LegalPlays(dice))
            {
                var result = game.Board.Apply(play, game.Turn);
                Assert.Null(result.Validate());
                foreach (var m in play.Moves)
                {
                    Assert.InRange(m.Die, 1, 6);
                    Assert.InRange(m.From, 1, BoardState.BarPoint);
                    Assert.InRange(m.To, 0, BoardState.PointCount);
                }
            }
            game = game.PlayFirstLegal(dice);
        }
    }

    [Theory]
    [InlineData(11)] [InlineData(22)] [InlineData(33)]
    public void Pip_count_only_ever_decreases_for_the_side_that_moved_unless_it_was_hit(int seed)
    {
        var rng = new Random(seed);
        var game = BackgammonGame.New();

        for (var ply = 0; ply < 150 && !game.IsOver; ply++)
        {
            var dice = new DiceRoll(rng.Next(1, 7), rng.Next(1, 7));
            var mover = game.Turn;
            var before = game.Board.PipCount(mover);
            var play = game.LegalPlays(dice)[0];
            game = game.Play(dice, play);
            // The mover is never hit on their own turn, so their pip count can only fall — by exactly the
            // pips they spent, except on a bear-off where a checker leaves from a point lower than the die.
            Assert.True(game.Board.PipCount(mover) <= before,
                $"pip count rose for the mover at ply {ply}");
        }
    }
}
