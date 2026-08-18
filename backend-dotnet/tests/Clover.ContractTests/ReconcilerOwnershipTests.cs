using System.Reflection;
using System.Text.RegularExpressions;
using Clover.Api.Services;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// One money path, one owner:
///   dotnet test --filter "FullyQualifiedName~ReconcilerOwnershipTests"
///
/// <para><b>Why this file exists, in one paragraph.</b> Several background reconcilers watch the SAME
/// <c>transactions</c> table for rows sitting at <c>confirming</c>. Each owns follow-up work the
/// others know nothing about — releasing an escrow hold, stamping a winner paid, writing a tournament
/// buy-in into <c>game_ledger</c> and letting the entry into the field. Whichever reconciler reaches a
/// row first flips it to <c>completed</c>, and from that moment the rightful owner's query — which
/// looks for <c>confirming</c> — can never see it again. The money has moved and nothing records what
/// it was for.</para>
///
/// <para>🩸 <b>This is not hypothetical.</b> It happened on the platform's FIRST live paid tournament
/// entry, 2026-08-01. Tournaments Phase 4 minted <c>tournament_entry</c> and <c>tournament_prize</c>
/// and did not add them to the lottery reconciler's exclusion list, so at 18:45:21 the LOTTERY
/// reconciler confirmed a backgammon buy-in, ran none of its own branches, and logged
/// <i>"Payout confirmed on-chain: tournament_entry"</i>. The entry stayed <c>confirming</c> forever,
/// no ledger row was written, and 10 TRX sat in the game wallet with nothing recording that it was
/// owed — so the treasury sweep would eventually have read it as revenue. The same race would have
/// swallowed every prize, host fee and refund confirmation, notifications included.</para>
///
/// <para><b>What makes this test worth having rather than a comment.</b> The rule was already written,
/// in a comment, directly above the line that broke it — <i>"a money path gets exactly one owner"</i>.
/// A comment cannot fail a build. This reads the reconcilers' REAL SQL and fails if a type is ever
/// claimed twice, so the next <c>tx_type</c> cannot repeat it.</para>
/// </summary>
public class ReconcilerOwnershipTests
{
    private const BindingFlags Private = BindingFlags.NonPublic | BindingFlags.Static;

    private static string Sql(Type owner, string field)
        => (string)owner.GetField(field, Private)!.GetValue(null)!;

    /// <summary>Comments explain the rule; they must not be able to SATISFY it.</summary>
    private static string WithoutComments(string sql) => Regex.Replace(sql, @"--[^\n]*", "");

    /// <summary>Every <c>'name'::tx_type</c> token in a query, in order.</summary>
    private static string[] TxTypes(string sql) =>
        Regex.Matches(WithoutComments(sql), @"'(\w+)'::tx_type").Select(m => m.Groups[1].Value).Distinct().ToArray();

    private static string LotterySql() => Sql(typeof(DrawService), "ConfirmingPayoutsSql");
    private static string TournamentSql() => Sql(typeof(TournamentMoneyService), "InFlightSql");
    private static string MarketplaceSql() => Sql(typeof(MarketplaceEscrowService), "InFlightSql");

    /* ═══════════════════════ the invariant ═══════════════════════ */

    /// <summary>
    /// 🎯 The whole point. Anything the tournament reconciler CLAIMS, the lottery reconciler must
    /// EXCLUDE — and both lists are read out of the SQL those reconcilers actually run.
    /// </summary>
    [Fact]
    public void EveryTypeTheTournamentReconcilerClaimsIsExcludedByTheLotteryOne()
    {
        var claimed = TxTypes(TournamentSql());
        var lottery = WithoutComments(LotterySql());

        Assert.NotEmpty(claimed);
        foreach (var type in claimed)
        {
            // Present at all…
            Assert.Contains($"'{type}'::tx_type", lottery);
            // …and present on the NOT IN side. Reading it out of the exclusion clause specifically is
            // what stops a type being "mentioned" somewhere harmless and counted as handled.
            Assert.Contains($"'{type}'::tx_type", NotInClause(lottery));
        }
    }

    /// <summary>
    /// The escrow pair, which is the same rule proved once already — Games Phase 5 added it after the
    /// same class of near-miss, and it must not be lost to a later edit.
    /// </summary>
    [Theory]
    [InlineData("game_stake")]
    [InlineData("game_payout")]
    public void TheGameEscrowTypesStayExcludedFromTheLotteryReconciler(string type)
        => Assert.Contains($"'{type}'::tx_type", NotInClause(WithoutComments(LotterySql())));

    /// <summary>
    /// 🎯 The same invariant for the MARKETPLACE reconciler, and this one is the reason the rule finally
    /// has a third party to it: marketplace M3 added its three tx_types and its owner in one commit,
    /// which is what the tournament incident's post-mortem asked for. Anything
    /// <see cref="MarketplaceEscrowService"/> claims, the lottery reconciler must exclude.
    /// </summary>
    [Fact]
    public void EveryTypeTheMarketplaceReconcilerClaimsIsExcludedByTheLotteryOne()
    {
        var claimed = TxTypes(MarketplaceSql());
        var lottery = WithoutComments(LotterySql());

        Assert.NotEmpty(claimed);
        foreach (var type in claimed)
            Assert.Contains($"'{type}'::tx_type", NotInClause(lottery));
    }

    /// <summary>
    /// And it must claim all three. An escrow leg the reconciler does not look at is a pot that stays
    /// <c>funding</c> for ever after its coin has already moved — the tournament failure, on a bigger
    /// number.
    /// </summary>
    [Theory]
    [InlineData("escrow_fund")]
    [InlineData("escrow_release")]
    [InlineData("escrow_compensation")]
    [InlineData("escrow_refund")]
    [InlineData("escrow_postage")]
    // Marketplace A1. Claimed BEFORE anything writes one (A4 does), because a leg the lottery
    // reconciler has been told to ignore and nobody has been told to watch is a transfer that sits
    // `confirming` for ever — the tournament incident, on a bigger number.
    [InlineData("auction_capture")]
    public void TheMarketplaceReconcilerClaimsEveryEscrowLeg(string type)
        => Assert.Contains(type, TxTypes(MarketplaceSql()));

    /// <summary>
    /// 🎯 The invariant stated the other way round, and the one that actually protects a member's coin:
    /// <c>auction_capture</c> is the ONLY leg on this platform that moves money OUT of a member's own
    /// wallet on the platform's initiative. If the lottery reconciler ever stopped excluding it, two
    /// reconcilers would both walk the same transfer — and the loser of that race marks a confirmed
    /// capture as reverted, releasing a hold on coin that has already left.
    /// </summary>
    [Fact]
    public void TheAuctionCaptureIsExcludedByTheLotteryReconciler()
        => Assert.Contains("'auction_capture'::tx_type", NotInClause(WithoutComments(LotterySql())));

    /// <summary>
    /// The marketplace and tournament reconcilers must not overlap either. The rule is pairwise, and
    /// checking only against the lottery one would miss the day two SPECIALISED reconcilers both claim
    /// a shared label.
    /// </summary>
    [Fact]
    public void TheSpecialisedReconcilersClaimDisjointSets()
    {
        var marketplace = TxTypes(MarketplaceSql());
        var tournament = TxTypes(TournamentSql());
        Assert.Empty(marketplace.Intersect(tournament));
    }

    /// <summary>
    /// 🚨 The control, and without it every assertion above passes on a query that excludes
    /// EVERYTHING. The lottery's own payout types must NOT be in its exclusion list, or the reconciler
    /// that pays winners would quietly stop looking at prizes.
    /// </summary>
    [Theory]
    [InlineData("prize")]
    [InlineData("creator_fee")]
    [InlineData("platform_fee")]
    public void TheLotterysOwnTypesAreNotExcluded(string type)
        => Assert.DoesNotContain($"'{type}'::tx_type", NotInClause(WithoutComments(LotterySql())));

    /// <summary>
    /// Both reconcilers must still be looking at the same thing — rows that are broadcast but not yet
    /// final. A reconciler whose predicate drifted off <c>confirming</c> would stop resolving anything
    /// at all, silently, which is how this failure mode hides.
    /// </summary>
    [Fact]
    public void BothReconcilersResolveBroadcastButUnconfirmedRows()
    {
        foreach (var sql in new[] { WithoutComments(LotterySql()), WithoutComments(TournamentSql()) })
        {
            Assert.Contains("t.status = 'confirming'::tx_status", sql);
            Assert.Contains("t.tx_hash is not null", sql);
        }
    }

    /// <summary>
    /// The tournament reconciler must claim BOTH its types. `tournament_prize` carries every payout —
    /// prize, host fee and refund alike — so dropping it would strand all three at the last step, after
    /// the coin had already gone.
    /// </summary>
    [Fact]
    public void TheTournamentReconcilerClaimsBothOfItsTypes()
    {
        var claimed = TxTypes(TournamentSql());
        Assert.Contains("tournament_entry", claimed);
        Assert.Contains("tournament_prize", claimed);
    }

    /// <summary>
    /// The exclusion clause alone — everything from `not in (` to its closing bracket. Kept narrow on
    /// purpose: a type named anywhere else in the query is not excluded by being mentioned.
    /// </summary>
    private static string NotInClause(string sql)
    {
        var start = sql.IndexOf("not in (", StringComparison.Ordinal);
        Assert.True(start >= 0, "the lottery reconciler no longer has a `not in (…)` exclusion at all");
        var end = sql.IndexOf(')', start);
        Assert.True(end > start, "the `not in (` clause is not closed");
        return sql[start..end];
    }
}
