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
}
