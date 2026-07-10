using System.Numerics;
using Clover.Core.Draw;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Unit tests for the provably-fair "Live Glass Draw" engine (Phase 1). Pure — no server/DB needed, so
/// these run without the contract-parity backends up:
///   dotnet test --filter "FullyQualifiedName~ProvablyFairDrawTests"
/// They pin the fairness guarantees Ramin locked: determinism, everyone-has-a-chance, the 2× points
/// boost ceiling, one-user-one-prize, linear (uncapped) weight by default, and — for older draws whose
/// snapshot opted in — the ~10% anti-whale cap math (with graceful low-participation relax).
/// </summary>
public class ProvablyFairDrawTests
{
    private static readonly DrawSettings S = DrawSettings.Default; // boost 2×, half 200, cap 0 (linear), base 1e6
    // The anti-whale cap is no longer the default (weight is linear since 2026-07-10). These tests still pin
    // that the cap MATH works, for older draws whose sealed snapshot set a non-zero cap — so they opt in.
    private static readonly DrawSettings Capped = S with { UserWeightCapPercent = 10 };
    private static string Seed(string s) => DrawCrypto.Sha256Hex(s);

    private static DrawEntry T(string code, string user, int points)
        => new(TicketId: $"tid-{code}", TicketCode: code, UserId: user, Points: points);

    /// <summary>n distinct users, each with `perUser` tickets, all with `points`. Ticket codes are unique + sortable.</summary>
    private static List<DrawEntry> Pool(int users, int perUser, int points)
    {
        var list = new List<DrawEntry>();
        for (var u = 0; u < users; u++)
            for (var k = 0; k < perUser; k++)
                list.Add(T($"{u:D4}-{k:D4}", $"user-{u:D4}", points));
        return list;
    }

    [Fact]
    public void Deterministic_same_inputs_same_result()
    {
        var pool = Pool(30, 2, 50);
        var master = Seed("master-A");
        var a = ProvablyFairDraw.Run(pool, 3, S, master);
        var b = ProvablyFairDraw.Run(pool, 3, S, master);

        Assert.Equal(a.ParticipantsHash, b.ParticipantsHash);
        Assert.Equal(
            a.Winners.Select(w => (w.Place, w.TicketId, w.WinningNumber)),
            b.Winners.Select(w => (w.Place, w.TicketId, w.WinningNumber)));
    }

    [Fact]
    public void Different_seed_changes_the_place1_winner()
    {
        var pool = Pool(40, 1, 0); // uniform 40-way → place-1 winner should vary across seeds
        var place1 = new HashSet<string>();
        for (var i = 0; i < 8; i++)
            place1.Add(ProvablyFairDraw.Run(pool, 1, S, Seed($"seed-{i}")).Winners[0].UserId);

        Assert.True(place1.Count >= 2, "the winning number should move with the seed");
    }

    [Fact]
    public void ParticipantsHash_is_order_independent()
    {
        var pool = Pool(12, 2, 10);
        var shuffled = pool.AsEnumerable().Reverse().ToList();
        Assert.Equal(
            ProvablyFairDraw.HashCanonical(pool, S),
            ProvablyFairDraw.HashCanonical(shuffled, S));
    }

    [Fact]
    public void One_user_wins_at_most_one_place()
    {
        // 1 whale with 500 tickets + 6 others → whale must NOT sweep the top places.
        var pool = new List<DrawEntry>();
        pool.AddRange(Pool(1, 500, 0));                 // user-0000, 500 tickets
        for (var u = 1; u <= 6; u++) pool.Add(T($"solo-{u}", $"user-{u:D4}", 0));

        var winners = ProvablyFairDraw.Run(pool, 5, S, Seed("no-double")).Winners;

        Assert.Equal(winners.Select(w => w.UserId).Distinct().Count(), winners.Count);
    }

    [Fact]
    public void Winner_count_is_capped_by_distinct_users()
    {
        var pool = Pool(3, 4, 10);            // only 3 distinct users, 12 tickets
        var winners = ProvablyFairDraw.Run(pool, 10, S, Seed("few")).Winners;
        Assert.Equal(3, winners.Count);
    }

    [Fact]
    public void Every_ticket_keeps_a_positive_slice()
    {
        var pool = Pool(20, 1, 0);            // all zero-point newcomers
        var line = ProvablyFairDraw.Run(pool, 1, S, Seed("floor")).Line;
        Assert.All(line, t => Assert.True(t.Weight > BigInteger.Zero));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(50)]
    [InlineData(200)]
    [InlineData(100_000)]
    [InlineData(int.MaxValue)]
    public void Points_boost_stays_within_1x_to_2x(int points)
    {
        var w = ProvablyFairDraw.TicketWeight(points, S);
        Assert.True(w >= S.BaseWeightUnits, "boost never drops below 1×");
        Assert.True(w < 2 * S.BaseWeightUnits, "boost never reaches or exceeds 2×");
    }

    [Fact]
    public void Zero_points_is_exactly_base_weight()
        => Assert.Equal(S.BaseWeightUnits, ProvablyFairDraw.TicketWeight(0, S));

    [Fact]
    public void More_points_never_reduces_weight()
    {
        long prev = 0;
        foreach (var p in new[] { 0, 10, 100, 1_000, 100_000 })
        {
            var w = ProvablyFairDraw.TicketWeight(p, S);
            Assert.True(w >= prev);
            prev = w;
        }
    }

    [Fact]
    public void Whale_is_capped_near_ten_percent_of_the_line()
    {
        // 1 whale holding ~91% of raw weight + 10 small users. 11 distinct users ⇒ 10% cap is feasible.
        var pool = new List<DrawEntry>();
        pool.AddRange(Pool(1, 100, 0));                 // whale: 100 tickets
        for (var u = 1; u <= 10; u++) pool.Add(T($"small-{u:D2}", $"user-{u:D4}", 0));

        var outcome = ProvablyFairDraw.Run(pool, 1, Capped, Seed("whale"));
        var total = outcome.TotalWeight;
        var whale = outcome.Line.Where(t => t.UserId == "user-0000").Aggregate(BigInteger.Zero, (a, t) => a + t.Weight);

        // share ≈ 10% (floor slack), and definitely far below its uncapped ~91%.
        Assert.True(whale * 100 <= total * 11, "whale share must be ≤ ~11% after the cap");
        Assert.True(whale * 100 >= total * 9, "whale should still sit near the cap, not be zeroed");
    }

    [Fact]
    public void Default_weight_is_linear_no_cap()
    {
        // With the default settings (cap disabled), a whale's share of the line stays proportional to spend —
        // no clipping. 1 whale with 100 tickets + 10 singles ⇒ whale holds 100/110 ≈ 91% of the weight.
        var pool = new List<DrawEntry>();
        pool.AddRange(Pool(1, 100, 0));
        for (var u = 1; u <= 10; u++) pool.Add(T($"small-{u:D2}", $"user-{u:D4}", 0));

        var outcome = ProvablyFairDraw.Run(pool, 1, S, Seed("linear"));
        var whale = outcome.Line.Where(t => t.UserId == "user-0000").Aggregate(BigInteger.Zero, (a, t) => a + t.Weight);
        // 100 of 110 equal-weight tickets ⇒ ~90.9%, nowhere near a 10% cap.
        Assert.True(whale * 100 >= outcome.TotalWeight * 89, "linear weight: whale keeps its proportional share");
    }

    [Fact]
    public void Cap_relaxes_when_too_few_users()
    {
        // 3 equal users → a 10% cap is infeasible (3×10% < 100%) → weights stay equal (no cap applied).
        var pool = new List<DrawEntry>
        {
            T("a", "user-A", 0), T("b", "user-B", 0), T("c", "user-C", 0),
        };
        var line = ProvablyFairDraw.Run(pool, 1, Capped, Seed("three")).Line;
        Assert.True(line.Select(t => t.Weight).Distinct().Count() == 1, "equal users stay equal when the cap can't bind");
    }

    [Fact]
    public void Winning_number_is_within_range()
    {
        var pool = Pool(25, 2, 30);
        foreach (var w in ProvablyFairDraw.Run(pool, 4, S, Seed("range")).Winners)
        {
            Assert.True(w.WinningNumber >= BigInteger.Zero);
            Assert.True(w.WinningNumber < w.TotalAtPlace);
        }
    }

    [Fact]
    public void Empty_pool_yields_no_winners()
    {
        var outcome = ProvablyFairDraw.Run([], 3, S, Seed("empty"));
        Assert.Empty(outcome.Winners);
        Assert.Equal(BigInteger.Zero, outcome.TotalWeight);
    }
}
