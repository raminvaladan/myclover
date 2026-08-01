using System.Reflection;
using System.Text.RegularExpressions;
using Clover.Api.Services;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The paid-tournament ENTRY projection, Phase 1:
///   dotnet test --filter "FullyQualifiedName~TournamentEntryProjectionTests"
///
/// <para><b>Why a test reaches into a private SQL string.</b> This projection is not a helper that
/// happens to be written in SQL — it IS the feature, and the three ways it can be wrong all produce
/// SQL that parses, runs, and returns a plausible number. A receipt reading the advertised buy-in
/// instead of the amount charged is a false document about somebody's money; a refund labelled from
/// <c>tx_type</c> tells a player their returned entry was winnings. Neither is caught by a green
/// build, and the live probe that does catch them
/// (<c>supabase/probes/games_tournament_entry_p1_service_sql.sql</c>) needs a database and a
/// deploy. This runs in seven milliseconds on every commit.</para>
///
/// <para>🚨 <b>Every claim is paired with its opposite.</b> An assertion that the SQL "mentions
/// tx.amount" would pass on SQL that mentions both tx.amount and the buy-in — so each rule below also
/// asserts the wrong source is ABSENT, which is the half that can actually fail.</para>
/// </summary>
public class TournamentEntryProjectionTests
{
    private const BindingFlags Private = BindingFlags.NonPublic | BindingFlags.Static;

    private static string EntrySql(string tournamentRef)
        => (string)typeof(TournamentService)
            .GetMethod("EntryObjectSql", Private)!
            .Invoke(null, [tournamentRef])!;

    private static string TournamentSql()
        => (string)typeof(TournamentService).GetField("TournamentJson", Private)!.GetValue(null)!;

    /// <summary>Comments explain the rules; they must not be able to SATISFY them.</summary>
    private static string WithoutComments(string sql)
        => Regex.Replace(sql, @"--[^\n]*", "");

    /* ═══════════════════════ what the player was charged ═══════════════════════ */

    /// <summary>
    /// 🎯 The amount on a receipt is the amount that MOVED. `game_tournaments.buy_in_sun` is what the
    /// tournament advertises and `game_tournament_entries.buy_in_sun` is the entry's snapshot of the
    /// terms; both agree with the transaction today, and a receipt built on either would keep agreeing
    /// right up until the day they diverge — then quietly become a false document.
    /// </summary>
    [Fact]
    public void AmountComesFromTheTransactionAndFromNothingElse()
    {
        var sql = WithoutComments(EntrySql("t.id"));

        Assert.Contains("'amount_sun',     tx.amount", sql);
        // the half that can fail: neither buy-in column may appear anywhere in this projection
        Assert.DoesNotContain("buy_in_sun", sql);
    }

    /// <summary>
    /// A free entry has no transaction at all. With an inner join the row vanishes, and "entered, paid
    /// nothing" becomes indistinguishable from "not entered" — opposite answers, one JSON null.
    /// </summary>
    [Fact]
    public void TheTransactionIsLeftJoinedSoAFreeEntryStillExists()
    {
        var sql = WithoutComments(EntrySql("t.id"));

        Assert.Contains("left join public.transactions tx on tx.id = e.transaction_id", sql);
        // and no inner join onto transactions sneaked in beside it
        Assert.DoesNotContain("\n  join public.transactions", sql);
    }

    /* ═══════════════════════ what came back, and what it WAS ═══════════════════════ */

    /// <summary>
    /// 🩸 A prize, a host fee and a refund are all written as <c>tx_type = 'tournament_prize'</c> by
    /// <c>TournamentMoneyService.PayOneAsync</c>, so the transaction row cannot tell them apart. Only
    /// <c>game_ledger.kind</c> can. This is the same fix tournaments Phase 7 made for notifications,
    /// held to the projection a receipt reads.
    /// </summary>
    [Fact]
    public void ThePayoutKindComesFromTheLedger()
    {
        var sql = WithoutComments(EntrySql("t.id"));

        Assert.Contains("'kind',           l.kind", sql);
        Assert.Contains("from public.game_ledger l", sql);
        Assert.Contains("l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')", sql);
        // the half that can fail
        Assert.DoesNotContain("ptx.type", sql);
        Assert.DoesNotContain("tx.type", sql);
    }

    /// <summary>
    /// <c>game_tournament_entries.refund_transaction_id</c> and <c>prize_transaction_id</c> are
    /// declared in the Phase 0 schema, carry foreign keys to <c>transactions</c>, are granted to the
    /// browser — and are NEVER WRITTEN by any code path in this repository. They are the most
    /// convincing wrong answer available: reading them reports "no refund" for every refund that has
    /// ever been paid, and reports it silently.
    /// </summary>
    [Fact]
    public void TheNeverWrittenShortcutColumnsAreNotRead()
    {
        var sql = WithoutComments(EntrySql("t.id"));

        Assert.DoesNotContain("refund_transaction_id", sql);
        Assert.DoesNotContain("prize_transaction_id", sql);
    }

    /// <summary>
    /// The ledger says what was OWED; the chain says what arrived, which is less by the network fee
    /// reserve the game wallet burns to send it. A receipt needs both and must not print one as the
    /// other.
    /// </summary>
    [Fact]
    public void BothTheOwedAmountAndTheSentAmountAreCarried()
    {
        var sql = WithoutComments(EntrySql("t.id"));

        Assert.Contains("'amount_sun',     l.amount_sun", sql);   // owed, from the ledger
        Assert.Contains("'sent_sun',       ptx.amount", sql);     // arrived, from the chain
    }

    /* ═══════════════════════ one query, two call sites ═══════════════════════ */

    /// <summary>
    /// The page reads this embedded in the tournament and the purchase modal polls it alone. Two
    /// spellings of "what did this player pay" is how they come to disagree, so there is one, and the
    /// only thing that varies is which expression names the tournament.
    /// </summary>
    [Theory]
    [InlineData("t.id")]
    [InlineData("@id")]
    public void TheOnlyThingThatVariesBetweenCallSitesIsTheTournamentReference(string reference)
    {
        var sql = EntrySql(reference);

        Assert.Contains($"where e.tournament_id = {reference} and e.user_id = @userId::uuid", sql);
        Assert.Equal(EntrySql("t.id").Replace("= t.id and", $"= {reference} and"), sql);
    }

    /// <summary>
    /// Always scoped to the caller. Without it the standalone route would serve one player the
    /// receipt of whoever else entered.
    /// </summary>
    [Fact]
    public void TheEntryIsAlwaysScopedToTheCaller()
        => Assert.Contains("e.user_id = @userId::uuid", EntrySql("@id"));

    /* ═══════════════════════ the three seat counts ═══════════════════════ */

    /// <summary>
    /// 🩸 The bug this exists to prevent: the capacity gate counts <c>confirming + confirmed</c> while
    /// the page counted <c>confirmed</c> alone, so with one buy-in in flight a player was shown a free
    /// seat and then refused it. Both counts now ship, and they are DIFFERENT queries — a copy-paste
    /// that made them the same would restore the bug while looking like a fix.
    /// </summary>
    [Fact]
    public void HeldAndConfirmedAreDifferentQuestionsAndDifferentQueries()
    {
        var sql = WithoutComments(TournamentSql());

        Assert.Contains("'entries_confirmed'", sql);
        Assert.Contains("'entries_held'", sql);
        Assert.Contains("'entries_paying'", sql);

        // Three COUNTS, not five subqueries — `entry_status` and the embedded `entry` read the same
        // table without counting it, so the count that means something is this narrower one.
        Assert.Equal(3, Occurrences(sql, "select count(*) from public.game_tournament_entries e"));

        // Three DIFFERENT predicates, one each. A copy-paste that gave held the confirmed predicate
        // would restore the bug while reading like a fix, so each is asserted to appear exactly once.
        Assert.Equal(1, Occurrences(sql, "e.status = 'confirmed'"));                 // money PROVEN
        Assert.Equal(1, Occurrences(sql, "e.status in ('confirming','confirmed')"));  // the capacity gate
        Assert.Equal(1, Occurrences(sql, "e.status = 'confirming'"));                 // in flight
    }

    /// <summary>
    /// The caller's own entry rides along with the tournament, so the page behind the modal does not
    /// have to make a second call to know whether the person looking at it has paid.
    /// </summary>
    [Fact]
    public void TheTournamentCarriesTheViewersOwnEntry()
    {
        var sql = WithoutComments(TournamentSql());

        Assert.Contains("'entry', (", sql);
        // entry_status stays beside it: four surfaces read it, and adding a richer object is not a
        // reason to break them.
        Assert.Contains("'entry_status', (", sql);
    }

    /// <summary>
    /// The seed of the draw is the secret that would let someone predict the bracket. It is served —
    /// if at all — only by the verify endpoint, once the draw is over. Restated here because this
    /// phase widened the payload.
    /// </summary>
    [Fact]
    public void TheDrawSeedIsStillNotInThePublicPayload()
        => Assert.DoesNotContain("server_seed", TournamentSql());

    private static int Occurrences(string haystack, string needle)
    {
        int n = 0, i = 0;
        while ((i = haystack.IndexOf(needle, i, StringComparison.Ordinal)) >= 0) { n++; i += needle.Length; }
        return n;
    }
}
