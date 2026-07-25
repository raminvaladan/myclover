using Clover.Core.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The staked-match arithmetic (Games Phase 5):
///   dotnet test --filter "FullyQualifiedName~StakeTermsTests"
///
/// <para>Four numbers decide who ends up with how much TRX, and they are computed in two places — here
/// and in <c>public.settle_game_match</c>. These tests do two jobs. The first is to pin the IDENTITIES
/// that make the ledger balance, across every rake the registry can express, rather than checking one
/// worked example and hoping. The second is to pin the exact figures that the live-DB probe produced
/// from the SQL side, so the two implementations are held to one set of numbers instead of two.</para>
///
/// <para>The identity that matters most is the third one: what the winner receives on-chain, plus the
/// stake that never left their wallet, must equal what the ledger says they are owed. Get that wrong and
/// nothing errors — a winner is simply, quietly, paid the wrong amount.</para>
/// </summary>
public class StakeTermsTests
{
    /// <summary>Every rake the games registry's CHECK constraint allows: 0 to 2000 bps (0–20%).</summary>
    public static TheoryData<int> EveryLegalRake
    {
        get
        {
            var data = new TheoryData<int>();
            for (var bps = 0; bps <= 2000; bps += 25) data.Add(bps);
            data.Add(1); data.Add(499); data.Add(501); data.Add(1999);
            return data;
        }
    }

    /// <summary>Stakes from the 10 TRX floor to the 1000 TRX ceiling, plus the awkward ones between.</summary>
    public static TheoryData<long> Stakes => new()
    {
        1, 7, 999_999, 1_000_000, 10_000_000, 33_333_333, 100_000_000, 1_000_000_000,
    };

    /* ═══════════════════════ the identities the ledger rests on ═══════════════════════ */

    [Theory]
    [MemberData(nameof(EveryLegalRake))]
    public void Payout_plus_rake_is_always_the_whole_pot(int rakeBps)
    {
        // Σ(locks) = Σ(payout + rake) is THE per-match invariant, and settle_game_match refuses to
        // commit without it. If this identity can fail for any rake, that function can raise on a real
        // match — mid-game, inside the transaction that was ending it.
        foreach (var stake in new long[] { 1, 999_999, 10_000_000, 1_000_000_000 })
        {
            var t = new StakeTerms(stake, rakeBps);
            Assert.Equal(t.PotSun, t.PayoutSun + t.RakeSun);
        }
    }

    [Theory]
    [MemberData(nameof(Stakes))]
    public void The_pot_is_both_stakes(long stake)
        => Assert.Equal(stake * 2, new StakeTerms(stake, 500).PotSun);

    [Theory]
    [MemberData(nameof(EveryLegalRake))]
    public void What_moves_on_chain_plus_the_winners_own_stake_is_what_they_are_owed(int rakeBps)
    {
        // The whole reason only the loser's stake is transferred. If TransferSun were ever
        // (payout − something else), the winner would be short by exactly that something and the ledger
        // would still balance — which is why this is asserted rather than assumed.
        foreach (var stake in new long[] { 10_000_000, 33_333_333, 1_000_000_000 })
        {
            var t = new StakeTerms(stake, rakeBps);
            Assert.Equal(t.PayoutSun, t.TransferSun + stake);
        }
    }

    [Theory]
    [MemberData(nameof(EveryLegalRake))]
    public void The_transfer_is_never_negative_at_the_minimum_stake(int rakeBps)
    {
        // At the 20% ceiling the rake is 40% of one stake, so the transfer is 60% of it — comfortably
        // positive. This is the property that lets the settlement path treat a non-positive transfer as
        // an alert rather than a case.
        var t = new StakeTerms(10_000_000, rakeBps);
        Assert.True(t.TransferSun >= 6_000_000, $"rake {rakeBps}bps left only {t.TransferSun} sun to transfer");
    }

    /* ═══════════════════════ rounding, and which way it goes ═══════════════════════ */

    [Fact]
    public void The_rounding_remainder_stays_with_the_player()
    {
        // 7 sun staked, 5% of a 14-sun pot = 0.7 sun. Floor division gives the house 0 and the winner
        // 14. Rounding the other way would take a sun off the player on most matches, forever, for no
        // reason anyone could defend.
        var t = new StakeTerms(7, 500);
        Assert.Equal(0, t.RakeSun);
        Assert.Equal(14, t.PayoutSun);
    }

    [Fact]
    public void A_zero_rake_pays_the_whole_pot()
    {
        var t = new StakeTerms(10_000_000, 0);
        Assert.Equal(0, t.RakeSun);
        Assert.Equal(20_000_000, t.PayoutSun);
        Assert.Equal(10_000_000, t.TransferSun);
    }

    [Theory]
    [MemberData(nameof(EveryLegalRake))]
    public void The_rake_never_exceeds_its_share_of_the_pot(int rakeBps)
    {
        var t = new StakeTerms(1_000_000_000, rakeBps);
        Assert.True(t.RakeSun <= t.PotSun * rakeBps / 10_000);
        Assert.True(t.RakeSun >= 0);
    }

    /* ═══════════════════════ the figures the SQL probe produced ═══════════════════════ */

    [Fact]
    public void It_matches_settle_game_match_on_the_probed_case()
    {
        // Straight from the Phase 5 live-DB probe against settle_game_match:
        //   settle -> settled pot=200000000 rake=10000000 payout=190000000 transfer=90000000
        // Two implementations, one set of numbers. If this test and that probe ever disagree, one of
        // them has been changed without the other.
        var t = new StakeTerms(100_000_000, 500);
        Assert.Equal(200_000_000, t.PotSun);
        Assert.Equal(10_000_000, t.RakeSun);
        Assert.Equal(190_000_000, t.PayoutSun);
        Assert.Equal(90_000_000, t.TransferSun);
    }

    [Fact]
    public void A_thousand_TRX_stake_does_not_overflow()
    {
        // The registry ceiling, at the maximum rake. Nowhere near int64, and worth stating: the
        // 18-decimal chains gated off elsewhere are exactly where this stops being true.
        var t = new StakeTerms(1_000_000_000, 2000);
        Assert.Equal(2_000_000_000, t.PotSun);
        Assert.Equal(400_000_000, t.RakeSun);
        Assert.Equal(1_600_000_000, t.PayoutSun);
        Assert.Equal(600_000_000, t.TransferSun);
    }
}
