using System.Globalization;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// <b>How much of this user's balance is actually theirs to spend?</b> The one question every path
/// that moves a user's coin has to ask, and — since marketplace M0 — the one place that answers it.
///
/// <para>This platform has no internal balance: a user's money IS the on-chain balance of their
/// custodial wallet. So every claim against that balance is a ROW somebody has to remember to
/// subtract — an in-flight withdrawal, the admin's freeze, a live game stake hold — and the chain's
/// own number is only ever a ceiling. The subtraction list lives in SQL, in
/// <c>spendable_balance_parts()</c>, where <see cref="Services.GameEscrowService"/>'s holds and
/// every hold added after it are respected by all callers at once.</para>
///
/// <para><b>Why this class exists at all.</b> That list used to be hand-copied into five call sites,
/// and two of them were already wrong — the lottery ticket reserve pre-check omitted game holds, and
/// a tournament buy-in checked nothing whatsoever. The lesson is not "duplication is untidy": <b>a
/// hold that only some paths respect is not a hold</b>, and its failure mode is a match winner who
/// cannot be paid because the loser spent the stake mid-game. A shared helper is the only shape in
/// which adding auction bid holds later does not mean auditing six files again.</para>
///
/// <para>The per-operation <b>fee reserve stays with the caller</b> (see <see cref="ChainGas"/>): it
/// differs per operation, so it is folded into <c>requiredNative</c>, never into availability.</para>
///
/// <para>This <b>replaces</b> the old <c>GameStakeHold</c> helper, which was deleted rather than left
/// in place. It answered for one term of the list, and a second front door that returns part of the
/// answer is how the five inconsistent copies happened in the first place.</para>
/// </summary>
internal static class SpendableBalance
{
    /// <summary>The parts of the answer, so a caller can say WHY the figure is lower than the chain's.</summary>
    internal sealed class Parts
    {
        /// <summary>chain − in-flight − frozen − game holds, in sun. May be negative — that is a real
        /// state (a frozen account with a live hold), and clamping is the display layer's job.</summary>
        public long Available { get; init; }
        public long InFlight { get; init; }
        public long Frozen { get; init; }
        public long GameHold { get; init; }
        /// <summary>Marketplace A1: coin reserved against a live auction bid (the bidder's authorised max).</summary>
        public long AuctionHold { get; init; }

        /// <summary>Everything spoken for that is still sitting in the wallet, in sun.</summary>
        public long HeldTotal => InFlight + Frozen + GameHold + AuctionHold;
    }

    /// <summary>
    /// The subtraction list, straight from SQL. Every column is aliased: an unaliased snake_case
    /// column arrives as a silent 0 through Dapper, and this is a money path.
    /// </summary>
    public static async Task<Parts> PartsAsync(
        NpgsqlConnection conn, string userId, string network, long chainBalanceSun, CancellationToken ct)
        => await conn.QuerySingleAsync<Parts>(new CommandDefinition(
            """
            select available as Available, in_flight as InFlight, frozen as Frozen,
                   game_hold as GameHold, auction_hold as AuctionHold
              from public.spendable_balance_parts(@uid::uuid, @net, @chain)
            """,
            new { uid = userId, net = network, chain = chainBalanceSun }, cancellationToken: ct));

    /// <summary>Spendable sun for this user on this network, given the chain balance just read.</summary>
    public static async Task<long> SunAsync(
        NpgsqlConnection conn, string userId, string network, long chainBalanceSun, CancellationToken ct)
        => await conn.ExecuteScalarAsync<long?>(new CommandDefinition(
            "select public.spendable_balance_sun(@uid::uuid, @net, @chain)",
            new { uid = userId, net = network, chain = chainBalanceSun }, cancellationToken: ct)) ?? 0;

    /// <summary>
    /// The whole question, asked once: read the chain balance, subtract everything already committed
    /// out of it, and decide whether <paramref name="requiredNative"/> (cost + the caller's own fee
    /// reserve) fits.
    ///
    /// <para>Note the balance read stays OUTSIDE any row lock — it is an HTTP hop to the wallet
    /// service, and a network round-trip must never be holding a lock. That makes this a
    /// <b>pre-check</b>, not a guarantee: the authoritative, serialized decisions are the SQL claim
    /// functions (<c>claim_withdrawal</c>, <c>claim_game_stakes</c>), which take the same figure
    /// under a lock. This exists so a user is refused with a sentence they can act on instead of a
    /// job that quietly never settles.</para>
    /// </summary>
    public static async Task<Verdict> AffordAsync(
        NpgsqlConnection conn, WalletServiceClient wallet,
        string userId, string network, string walletAddress, string symbol,
        double requiredNative, double scale, CancellationToken ct)
    {
        // requiredNative is passed through so the wallet service's own answer stays a sane floor and
        // an outage still throws here (fail-closed) rather than reading as "balance 0, refused".
        var balance = await wallet.CheckBalanceAsync(walletAddress, requiredNative, network, symbol, ct);
        var chainNative = balance.UsdtBalance ?? 0d;
        var chainSun = (long)Math.Round(chainNative * scale, MidpointRounding.AwayFromZero);

        var parts = await PartsAsync(conn, userId, network, chainSun, ct);

        // Decided in SUN, the integer domain, never in coins: `available / scale >= requiredNative`
        // is a float comparison that can refuse an exactly-funded wallet on a representation error.
        // Ceiling, so a fractional sun is always required rather than forgiven — a pre-check that
        // rounds in the user's favour just moves the failure to the transfer, where it costs more.
        var requiredSun = (long)Math.Ceiling(requiredNative * scale);
        return new Verdict(
            Ok: parts.Available >= requiredSun,
            AvailableNative: parts.Available / scale,
            HeldNative: parts.HeldTotal / scale,
            ChainNative: chainNative,
            RequiredNative: requiredNative,
            Symbol: symbol);
    }

    /// <summary>The answer, plus the numbers needed to explain it to the person being refused.</summary>
    internal readonly record struct Verdict(
        bool Ok, double AvailableNative, double HeldNative, double ChainNative, double RequiredNative, string Symbol)
    {
        private static string F(double v) => Math.Max(v, 0d).ToString("F4", CultureInfo.InvariantCulture);

        /// <summary>
        /// Why the payment was refused, in one sentence. It reports the <b>available</b> figure, not
        /// the chain's — telling somebody "you have 100, need 50" while refusing them is how a
        /// support ticket nobody can reproduce gets written. When something is on hold the message
        /// says so, because the difference between "you are broke" and "your coin is committed to a
        /// match you are still playing" is the whole answer to their next question.
        /// </summary>
        public string Message => HeldNative > 0
            ? $"Insufficient {Symbol}: you have {F(AvailableNative)} available ({F(HeldNative)} {Symbol} is on hold for a live game, a pending withdrawal or an account freeze), need {F(RequiredNative)} {Symbol}."
            : $"Insufficient {Symbol}: you have {F(AvailableNative)}, need {F(RequiredNative)} {Symbol}.";
    }
}
