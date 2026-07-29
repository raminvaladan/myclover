using Clover.Core.Games.Backgammon;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Match scoring — several games played to a target (match play, Phase 2):
///   dotnet test --filter "FullyQualifiedName~BackgammonMatchScoreTests"
///
/// <para>What is under test is not the rules of backgammon — <see cref="BackgammonEngineTests"/> owns
/// those — but the arithmetic of a SERIES: what a game is worth, when a match is decided, and that a
/// match to one point behaves exactly as this platform behaved before any of this existed.</para>
/// </summary>
public class BackgammonMatchScoreTests
{
    public static TheoryData<Side> Sides => new() { Side.A, Side.B };

    /* ══════════════════ the inert case: a match to 1 point is what we already shipped ══════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_one_point_match_is_decided_by_a_single_game(Side winner)
    {
        var score = BackgammonMatchScore.New(BackgammonMatchScore.SingleGame);
        Assert.False(score.IsMatchPlay);
        Assert.False(score.IsOver);
        Assert.Null(score.Winner);

        var after = score.Award(winner, BackgammonResult.Normal);

        Assert.True(after.IsOver);
        Assert.Equal(winner, after.Winner);
        Assert.Equal(1, after.Of(winner));
        Assert.Equal(0, after.Of(winner.Opponent()));
    }

    [Fact]
    public void A_one_point_match_is_over_however_the_game_ended()
    {
        // Gammon and backgammon are worth more, but "more than enough" is still over — and the score
        // records what was played rather than a clamped 1.
        foreach (var result in new[] { BackgammonResult.Normal, BackgammonResult.Gammon, BackgammonResult.Backgammon })
        {
            var after = BackgammonMatchScore.New(1).Award(Side.A, result);
            Assert.True(after.IsOver);
            Assert.Equal(Side.A, after.Winner);
            Assert.Equal(BackgammonMatchScore.PointsFor(result), after.ScoreA);
        }
    }

    /* ════════════════════════════════ what a game is worth ════════════════════════════════ */

    [Theory]
    [InlineData(BackgammonResult.Normal, 1)]
    [InlineData(BackgammonResult.Gammon, 2)]
    [InlineData(BackgammonResult.Backgammon, 3)]
    public void A_game_is_worth_one_two_or_three_points(BackgammonResult result, int expected)
        => Assert.Equal(expected, BackgammonMatchScore.PointsFor(result));

    [Theory]
    [InlineData(BackgammonResult.Normal, 2, 2)]
    [InlineData(BackgammonResult.Normal, 64, 64)]
    [InlineData(BackgammonResult.Gammon, 4, 8)]
    [InlineData(BackgammonResult.Backgammon, 8, 24)]
    [InlineData(BackgammonResult.Backgammon, 64, 192)]
    public void The_cube_multiplies_those_points(BackgammonResult result, int cube, int expected)
        => Assert.Equal(expected, BackgammonMatchScore.PointsFor(result, cube));

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(4)]
    [InlineData(8)]
    [InlineData(16)]
    [InlineData(32)]
    [InlineData(64)]
    public void Every_face_the_cube_actually_has_is_accepted(int cube)
        => Assert.Equal(cube, BackgammonMatchScore.PointsFor(BackgammonResult.Normal, cube));

    [Theory]
    [InlineData(0)]
    [InlineData(-2)]
    [InlineData(3)]
    [InlineData(6)]
    [InlineData(128)]
    public void A_cube_value_no_legal_double_could_produce_is_refused(int cube)
    {
        // Not a face and not the centred 1 ⇒ it did not come from doubling, and this multiplier decides
        // what a game is worth. Refused rather than rounded to the nearest face.
        Assert.Throws<ArgumentOutOfRangeException>(
            () => BackgammonMatchScore.PointsFor(BackgammonResult.Normal, cube));
        Assert.Throws<ArgumentOutOfRangeException>(
            () => BackgammonMatchScore.New(5).Award(Side.A, BackgammonResult.Normal, cube));
    }

    /* ═══════════════════════════════ playing a match through ═══════════════════════════════ */

    [Fact]
    public void A_five_point_match_reaching_exactly_five_is_over_there()
    {
        // 1 + 2 + 1 + 1 to A, with B taking one game in between: the worked example from the plan.
        var s = BackgammonMatchScore.New(5);
        s = s.Award(Side.A, BackgammonResult.Normal);        // 1–0
        Assert.False(s.IsOver);
        s = s.Award(Side.B, BackgammonResult.Gammon);        // 1–2
        Assert.False(s.IsOver);
        s = s.Award(Side.A, BackgammonResult.Normal);        // 2–2
        s = s.Award(Side.A, BackgammonResult.Gammon);        // 4–2
        Assert.False(s.IsOver);
        Assert.Equal(1, s.PointsToWin(Side.A));
        Assert.Equal(3, s.PointsToWin(Side.B));

        s = s.Award(Side.A, BackgammonResult.Normal);        // 5–2

        Assert.True(s.IsOver);
        Assert.Equal(Side.A, s.Winner);
        Assert.Equal(5, s.ScoreA);
        Assert.Equal(2, s.ScoreB);
        Assert.Equal(0, s.PointsToWin(Side.A));
        Assert.Equal(5, s.GameIndex);   // five games were played
    }

    [Fact]
    public void A_gammon_may_carry_the_score_past_the_target_and_that_is_not_clamped()
    {
        var s = BackgammonMatchScore.New(5)
            .Award(Side.A, BackgammonResult.Normal)
            .Award(Side.A, BackgammonResult.Normal)
            .Award(Side.A, BackgammonResult.Normal)
            .Award(Side.A, BackgammonResult.Normal);          // 4–0
        Assert.False(s.IsOver);

        var end = s.Award(Side.A, BackgammonResult.Gammon);   // 6–0, not 5–0

        Assert.True(end.IsOver);
        Assert.Equal(6, end.ScoreA);
        Assert.Equal(Side.A, end.Winner);
    }

    [Fact]
    public void A_three_point_match_is_not_won_by_one_normal_game()
    {
        var s = BackgammonMatchScore.New(3).Award(Side.A, BackgammonResult.Normal);
        Assert.False(s.IsOver);
        Assert.Null(s.Winner);
        Assert.True(s.IsMatchPlay);
    }

    [Fact]
    public void The_game_index_counts_the_games_played()
    {
        var s = BackgammonMatchScore.New(7);
        Assert.Equal(0, s.GameIndex);
        for (var i = 1; i <= 3; i++)
        {
            s = s.Award(i % 2 == 0 ? Side.A : Side.B, BackgammonResult.Normal);
            Assert.Equal(i, s.GameIndex);
        }
    }

    [Fact]
    public void A_decided_match_refuses_to_score_another_game()
    {
        var s = BackgammonMatchScore.New(1).Award(Side.A, BackgammonResult.Normal);
        Assert.Throws<InvalidOperationException>(() => s.Award(Side.B, BackgammonResult.Normal));
    }

    [Fact]
    public void Every_match_terminates_because_every_game_scores_something()
    {
        // The property that makes a match safe to run at all: no sequence of results leaves it running
        // forever. Worst case is the cheapest game every time, so a match to N ends within N games.
        var results = new[] { BackgammonResult.Normal, BackgammonResult.Gammon, BackgammonResult.Backgammon };
        foreach (var target in new[] { 1, 3, 5, 7, 15 })
        {
            var s = BackgammonMatchScore.New(target);
            var games = 0;
            while (!s.IsOver)
            {
                s = s.Award(games % 3 == 0 ? Side.A : Side.B, results[games % results.Length]);
                games++;
                Assert.True(games <= target, $"A match to {target} ran {games} games without ending.");
            }
            Assert.NotNull(s.Winner);
            // Exactly one side crossed: a tie cannot happen, which is why an even target is playable.
            Assert.True(s.ScoreA >= target ^ s.ScoreB >= target);
        }
    }

    /* ════════════════════════════ reading the columns back ════════════════════════════ */

    [Fact]
    public void Resume_reads_the_four_columns_as_they_were_written()
    {
        var s = BackgammonMatchScore.Resume(matchTo: 7, scoreA: 4, scoreB: 3, gameIndex: 6);
        Assert.Equal(7, s.MatchTo);
        Assert.Equal(4, s.ScoreA);
        Assert.Equal(3, s.ScoreB);
        Assert.Equal(6, s.GameIndex);
        Assert.False(s.IsOver);
        Assert.Equal(3, s.PointsToWin(Side.A));   // 7 − 4
        Assert.Equal(4, s.PointsToWin(Side.B));   // 7 − 3
    }

    [Fact]
    public void Resume_reads_a_pre_match_play_row_as_a_single_game()
    {
        // Every row that existed before the Phase 1 migration carries its defaults: 1, 0, 0, 0. It must
        // read as the single game it was actually played as — this is the whole "born inert" property,
        // asserted rather than assumed.
        var s = BackgammonMatchScore.Resume(matchTo: 1, scoreA: 0, scoreB: 0, gameIndex: 0);
        Assert.False(s.IsMatchPlay);
        Assert.False(s.IsOver);
        Assert.Equal(BackgammonMatchScore.SingleGame, s.MatchTo);
    }

    [Fact]
    public void Resume_refuses_a_row_that_could_not_have_been_played()
    {
        // Both sides at the target is unreachable through Award, so the columns are corrupt. Surfaced
        // as a format error for the unreadable-match path to handle — never resolved by picking one.
        Assert.Throws<FormatException>(() => BackgammonMatchScore.Resume(5, 5, 5, 4));
        Assert.Throws<FormatException>(() => BackgammonMatchScore.Resume(1, 2, 3, 1));
    }

    [Theory]
    [InlineData(5, -1, 0, 0)]
    [InlineData(5, 0, -1, 0)]
    [InlineData(5, 0, 0, -1)]
    public void Resume_refuses_negative_columns(int matchTo, int a, int b, int gameIndex)
        => Assert.Throws<FormatException>(() => BackgammonMatchScore.Resume(matchTo, a, b, gameIndex));

    [Theory]
    [InlineData(0)]
    [InlineData(-3)]
    [InlineData(100)]
    public void A_target_that_is_not_a_match_is_refused(int matchTo)
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => BackgammonMatchScore.New(matchTo));
        Assert.Throws<ArgumentOutOfRangeException>(() => BackgammonMatchScore.Resume(matchTo, 0, 0, 0));
    }

    /* ═════════════════════ the engine's result feeds this directly ═════════════════════ */

    [Fact]
    public void A_game_played_out_on_the_real_engine_scores_through_this_type()
    {
        // The seam Phase 3 will use: BackgammonGame says WHO won and HOW, this type says what that was
        // worth. Proven against a real finished position rather than a hand-made enum value.
        var game = BackgammonFixtureHelper.PlayToCompletion();
        Assert.True(game.IsOver);

        var s = BackgammonMatchScore.New(5).Award(game.Winner!.Value, game.Result!.Value);

        Assert.Equal(BackgammonMatchScore.PointsFor(game.Result.Value), s.Of(game.Winner.Value));
        Assert.Equal(1, s.GameIndex);
    }
}

/// <summary>
/// Drives the real engine to a finished game with a fixed roll sequence, so the test above scores
/// something the rules actually produced. Deterministic: no randomness, no fixture file.
/// </summary>
internal static class BackgammonFixtureHelper
{
    public static BackgammonGame PlayToCompletion()
    {
        var game = BackgammonGame.New(Side.A);
        // Doubles move four checkers a turn, so a diet of them reaches a bear-off quickly. The engine
        // rejects anything illegal, so if this ever stops finishing the loop bound below fails loudly
        // rather than hanging.
        var rolls = new[] { (6, 6), (5, 5), (4, 4), (3, 3), (6, 5), (6, 4), (5, 3), (2, 2), (6, 3), (5, 4) };
        for (var i = 0; i < 400 && !game.IsOver; i++)
        {
            var (d1, d2) = rolls[i % rolls.Length];
            game = game.PlayFirstLegal(new DiceRoll(d1, d2));
        }
        Assert.True(game.IsOver, "The fixed roll sequence did not finish a game.");
        return game;
    }
}
