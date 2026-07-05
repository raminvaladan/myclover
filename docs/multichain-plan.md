# Multi-chain + Multi-token — Plan & Tracker

**Goal:** cut the user's felt network-fee (TRON USDT ticket ≈ $10 + ~$4 energy) by supporting
**cheaper chains** and **two stablecoins**, so a user can transact wherever fees are lowest.

## Decision (Ramin, 2026-07-05)
- **Chains:** `TRON` (live) + **EVM family** = BSC / Base / Arbitrum / Polygon + **Solana**. (TON considered, then dropped.)
- **Tokens:** **USDT + USDC**.
- **Architecture = "Per-chain on-chain, NO internal ledger."** Ramin explicitly rejected an internal-USD-ledger.
  Ticket buys stay **per-ticket on-chain transfers** (as today). The fee win comes from **users choosing a
  cheap chain** (Solana ~$0.0002, BSC/Base cents), NOT from off-chain accounting. Keeps the
  "on-chain = source of truth / transparency-first" positioning intact.
- **Lottery model:** each lottery settles on **exactly one (network, token)**, chosen by the creator at
  creation. **No bridging / no cross-chain pools.** Buyers must hold funds on the lottery's chain; winners
  are paid on that chain. A user can hold wallets on several chains and join whichever lottery on its chain.

### Consequences to keep in mind
- TRON per-ticket fee stays ~$3–4 (no ledger). To make TRON cheap too we'd add **energy-rental/staking**
  (optional, Phase 6). The main fee win is on the cheap chains.
- Operational cost: we must fund **gas + platform-fee + cold wallets on every chain** and run a **per-chain
  deposit monitor**.

## Key technical facts (recon 2026-07-05, workflow wrjc3kp9p)
- **Signing = secp256k1 (btcec)** → **EVM reuses TRON's signing**, and ERC-20 uses the same `0xa9059cbb`
  selector as TRC-20 → **one `EvmAdapter` covers all 4 EVM chains** (coin_type 60). **Solana is separate**
  (ed25519, coin_type 501, SPL token accounts + ATA auto-create + rent).
- Wallet derivation: BIP44, coin_type currently hard-coded 195 (TRON) in `pkg/tron/wallet.go` and in the
  .NET `WalletServiceClient` (`coin_type = 195`).
- Balance is **chain-derived live** via the Go wallet service — there is no internal balance/ledger.
- Deposit detection: Go `AddressMonitor` polls TronGrid every 15s and writes `transactions` rows.
- Fee/decimals gotcha: **USDT is 6 decimals on TRON but 18 on BSC** — decimals must be per-(chain,token).

## Phases (each: commit + push at the end, then Ramin approves the next)

| # | Phase | Status |
|---|-------|--------|
| 1 | **Foundation** — chain/token registries + backward-compatible schema (TRON-only, zero behavior change) | ✅ **DONE (2026-07-05)** |
| 2 | **Per-chain plumbing** — introduce `ChainAdapter` interface, refactor TRON behind it, network-parameterize the whole .NET path (WalletServiceClient / Ticket+Subscription handlers / DrawService / gas strategy / platform_wallets by (role,network)); lottery creation gains chain+token pick (default TRON). Still TRON-only but fully routed by network. | ⏳ next |
| 3 | **EVM rail** — `EvmAdapter` → BSC/Base/Arbitrum/Polygon live, USDT+USDC (decimals-aware incl. BSC-18) | — |
| 4 | **Solana rail** — `SolanaAdapter` (SPL + ATA + rent), USDT+USDC | — |
| 5 | **UX + i18n + admin** — deposit chain/token pickers, per-chain address validation + QR, unified balance + breakdown, admin network page grouped by chain; i18n across 22 locales | — |
| 6 | **Hardening** — per-chain gas alerts + native-token price oracle, reconciliation, optional TRON energy-rental, rate-limiter (already pending), KMS | — |

> **Scope note (Phase 1→2):** the `ChainAdapter`/`TronAdapter` code seam was folded into **Phase 2**, where it
> is wired end-to-end and stays verifiable on TRON. Extracting the adapter interface is better done with the
> Phase-2 network-parameterization (and a second impl in Phase 3) than as unexercised scaffolding in Phase 1.
> Phase 1 delivered the **registry as data** (the `chains`/`tokens` tables) + all schema readiness.

## Phase 1 — what shipped (2026-07-05)
Four migrations, applied to Supabase `hqgpmgdfwzajmsgdoxab` via MCP and saved in `supabase/migrations/`:

1. `20260705100000_multichain_p1_chains_tokens_registry.sql`
   - New `public.chains` (code PK, family tron|evm|solana, display_name, is_testnet, chain_id, native_symbol,
     native_decimals, address_format, confirmations, explorer_base, is_active, sort_order).
   - New `public.tokens` (chain_code FK, symbol, contract_address, decimals, is_native, is_active; PK (chain_code,symbol)).
   - Seeded TRON: `tron_nile` + `tron_mainnet` chains; `USDT` (with the real nile/mainnet contracts, 6 dp) + `TRX` native.
   - RLS enabled, public **read** policy, `grant select` to anon/authenticated; writes service_role-only.
2. `20260705100100_multichain_p1_widen_address_hash_columns.sql`
   - `transactions.from_address/to_address` → varchar(64), `tx_hash` → varchar(128), `network` → varchar(32).
   - `wallets.deposit_address` → varchar(64). `withdrawal_requests.to_address` → 64, `tx_hash` → 128.
   - Dropped + recreated the `transaction_summary` view (it depends on those columns) **byte-identically**
     (same select, `security_invoker=true`, re-granted to service_role). `lottery_winners.tx_hash` /
     `prize_claims.tx_hash` were already 128; `refund_claims.tx_hash` is text.
3. `20260705100200_multichain_p1_wallets_network_varchar.sql`
   - `wallets.network` **enum `wallet_network` → varchar(32)** (+ default 'tron_nile') with a **FK to
     `chains(code)`** for integrity. The enum TYPE is left in place (now unused). Verified beforehand: no
     view/function/rule/RLS-policy depended on the enum.
4. `20260705100300_multichain_p1_lottery_platform_network_token.sql`
   - `lotteries` gains `network` + `token` (defaults tron_nile / USDT, NOT NULL, FK network→chains);
     backfilled **from the lottery's real wallet network** (data-driven, not the platform flag).
   - `platform_wallets` gains `network` (default tron_nile, NOT NULL, FK); backfilled from the wallet's network.
   - `platform_wallets` unique index changed from `(role) WHERE is_active` → `(role, network) WHERE is_active`
     so each chain can own its platform_fee/gas/cold wallet later.

**Verified:** all 76 lotteries → `tron_nile/USDT`; platform wallets → `tron_nile`; `wallets.network` = varchar(32);
new unique index present. Security advisors: **no new warnings** (chains/tokens RLS is correct). Zero behavior
change — TRON path untouched.

## ⚠️ Open finding (pre-existing, NOT from this work)
`platform_settings.current_network = "mainnet"` and `active_network_dbvalue()` returns `tron_mainnet`, **but
all 92 wallets and all real data are `tron_nile`.** The network flag is out of sync with reality (likely a
leftover from a mainnet test flip; mainnet go-live has not happened). When the Go wallet service restarts it
would bind to mainnet and query mainnet for nile addresses. **Recommend flipping `current_network` back to
`nile` before bringing the stack back up.** (This is why Phase-1 backfill used each row's real wallet network,
not the flag.)

## Reference
Memory `multichain-initiative`. Recon output: workflow `wrjc3kp9p`. Related: `docs/perf-reliability-plan.md`
(the pgmq queue the ticket/draw jobs ride on), `docs/scale-topology-plan.md`, `docs/backend-migration-status.md`.
