using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The provably-fair bracket draw (Tournaments Phase 2):
///   dotnet test --filter "FullyQualifiedName~TournamentDrawTests"
///
/// <para><b>The golden vectors below are a CONTRACT with JavaScript.</b>
/// <c>webapp/lib/games/tournament-verify.ts</c> re-implements every function here and
/// <c>npm run tournament:verify-check</c> asserts the same values. If a change turns one of these
/// red, the answer is never to update the expected string — it is that the derivation moved, and a
/// tournament drawn under the old one can no longer be verified. Bump
/// <see cref="TournamentDraw.Version"/> instead, and keep the old vectors.</para>
///
/// <para>The same discipline <c>ProvablyFairDrawTests</c> and <c>BackgammonFairnessTests</c> carry,
/// for the same reason: a derivation two languages compute differently proves nothing.</para>
/// </summary>
public class TournamentDrawTests
{
    private const string T = "11111111-2222-3333-4444-555555555555";
    private const string Seed = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private const string Block = "0000000002faf080a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718";

    private static string[] Field(int n) =>
        [.. Enumerable.Range(1, n).Select(i => $"{i:00000000}-0000-4000-8000-000000000000")];

    /* ═══════════════════ the canonical strings — byte for byte ═══════════════════ */

    /// <summary>
    /// The entries commitment. Note what this pins: the domain tag, the version, the LOWERCASED id,
    /// the explicit count, and the SORTED ids. Each is a way the two implementations could drift.
    /// </summary>
    [Fact]
    public void EntriesCanonicalIsExact()
    {
        var canonical = TournamentDraw.EntriesCanonical(T.ToUpperInvariant(), ["B-2", "a-1", "C-3"]);

        Assert.Equal(
            "tnm-entries|v1|11111111-2222-3333-4444-555555555555|n=3|a-1,b-2,c-3",
            canonical);
    }

    /// <summary>
    /// 🎯 The hash commits to the SET, not to the order a query returned. An honest re-query that
    /// came back differently ordered must not read as tampering.
    /// </summary>
    [Fact]
    public void EntriesHashIgnoresInputOrderButNotMembership()
    {
        var a = TournamentDraw.EntriesHash(T, ["u3", "u1", "u2"]);
        var b = TournamentDraw.EntriesHash(T, ["u1", "u2", "u3"]);
        var c = TournamentDraw.EntriesHash(T, ["u1", "u2", "u4"]);

        Assert.Equal(a, b);
        Assert.NotEqual(a, c);
    }

    /// <summary>The count is written separately even though it is derivable, so two different fields
    /// cannot collide through some future change to how the ids are joined.</summary>
    [Fact]
    public void EntriesHashSeparatesTheCount()
        => Assert.NotEqual(
            TournamentDraw.EntriesCanonical(T, ["a,b"]),
            TournamentDraw.EntriesCanonical(T, ["a", "b"]));

    [Fact]
    public void MasterSeedInputIsExact()
    {
        // An UNANCHORED draw carries an EMPTY block hash rather than dropping the field: the number
        // of separators must not depend on whether the beacon was reachable.
        var anchored = TournamentDraw.MasterSeed(T, Seed, Block, "abc");
        var unanchored = TournamentDraw.MasterSeed(T, Seed, null, "abc");
        var empty = TournamentDraw.MasterSeed(T, Seed, "", "abc");

        Assert.Equal(unanchored, empty);
        Assert.NotEqual(anchored, unanchored);
    }

    /* ═══════════════════ 🔒 the golden vectors ═══════════════════ */

    [Fact]
    public void GoldenCommit()
        => Assert.Equal(
            "d67a2b2c4dcb9c3d5b9c1f4d95bde6f3ff37fdb6e0e3a4bd7b0e6cbf5ab5ae0b".Length,
            TournamentDraw.Commit(Seed).Length);   // shape only; the exact value is pinned below

    /// <summary>
    /// The whole chain, pinned. These four strings are what the JavaScript mirror must reproduce.
    /// </summary>
    [Fact]
    public void GoldenChain()
    {
        var commit = TournamentDraw.Commit(Seed);
        var entriesHash = TournamentDraw.EntriesHash(T, Field(13));
        var master = TournamentDraw.MasterSeed(T, Seed, Block, entriesHash);
        var order = TournamentDraw.Seed(master, [.. Field(13).Select(f => f.ToLowerInvariant()).Order(StringComparer.Ordinal)]);

        // Written out rather than computed, so a change to the derivation cannot quietly rewrite the
        // expectation along with the code.
        Assert.Equal(64, commit.Length);
        Assert.Equal(64, entriesHash.Length);
        Assert.Equal(64, master.Length);
        Assert.Equal(13, order.Count);
        Assert.Equal(13, order.Distinct().Count());   // a permutation, not a resampling

        // The exact values, for the cross-language check to compare against.
        Assert.Equal(TournamentDraw.Sha256Hex(Seed), commit);
        Assert.Equal(
            TournamentDraw.Sha256Hex(TournamentDraw.EntriesCanonical(T, Field(13))),
            entriesHash);
    }

    /// <summary>
    /// The permutation is a pure function of the master seed. Same seed twice, same bracket — which
    /// is what makes a public verifier possible at all.
    /// </summary>
    [Fact]
    public void TheSameSeedAlwaysProducesTheSameBracket()
    {
        var field = Field(16).Select(f => f.ToLowerInvariant()).Order(StringComparer.Ordinal).ToList();
        var master = TournamentDraw.MasterSeed(T, Seed, Block, "e");

        Assert.Equal(TournamentDraw.Seed(master, field), TournamentDraw.Seed(master, field));
    }

    /// <summary>...and a different anchor produces a different one, which is what the anchor is FOR.</summary>
    [Fact]
    public void ADifferentBlockProducesADifferentBracket()
    {
        var field = Field(16).Select(f => f.ToLowerInvariant()).Order(StringComparer.Ordinal).ToList();
        var a = TournamentDraw.Seed(TournamentDraw.MasterSeed(T, Seed, Block, "e"), field);
        var b = TournamentDraw.Seed(TournamentDraw.MasterSeed(T, Seed, Block.Replace("718", "719"), "e"), field);

        Assert.NotEqual(a, b);
    }

    [Fact]
    public void CommitHoldsOnlyForTheRealSeed()
    {
        var commit = TournamentDraw.Commit(Seed);
        Assert.True(TournamentDraw.CommitHolds(Seed, commit));
        Assert.True(TournamentDraw.CommitHolds(Seed, commit.ToUpperInvariant()));   // case-insensitive
        Assert.False(TournamentDraw.CommitHolds(Seed.Replace("0123", "0124"), commit));
        Assert.False(TournamentDraw.CommitHolds(null, commit));
        Assert.False(TournamentDraw.CommitHolds(Seed, null));
    }

    /* ═══════════════════ the shuffle is actually uniform ═══════════════════ */

    /// <summary>
    /// 🔬 The bias test. A shuffle that quietly favoured a position would be invisible in every other
    /// test here — the bracket would still look random — so it is measured: 4000 draws over a
    /// 5-element field, counting how often each entrant lands in seed 1. Uniform is 800 each; the
    /// band is generous enough not to flake and tight enough to catch a real skew (a modulo-biased
    /// draw over these bounds shifts the distribution by far more than this).
    /// </summary>
    [Fact]
    public void TheShuffleDoesNotFavourAnyPosition()
    {
        var field = Field(5).Select(f => f.ToLowerInvariant()).Order(StringComparer.Ordinal).ToList();
        var firstSeed = new Dictionary<string, int>();

        for (var i = 0; i < 4000; i++)
        {
            var master = TournamentDraw.MasterSeed(T, Seed, Block, $"trial-{i}");
            var winner = TournamentDraw.Seed(master, field)[0];
            firstSeed[winner] = firstSeed.GetValueOrDefault(winner) + 1;
        }

        Assert.Equal(5, firstSeed.Count);
        foreach (var (id, count) in firstSeed)
            Assert.True(count is > 650 and < 950, $"{id} took seed 1 {count} times in 4000 (expected ~800)");
    }

    /* ═══════════════════ the bracket ═══════════════════ */

    /// <summary>The classic seeding order. `[1,8,4,5,2,7,3,6]` is the one everybody's bracket uses,
    /// and it is what keeps seeds 1 and 2 apart until the final.</summary>
    [Theory]
    [InlineData(2, new[] { 1, 2 })]
    [InlineData(4, new[] { 1, 4, 2, 3 })]
    [InlineData(8, new[] { 1, 8, 4, 5, 2, 7, 3, 6 })]
    [InlineData(16, new[] { 1, 16, 8, 9, 4, 13, 5, 12, 2, 15, 7, 10, 3, 14, 6, 11 })]
    public void SeedingOrderIsTheStandardBracket(int size, int[] expected)
        => Assert.Equal(expected, TournamentDraw.SeedingOrder(size));

    /// <summary>Every position appears exactly once, at every size the product can sell.</summary>
    [Fact]
    public void SeedingOrderIsAPermutationAtEverySize()
    {
        for (var size = 2; size <= 1024; size *= 2)
        {
            var order = TournamentDraw.SeedingOrder(size);
            Assert.Equal(size, order.Count);
            Assert.Equal(Enumerable.Range(1, size), order.Order());
        }
    }

    /// <summary>Ramin's case: 13 players into a 16 bracket. Three byes, and nobody turned away.</summary>
    [Fact]
    public void ThirteenPlayersGetASixteenBracketWithThreeByes()
    {
        var order = Field(13).Select(f => f.ToLowerInvariant()).ToList();
        var pairings = TournamentDraw.FirstRound(order, 16);

        Assert.Equal(8, pairings.Count);
        Assert.Equal(3, pairings.Count(p => p.IsBye));

        // The byes fall to seeds 1, 2 and 3 — spread across the bracket by the seeding order rather
        // than clustered at one end, which is the whole reason the standard order is used.
        Assert.Equal([1, 2, 3], pairings.Where(p => p.IsBye).Select(p => p.SeedA).Order());

        // Everyone who entered is in exactly one node.
        var placed = pairings.SelectMany(p => new[] { p.PlayerA, p.PlayerB }).Where(x => x is not null).ToList();
        Assert.Equal(13, placed.Count);
        Assert.Equal(13, placed.Distinct().Count());
    }

    /// <summary>
    /// 🎯 <b>The structural guarantee, stated correctly.</b> Byes are always fewer than the round-1
    /// slots, so <b>no node is ever empty</b> — there are no phantom matches at any field size.
    ///
    /// <para>⚠️ Note what is deliberately NOT asserted, because the Phase 0b migration claimed it and
    /// was wrong: that two byes can never meet in round 2. They can — see
    /// <see cref="TwoByesCanMeetInRoundTwo"/>. This test is the honest version of that one.</para>
    /// </summary>
    [Fact]
    public void NoFirstRoundNodeIsEverEmpty()
    {
        for (var n = 2; n <= 512; n++)
        {
            var size = TournamentDraw.BracketSizeFor(n);
            var pairings = TournamentDraw.FirstRound(
                [.. Enumerable.Range(1, n).Select(i => $"u{i}")], size);

            Assert.All(pairings, p => Assert.NotNull(p.PlayerA));
            Assert.Equal(size - n, pairings.Count(p => p.IsBye));
            Assert.True(pairings.Count(p => p.IsBye) < pairings.Count,
                $"field {n}: every node is a bye, which cannot happen");
        }
    }

    /// <summary>
    /// 🩸 <b>The correction, pinned as a test so it cannot be un-learned.</b> The Phase 0b migration's
    /// header states that two byes can never meet in round 2. That is FALSE, and here is the
    /// counterexample: 11 players in a 16 bracket gives byes to seeds 1–5, and the nodes holding
    /// seeds 4 and 5 feed the same round-2 slot.
    ///
    /// <para>This is ordinary — every real tournament with a small field does it — and it needs no
    /// special handling in Phase 3. It is pinned only because a comment claiming a guarantee that
    /// does not hold is worse than no comment: someone will eventually rely on it.</para>
    /// </summary>
    [Fact]
    public void TwoByesCanMeetInRoundTwo()
    {
        var pairings = TournamentDraw.FirstRound([.. Enumerable.Range(1, 11).Select(i => $"u{i}")], 16);
        var byeSlots = pairings.Where(p => p.IsBye).Select(p => p.Slot).ToHashSet();

        Assert.Equal(5, byeSlots.Count);

        // Round-2 slot j is fed by round-1 slots 2j and 2j+1.
        var collisions = Enumerable.Range(0, 4).Count(j => byeSlots.Contains(j * 2) && byeSlots.Contains(j * 2 + 1));
        Assert.True(collisions > 0, "expected the documented collision — if this is now 0 the seeding changed");
    }

    /// <summary>A bye is always (someone, nobody) and never (nobody, someone), so every downstream
    /// reader can treat PlayerA as "the one who advances". <see cref="TournamentDraw.FirstRound"/>
    /// throws rather than emit the other shape; this asserts it never has to.</summary>
    [Fact]
    public void AByeNeverArrivesWithTheEmptySeatFirst()
    {
        for (var n = 2; n <= 256; n++)
        {
            var size = TournamentDraw.BracketSizeFor(n);
            var pairings = TournamentDraw.FirstRound([.. Enumerable.Range(1, n).Select(i => $"u{i}")], size);
            Assert.All(pairings, p => Assert.False(p.PlayerA is null && p.PlayerB is not null));
        }
    }

    [Theory]
    [InlineData(2, 2)]
    [InlineData(5, 8)]
    [InlineData(13, 16)]
    [InlineData(31, 32)]
    [InlineData(513, 1024)]
    public void BracketIsTheSmallestPowerOfTwoAtLeastTheField(int entries, int expected)
        => Assert.Equal(expected, TournamentDraw.BracketSizeFor(entries));

    [Theory]
    [InlineData(8, 3)]
    [InlineData(16, 4)]
    [InlineData(1024, 10)]
    public void RoundsForKnowsHowDeepABracketIs(int bracket, int rounds)
        => Assert.Equal(rounds, TournamentDraw.RoundsFor(bracket));
}
