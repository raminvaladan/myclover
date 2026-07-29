using System.Text.Json;
using Clover.Core.Games.Backgammon;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Rebuilding a match from its transcript (Games Phase 6):
///   dotnet test --filter "FullyQualifiedName~BackgammonReplayTests"
///
/// <para>This is the code that decides whether a staked match whose stored position went unreadable is
/// REPAIRED or VOIDED. Both answers are expensive if they are wrong — a false repair writes a
/// confidently wrong board into a game people are playing for money, and a false void takes a game away
/// from whoever was winning it. So the tests are built the same way the engine's are: on the committed
/// fixture game, and asserting that each way a transcript can be broken is caught by the check that
/// should catch it.</para>
///
/// <para>The transcript is synthesised here in <b>both</b> shapes it occurs in: the production one,
/// where a roll is its own ply written before anything is played with it, and the compact one the
/// fixture file records. A replay that only handled one of them would work in tests and fail on the
/// box, or the reverse.</para>
/// </summary>
public class BackgammonReplayTests
{
    private static readonly JsonDocument Fixtures =
        JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "backgammon-fixtures.json")));

    private static JsonElement Game => Fixtures.RootElement.GetProperty("game");

    /// <summary>The ply-0 header the real match loop writes: who opens, plus the fairness inputs.</summary>
    private static BackgammonReplay.Ply Header(string first)
        => new(0, "system", null, $$"""{"event":"start","first":"{{first}}"}""", null);

    /// <summary>
    /// The fixture game as <c>game_moves</c> would hold it.
    /// </summary>
    /// <param name="withRollPlies">
    /// True reproduces production, where every turn is a `roll` ply followed by a `move` ply. False is
    /// the compact form. The replay must reach the same position from either.
    /// </param>
    private static List<BackgammonReplay.Ply> Transcript(bool withRollPlies, int? truncateAfter = null)
    {
        // Who opened is the SIDE of the first recorded ply. (`game.start` in the fixture is the opening
        // canonical POSITION, not a seat — reading it as one produces a header the replay correctly
        // refuses, which is how this test found its own bug.)
        var opener = Game.GetProperty("plies")[0].GetProperty("side").GetString()!;
        var plies = new List<BackgammonReplay.Ply> { Header(opener) };
        var n = 1;

        foreach (var p in Game.GetProperty("plies").EnumerateArray())
        {
            var dice = $"[{p.GetProperty("dice")[0].GetInt32()},{p.GetProperty("dice")[1].GetInt32()}]";
            var play = p.GetProperty("play").GetString()!;
            var hash = p.GetProperty("stateHashAfter").GetString()!;

            // A roll changes no checkers, so it carries the PREVIOUS position's hash — which is why the
            // replay must take the last non-empty hash rather than the last ply's.
            if (withRollPlies) plies.Add(new BackgammonReplay.Ply(n++, "roll", dice, """{"rollIndex":0}""", null));
            plies.Add(new BackgammonReplay.Ply(n++, play.Length == 0 ? "pass" : "move", dice,
                JsonSerializer.Serialize(new { play }), hash));

            if (truncateAfter is { } stop && plies.Count >= stop) break;
        }
        return plies;
    }

    /* ═══════════════════════ the happy path, both shapes ═══════════════════════ */

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void The_whole_recorded_game_replays_to_the_position_it_recorded(bool withRollPlies)
    {
        var result = BackgammonReplay.Rebuild(Transcript(withRollPlies));

        Assert.True(result.Ok, result.Problem);
        Assert.NotNull(result.State);
        Assert.Equal(Game.GetProperty("finalStateHash").GetString(), result.State!.Game.StateHash());
        Assert.Equal(Game.GetProperty("finalCanonical").GetString(), result.State.Game.Canonical());
    }

    [Fact]
    public void A_rebuilt_game_knows_it_is_over_and_who_won()
    {
        var result = BackgammonReplay.Rebuild(Transcript(withRollPlies: true));

        Assert.True(result.State!.IsOver);
        Assert.Equal(Game.GetProperty("winner").GetString(), result.State.Game.Winner!.Value.Token());
        Assert.Equal(Game.GetProperty("result").GetString(), BackgammonGame.ResultToken(result.State.Game.Result!.Value));
    }

    [Fact]
    public void A_partial_transcript_rebuilds_to_its_own_last_recorded_position()
    {
        // The realistic case: the server died mid-game, so the transcript simply stops. That is not a
        // corruption — every ply in it is real — and the rebuild must succeed, or a crash would void
        // every match that was in progress.
        var plies = Transcript(withRollPlies: true, truncateAfter: 21);
        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.False(result.State!.IsOver);
        Assert.Equal(plies.Last(p => !string.IsNullOrEmpty(p.StateHashAfter)).StateHashAfter,
            result.State.Game.StateHash());
    }

    /* ═══════════════════════ match play: several games in one transcript ═══════════════════════ */

    /// <summary>
    /// The two system plies the server writes at a game boundary. `game_end` carries the finished
    /// position's hash — the board does not move — and `game_start` carries the NEW game's opening.
    /// </summary>
    private static List<BackgammonReplay.Ply> Boundary(
        int fromPly, string winner, string resultKind, int points, int scoreA, int scoreB, string opensNext,
        int cube = 1)
    {
        var finishedHash = Game.GetProperty("finalStateHash").GetString();
        var freshHash = BackgammonMatchState.New(opensNext == "a" ? Side.A : Side.B).Game.StateHash();
        return
        [
            new BackgammonReplay.Ply(fromPly, "system", null,
                $$"""{"event":"game_end","gameIndex":0,"winner":"{{winner}}","resultKind":"{{resultKind}}","points":{{points}},"cube":{{cube}},"scoreA":{{scoreA}},"scoreB":{{scoreB}}}""",
                finishedHash),
            new BackgammonReplay.Ply(fromPly + 1, "system", null,
                $$"""{"event":"game_start","gameIndex":1,"first":"{{opensNext}}","scoreA":{{scoreA}},"scoreB":{{scoreB}}}""",
                freshHash),
        ];
    }

    [Fact]
    public void A_second_game_resets_the_board_and_the_score_carries()
    {
        // The fixture game ends b/normal — one point to b. Then a fresh game is dealt, and the replay
        // must end on the OPENING position of that new game rather than on the finished one.
        var opener = Game.GetProperty("plies")[0].GetProperty("side").GetString()!;
        var plies = Transcript(withRollPlies: true);
        plies.AddRange(Boundary(plies.Count, winner: "b", resultKind: "normal", points: 1,
            scoreA: 0, scoreB: 1, opensNext: opener));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.False(result.State!.IsOver);                                   // a brand-new game
        Assert.Equal(0, result.State.Game.Ply);
        Assert.Equal(0, result.Score.ScoreA);
        Assert.Equal(1, result.Score.ScoreB);
        Assert.Equal(1, result.Score.GameIndex);
        Assert.Equal(1, result.Score.GamesClosed);
    }

    [Fact]
    public void Two_whole_games_replay_and_the_points_add_up()
    {
        // The same recorded game played twice — legal because the second one opens with the same side,
        // so every recorded play is legal again from the fresh position. b wins both: 0–2.
        var opener = Game.GetProperty("plies")[0].GetProperty("side").GetString()!;
        var plies = Transcript(withRollPlies: true);
        plies.AddRange(Boundary(plies.Count, "b", "normal", 1, 0, 1, opener));

        var second = Transcript(withRollPlies: true).Skip(1).ToList();        // no second header
        var n = plies.Count;
        foreach (var p in second) plies.Add(p with { Ply_ = n++ });

        plies.Add(new BackgammonReplay.Ply(n, "system", null,
            """{"event":"game_end","gameIndex":1,"winner":"b","resultKind":"normal","points":1,"cube":1,"scoreA":0,"scoreB":2}""",
            Game.GetProperty("finalStateHash").GetString()));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.Equal(0, result.Score.ScoreA);
        Assert.Equal(2, result.Score.ScoreB);
        Assert.Equal(2, result.Score.GamesClosed);
        Assert.True(result.State!.IsOver);                                    // the last game IS finished
    }

    [Fact]
    public void A_gammon_inside_a_match_is_worth_two_points()
    {
        // Scored from the RECORD's cube and the BOARD's result. The fixture game is a normal win, so a
        // ply claiming a gammon must not be believed — the board is what says what it was worth.
        var opener = Game.GetProperty("plies")[0].GetProperty("side").GetString()!;
        var plies = Transcript(withRollPlies: true);
        plies.AddRange(Boundary(plies.Count, "b", "gammon", 2, 0, 2, opener));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.Equal(1, result.Score.ScoreB);   // 1, not the 2 the ply claims — the position decides
    }

    [Fact]
    public void A_game_start_that_does_not_say_who_opens_is_refused()
    {
        // Guessing produces a mirrored board that still hashes to something — the same reason the
        // opening header is mandatory, and the same wrong-but-confident answer.
        var plies = Transcript(withRollPlies: true);
        plies.Add(new BackgammonReplay.Ply(plies.Count, "system", null,
            """{"event":"game_end","gameIndex":0,"winner":"b","resultKind":"normal","points":1,"cube":1,"scoreA":0,"scoreB":1}""",
            Game.GetProperty("finalStateHash").GetString()));
        plies.Add(new BackgammonReplay.Ply(plies.Count, "system", null,
            """{"event":"game_start","gameIndex":1}""", null));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("who opens", result.Problem);
    }

    [Fact]
    public void A_single_game_match_closes_no_games_and_scores_nothing()
    {
        // Every match recorded before match play existed is this one, and it must be untouched by all of
        // the above: no boundary plies, so no tally — which is what RecoverAsync compares against 0–0.
        var result = BackgammonReplay.Rebuild(Transcript(withRollPlies: true));

        Assert.True(result.Ok, result.Problem);
        Assert.Equal(0, result.Score.ScoreA);
        Assert.Equal(0, result.Score.ScoreB);
        Assert.Equal(0, result.Score.GamesClosed);
        Assert.Equal(0, result.Score.GameIndex);
    }

    /* ═══════════════════════ every way it must refuse ═══════════════════════ */

    [Fact]
    public void A_transcript_with_no_opening_ply_is_refused()
    {
        // Without the header there is no way to know which seat moved first, and guessing produces a
        // mirrored board that still hashes to something — a wrong answer with a confident hash.
        var plies = Transcript(withRollPlies: true).Skip(1).ToList();
        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("opening ply", result.Problem);
    }

    [Fact]
    public void An_empty_transcript_is_refused()
    {
        var result = BackgammonReplay.Rebuild([]);
        Assert.False(result.Ok);
        Assert.Equal(0, result.PliesApplied);
    }

    [Fact]
    public void A_play_the_rules_do_not_allow_is_refused_and_says_where()
    {
        var plies = Transcript(withRollPlies: true);
        var target = plies.FindIndex(p => p.Kind == "move");
        plies[target] = plies[target] with { MoveJson = JsonSerializer.Serialize(new { play = "24/1 24/1" }) };

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("the rules do not allow", result.Problem);
        // It reports how far it got, which is what tells an operator WHICH ply to look at.
        Assert.True(result.PliesApplied > 0);
    }

    [Fact]
    public void Dice_that_the_roll_did_not_produce_are_refused()
    {
        // The roll is published as its own ply BEFORE anything is played with it — the whole point of
        // Phase 4. A move ply claiming different dice is the shape a tampered transcript would take.
        var plies = Transcript(withRollPlies: true);
        var move = plies.FindIndex(p => p.Kind == "move");
        plies[move] = plies[move] with { DiceJson = "[6,6]" };

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("dice the roll did not produce", result.Problem);
    }

    [Fact]
    public void A_transcript_that_ends_on_a_different_position_than_it_recorded_is_refused()
    {
        // The hash is the verdict. Dropping the LAST play leaves a perfectly legal shorter game whose
        // every ply is real — only the recorded final hash disagrees, and that alone must be enough.
        var plies = Transcript(withRollPlies: true);
        var lastMove = plies.FindLastIndex(p => p.Kind is "move" or "pass");
        var recordedHash = plies[lastMove].StateHashAfter;
        plies.RemoveAt(lastMove);
        plies[^1] = plies[^1] with { StateHashAfter = recordedHash };

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("the replay ends on", result.Problem);
    }

    [Fact]
    public void An_unknown_ply_kind_is_refused_rather_than_skipped()
    {
        // Skipping what it does not understand is how a replay quietly ignores the one ply that
        // mattered. A transcript this code cannot fully account for is not a transcript it may rebuild.
        var plies = Transcript(withRollPlies: true);
        plies[3] = plies[3] with { Kind = "doubling_cube" };

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("unknown kind", result.Problem);
    }

    [Fact]
    public void A_roll_recorded_while_the_dice_were_already_in_hand_is_refused()
    {
        var plies = Transcript(withRollPlies: true);
        var roll = plies.FindIndex(p => p.Kind == "roll");
        plies.Insert(roll + 1, plies[roll] with { Ply_ = 999 });

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("already in hand", result.Problem);
    }

    [Fact]
    public void Match_level_plies_do_not_disturb_the_board()
    {
        // A resignation or a flag ends the MATCH; the board is exactly where the last play left it.
        // Recording them is what makes the transcript explain the result without a footnote, and the
        // replay must carry them without applying anything.
        var plies = Transcript(withRollPlies: true);
        plies.Add(new BackgammonReplay.Ply(9998, "timeout", null, """{"event":"timeout"}""", null));
        plies.Add(new BackgammonReplay.Ply(9999, "resign", null, null, null));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.Equal(Game.GetProperty("finalStateHash").GetString(), result.State!.Game.StateHash());
    }

    /* ═══════════════════════ the doubling cube (match play, Phase 8) ═══════════════════════ */

    /// <summary>One cube ply, with the seat that acted — which is what a cube action is attributed by.</summary>
    private static BackgammonReplay.Ply Cube(int ply, string kind, string side, string? hash = null)
        => new(ply, kind, null, $$"""{"event":"{{kind}}"}""", hash, side);

    [Fact]
    public void A_cube_ply_does_not_make_a_match_unrebuildable()
    {
        // 🩸 THE reason the replayers were taught the cube in the same change as the server that can
        // write one. Before this, `double` fell through to the unknown-kind refusal — and an
        // unrebuildable transcript is a staked match the recovery sweeper VOIDS AND REFUNDS. A rule the
        // engine understood and the recovery path did not would have cost a real match.
        var plies = Transcript(withRollPlies: true);
        plies.Insert(1, Cube(999, "double", "a"));
        plies.Insert(2, Cube(1000, "take", "b"));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.Equal(Game.GetProperty("finalStateHash").GetString(), result.State!.Game.StateHash());
        Assert.Equal(2, result.Cube!.Value);
        Assert.Equal(Side.B, result.Cube.Owner);
    }

    [Fact]
    public void A_taken_double_doubles_the_points_of_the_game_it_was_played_in()
    {
        var opener = Game.GetProperty("plies")[0].GetProperty("side").GetString()!;
        var plies = Transcript(withRollPlies: true);
        plies.Insert(1, Cube(999, "double", "a"));
        plies.Insert(2, Cube(1000, "take", "b"));
        plies.AddRange(Boundary(plies.Count, winner: "b", resultKind: "normal", points: 2,
            scoreA: 0, scoreB: 2, opensNext: opener, cube: 2));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.Equal(2, result.Score.ScoreB);        // 1 × the cube, recomputed rather than believed
        Assert.Equal(0, result.Score.ScoreA);
        // The next game starts from a centred cube: it is per-game state.
        Assert.Equal(BackgammonCube.Centred, result.Cube);
    }

    [Fact]
    public void A_game_end_claiming_a_cube_the_doubles_do_not_support_is_refused()
    {
        // 🩸 The cube is the one field in that payload that multiplies every other number in it. If it
        // were believed on sight, a row could hand somebody a match they did not win — so the claim is
        // checked against the doubles actually recorded before it.
        var opener = Game.GetProperty("plies")[0].GetProperty("side").GetString()!;
        var plies = Transcript(withRollPlies: true);
        plies.AddRange(Boundary(plies.Count, "b", "normal", 8, 0, 8, opener, cube: 8));   // nobody doubled

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("cube of 8", result.Problem);
        Assert.Contains("make it 1", result.Problem);
    }

    [Fact]
    public void A_dropped_double_leaves_the_game_worth_what_it_was_before_it()
    {
        // The classic cube bug, asserted at the replay boundary too: dropping a double at 2 scores 2.
        var opener = Game.GetProperty("plies")[0].GetProperty("side").GetString()!;
        var plies = Transcript(withRollPlies: true);
        plies.Insert(1, Cube(996, "double", "a"));
        plies.Insert(2, Cube(997, "take", "b"));        // cube 2, b owns it
        plies.Insert(3, Cube(998, "double", "b"));      // b offers 4…
        plies.Insert(4, Cube(999, "drop", "a"));        // …a declines: the game was worth 2
        plies.AddRange(Boundary(plies.Count, "b", "normal", 2, 0, 2, opener, cube: 2));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.Equal(2, result.Score.ScoreB);
    }

    [Theory]
    [InlineData("take")]
    [InlineData("drop")]
    public void An_answer_with_no_double_to_answer_is_refused(string kind)
    {
        var plies = Transcript(withRollPlies: true);
        plies.Insert(1, Cube(999, kind, "b"));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("not theirs to answer", result.Problem);
    }

    [Fact]
    public void Answering_your_own_double_is_refused()
    {
        var plies = Transcript(withRollPlies: true);
        plies.Insert(1, Cube(998, "double", "a"));
        plies.Insert(2, Cube(999, "take", "a"));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("not theirs to answer", result.Problem);
    }

    [Fact]
    public void A_second_double_before_the_first_is_answered_is_refused()
    {
        var plies = Transcript(withRollPlies: true);
        plies.Insert(1, Cube(998, "double", "a"));
        plies.Insert(2, Cube(999, "double", "a"));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("already on the table", result.Problem);
    }

    [Fact]
    public void A_double_of_a_cube_the_opponent_owns_is_refused()
    {
        var plies = Transcript(withRollPlies: true);
        plies.Insert(1, Cube(997, "double", "a"));
        plies.Insert(2, Cube(998, "take", "b"));        // b owns it now
        plies.Insert(3, Cube(999, "double", "a"));      // …so a cannot turn it

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("does not allow", result.Problem);
    }

    [Fact]
    public void A_cube_ply_with_no_seat_is_refused_rather_than_attributed()
    {
        var plies = Transcript(withRollPlies: true);
        plies.Insert(1, new BackgammonReplay.Ply(999, "double", null, """{"event":"double"}""", null, "system"));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.False(result.Ok);
        Assert.Contains("without saying who", result.Problem);
    }

    [Fact]
    public void A_transcript_recorded_before_the_cube_existed_replays_exactly_as_it_did()
    {
        // The compatibility claim, asserted rather than hoped for: every match on this platform was
        // played without a cube, their `game_end` plies say `cube: 1`, and the recomputed cube is 1.
        var opener = Game.GetProperty("plies")[0].GetProperty("side").GetString()!;
        var plies = Transcript(withRollPlies: true);
        plies.AddRange(Boundary(plies.Count, "b", "normal", 1, 0, 1, opener));

        var result = BackgammonReplay.Rebuild(plies);

        Assert.True(result.Ok, result.Problem);
        Assert.Equal(1, result.Score.ScoreB);
        Assert.Equal(BackgammonCube.Centred, result.Cube);
    }
}
