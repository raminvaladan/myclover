namespace Clover.Api.Services;

/// <summary>
/// Per-network gas strategy for the on-chain money paths. Outgoing token transfers (ticket payments,
/// prize/fee payouts, sweeps) burn the chain's NATIVE gas coin — TRX on TRON, BNB/ETH/POL on EVM — so
/// the lottery/treasury flows fund wallets with native gas and gate payouts on a minimum native balance.
///
/// TRON keeps its exact, battle-tested constants, so <see cref="For"/> returns byte-identical values for
/// every TRON network and the TRON money path is unchanged. EVM networks are DORMANT (no chain is
/// activated yet); their native amounts are conservative starting points and MUST be validated on a
/// testnet before any mainnet use. Amounts are in the chain's own smallest unit (sun = 1e-6 TRX for
/// TRON; wei = 1e-18 for EVM) because that is what the Go <c>/transfer/trx</c> (native) endpoint expects
/// in its <c>amount_sun</c> field.
/// </summary>
internal static class ChainGas
{
    public sealed record Profile(
        bool IsTron,
        long NativePerTransferSmallest, // native gas funded per outgoing transfer (draw wallet funding)
        long BuyerTopupSmallest,        // native gas injected into a buyer wallet before it pays
        double BuyerTopupTriggerNative, // top up a buyer only when its native balance is below this
        double MinNativeForPayout);     // min native balance of the RECIPIENT before attempting a prize
                                        // payout (DrawService gates on the winner's balance). 0 for chains
                                        // where the recipient needs no native gas to RECEIVE (EVM/Solana:
                                        // the sender pays fees + any ATA rent) — see For().

    /// <summary>
    /// Resolves the gas profile for a <c>chains.code</c>. TRON is matched by the <c>tron_</c> prefix (the
    /// only family live today); everything else uses the EVM profile. An empty/blank network → TRON (the
    /// bound/default network) so callers that don't yet carry a network stay on the TRON constants.
    /// </summary>
    public static Profile For(string? network)
    {
        var net = (network ?? "").Trim().ToLowerInvariant();
        var isTron = net.Length == 0 || net.StartsWith("tron");
        if (isTron)
        {
            // EXACT current TRON constants (sun). Do not change without re-validating the TRON money path.
            return new Profile(
                IsTron: true,
                NativePerTransferSmallest: 5_000_000, // 5 TRX — DrawService.TrxPerTransfer
                BuyerTopupSmallest: 3_000_000,        // 3 TRX — ticket/subscription buyer top-up
                BuyerTopupTriggerNative: 10,          // top up buyer when < 10 TRX
                MinNativeForPayout: 3);               // 3 TRX — DrawService prize-payout gate
        }

        if (net.StartsWith("solana"))
        {
            // Solana (SOL native, 9 decimals → lamports). DORMANT — tune on devnet before mainnet.
            // Unlike a pure-fee chain, a Solana SPL transfer can incur the ~2_039_280-lamport ATA rent to
            // create a first-time recipient's token account (the sender pays it), so the per-transfer
            // native funding must cover that worst case — not just the ~5_000-lamport fee.
            return new Profile(
                IsTron: false,
                NativePerTransferSmallest: 2_200_000, // 0.0022 SOL — ATA rent (2_039_280) + fee + headroom
                BuyerTopupSmallest: 2_200_000,        // 0.0022 SOL — a buyer's first SPL tx may create its own src ATA
                BuyerTopupTriggerNative: 0.0022,      // top up a buyer when its SOL is below one full reserve
                MinNativeForPayout: 0);               // a Solana recipient needs NO SOL to RECEIVE a token
        }

        // EVM (BNB/ETH/POL, 18 decimals). Conservative defaults — tune per chain on testnet before mainnet.
        return new Profile(
            IsTron: false,
            NativePerTransferSmallest: 500_000_000_000_000, // 0.0005 native per transfer
            BuyerTopupSmallest: 300_000_000_000_000,        // 0.0003 native buyer top-up
            BuyerTopupTriggerNative: 0.001,
            // 0: an EVM recipient needs no native gas to RECEIVE an ERC-20 (the sender pays gas). A
            // non-zero value here would gate on the winner's balance and spuriously defer every payout to
            // a zero-native winner (the common case) to a pending claim. Corrected during Phase 4 after
            // tracing that DrawService gates on the RECIPIENT's balance.
            MinNativeForPayout: 0);
    }
}
