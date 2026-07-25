using System.Text.Json;
using Clover.Core.Games.Backgammon;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Pins the backgammon engine to <c>webapp/lib/games/backgammon-fixtures.json</c> — the cross-language
/// canonical contract.
///
/// <para><b>Why a file instead of constants in this class.</b> Phase 4 publishes a page where anyone can
/// re-check a finished match in their own browser, which means a TypeScript port must reproduce this
/// engine's canonical strings and hashes exactly. Two implementations agreeing is only meaningful if
/// they are checked against the SAME bytes; golden values duplicated per language drift the first time
/// someone updates one of them, and the drift shows up as a verifier that says "tampered" about an
/// honest game. So the fixtures live once, beside the future verifier, and both sides are held to
/// them.</para>
///
/// <para>These tests failing means one of two things: the canonical format changed — which is a
/// BREAKING change to every transcript already recorded and needs the version bumping, not the file
/// regenerating — or a rules change altered which plays are legal. Neither should ever be a surprise.</para>
/// </summary>
public class BackgammonFixtureTests
{
    private static readonly JsonDocument Fixtures = LoadFixtures();

    private static JsonDocument LoadFixtures()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "backgammon-fixtures.json");
        Assert.True(File.Exists(path),
            $"Canonical fixtures missing at {path}. They are generated from Clover.Core.Games.Backgammon and " +
            "committed at webapp/lib/games/backgammon-fixtures.json.");
        return JsonDocument.Parse(File.ReadAllText(path));
    }

    private static JsonElement Root => Fixtures.RootElement;

    private static Side ParseSide(string token) => token switch
    {
        "a" => Side.A,
        "b" => Side.B,
        _ => throw new FormatException($"Unknown side token '{token}'."),
    };

    public static TheoryData<string> PositionNames => Names("positions");
    public static TheoryData<string> LegalPlayNames => Names("legalPlays");

    private static TheoryData<string> Names(string section)
    {
        var data = new TheoryData<string>();
        foreach (var el in Root.GetProperty(section).EnumerateArray())
            data.Add(el.GetProperty("name").GetString()!);
        return data;
    }

    private static JsonElement Entry(string section, string name)
        => Root.GetProperty(section).EnumerateArray().First(e => e.GetProperty("name").GetString() == name);

    [Fact]
    public void The_fixtures_were_produced_by_this_canonical_version()
        => Assert.Equal(BackgammonGame.CanonicalVersion, Root.GetProperty("canonicalVersion").GetInt32());

    [Theory]
    [MemberData(nameof(PositionNames))]
    public void Every_fixture_position_round_trips_and_hashes_the_same(string name)
    {
        var f = Entry("positions", name);
        var board = BoardState.ParseCanonical(f.GetProperty("board").GetString()!);

        // Parsing and re-serializing must be a no-op: a canonical form the verifier cannot invert is one
        // nobody can independently check.
        Assert.Equal(f.GetProperty("board").GetString(), board.Canonical());

        var game = BackgammonGame.From(board, ParseSide(f.GetProperty("turn").GetString()!), f.GetProperty("ply").GetInt32());
        Assert.Equal(f.GetProperty("gameCanonical").GetString(), game.Canonical());
        Assert.Equal(f.GetProperty("stateHash").GetString(), game.StateHash());
        Assert.Equal(f.GetProperty("pipA").GetInt32(), board.PipCount(Side.A));
        Assert.Equal(f.GetProperty("pipB").GetInt32(), board.PipCount(Side.B));

        // Only positions that claim to be real games carry the 15-checker invariant; the fixtures also
        // pin a deliberately degenerate board so the empty `pts=` serialization has a case of its own.
        if (f.GetProperty("playable").GetBoolean()) Assert.Null(board.Validate());
        else Assert.NotNull(board.Validate());
    }

    [Theory]
    [MemberData(nameof(LegalPlayNames))]
    public void Every_fixture_position_generates_exactly_the_recorded_legal_plays(string name)
    {
        var f = Entry("legalPlays", name);
        var board = BoardState.ParseCanonical(f.GetProperty("board").GetString()!);
        var dice = f.GetProperty("dice");
        var roll = new DiceRoll(dice[0].GetInt32(), dice[1].GetInt32());

        var expected = f.GetProperty("plays").EnumerateArray().Select(e => e.GetString()!).OrderBy(s => s, StringComparer.Ordinal).ToArray();
        var actual = BackgammonRules.LegalPlays(board, ParseSide(f.GetProperty("side").GetString()!), roll)
            .Select(p => p.Canonical()).OrderBy(s => s, StringComparer.Ordinal).ToArray();

        Assert.Equal(expected, actual);
    }

    [Fact]
    public void The_recorded_game_replays_to_the_same_hashes_ply_by_ply()
    {
        var fixture = Root.GetProperty("game");
        var game = BackgammonGame.New(Side.A);
        Assert.Equal(fixture.GetProperty("start").GetString(), game.Canonical());

        foreach (var ply in fixture.GetProperty("plies").EnumerateArray())
        {
            var side = ParseSide(ply.GetProperty("side").GetString()!);
            Assert.Equal(side, game.Turn);

            var dice = ply.GetProperty("dice");
            var roll = new DiceRoll(dice[0].GetInt32(), dice[1].GetInt32());
            var expectedPlay = ply.GetProperty("play").GetString()!;

            // The recorded play must still be one the engine offers — a rules change that quietly makes a
            // previously legal play illegal would invalidate real transcripts, and this is where it surfaces.
            var play = BackgammonRules.LegalPlays(game.Board, side, roll).FirstOrDefault(p => p.Canonical() == expectedPlay);
            Assert.True(play is not null, $"ply {ply.GetProperty("ply").GetInt32()}: '{expectedPlay}' is no longer legal for {roll}");

            game = game.Play(roll, play!);

            Assert.Equal(ply.GetProperty("boardAfter").GetString(), game.Board.Canonical());
            Assert.Equal(ply.GetProperty("stateHashAfter").GetString(), game.StateHash());
            Assert.Equal(ply.GetProperty("canonicalPly").GetString(),
                BackgammonGame.CanonicalPly(ply.GetProperty("ply").GetInt32(), side, roll, play!, game.StateHash()));
            Assert.Null(game.Board.Validate());
        }

        Assert.Equal(fixture.GetProperty("over").GetBoolean(), game.IsOver);
        Assert.Equal(fixture.GetProperty("winner").GetString(), game.Winner?.Token());
        Assert.Equal(fixture.GetProperty("result").GetString(), game.Result is null ? null : BackgammonGame.ResultToken(game.Result.Value));
        Assert.Equal(fixture.GetProperty("finalCanonical").GetString(), game.Canonical());
        Assert.Equal(fixture.GetProperty("finalStateHash").GetString(), game.StateHash());
    }

    [Fact]
    public void The_recorded_game_actually_finishes()
    {
        // A fixture that stops mid-game would still pass the replay test above while proving much less —
        // the end-of-game branches (bear-off, result classification) would never be exercised.
        Assert.True(Root.GetProperty("game").GetProperty("over").GetBoolean());
        Assert.NotNull(Root.GetProperty("game").GetProperty("winner").GetString());
        Assert.True(Root.GetProperty("game").GetProperty("plies").GetArrayLength() > 30);
    }

    /// <summary>
    /// Generation must stay cheap enough to run inside a request on a live server. Doubles with many
    /// spare checkers are the worst case, and the opening 4-4 is a realistic one — this pins the size of
    /// the search rather than its wall-clock time, so it cannot go flaky on a loaded CI box while still
    /// failing loudly if the sequence count ever explodes toward the safety ceiling.
    /// </summary>
    [Theory]
    [InlineData(1, 1)] [InlineData(2, 2)] [InlineData(3, 3)] [InlineData(4, 4)] [InlineData(5, 5)] [InlineData(6, 6)]
    public void Doubles_generation_stays_far_below_the_safety_ceiling(int d1, int d2)
    {
        var plays = BackgammonRules.LegalPlays(BoardState.Starting(), Side.A, new DiceRoll(d1, d2));
        Assert.NotEmpty(plays);
        Assert.True(plays.Count < BackgammonRules.MaxSequences / 4,
            $"{d1}-{d2} produced {plays.Count} sequences — approaching the {BackgammonRules.MaxSequences} ceiling");
    }
}
