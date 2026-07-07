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
        double MinNativeForPayout,      // min native balance of the RECIPIENT before attempting a prize
                                        // payout (DrawService gates on the winner's balance). 0 for chains
                                        // where the recipient needs no native gas to RECEIVE (EVM/Solana:
                                        // the sender pays fees + any ATA rent) — see For().
        long NativeFeeReserveSmallest); // native coin withheld from EACH outgoing prize/fee amount so the
                                        // lottery wallet's OWN balance covers that transfer's network burn
                                        // (native-coin-only, Phase 3 — the gas wallet is retired). The
                                        // recipient nets (amount − reserve); the shortfall is the network
                                        // fee. Must be ≥ the real per-transfer burn; tune per chain on testnet.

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
            // TRON gas/top-up constants (sun). Do not change the funding amounts without re-validating the
            // TRON money path.
            return new Profile(
                IsTron: true,
                NativePerTransferSmallest: 5_000_000, // 5 TRX — native gas funded into the lottery wallet
                                                      // per outgoing transfer (the wallet now sends the
                                                      // native prize/fee itself, so it needs its own gas)
                BuyerTopupSmallest: 3_000_000,        // 3 TRX — native gas subsidy so a buyer who deposited
                                                      // ~exactly the ticket price can still pay the burn
                BuyerTopupTriggerNative: 10,          // ensure the buyer keeps ≥10 TRX of gas headroom after
                                                      // paying (else top up) — see the handler
                MinNativeForPayout: 0,                // native-coin-only: a recipient needs NO native gas to
                                                      // RECEIVE the native prize (the sending lottery wallet
                                                      // pays the burn). A non-zero value would gate on the
                                                      // WINNER's balance and defer every fresh (0-native)
                                                      // winner to a pending claim — same reasoning as EVM/Solana.
                NativeFeeReserveSmallest: 500_000);   // 0.5 TRX withheld per outgoing transfer — safely covers
                                                      // a TRX transfer's ~0.27 TRX bandwidth burn; the winner
                                                      // nets (prize − 0.5 TRX), which is the network fee.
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
                MinNativeForPayout: 0,                // a Solana recipient needs NO SOL to RECEIVE a token
                NativeFeeReserveSmallest: 10_000);    // DORMANT — ~5_000-lamport fee + headroom; tune on devnet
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
            MinNativeForPayout: 0,
            NativeFeeReserveSmallest: 1_000_000_000_000_000); // DORMANT — 0.001 native withheld per transfer;
                                                              // native transfer gas ≈ 21_000 × gasPrice. Tune
                                                              // per EVM chain on testnet (18dp long-bounded).
    }
}
