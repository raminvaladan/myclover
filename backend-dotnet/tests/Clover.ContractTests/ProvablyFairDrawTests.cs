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

    /// <summary>Payout terms for `places` winners. The hash commits to the terms, but no weight and no winner
    /// depends on them, so every fairness test below is indifferent to the split — this only feeds the v2
    /// canonical. The terms' own guarantees are pinned separately, further down.</summary>
    private static DrawTerms Terms(int places) => DrawTerms.FromJson(places, null);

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
        var a = ProvablyFairDraw.Run(pool, Terms(3), S, master);
        var b = ProvablyFairDraw.Run(pool, Terms(3), S, master);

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
            place1.Add(ProvablyFairDraw.Run(pool, Terms(1), S, Seed($"seed-{i}")).Winners[0].UserId);

        Assert.True(place1.Count >= 2, "the winning number should move with the seed");
    }

    [Fact]
    public void ParticipantsHash_is_order_independent()
    {
        var pool = Pool(12, 2, 10);
        var shuffled = pool.AsEnumerable().Reverse().ToList();
        Assert.Equal(
            ProvablyFairDraw.HashCanonical(pool, S, null, ProvablyFairDraw.CanonicalV1),
            ProvablyFairDraw.HashCanonical(shuffled, S, null, ProvablyFairDraw.CanonicalV1));
    }

    [Fact]
    public void One_user_wins_at_most_one_place()
    {
        // 1 whale with 500 tickets + 6 others → whale must NOT sweep the top places.
        var pool = new List<DrawEntry>();
        pool.AddRange(Pool(1, 500, 0));                 // user-0000, 500 tickets
        for (var u = 1; u <= 6; u++) pool.Add(T($"solo-{u}", $"user-{u:D4}", 0));

        var winners = ProvablyFairDraw.Run(pool, Terms(5), S, Seed("no-double")).Winners;

        Assert.Equal(winners.Select(w => w.UserId).Distinct().Count(), winners.Count);
    }

    [Fact]
    public void Winner_count_is_capped_by_distinct_users()
    {
        var pool = Pool(3, 4, 10);            // only 3 distinct users, 12 tickets
        var winners = ProvablyFairDraw.Run(pool, Terms(10), S, Seed("few")).Winners;
        Assert.Equal(3, winners.Count);
    }

    [Fact]
    public void Every_ticket_keeps_a_positive_slice()
    {
        var pool = Pool(20, 1, 0);            // all zero-point newcomers
        var line = ProvablyFairDraw.Run(pool, Terms(1), S, Seed("floor")).Line;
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

        var outcome = ProvablyFairDraw.Run(pool, Terms(1), Capped, Seed("whale"));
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

        var outcome = ProvablyFairDraw.Run(pool, Terms(1), S, Seed("linear"));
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
        var line = ProvablyFairDraw.Run(pool, Terms(1), Capped, Seed("three")).Line;
        Assert.True(line.Select(t => t.Weight).Distinct().Count() == 1, "equal users stay equal when the cap can't bind");
    }

    [Fact]
    public void Winning_number_is_within_range()
    {
        var pool = Pool(25, 2, 30);
        foreach (var w in ProvablyFairDraw.Run(pool, Terms(4), S, Seed("range")).Winners)
        {
            Assert.True(w.WinningNumber >= BigInteger.Zero);
            Assert.True(w.WinningNumber < w.TotalAtPlace);
        }
    }

    [Fact]
    public void Empty_pool_yields_no_winners()
    {
        var outcome = ProvablyFairDraw.Run([], Terms(3), S, Seed("empty"));
        Assert.Empty(outcome.Winners);
        Assert.Equal(BigInteger.Zero, outcome.TotalWeight);
    }

    // ── canonical v2: the payout terms are committed, not merely stored (finding #20) ──

    private static DrawTerms Cfg(int winnerCount, params (int Place, int Percent)[] split)
        => new(winnerCount, split);

    [Fact]
    public void ParticipantsHash_commits_to_the_prize_split()
    {
        // The exact attack #20 described: same entries, same settings, same winner_count — only the split
        // moves, from 70/30 to 99/1. Under v1 this changed nothing that was hashed, so the public verifier
        // stayed green while the payout no longer matched what buyers bought into.
        var pool = Pool(6, 1, 0);
        var honest = ProvablyFairDraw.HashCanonical(pool, S, Cfg(2, (1, 70), (2, 30)));
        var rewritten = ProvablyFairDraw.HashCanonical(pool, S, Cfg(2, (1, 99), (2, 1)));

        Assert.NotEqual(honest, rewritten);
    }

    [Fact]
    public void ParticipantsHash_commits_to_winner_count()
    {
        // 5 advertised prizes quietly restated as 1.
        var pool = Pool(6, 1, 0);
        Assert.NotEqual(
            ProvablyFairDraw.HashCanonical(pool, S, Cfg(5, (1, 60), (2, 10), (3, 10), (4, 10), (5, 10))),
            ProvablyFairDraw.HashCanonical(pool, S, Cfg(1, (1, 100))));
    }

    [Fact]
    public void Terms_are_hashed_in_place_order_not_array_order()
    {
        // jsonb hands the array back in whatever order it was stored, so the hash must not depend on it —
        // otherwise an honest reorder would read as tampering.
        var pool = Pool(4, 1, 0);
        Assert.Equal(
            ProvablyFairDraw.HashCanonical(pool, S, Cfg(2, (1, 70), (2, 30))),
            ProvablyFairDraw.HashCanonical(pool, S, Cfg(2, (2, 30), (1, 70))));
    }

    [Fact]
    public void Terms_change_the_hash_but_never_a_weight_or_a_winner()
    {
        // The split says who gets paid what; it must have no say in who wins. If this ever fails, the
        // commitment has leaked into the draw itself.
        var pool = Pool(12, 2, 40);
        var master = Seed("terms-are-inert");
        var a = ProvablyFairDraw.Run(pool, Cfg(3, (1, 80), (2, 15), (3, 5)), S, master);
        var b = ProvablyFairDraw.Run(pool, Cfg(3, (1, 34), (2, 33), (3, 33)), S, master);

        Assert.NotEqual(a.ParticipantsHash, b.ParticipantsHash);
        Assert.Equal(a.Line.Select(t => t.Weight), b.Line.Select(t => t.Weight));
        Assert.Equal(a.Winners.Select(w => w.TicketId), b.Winners.Select(w => w.TicketId));
    }

    [Fact]
    public void V1_canonical_ignores_the_terms_and_v2_does_not()
    {
        // v1 is frozen history: it must keep hashing exactly what it always hashed, terms or no terms.
        // Draws sealed under it still verify, so this is the line that must not move.
        var pool = Pool(5, 1, 0);
        Assert.Equal(
            ProvablyFairDraw.HashCanonical(pool, S, Cfg(2, (1, 70), (2, 30)), ProvablyFairDraw.CanonicalV1),
            ProvablyFairDraw.HashCanonical(pool, S, Cfg(9, (1, 100)), ProvablyFairDraw.CanonicalV1));

        Assert.NotEqual(
            ProvablyFairDraw.HashCanonical(pool, S, Cfg(2, (1, 70), (2, 30)), ProvablyFairDraw.CanonicalV1),
            ProvablyFairDraw.HashCanonical(pool, S, Cfg(2, (1, 70), (2, 30)), ProvablyFairDraw.CanonicalVersion));
    }

    [Fact]
    public void V2_without_terms_throws_rather_than_hashing_something_else()
    {
        var pool = Pool(3, 1, 0);
        Assert.Throws<ArgumentNullException>(
            () => ProvablyFairDraw.HashCanonical(pool, S, null, ProvablyFairDraw.CanonicalVersion));
    }

    [Fact]
    public void V1_still_reproduces_a_real_draw_sealed_before_the_change()
    {
        // The regression guard that matters. This is production data: lottery 48c71371 on Nile, whose
        // participants_hash was written by the ORIGINAL engine before the terms were committed. Recomputing
        // it here proves the v1 branch still hashes byte-for-byte what it always hashed — a golden generated
        // from this same code could only prove the code equals itself. If this ever goes red, every draw
        // sealed under v1 has just stopped verifying.
        var entries = new List<DrawEntry>
        {
            T("2232062392801774", "83d18f22-1774-4227-b93b-275ddce616ad", 0),
            T("3878288945326608", "d2758479-cb87-42b2-9760-65fbff03c890", 0),
            T("4573091712687596", "f78e1117-5979-426c-838b-1edff89074dc", 0),
            T("5055104623380285", "d2758479-cb87-42b2-9760-65fbff03c890", 0),
            T("5834410217852708", "f78e1117-5979-426c-838b-1edff89074dc", 0),
            T("6164639196521982", "f78e1117-5979-426c-838b-1edff89074dc", 0),
            T("9248663233984786", "83d18f22-1774-4227-b93b-275ddce616ad", 0),
            T("9434405074571962", "aa6edadd-dc76-43b7-860f-ce4239034ab5", 0),
        };
        // Its sealed snapshot, verbatim — note the absent canonical_version, which is what marks it v1.
        var sealed_ = DrawSettings.FromJson(
            """{"points_boost_max": 2, "countdown_seconds": 300, "points_half_boost": 200, "user_weight_cap_percent": 0}""");

        Assert.Equal(
            "f77e30409e3fd7ab6fe3e95aae1c8fc2adc485503490ff94eb4bbdc3bb1f561c",
            ProvablyFairDraw.HashCanonical(entries, sealed_, null, ProvablyFairDraw.CanonicalV1));
    }

    [Fact]
    public void V2_hashes_the_exact_canonical_bytes_the_JS_verifier_hashes()
    {
        // The cross-implementation contract, pinned to an EXTERNAL arbiter rather than to either side of it.
        // The expected hex below is sha256 of this exact byte string, taken with coreutils sha256sum:
        //
        //   v2|base=1000000|boostMaxMilli=2000|halfBoost=200|capPercent=0|winnerCount=2|winnersConfig=1:70,2:30
        //   2232062392801774|83d18f22-1774-4227-b93b-275ddce616ad|0
        //   … one line per ticket, no trailing newline (547 bytes)
        //
        // webapp/lib/draw-verify.ts has the twin of this test. If the two ever disagree, the public verifier
        // reads red on honest draws — so neither side may be edited without the other.
        var entries = new List<DrawEntry>
        {
            T("2232062392801774", "83d18f22-1774-4227-b93b-275ddce616ad", 0),
            T("3878288945326608", "d2758479-cb87-42b2-9760-65fbff03c890", 0),
            T("4573091712687596", "f78e1117-5979-426c-838b-1edff89074dc", 0),
            T("5055104623380285", "d2758479-cb87-42b2-9760-65fbff03c890", 0),
            T("5834410217852708", "f78e1117-5979-426c-838b-1edff89074dc", 0),
            T("6164639196521982", "f78e1117-5979-426c-838b-1edff89074dc", 0),
            T("9248663233984786", "83d18f22-1774-4227-b93b-275ddce616ad", 0),
            T("9434405074571962", "aa6edadd-dc76-43b7-860f-ce4239034ab5", 0),
        };

        Assert.Equal(
            "6f7dc09de3cf088478298df0ce52809a0220d07625038282695efa0d0f9f921b",
            ProvablyFairDraw.HashCanonical(entries, S, Cfg(2, (1, 70), (2, 30))));
    }

    [Fact]
    public void Terms_from_jsonb_parse_place_ordered()
    {
        var t = DrawTerms.FromJson(2, """[{"place": 2, "percent": 30}, {"place": 1, "percent": 70}]""");
        Assert.Equal("winnerCount=2|winnersConfig=1:70,2:30", t.Canonical());
    }

    [Fact]
    public void Unreadable_terms_hash_as_no_terms_rather_than_a_guess()
    {
        // A config we cannot read must not quietly hash as something plausible — it should fail loudly at
        // verification instead.
        Assert.Equal("winnerCount=2|winnersConfig=", DrawTerms.FromJson(2, "{not json").Canonical());
        Assert.Equal("winnerCount=2|winnersConfig=", DrawTerms.FromJson(2, null).Canonical());
    }
}
