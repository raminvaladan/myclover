using Clover.Core.Games;
using Clover.Core.Games.Backgammon;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The live-turn bridge and the canonical reader (Games Phase 3):
///   dotnet test --filter "FullyQualifiedName~BackgammonMatchStateTests"
///
/// <para>Phase 1 proved the engine plays backgammon correctly when handed a whole turn at once. This is
/// the layer that lets a human build that turn one checker at a time across several HTTP round trips
/// and a page refresh — so what is tested here is not the rules, but that nothing is lost, gained or
/// quietly re-decided in between.</para>
/// </summary>
public class BackgammonMatchStateTests
{
    public static TheoryData<Side> Sides => new() { Side.A, Side.B };

    private static BackgammonMatchState Rolled(Side side, int d1, int d2)
        => BackgammonMatchState.New(side).WithRoll(new DiceRoll(d1, d2));

    /* ════════════════════════ the turn, built one checker at a time ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_new_turn_offers_a_roll_and_nothing_else(Side side)
    {
        var state = BackgammonMatchState.New(side);
        Assert.True(state.CanRoll);
        Assert.Equal(side, state.Turn);
        Assert.Empty(state.LegalNextMoves());
        Assert.False(state.TurnComplete);
        Assert.Throws<InvalidOperationException>(() => state.WithMove(new CheckerMove(13, 8, 5, false)));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Rolling_twice_in_one_turn_is_refused(Side side)
    {
        var state = Rolled(side, 3, 1);
        Assert.False(state.CanRoll);
        // The one thing a dice game must never permit, and it is refused by the type rather than by a
        // check somewhere in the service that could be forgotten on a new code path.
        Assert.Throws<InvalidOperationException>(() => state.WithRoll(new DiceRoll(6, 6)));
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void The_committed_position_does_not_move_until_the_turn_is_done(Side side)
    {
        var state = Rolled(side, 3, 1);
        var opening = state.Game.Board.Canonical();

        var first = state.LegalNextMoves()[0];
        state = state.WithMove(first);

        // The engine's position is untouched — which is what lets the maximal-usage rule keep being
        // judged from where the dice were rolled, and what makes Undo a list pop instead of a replay.
        Assert.Equal(opening, state.Game.Board.Canonical());
        // The DISPLAY board is what moved.
        Assert.NotEqual(opening, state.DisplayBoard().Canonical());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void The_display_board_equals_playing_the_same_moves_through_the_engine(Side side)
    {
        var state = Rolled(side, 6, 5);
        var play = state.Game.LegalPlays(new DiceRoll(6, 5))[0];

        foreach (var move in play.Moves) state = state.WithMove(move);

        Assert.Equal(state.Game.Board.Apply(play, side).Canonical(), state.DisplayBoard().Canonical());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_turn_completes_exactly_when_the_engine_runs_out_of_offers(Side side)
    {
        var state = Rolled(side, 3, 1);
        var moves = 0;
        while (!state.TurnComplete)
        {
            state = state.WithMove(state.LegalNextMoves()[0]);
            moves++;
            Assert.True(moves <= 4, "a non-double roll cannot yield more than two moves");
        }
        Assert.Equal(2, moves);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_double_spends_four_dice(Side side)
    {
        var state = Rolled(side, 2, 2);
        var moves = 0;
        while (!state.TurnComplete) { state = state.WithMove(state.LegalNextMoves()[0]); moves++; }
        Assert.Equal(4, moves);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Committing_hands_the_dice_over_and_advances_the_ply(Side side)
    {
        var state = Rolled(side, 3, 1);
        while (!state.TurnComplete) state = state.WithMove(state.LegalNextMoves()[0]);

        var (next, play) = state.Commit();

        Assert.Equal(side.Opponent(), next.Turn);
        Assert.Equal(1, next.Game.Ply);
        Assert.Null(next.Dice);
        Assert.Empty(next.Played);
        Assert.True(next.CanRoll);
        Assert.Equal(2, play.Moves.Count);
        // The engine re-validated the accumulated moves AS A PLAY on the way through, so what is
        // committed is not merely a sequence of individually-legal moves.
        Assert.Equal(state.DisplayBoard().Canonical(), next.Game.Board.Canonical());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Undo_takes_back_exactly_one_checker(Side side)
    {
        var state = Rolled(side, 6, 5);
        var opening = state.DisplayBoard().Canonical();

        state = state.WithMove(state.LegalNextMoves()[0]);
        var afterOne = state.DisplayBoard().Canonical();
        state = state.WithMove(state.LegalNextMoves()[0]);

        Assert.Equal(afterOne, state.Undo().DisplayBoard().Canonical());
        Assert.Equal(opening, state.Undo().Undo().DisplayBoard().Canonical());
        Assert.Throws<InvalidOperationException>(() => state.Undo().Undo().Undo());
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void An_illegal_move_is_refused_rather_than_repaired(Side side)
    {
        var state = Rolled(side, 3, 1);
        // Right squares, wrong die: 13/8 is a 5, and no 5 was rolled. Refusing this is why the die is
        // part of a move's identity — accepting it would record a die in the transcript that was never
        // thrown, and Phase 4's verifier would call an honest game tampered.
        Assert.Throws<InvalidOperationException>(() => state.WithMove(new CheckerMove(13, 8, 5, false)));
        // A move belonging to the opponent's frame.
        Assert.Throws<InvalidOperationException>(() => state.WithMove(new CheckerMove(1, 4, 3, false)));
    }

    [Fact]
    public void A_roll_with_no_legal_move_is_a_complete_turn_immediately()
    {
        // Side A is closed out: a checker on the bar and every entry point held by two of B's checkers.
        //
        // A enters onto its OWN points 24…19 (die 1…6), and those are B's home board — B's own points
        // 6…1. Stating the blockers in B's numbering is the only way to say "B has closed its board"
        // without doing the mirror arithmetic by hand, which is exactly where this test would otherwise
        // block the wrong six points and pass for the wrong reason.
        var board = BoardState.Empty();
        board.SetBar(1, Side.A);
        board.SetMine(1, 14, Side.A);
        for (var p = 1; p <= 6; p++) board.SetMine(p, 2, Side.B);
        board.SetOff(3, Side.B);
        Assert.Null(board.Validate());

        var state = new BackgammonMatchState { Game = BackgammonGame.From(board, Side.A) }
            .WithRoll(new DiceRoll(3, 4));

        Assert.True(state.TurnComplete);
        Assert.Empty(state.LegalNextMoves());

        var (next, play) = state.Commit();
        Assert.True(play.IsPass);
        Assert.Equal("pass", play.Canonical());
        Assert.Equal(Side.B, next.Turn);
    }

    [Theory]
    [MemberData(nameof(Sides))]
    public void Spent_dice_report_the_values_actually_used(Side side)
    {
        var state = Rolled(side, 6, 5);
        Assert.Empty(state.DiceSpent());

        var first = state.LegalNextMoves()[0];
        state = state.WithMove(first);

        Assert.Equal([first.Die], state.DiceSpent());
    }

    /* ════════════════════════ surviving a restart ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void A_half_played_turn_round_trips_through_json(Side side)
    {
        var state = Rolled(side, 6, 5).WithMove(Rolled(side, 6, 5).LegalNextMoves()[0]);
        var back = BackgammonMatchState.FromJson(state.ToJson());

        Assert.Equal(state.Game.Canonical(), back.Game.Canonical());
        Assert.Equal(state.Dice, back.Dice);
        Assert.Equal(state.Played, back.Played);
        // The important one: what the player may do next must be identical after a reconnect, or a
        // refresh mid-turn would offer a different set of moves than the one on screen a moment ago.
        Assert.Equal(state.LegalNextMoves(), back.LegalNextMoves());
        Assert.Equal(state.DisplayBoard().Canonical(), back.DisplayBoard().Canonical());
    }

    [Fact]
    public void A_finished_game_round_trips_with_its_result()
    {
        var board = BoardState.Empty();
        board.SetOff(15, Side.A);
        board.SetMine(3, 2, Side.B).SetOff(13, Side.B);

        var state = new BackgammonMatchState { Game = BackgammonGame.From(board, Side.A) };
        var back = BackgammonMatchState.FromJson(state.ToJson());

        Assert.True(back.IsOver);
        Assert.Equal(Side.A, back.Game.Winner);
        Assert.Equal(BackgammonResult.Normal, back.Game.Result);
        Assert.Equal(state.Game.StateHash(), back.Game.StateHash());
    }

    [Theory]
    [InlineData("")]
    [InlineData("{}")]
    [InlineData("""{"v":99,"game":"v1|pts=|barA=0|barB=0|offA=15|offB=15|turn=a|ply=0|over=0"}""")]
    [InlineData("""{"v":1,"game":"nonsense"}""")]
    [InlineData("""{"v":1,"game":"v1|pts=1:2|barA=0|barB=0|offA=13|offB=15|turn=a|ply=0|over=0","dice":[7,1]}""")]
    public void Unreadable_state_throws_instead_of_starting_a_new_game(string json)
        // Silently restarting a match 40 plies in from the opening position is the worst available
        // answer here — on a staked game it is a way to lose somebody's money without an error anywhere.
        => Assert.ThrowsAny<Exception>(() => BackgammonMatchState.FromJson(json));

    /* ════════════════════════ the canonical reader ════════════════════════ */

    [Theory]
    [MemberData(nameof(Sides))]
    public void Parsing_a_canonical_reproduces_the_game_it_came_from(Side side)
    {
        var game = BackgammonGame.New(side);
        for (var i = 0; i < 12; i++)
        {
            var back = BackgammonGame.ParseCanonical(game.Canonical());
            Assert.Equal(game.Canonical(), back.Canonical());
            Assert.Equal(game.StateHash(), back.StateHash());
            Assert.Equal(game.Turn, back.Turn);
            Assert.Equal(game.Ply, back.Ply);

            game = game.PlayFirstLegal(new DiceRoll((i % 6) + 1, ((i + 2) % 6) + 1));
        }
    }

    [Fact]
    public void A_canonical_claiming_a_win_its_board_does_not_support_is_refused()
    {
        // The opening position, relabelled as a finished game won by A. This is the shape a tampered
        // row would take, and it is the one that pays somebody.
        var honest = BackgammonGame.New(Side.A).Canonical();
        var forged = honest.Replace("|over=0", "|over=1|winner=a|result=backgammon");

        Assert.Throws<FormatException>(() => BackgammonGame.ParseCanonical(forged));
    }

    [Fact]
    public void A_canonical_hiding_a_finished_game_is_refused_too()
    {
        var board = BoardState.Empty();
        board.SetOff(15, Side.A);
        board.SetMine(3, 2, Side.B).SetOff(13, Side.B);
        var real = BackgammonGame.From(board, Side.A).Canonical();

        // Strip the ending: the position is won, the text says it is not. The check has to catch the
        // omission as well as the invention, or "keep playing after you have lost" stays available.
        var forged = real[..real.IndexOf("|over=", StringComparison.Ordinal)] + "|over=0";
        Assert.Throws<FormatException>(() => BackgammonGame.ParseCanonical(forged));
    }

    [Theory]
    [InlineData("")]
    [InlineData("pts=|barA=0")]              // no version prefix
    [InlineData("v1|pts=|barA=0|barB=0")]    // no turn field
    [InlineData("v99|pts=|barA=0|barB=0|offA=15|offB=15|turn=a|ply=0|over=0")]
    [InlineData("v1|pts=|barA=0|barB=0|offA=15|offB=15|turn=z|ply=0|over=0")]
    public void Malformed_canonicals_are_refused(string canonical)
        => Assert.ThrowsAny<Exception>(() => BackgammonGame.ParseCanonical(canonical));

    /* ════════════════════════ the settings snapshot ════════════════════════ */

    [Fact]
    public void Platform_settings_are_read_in_seconds_and_stored_in_milliseconds()
    {
        var settings = MatchSettings.FromPlatform("""
            {"enabled":true,"default_rake_bps":500,
             "clock":{"per_move_seconds":30,"reserve_seconds":90,"grace_trigger_seconds":10,"grace_floor_seconds":25}}
            """, rakeBps: 250);

        Assert.Equal(30_000, settings.PerMoveMs);
        Assert.Equal(90_000, settings.ReserveMs);
        Assert.Equal(10_000, settings.GraceTriggerMs);
        Assert.Equal(25_000, settings.GraceFloorMs);
        // The rake comes from the GAME row, not the platform default — per-game rake is the whole point
        // of the column, and reading the platform's number here would silently ignore it.
        Assert.Equal(250, settings.RakeBps);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("{}")]
    [InlineData("""{"clock":{}}""")]
    [InlineData("""{"clock":{"per_move_seconds":0}}""")]
    [InlineData("not json")]
    public void A_missing_or_broken_knob_falls_back_to_the_seeded_defaults(string? json)
    {
        var settings = MatchSettings.FromPlatform(json, rakeBps: 500);
        Assert.Equal(MatchSettings.Defaults.PerMoveMs, settings.PerMoveMs);
        Assert.Equal(MatchSettings.Defaults.ReserveMs, settings.ReserveMs);
        Assert.Equal(500, settings.RakeBps);
    }

    [Fact]
    public void Match_settings_round_trip_so_a_match_keeps_the_terms_it_started_with()
    {
        var settings = MatchSettings.FromPlatform("""{"clock":{"per_move_seconds":30,"reserve_seconds":90}}""", 500);
        Assert.Equal(settings, MatchSettings.FromJson(settings.ToJson()));
    }
}
