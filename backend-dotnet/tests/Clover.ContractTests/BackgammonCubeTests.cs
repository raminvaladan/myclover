using Clover.Core.Games;
using Clover.Core.Games.Backgammon;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The doubling cube (match play, Phase 7):
///   dotnet test --filter "FullyQualifiedName~BackgammonCubeTests"
///
/// <para><b>What is under test.</b> Not the rules of backgammon — <see cref="BackgammonEngineTests"/>
/// owns those — but the cube: what a game is worth, who may turn it, and the three states of Crawford.
/// Every refusal below is paired with an acceptance, because a cube that refused everything would pass
/// a suite that only checked refusals.</para>
///
/// <para><b>The invariant behind the whole file:</b> the cube multiplies POINTS, never MONEY. Nothing
/// here touches a stake, a pot or a ledger, and nothing should ever be added that does — see
/// <c>docs/games-match-play-plan.md</c>.</para>
/// </summary>
public class BackgammonCubeTests
{
    /// <summary>A five-point match, nobody near match point, A on roll and yet to roll: the ordinary
    /// position from which a double is legal. Every veto test below changes exactly one thing about it.</summary>
    private static CubeContext Ctx(
        BackgammonMatchScore? score = null,
        Side onRoll = Side.A,
        bool enabled = true,
        bool diceInHand = false,
        bool gameOver = false)
        => new()
        {
            Score = score ?? BackgammonMatchScore.New(5),
            OnRoll = onRoll,
            Enabled = enabled,
            DiceInHand = diceInHand,
            GameOver = gameOver,
        };

    /* ════════════════════════════ where every game starts ════════════════════════════ */

    [Fact]
    public void A_new_cube_is_centred_at_one_and_belongs_to_nobody()
    {
        var cube = BackgammonCube.Centred;

        Assert.Equal(1, cube.Value);
        Assert.Null(cube.Owner);
        Assert.True(cube.IsCentred);
        Assert.False(cube.IsPending);
        Assert.True(cube.Owns(Side.A));
        Assert.True(cube.Owns(Side.B));
        Assert.Equal(CubeVeto.None, cube.MayDouble(Side.A, Ctx()));
    }

    [Fact]
    public void A_game_nobody_doubles_is_worth_what_it_always_was()
    {
        // The inert property: with the cube untouched, PointsFor is the Phase 2 arithmetic exactly.
        var cube = BackgammonCube.Centred;
        Assert.Equal(1, BackgammonMatchScore.PointsFor(BackgammonResult.Normal, cube.Value));
        Assert.Equal(2, BackgammonMatchScore.PointsFor(BackgammonResult.Gammon, cube.Value));
        Assert.Equal(3, BackgammonMatchScore.PointsFor(BackgammonResult.Backgammon, cube.Value));
    }

    /* ════════════════════════════ ownership transfer ════════════════════════════ */

    [Fact]
    public void Taking_doubles_the_value_and_hands_the_cube_to_the_taker()
    {
        // The transfer IS the strategic content of the cube: accepting costs you the option. If this
        // ever passes ownership to the doubler instead, one player can double every single turn.
        var offered = BackgammonCube.Centred.Double(Side.A, Ctx());
        Assert.True(offered.IsPending);
        Assert.Equal(Side.A, offered.Offered);
        Assert.Equal(Side.B, offered.Answerer);
        Assert.Equal(1, offered.Value);          // unchanged until answered
        Assert.Equal(2, offered.OfferedValue);

        var taken = offered.Take(Side.B);

        Assert.Equal(2, taken.Value);
        Assert.Equal(Side.B, taken.Owner);
        Assert.False(taken.IsPending);
        Assert.False(taken.IsCentred);
        Assert.True(taken.Owns(Side.B));
        Assert.False(taken.Owns(Side.A));
    }

    [Fact]
    public void The_side_that_does_not_own_it_may_not_double()
    {
        var taken = BackgammonCube.Centred.Double(Side.A, Ctx()).Take(Side.B);

        // B owns it. A is on roll and everything else is legal — only ownership refuses.
        Assert.Equal(CubeVeto.NotYourCube, taken.MayDouble(Side.A, Ctx(onRoll: Side.A)));
        Assert.Equal(CubeVeto.None, taken.MayDouble(Side.B, Ctx(onRoll: Side.B)));
        Assert.Throws<InvalidOperationException>(() => taken.Double(Side.A, Ctx(onRoll: Side.A)));
    }

    [Fact]
    public void The_cube_walks_back_and_forth_as_it_is_redoubled()
    {
        var cube = BackgammonCube.Centred
            .Double(Side.A, Ctx(onRoll: Side.A)).Take(Side.B);         // 2, B
        Assert.Equal(BackgammonCube.Resume(2, Side.B), cube);

        cube = cube.Double(Side.B, Ctx(onRoll: Side.B)).Take(Side.A);  // 4, A
        Assert.Equal(BackgammonCube.Resume(4, Side.A), cube);

        cube = cube.Double(Side.A, Ctx(onRoll: Side.A)).Take(Side.B);  // 8, B
        Assert.Equal(BackgammonCube.Resume(8, Side.B), cube);
    }

    [Fact]
    public void Sixty_four_is_the_last_face_the_cube_has()
    {
        var cube = BackgammonCube.Resume(64, Side.A);
        Assert.Equal(CubeVeto.AtCeiling, cube.MayDouble(Side.A, Ctx(onRoll: Side.A)));
        Assert.Throws<InvalidOperationException>(() => cube.Double(Side.A, Ctx(onRoll: Side.A)));

        // 32 is not the ceiling, so the difference above is the ceiling and not something else.
        Assert.Equal(CubeVeto.None, BackgammonCube.Resume(32, Side.A).MayDouble(Side.A, Ctx(onRoll: Side.A)));
    }

    /* ════════════════════════════ dropping ════════════════════════════ */

    [Fact]
    public void Dropping_scores_the_value_BEFORE_the_double()
    {
        // The classic cube bug, and the reason this test is first among the drop cases: a dropped
        // double at 2 is worth 2, not 4. Getting it backwards pays out a point nobody played for.
        var offered = BackgammonCube.Centred.Double(Side.A, Ctx());
        var (winner, points) = offered.Drop(Side.B);

        Assert.Equal(Side.A, winner);
        Assert.Equal(1, points);

        var redoubled = BackgammonCube.Resume(2, Side.B).Double(Side.B, Ctx(onRoll: Side.B));
        var (winner2, points2) = redoubled.Drop(Side.A);

        Assert.Equal(Side.B, winner2);
        Assert.Equal(2, points2);   // NOT 4
    }

    [Fact]
    public void A_drop_is_an_ordinary_win_never_a_gammon()
    {
        // A game nobody finished cannot have produced a gammon, whatever the position looked like.
        var (_, points) = BackgammonCube.Resume(8, Side.A).Double(Side.A, Ctx(onRoll: Side.A)).Drop(Side.B);
        Assert.Equal(BackgammonMatchScore.PointsFor(BackgammonResult.Normal, 8), points);
        Assert.Equal(8, points);
    }

    [Fact]
    public void Only_the_side_that_was_doubled_may_answer()
    {
        var offered = BackgammonCube.Centred.Double(Side.A, Ctx());

        Assert.Equal(CubeVeto.None, offered.MayAnswer(Side.B));
        Assert.Equal(CubeVeto.NotYourCube, offered.MayAnswer(Side.A));
        Assert.Throws<InvalidOperationException>(() => offered.Take(Side.A));
        Assert.Throws<InvalidOperationException>(() => offered.Drop(Side.A));
    }

    [Fact]
    public void There_is_nothing_to_answer_when_nothing_was_offered()
    {
        var cube = BackgammonCube.Centred;
        Assert.Equal(CubeVeto.NoOffer, cube.MayAnswer(Side.A));
        Assert.Equal(CubeVeto.NoOffer, cube.MayAnswer(Side.B));
        Assert.Throws<InvalidOperationException>(() => cube.Take(Side.B));
        Assert.Throws<InvalidOperationException>(() => cube.Drop(Side.B));
    }

    [Fact]
    public void A_second_double_cannot_be_offered_while_one_is_on_the_table()
    {
        var offered = BackgammonCube.Centred.Double(Side.A, Ctx());
        Assert.Equal(CubeVeto.DecisionPending, offered.MayDouble(Side.A, Ctx(onRoll: Side.A)));
        Assert.Equal(CubeVeto.DecisionPending, offered.MayDouble(Side.B, Ctx(onRoll: Side.B)));
    }

    /* ════════════════════════════ when a double is not available ════════════════════════════ */

    [Fact]
    public void Only_the_side_on_roll_may_double()
    {
        Assert.Equal(CubeVeto.NotOnRoll, BackgammonCube.Centred.MayDouble(Side.B, Ctx(onRoll: Side.A)));
        Assert.Equal(CubeVeto.None, BackgammonCube.Centred.MayDouble(Side.A, Ctx(onRoll: Side.A)));
    }

    [Fact]
    public void A_double_comes_before_the_roll_never_after()
    {
        // Doubling once the dice are on the table is a bet on a number you have already seen.
        Assert.Equal(CubeVeto.AlreadyRolled,
            BackgammonCube.Centred.MayDouble(Side.A, Ctx(diceInHand: true)));
        Assert.Throws<InvalidOperationException>(
            () => BackgammonCube.Centred.Double(Side.A, Ctx(diceInHand: true)));
    }

    [Fact]
    public void A_match_to_one_point_is_never_offered_the_cube()
    {
        // Doubling cannot change a match that one game decides. This is also what keeps every match
        // played before Phase 7 — all of which are match_to = 1 — cubeless by construction.
        var single = Ctx(score: BackgammonMatchScore.New(BackgammonMatchScore.SingleGame));
        Assert.Equal(CubeVeto.SingleGame, BackgammonCube.Centred.MayDouble(Side.A, single));
    }

    [Fact]
    public void A_platform_with_the_cube_switched_off_refuses_every_double()
    {
        Assert.Equal(CubeVeto.Disabled, BackgammonCube.Centred.MayDouble(Side.A, Ctx(enabled: false)));
        // …and the switch outranks everything else, so a match created without a cube cannot acquire
        // one by reaching an otherwise-legal position.
        Assert.Equal(CubeVeto.Disabled,
            BackgammonCube.Resume(2, Side.A).MayDouble(Side.A, Ctx(enabled: false)));
    }

    [Fact]
    public void A_finished_game_or_a_decided_match_refuses_a_double()
    {
        Assert.Equal(CubeVeto.GameOver, BackgammonCube.Centred.MayDouble(Side.A, Ctx(gameOver: true)));

        var decided = BackgammonMatchScore.New(3).Award(Side.A, BackgammonResult.Backgammon);   // 3–0
        Assert.True(decided.IsOver);
        Assert.Equal(CubeVeto.MatchOver, BackgammonCube.Centred.MayDouble(Side.A, Ctx(score: decided)));
    }

    /* ════════════════════════════ Crawford: three states, not two ════════════════════════════ */

    [Fact]
    public void Crawford_is_inactive_until_somebody_reaches_match_point()
    {
        var s = BackgammonMatchScore.New(5);
        Assert.Equal(CrawfordStage.Inactive, s.Crawford);
        Assert.False(s.IsCrawfordGame);

        s = s.Award(Side.A, BackgammonResult.Normal);        // 1–0, three to go
        Assert.Equal(CrawfordStage.Inactive, s.Crawford);
        Assert.Equal(CubeVeto.None, BackgammonCube.Centred.MayDouble(Side.A, Ctx(score: s)));
    }

    [Fact]
    public void Crawford_arms_the_moment_either_side_is_one_point_short()
    {
        var s = BackgammonMatchScore.New(5)
            .Award(Side.A, BackgammonResult.Gammon)          // 2–0
            .Award(Side.A, BackgammonResult.Gammon);         // 4–0 — A needs one

        Assert.Equal(1, s.PointsToWin(Side.A));
        Assert.Equal(CrawfordStage.Armed, s.Crawford);
        Assert.True(s.IsCrawfordGame);
        Assert.False(s.CrawfordDone);

        // No doubling in it — by EITHER side. The trailer is exactly who would otherwise double for free.
        Assert.Equal(CubeVeto.CrawfordGame, BackgammonCube.Centred.MayDouble(Side.A, Ctx(score: s, onRoll: Side.A)));
        Assert.Equal(CubeVeto.CrawfordGame, BackgammonCube.Centred.MayDouble(Side.B, Ctx(score: s, onRoll: Side.B)));
    }

    [Fact]
    public void Crawford_arms_when_the_TRAILER_gets_there_first_too()
    {
        var s = BackgammonMatchScore.New(3).Award(Side.B, BackgammonResult.Gammon);   // 0–2, B needs one
        Assert.Equal(CrawfordStage.Armed, s.Crawford);
        Assert.Equal(CubeVeto.CrawfordGame, BackgammonCube.Centred.MayDouble(Side.A, Ctx(score: s)));
    }

    [Fact]
    public void Crawford_is_spent_by_the_game_that_follows_and_doubling_resumes()
    {
        var s = BackgammonMatchScore.New(5)
            .Award(Side.A, BackgammonResult.Gammon)
            .Award(Side.A, BackgammonResult.Gammon);         // 4–0, Crawford armed
        Assert.Equal(CrawfordStage.Armed, s.Crawford);

        s = s.Award(Side.B, BackgammonResult.Normal);        // 4–1 — the Crawford game, won by the trailer

        Assert.True(s.CrawfordDone);
        Assert.Equal(CrawfordStage.Spent, s.Crawford);
        Assert.False(s.IsCrawfordGame);
        // Post-Crawford: the cube is live again for the rest of the match.
        Assert.Equal(CubeVeto.None, BackgammonCube.Centred.MayDouble(Side.A, Ctx(score: s, onRoll: Side.A)));
        Assert.Equal(CubeVeto.None, BackgammonCube.Centred.MayDouble(Side.B, Ctx(score: s, onRoll: Side.B)));
    }

    [Fact]
    public void Crawford_never_arms_twice_however_the_score_moves_afterwards()
    {
        // The half-implementation this test exists to kill. After Crawford, the trailer catches up to
        // match point as well — a "is anybody one point short?" check would arm a SECOND free game and
        // hand the leader a game the rules do not give them.
        var s = BackgammonMatchScore.New(5)
            .Award(Side.A, BackgammonResult.Gammon)
            .Award(Side.A, BackgammonResult.Gammon)          // 4–0 — armed
            .Award(Side.B, BackgammonResult.Normal)          // 4–1 — the Crawford game
            .Award(Side.B, BackgammonResult.Normal)          // 4–2
            .Award(Side.B, BackgammonResult.Normal)          // 4–3
            .Award(Side.B, BackgammonResult.Normal);         // 4–4 — both at match point

        Assert.Equal(1, s.PointsToWin(Side.A));
        Assert.Equal(1, s.PointsToWin(Side.B));
        Assert.Equal(CrawfordStage.Spent, s.Crawford);
        Assert.False(s.IsCrawfordGame);
        Assert.Equal(CubeVeto.None, BackgammonCube.Centred.MayDouble(Side.A, Ctx(score: s)));
    }

    [Fact]
    public void Crawford_is_carried_by_Award_and_read_back_by_Resume()
    {
        // The round trip through the columns: crawford_done is written by the server after the game
        // that spent it, and a match resumed mid-series must not re-arm.
        var s = BackgammonMatchScore.Resume(matchTo: 5, scoreA: 4, scoreB: 1, gameIndex: 3, crawfordDone: true);
        Assert.Equal(CrawfordStage.Spent, s.Crawford);
        Assert.False(s.IsCrawfordGame);

        // The same row WITHOUT the flag is the Crawford game — which is precisely why the column has to
        // exist: the score alone cannot tell these two apart.
        var unflagged = BackgammonMatchScore.Resume(matchTo: 5, scoreA: 4, scoreB: 1, gameIndex: 3);
        Assert.Equal(CrawfordStage.Armed, unflagged.Crawford);
    }

    [Fact]
    public void A_match_to_one_point_never_arms_Crawford()
    {
        // At 0–0 in a one-point match both sides are "one point short", which is the shape that would
        // fool a naive check. There is no game after the game that decides it.
        var s = BackgammonMatchScore.New(BackgammonMatchScore.SingleGame);
        Assert.Equal(1, s.PointsToWin(Side.A));
        Assert.Equal(CrawfordStage.Inactive, s.Crawford);
        Assert.False(s.IsCrawfordGame);
    }

    [Fact]
    public void A_match_won_outright_from_below_match_point_never_arms_Crawford()
    {
        // 3–0 in a five-pointer, then a backgammon: 4 points at once, straight past match point.
        var s = BackgammonMatchScore.New(5)
            .Award(Side.A, BackgammonResult.Backgammon)      // 3–0
            .Award(Side.A, BackgammonResult.Backgammon);     // 6–0
        Assert.True(s.IsOver);
        Assert.Equal(CrawfordStage.Inactive, s.Crawford);
    }

    /* ════════════════════ the cube and the score, together ════════════════════ */

    [Fact]
    public void A_cube_carries_a_gammon_to_eight_points()
    {
        // The worked example from the plan: 2 (gammon) × 4 (cube) = 8.
        var cube = BackgammonCube.Centred
            .Double(Side.A, Ctx(onRoll: Side.A)).Take(Side.B)     // 2
            .Double(Side.B, Ctx(onRoll: Side.B)).Take(Side.A);    // 4
        Assert.Equal(4, cube.Value);

        Assert.Equal(8, BackgammonMatchScore.PointsFor(BackgammonResult.Gammon, cube.Value));

        var s = BackgammonMatchScore.New(15).Award(Side.A, BackgammonResult.Gammon, cube.Value);
        Assert.Equal(8, s.ScoreA);
        Assert.False(s.IsOver);
    }

    [Fact]
    public void A_match_can_be_won_mid_cube_and_the_overshoot_is_not_clamped()
    {
        // 4–0 of 5, cube at 4, and a gammon: 2 × 4 = 8 points on one game, ending it 12–0. The score
        // records what was played; clamping it to 5 would erase the evidence.
        var cube = BackgammonCube.Centred
            .Double(Side.A, Ctx(onRoll: Side.A)).Take(Side.B)
            .Double(Side.B, Ctx(onRoll: Side.B)).Take(Side.A);

        var s = BackgammonMatchScore.New(5)
            .Award(Side.A, BackgammonResult.Normal)
            .Award(Side.A, BackgammonResult.Normal)
            .Award(Side.A, BackgammonResult.Normal)
            .Award(Side.A, BackgammonResult.Normal);              // 4–0

        var end = s.Award(Side.A, BackgammonResult.Gammon, cube.Value);

        Assert.True(end.IsOver);
        Assert.Equal(Side.A, end.Winner);
        Assert.Equal(12, end.ScoreA);
        Assert.Equal(5, end.GameIndex);
    }

    [Fact]
    public void A_dropped_double_scores_through_the_match_exactly_as_a_played_game_does()
    {
        var offered = BackgammonCube.Resume(4, Side.B).Double(Side.B, Ctx(onRoll: Side.B));
        var (winner, points) = offered.Drop(Side.A);

        var s = BackgammonMatchScore.New(7).Award(winner, BackgammonResult.Normal, 4);

        Assert.Equal(4, points);
        Assert.Equal(points, s.Of(winner));
        Assert.Equal(1, s.GameIndex);
    }

    /* ════════════════════════ a cube that could not have been played ════════════════════════ */

    [Theory]
    [InlineData(0)]
    [InlineData(-2)]
    [InlineData(3)]
    [InlineData(6)]
    [InlineData(128)]
    public void A_value_no_sequence_of_doubles_could_produce_is_refused(int value)
        => Assert.Throws<FormatException>(() => BackgammonCube.Resume(value, Side.A));

    [Fact]
    public void Centred_and_turned_are_the_same_fact_stated_twice_so_they_must_agree()
    {
        // A cube above 1 was taken by somebody, so it is owned; a cube at 1 has not been turned, so it
        // is not. Either contradiction is a corrupt row, surfaced rather than repaired.
        Assert.Throws<FormatException>(() => BackgammonCube.Resume(4, null));
        Assert.Throws<FormatException>(() => BackgammonCube.Resume(1, Side.A));
    }

    [Fact]
    public void An_offer_that_could_not_have_been_made_is_refused()
    {
        // You double what you own or what nobody owns — B cannot have doubled A's cube…
        Assert.Throws<FormatException>(() => BackgammonCube.Resume(4, Side.A, Side.B));
        // …and an offer at 64 has no face to be taken to.
        Assert.Throws<FormatException>(() => BackgammonCube.Resume(64, Side.A, Side.A));
        // The same row without the impossible offer is fine, so the refusals above are about the offer.
        Assert.Equal(4, BackgammonCube.Resume(4, Side.A, Side.A).Value);
        Assert.Equal(64, BackgammonCube.Resume(64, Side.A).Value);
    }

    /* ════════════════════════════ canonical text ════════════════════════════ */

    [Theory]
    [InlineData("cube=1")]
    [InlineData("cube=2|owner=a")]
    [InlineData("cube=8|owner=b")]
    [InlineData("cube=1|offer=a")]
    [InlineData("cube=4|owner=b|offer=b")]
    public void The_canonical_text_round_trips(string text)
    {
        var cube = BackgammonCube.ParseCanonical(text);
        Assert.Equal(text, cube.Canonical());
        Assert.Equal(cube, BackgammonCube.ParseCanonical(cube.Canonical()));
    }

    [Fact]
    public void The_centred_cube_reads_as_the_shortest_thing_it_could()
    {
        Assert.Equal("cube=1", BackgammonCube.Centred.Canonical());
        Assert.Equal(BackgammonCube.Centred, BackgammonCube.ParseCanonical("cube=1"));
    }

    [Theory]
    [InlineData("")]
    [InlineData("cube")]
    [InlineData("cube=x")]
    [InlineData("owner=a")]
    [InlineData("cube=2|owner=c")]
    [InlineData("cube=3|owner=a")]
    public void Anything_else_is_refused_rather_than_guessed_at(string text)
        => Assert.ThrowsAny<Exception>(() => BackgammonCube.ParseCanonical(text));

    [Fact]
    public void The_column_tokens_are_the_ones_the_transcript_already_uses()
    {
        // 'a'/'b' — the same tokens game_moves.side stores, so a row binds a value instead of a lookup.
        var cube = BackgammonCube.Resume(2, Side.A, Side.A);
        Assert.Equal("a", cube.OwnerToken);
        Assert.Equal("a", cube.OfferToken);
        Assert.Null(BackgammonCube.Centred.OwnerToken);
        Assert.Null(BackgammonCube.Centred.OfferToken);
    }

    /* ══════════════ the operator's switch: MatchSettings v3 (appended, never inserted) ══════════════ */

    [Fact]
    public void A_platform_that_has_not_configured_the_cube_plays_without_one()
    {
        // The state every match on this platform has been played in, and the state Phase 7 leaves it in.
        Assert.False(MatchSettings.CubeEnabledFrom(null));
        Assert.False(MatchSettings.CubeEnabledFrom("{}"));
        Assert.False(MatchSettings.CubeEnabledFrom("""{"match":{"lengths":[1,3,5]}}"""));
        Assert.False(MatchSettings.CubeEnabledFrom("not json at all"));
        Assert.False(MatchSettings.FromPlatform("""{"match":{"lengths":[1,3,5]}}""", 0).Cube);
    }

    [Fact]
    public void A_platform_that_has_switched_it_on_snapshots_it_into_the_match()
    {
        const string platform = """{"match":{"lengths":[1,3,5],"cube":true}}""";

        Assert.True(MatchSettings.CubeEnabledFrom(platform));

        // Snapshotted at creation, exactly like the clock: an operator switching the cube off must not
        // change the rules of a match already in flight.
        var settings = MatchSettings.FromPlatform(platform, rakeBps: 250);
        Assert.True(settings.Cube);
        Assert.Equal(250, settings.RakeBps);

        // …and it survives the speed choice, which rebuilds the record.
        Assert.True(settings.WithSpeed(platform, "standard")!.Cube);
    }

    [Fact]
    public void A_v1_or_v2_settings_blob_reads_back_as_the_cubeless_match_it_was()
    {
        // 🚨 These two blobs are the shapes live matches were created with before Phase 7 — Phase 0
        // found BOTH on the production box, v1 and v2 coexisting.
        //
        // ⚠️ What this does and does not prove, established by mutation-testing it: it catches a
        // reader that starts REFUSING old versions (the mutation `dto.V != Version → Defaults` fails
        // it, and silently reverting a 250bp rake to 0 is a money bug), a renamed JSON key, and a bad
        // default. It does NOT police the "appended, never inserted" rule — System.Text.Json binds a
        // record's constructor parameters BY NAME, so reordering them is invisible here. That rule is
        // enforced by reading MatchSettings.SettingsDto's remarks, not by this test.
        const string v1 = """{"v":1,"perMoveMs":20000,"reserveMs":120000,"graceTriggerMs":15000,"graceFloorMs":30000,"rakeBps":0}""";
        const string v2 = """{"v":2,"perMoveMs":10000,"reserveMs":60000,"graceTriggerMs":15000,"graceFloorMs":30000,"rakeBps":250,"speed":"blitz"}""";

        var one = MatchSettings.FromJson(v1);
        Assert.False(one.Cube);
        Assert.Equal(20_000, one.PerMoveMs);
        Assert.Equal(MatchSettings.StandardSpeed, one.Speed);

        var two = MatchSettings.FromJson(v2);
        Assert.False(two.Cube);
        Assert.Equal(10_000, two.PerMoveMs);
        Assert.Equal(60_000, two.ReserveMs);
        Assert.Equal(250, two.RakeBps);
        Assert.Equal("blitz", two.Speed);
    }

    [Fact]
    public void A_v3_blob_round_trips_with_the_cube_on()
    {
        var written = (MatchSettings.Defaults with { Speed = "blitz", Cube = true }).ToJson();
        Assert.Contains("\"cube\":true", written, StringComparison.Ordinal);

        var read = MatchSettings.FromJson(written);
        Assert.True(read.Cube);
        Assert.Equal("blitz", read.Speed);
        Assert.Equal(MatchSettings.Defaults.PerMoveMs, read.PerMoveMs);
    }
}
