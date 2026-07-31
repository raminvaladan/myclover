using System.Text.Json;
using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Pins the bracket draw to <c>webapp/lib/games/tournament-fixtures.json</c> — the cross-language
/// canonical contract. Tournaments Phase 2.
///
/// <para><b>Why a file rather than constants in this class.</b> This phase publishes a page where
/// anyone recomputes a tournament's bracket in their own browser, which means the TypeScript port
/// must reproduce these canonical strings and permutations exactly. Two implementations agreeing is
/// only meaningful if they are checked against the SAME bytes: golden values duplicated per language
/// drift the first time someone updates one of them, and the drift surfaces as a verifier calling an
/// honest draw rigged. So the fixtures live once, beside the verifier, and both sides are held to
/// them — this file, and <c>npm run tournament:verify-check</c>.</para>
///
/// <para>Exactly the arrangement <see cref="BackgammonFixtureTests"/> already uses.</para>
/// </summary>
public class TournamentFixtureTests
{
    private static readonly JsonDocument Fixtures = LoadFixtures();

    private static JsonDocument LoadFixtures()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "tournament-fixtures.json");
        Assert.True(File.Exists(path),
            $"Tournament fixtures missing at {path}. They are generated from Clover.Core.Games.TournamentDraw " +
            "and committed at webapp/lib/games/tournament-fixtures.json.");
        return JsonDocument.Parse(File.ReadAllText(path));
    }

    private static JsonElement Root => Fixtures.RootElement;
    private static string Str(string key) => Root.GetProperty(key).GetString()!;

    [Fact]
    public void VersionMatches()
        => Assert.Equal(TournamentDraw.Version, Root.GetProperty("version").GetInt32());

    [Fact]
    public void CommitMatches()
        => Assert.Equal(Str("commit"), TournamentDraw.Commit(Str("serverSeed")));

    /// <summary>An UNANCHORED draw carries an EMPTY block hash rather than dropping the field. If the
    /// two sides ever disagreed about the separator count, this is the vector that would catch it.</summary>
    [Fact]
    public void UnanchoredMasterSeedMatches()
        => Assert.Equal(Str("unanchoredMaster"),
            TournamentDraw.MasterSeed(Str("tournamentId"), Str("serverSeed"), null, "abc"));

    [Fact]
    public void SeedingOrdersMatch()
    {
        foreach (var entry in Root.GetProperty("seedingOrders").EnumerateObject())
        {
            var expected = entry.Value.EnumerateArray().Select(e => e.GetInt32()).ToList();
            Assert.Equal(expected, TournamentDraw.SeedingOrder(int.Parse(entry.Name)));
        }
    }

    /// <summary>
    /// Every case, end to end: the canonical entries string, its hash, the master seed, the
    /// permutation, and the first round pairing for pairing.
    ///
    /// <para>The permutation is the one that matters. A shuffle that walked the array upward, or drew
    /// from a half-open range instead of an inclusive one, produces a perfectly plausible bracket
    /// from the same bytes — and would be invisible to every test that only checks "is it a
    /// permutation". This vector is what makes the two languages provably the same draw.</para>
    /// </summary>
    [Fact]
    public void EveryCaseMatches()
    {
        var tid = Str("tournamentId");
        var seed = Str("serverSeed");
        var block = Str("beaconBlockHash");

        foreach (var c in Root.GetProperty("cases").EnumerateArray())
        {
            var n = c.GetProperty("entrants").GetInt32();
            var seedOrder = c.GetProperty("seedOrder").EnumerateArray().Select(e => e.GetString()!).ToList();
            // Back to the canonical (sorted) input the draw actually shuffles.
            var field = seedOrder.OrderBy(u => u, StringComparer.Ordinal).ToList();

            Assert.Equal(c.GetProperty("entriesCanonical").GetString(),
                TournamentDraw.EntriesCanonical(tid, field));

            var eh = TournamentDraw.EntriesHash(tid, field);
            Assert.Equal(c.GetProperty("entriesHash").GetString(), eh);

            var master = TournamentDraw.MasterSeed(tid, seed, block, eh);
            Assert.Equal(c.GetProperty("masterSeed").GetString(), master);

            var bracket = c.GetProperty("bracketSize").GetInt32();
            Assert.Equal(bracket, TournamentDraw.BracketSizeFor(n));

            Assert.Equal(seedOrder, TournamentDraw.Seed(master, field));

            var expected = c.GetProperty("firstRound").EnumerateArray().ToList();
            var actual = TournamentDraw.FirstRound(seedOrder, bracket);
            Assert.Equal(expected.Count, actual.Count);

            for (var i = 0; i < actual.Count; i++)
            {
                Assert.Equal(expected[i].GetProperty("slot").GetInt32(), actual[i].Slot);
                Assert.Equal(expected[i].GetProperty("seedA").GetInt32(), actual[i].SeedA);
                Assert.Equal(expected[i].GetProperty("seedB").GetInt32(), actual[i].SeedB);
                Assert.Equal(GetOrNull(expected[i], "playerA"), actual[i].PlayerA);
                Assert.Equal(GetOrNull(expected[i], "playerB"), actual[i].PlayerB);
                Assert.Equal(expected[i].GetProperty("isBye").GetBoolean(), actual[i].IsBye);
            }
        }
    }

    /// <summary>
    /// The bracket TOPOLOGY, pinned across the language boundary too. Tournaments Phase 3.
    ///
    /// <para>Every other vector in this file is about the DERIVATION — which permutation the seed
    /// produces. This one is about the tree: which node a winner advances into, and which seat of it.
    /// It joins the contract because Phase 3 made both sides read it — the engine advances rounds with
    /// <see cref="TournamentDraw.FeedFrom"/> and the bracket page draws the tree with the TypeScript
    /// <c>feedFrom</c> — and a disagreement there renders an honest tournament as a broken one.</para>
    ///
    /// <para>🩸 The specific way TypeScript can drift here and C# cannot: <c>slot / 2</c> on an ODD
    /// slot is 0.5 in JavaScript. The mirror floors it; these vectors are what would notice if a
    /// later edit stopped flooring it.</para>
    /// </summary>
    [Fact]
    public void FeedsMatch()
    {
        var feeds = Root.GetProperty("feeds").EnumerateArray().ToList();
        Assert.NotEmpty(feeds);

        foreach (var f in feeds)
        {
            var actual = TournamentDraw.FeedFrom(
                f.GetProperty("round").GetInt32(), f.GetProperty("slot").GetInt32());

            Assert.Equal(f.GetProperty("toRound").GetInt32(), actual.Round);
            Assert.Equal(f.GetProperty("toSlot").GetInt32(), actual.Slot);
            Assert.Equal(f.GetProperty("intoPlayerA").GetBoolean(), actual.IntoPlayerA);
        }
    }

    private static string? GetOrNull(JsonElement el, string name)
        => el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}
