# FLAG: address-poisoning "dust" shows on the lottery wallet's on-chain card

**Status:** ✅ **FIXED 2026-07-19** (wallet-only). The single choke point was the display read
`BlockchainService.GetTRXTransactions` (`crypto-wallet-service/internal/service/trx_transactions.go`): it now
drops **incoming** transfers below `minCreditSun` (1000 sun = 0.001 TRX) — the same floor the deposit monitor
already uses to refuse crediting dust — so the lottery transparency card, the wallet page, and the activity
feed all inherit it (they all read this one endpoint via `/api/lottery-wallet` and `/api/trx-transactions`),
and `unique_participants` no longer counts dust senders. The filter is deliberately placed in
`GetTRXTransactions`, **not** the shared `fetchTRXPage`, so the scanner's read (`GetTRXTransfersSince`) and the
crediting logic are untouched — this is a **display** threshold (poisoning hygiene), never a money rule.
Ramin re-hit it 2026-07-19 (a fresh `c0c03b7f…d5fed2` "+0.00 Deposit" in his wallet activity), which is what
prompted the fix. Original flag below.

## Symptom

Every real ticket purchase is accompanied on the lottery page's **"ON-CHAIN TRANSACTIONS"** card by an
extra **"Unknown · RECEIVED · +0.00 TRX"** row next to the real payment. Ramin saw it on the Phase-5 E2E
(lottery *Hermes 17*, wallet `TNydYnBN7d5apyjKggsmWD5JGbNNjvJE22`):

| row | hash | amount | from | rendered as |
| --- | --- | --- | --- | --- |
| real payment | `2ddd36dec1…1501888c` | 3.068369 TRX | `TTRtPPxBwTBAoe43Kqsv14U5FDiQasLcpL` (buyer's custodial wallet) | "amirmonfaredrad · RECEIVED · +3.07" ✅ |
| **phantom** | `61c6f33c3b…8fd4b097` | **7 sun = 0.000007 TRX** | `TUVcmMxpJz8QAvLQ5z3Sup32nUtvsihcpL` (external, unknown) | "Unknown · RECEIVED · +0.00" ⚠ |

## Root cause — it's address-poisoning dust, shown unfiltered

The `+0.00` is a **real 7-sun `TransferContract`** to the lottery wallet from an external address that is
**neither a platform user nor a platform wallet** (so the UI labels it "Unknown"), and whose amount rounds
to `+0.00` under the card's `amount_native.toFixed(2)`. It is **address-poisoning dust**: the sender address
`TUV…tvsihcpL` was crafted to share the buyer's `TTR…QasLcpL` **`cpL` suffix** (the classic poisoning MO),
and 7 sun is a textbook poisoning amount. Poisoners watch the chain and dust any address that just moved
real funds, so in practice one lands per purchase — hence "every ticket."

**Why it reaches the card:** the deposit-CREDITING path already filters this (the deposit monitor skips
incoming `< minCreditSun` = 1000 sun — the [[confirmation-finality-initiative]] dust fix), but the on-chain
**display** path does not:

- Go `BlockchainService.GetTRXTransactions` → `fetchTRXPage` (`crypto-wallet-service/internal/service/trx_transactions.go:124,199-240`)
  filters to `TransferContract` only, but does **NOT** drop tiny/dust-value transfers.
- webapp `GET /api/lottery-wallet` (`webapp/app/api/lottery-wallet/route.ts:79-83,156-183`) faithfully maps
  every returned tx, and **counts every incoming `from` in `unique_participants`** (route.ts:179-181).
- `webapp/components/lottery/OnChainTransactions.tsx` renders it: `amount_native.toFixed(2)` → "+0.00",
  no `wallets`/`platform_wallets` match → "Unknown".

## Severity: LOW (cosmetic + a minor stat), NO money/draw impact

- `total_collected`, `tickets_sold`, the draw, and payouts all read `lottery_tickets`/`transactions`, NOT
  the on-chain card — so the dust does **not** touch money or the draw.
- It DOES inflate the card's **`unique_participants`** by one per dust sender (route.ts:179), and it clutters
  the public **transparency** card with a confusing "Unknown +0.00" row — which reads badly on the one card
  whose whole job is to look trustworthy.

## Fix direction (for the new session — verify before acting)

1. **Confirm on-chain first**: look up `61c6f33c3b…8fd4b097` on TronScan mainnet and confirm it is an
   external 7-sun `TransferContract` (poisoning dust), not something the platform emits. (The diagnostic
   above already strongly indicates dust, but probe before filtering — don't hide a real emission.)
2. **Filter sub-threshold transfers on the DISPLAY/READ path**, mirroring the deposit monitor's
   `minCreditSun` (1000 sun). Cleanest single choke point: drop `amountSun < minCreditSun` inside
   `fetchTRXPage`/`GetTRXTransactions` in `trx_transactions.go` (so the webapp, `unique_participants`, and
   the full-history page all inherit it). Alternatively filter in `lottery-wallet/route.ts` (also fix the
   `unique_participants` set to exclude dust). Prefer the Go choke point.
3. **Do NOT filter the deposit/scan path** by this — `GetTRXTransfersSince` is the scanner's read and already
   has its own dust handling; keep the read-only history filter separate from the crediting logic.
4. Add a note that the threshold is a *display* threshold (poisoning-dust hygiene), not a money rule.

## What is NOT wrong (verified during triage)

- The **confirming lifecycle itself is correct**: the Hermes-17 purchase went `confirming` at 09:04:04 →
  reconciler finalized it at **09:05:13** (~69 s ≈ 19 confs) → `completed`, `total_collected=3068369`
  credited, `tickets_sold=1`. The `+0.00` dust is orthogonal to that.
