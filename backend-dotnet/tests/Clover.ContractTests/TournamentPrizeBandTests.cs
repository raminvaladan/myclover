using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Why a prize slice can never be stranded. Tournaments Phase 4.
///   dotnet test --filter "FullyQualifiedName~TournamentPrizeBandTests"
///
/// <para>The division itself lives in <c>settle_game_tournament</c> and is proven against the real
/// schema by <c>supabase/probes/games_tournaments_p4_settlement_sql.sql</c>. What is pinned HERE is the
/// arithmetic that makes that division safe to write at all: <b>the placement bands exactly tile the
/// finishing positions</b>, so every place a prize split can name falls inside exactly one band.</para>
///
/// <para>🩸 <b>And the reason this file exists rather than trusting the probe alone.</b> The probe was
/// mutation-tested by making a band cover only its own place instead of the range it spans. Two tied
/// players then received half of the 3rd prize each and the 4th prize was stranded — yet
/// <c>Σ(in) = Σ(out)</c> stayed <b>GREEN</b>, because the rounding-remainder rule quietly swept the
/// orphaned slice to the champion. The ledger balanced perfectly while a quarter of the pool went to
/// the wrong person.</para>
///
/// <para>🎯 <b>A balance check is not a correctness check.</b> Only the written-out expected values
/// caught it. That is worth remembering the next time an invariant looks like enough.</para>
/// </summary>
public class TournamentPrizeBandTests
{
    /// <summary>
    /// The bands a FULL field produces, as (placement, howMany): the champion, then the losers of each
    /// round from the final backwards. Derived the way the engine derives them — one winner per node,
    /// so round <c>r</c> of a full bracket has <c>size / 2^r</c> nodes and therefore that many losers.
    /// </summary>
    private static List<(int Placement, int Count)> BandsFor(int bracketSize)
    {
        var bands = new List<(int, int)> { (1, 1) };
        for (var round = TournamentSettings.RoundsFor(bracketSize); round >= 1; round--)
        {
            var losers = bracketSize;
            for (var i = 0; i < round; i++) losers /= 2;
            bands.Add((TournamentSettings.PlacementForRoundLoser(bracketSize, round), losers));
        }
        return bands;
    }

    /// <summary>
    /// 🎯 <b>The theorem the whole payout rests on:</b> the bands partition <c>1 … bracketSize</c> with
    /// no gap and no overlap. A band at placement <c>p</c> holding <c>n</c> players covers places
    /// <c>p … p+n−1</c>, and those ranges laid end to end are exactly every finishing position.
    ///
    /// <para>That is what makes "pool the slices a band covers" total, rather than a heuristic that
    /// happens to work for the splits on offer today. It is why a split naming place 4 — a place no
    /// player ever holds — still reaches somebody.</para>
    /// </summary>
    [Theory]
    [InlineData(4)]
    [InlineData(8)]
    [InlineData(16)]
    [InlineData(64)]
    [InlineData(1024)]
    public void TheBandsExactlyTileEveryFinishingPosition(int bracketSize)
    {
        var covered = new HashSet<int>();

        foreach (var (placement, count) in BandsFor(bracketSize))
        {
            for (var place = placement; place < placement + count; place++)
            {
                Assert.True(covered.Add(place),
                    $"bracket {bracketSize}: place {place} is covered by two bands");
                Assert.InRange(place, 1, bracketSize);
            }
        }

        Assert.Equal(bracketSize, covered.Count);   // no gaps either
    }

    /// <summary>
    /// ...and every place a split may name is inside that tiling, for every capacity on offer and
    /// every split the platform ships. This is the statement "no prize slice can be stranded",
    /// checked rather than argued.
    ///
    /// <para>It holds because <see cref="TournamentSettings.MaxPaidPlaces"/> caps paid places at half
    /// the field, and half the field is comfortably inside a tiling that runs to the whole of it.</para>
    /// </summary>
    [Fact]
    public void NoSplitCanNameAPlaceThatNoBandCovers()
    {
        foreach (var capacity in TournamentSettings.DefaultCapacities)
        {
            var covered = BandsFor(capacity)
                .SelectMany(b => Enumerable.Range(b.Placement, b.Count))
                .ToHashSet();

            foreach (var (name, slices) in TournamentSettings.DefaultPrizeSplits)
            {
                Assert.True(slices.Count <= TournamentSettings.MaxPaidPlaces(capacity),
                    $"{name} pays {slices.Count} places, more than half of a {capacity} field");

                foreach (var slice in slices)
                    Assert.True(covered.Contains(slice.Place),
                        $"{name} names place {slice.Place}, which no band of a {capacity} bracket covers — "
                        + "its share would be stranded in the game wallet");
            }
        }
    }

    /// <summary>
    /// The specific case the whole rule was written for, spelled out: in an 8 bracket the two
    /// semifinal losers are BOTH 3rd, their band covers places 3 and 4, and nobody is 4th.
    ///
    /// <para>A payout that looked up "the player whose placement = 4" would pay nobody. With
    /// <c>top_4</c> that is 15% of the prize pool left behind in a wallet the treasury sweep would
    /// eventually treat as revenue.</para>
    /// </summary>
    [Fact]
    public void TheSemifinalLosersBandCoversThirdAndFourth()
    {
        var bands = BandsFor(8);

        var third = bands.Single(b => b.Placement == 3);
        Assert.Equal(2, third.Count);                       // two players share it
        Assert.Equal([3, 4], Enumerable.Range(third.Placement, third.Count));

        Assert.DoesNotContain(bands, b => b.Placement == 4);   // nobody is placed 4th

        // ...and top_4 names place 4, which is exactly why the band has to cover it.
        Assert.Contains(TournamentSettings.DefaultPrizeSplits["top_4"], s => s.Place == 4);
    }
}
