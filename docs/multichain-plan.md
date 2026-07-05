# Multi-chain + Multi-token — Plan & Tracker

**Goal:** cut the user's felt network-fee (TRON USDT ticket ≈ $10 + ~$4 energy) by supporting
**cheaper chains** and **two stablecoins**, so a user can transact wherever fees are lowest.

## ▶️ RESUME — next session (start here)

**Where we are (2026-07-05, session 66):** Phases 1, 2, 3a, 3b **and 3c** are **done, committed, and
pushed**. Working tree clean. All EVM is **dormant** (chains `is_active=false`, no RPC env) — TRON is
unaffected and everything still runs exactly as before (both builds green). Commits: `38d8cfb` (P1 schema) ·
`8aab155` (P2 .NET orchestration) · `d25aeca` (P3a Go core) · `db23b15` (P3b EVM adapter) · **`<this>` (P3c
.NET routing)**.

**Phase 3c is DONE — the whole .NET↔Go money path is now network+token aware (TRON byte-identical).** What
shipped (see "Phase 3c — what shipped" below): the Go balance/transfer handlers route through the chain
registry by a `network` field (back-compat TRON JSON keys kept); `WalletServiceClient` threads
`network`+`token`; `AdminFinanceService` treasury is scoped by `(role, network)`; `DrawService` /
`TicketPaymentHandler` / `SubscriptionPaymentHandler` resolve treasury by the **lottery's** network, pass
`network`+`token` to every Go transfer, and use a per-network gas profile (`ChainGas` — TRON keeps its exact
constants; EVM uses native). The one **optional leftover** is task 5: the EVM **deposit monitor** in Go
(TRON `AddressMonitor` is TRON-only; EVM deposits need a `FilterLogs` watcher) — needed for users to *fund*
EVM wallets; can follow activation.

**Next = ACTIVATION (Ramin's part), per chain — UNTESTABLE here, so testnet E2E is mandatory before mainnet:**
- ⚠️ **Verify each seeded contract address** against the official source (explorer / Circle / Tether).
- Add a testnet chain row if E2E'ing on testnet (e.g. BSC Testnet) with its testnet USDT/USDC contracts.
- Set the chain's `is_active=true` in `chains`.
- Set the RPC env for the wallet service: `EVM_RPC_<CODE>` (e.g. `EVM_RPC_BSC_MAINNET=https://…provider…/<key>`).
- Fund the platform **gas** + **platform_fee** wallets on that chain; generate a lottery on it; E2E
  create→publish→buyTicket→draw.

**Also still open:** Ramin owes a **Phase-2 testnet E2E on nile** (create→publish→buyTicket→draw) — should
behave exactly as before (all `tron_nile`). And the pre-existing pre-launch items (rate-limiter, KMS) are
Phase 6.

**Build note (Go):** geth's ethclient/core-types deps 403 on this env's Go proxy. If a fresh checkout won't
build, run once: `GOPROXY=direct GOSUMDB=off go build -mod=mod ./...` in `crypto-wallet-service`, then plain
`go build` works (cache + go.sum populated).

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
| 2 | **Per-chain plumbing (.NET/DB orchestration)** — every lottery stamped with settlement network+token at creation; per-lottery wallet minted on the lottery's network; `.NET↔Go` network handshake on every wallet-create (Go validates requested vs its bound network); reads expose network+token. | ✅ **DONE (2026-07-05)** |
| 3 | **Go multi-chain core + EVM rail** — `ChainAdapter`/`Registry`/`TronAdapter` + `EvmAdapter` (multi-client), BSC/Base/Arbitrum/Polygon live, USDT+USDC (decimals-aware incl. BSC-18); network-scoped treasury (platform_wallets by (role,network)) + handler transfer routing + per-network gas strategy | ✅ **DONE (2026-07-05)** — 3a (Go core) + 3b (EvmAdapter) + **3c (.NET routing)**; EVM dormant; only optional EVM deposit-monitor + Ramin's activation/testnet-E2E remain |
| 4 | **Solana rail** — `SolanaAdapter` (SPL + ATA + rent), USDT+USDC | — |
| 5 | **UX + i18n + admin** — deposit chain/token pickers, per-chain address validation + QR, unified balance + breakdown, admin network page grouped by chain; i18n across 22 locales | — |
| 6 | **Hardening** — per-chain gas alerts + native-token price oracle, reconciliation, optional TRON energy-rental, rate-limiter (already pending), KMS | — |

> **Scope note:** the Go `ChainAdapter`/multi-client refactor moved to **Phase 3** (with EVM). Reading the Go
> code confirmed the wallet service is **single-network by construction** (binds one `cfg.Tron` at startup), so
> extracting the adapter interface from TRON alone would be speculative + risky on money code — it's co-designed
> with the EVM adapter (a real second implementation) in Phase 3. So: Phase 1 = registry-as-data + schema;
> Phase 2 = the .NET/DB orchestration made network-aware for wallet/lottery creation; Phase 3 = Go multi-chain core + EVM.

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

## Phase 2 — what shipped (2026-07-05)
The .NET/DB orchestration layer is now network-aware for everything that CREATES a wallet or lottery. TRON-only,
zero behavior change (all values resolve to `tron_nile`/USDT), both builds green (Go build/vet/test; .NET 0/0).

- **Lottery stamping** — `LotteryWriteService.CreateStep1JsonAsync` now inserts `network = active_network_dbvalue()`
  and `token = 'USDT'` explicitly (instead of relying on the static column default), so every new lottery records
  the network it actually settles on — correct even after a future mainnet flip. Reads already expose network+token
  via `row_to_json(l)`.
- **Publish mints on the lottery's network** — `AssertOwnerAsync` now returns `l.network`; `PublishJsonAsync`
  passes it to `wallet.CreateLotteryWalletAsync(lotteryId, network)`.
- **`.NET↔Go` network handshake** — `WalletServiceClient.CreateWalletAsync` / `CreateLotteryWalletAsync` /
  `GeneratePlatformWalletAsync` gained a `network` argument, sent in the Go create body. Callers: publish passes
  the lottery's network; register + platform-wallet mint pass `null` (→ Go uses its bound network).
- **Go side** — `CreateWalletRequest` gained a `network` field; `WalletService.CreateWallet` /
  `GenerateLotteryWallet` gained a `network` param + a `resolveNetwork()` guard: empty → the bound network;
  non-empty MUST equal the bound network, else it errors (fail-loud on a chain this single-network instance
  doesn't serve). The minted wallet's `wallets.network` is stamped with the resolved value.

**Deferred to Phase 3** (need real multi-network to be meaningful/testable): the `ChainAdapter` interface +
multi-client Go, network-scoped treasury (`platform_wallets` demote/lookup by `(role,network)`), per-transfer
handler routing (ticket/subscription/draw pass network), and the creator-facing chain picker (Phase 5 UX).

Files: `.NET` WalletServiceClient / AuthService / AdminFinanceService / LotteryWriteService; `Go`
handlers/wallet.go, service/wallet_service.go (+ test).

## ✅ Resolved (2026-07-05)
The out-of-sync network flag was fixed: `platform_settings.current_network` flipped `"mainnet"` → `"nile"`, so
`active_network_dbvalue()` now returns `tron_nile` — matching all 92 wallets + data. The Go service will bind to
nile on next restart. (Phase-1 backfill had already used each row's real wallet network, not the flag, so no data
was mislabeled.)

## Phase 3a — what shipped (2026-07-05)
The Go multi-chain **core seam**, TRON-only, zero behavior change (Go build/vet/test green):
- New `internal/chain` package: `Adapter` interface (Network/Family/CreateWallet/GenerateLotteryWallet/
  Balance/CheckBalance/TransferToken/TransferNative/Confirmations/ConfirmationTarget) + `Registry`
  (network code → adapter, one default = bound network) + `TronAdapter` that **delegates to the existing
  TRON services** (so the battle-tested money path is untouched — the adapter adds no on-chain logic).
- `main.go` builds the registry with the TRON adapter for the bound network; `CreateWallet` handler now
  resolves the adapter by `req.Network` (empty → default) and mints through it (with a fallback to the
  direct TRON path if the registry isn't wired).

**Remaining in Phase 3:** `EvmAdapter` (go-ethereum — already a dependency) for BSC/Base/Arbitrum/Polygon;
seed those chains+tokens (is_active=false, USDT/USDC contracts + decimals incl. BSC-18); EVM deposit monitor;
then **3c** — generalize the Go balance/transfer contract + wire it through .NET (WalletServiceClient network
params, network-scoped treasury, handler transfer routing). EVM stays dormant (is_active=false, no RPC) until
Ramin picks testnets/RPC, funds gas wallets, and runs a testnet E2E.

## Phase 3b — what shipped (2026-07-05)
The **EVM adapter + registry seed**, all EVM DORMANT (is_active=false, no RPC), Go build/vet/test green:
- Migration `20260705160000_multichain_p3_seed_evm_chains.sql`: seeded **BSC / Base / Arbitrum / Polygon**
  (mainnet) + their USDT/USDC + native (BNB/ETH/POL) into `chains`/`tokens`, **is_active=false** on the
  chains. ⚠️ Contract addresses are best-known MAINNET values — **verify each before activation**; decimals
  are per-chain (BSC USDT/USDC = **18**, others = 6). Base has USDC only (no canonical USDT yet).
- `internal/chain/evm_adapter.go`: `EvmAdapter` via **go-ethereum** (already a dep) — HD derive at
  m/44'/60'/0'/0/{index} → 0x address; ERC-20 `balanceOf`/`transfer` (raw selectors); native balance/transfer;
  legacy tx signed with `LatestSignerForChainID`; nonce/gas via `PendingNonceAt`/`SuggestGasPrice`/
  `EstimateGas`; `Confirmations` via receipt vs head. Reuses the shared BIP39 mnemonic + AES-GCM encryption
  + wallet store. Decimals-aware amount conversion via `big.Float` (handles BSC-18).
- `internal/chain/evm_config.go`: `LoadEVMChains(db)` reads the ACTIVE evm chains + tokens from the registry.
- `main.go`: for each active EVM chain with an RPC in env (`EVM_RPC_<CODE>`, e.g. `EVM_RPC_BSC_MAINNET`),
  builds + registers an `EvmAdapter`. **Both gates** (DB is_active AND env RPC) required → dormant until Ramin
  enables one. Interface + `TronAdapter` gained a `tokenSymbol` arg on `TransferToken`/`CheckBalance` (TRON
  ignores it, always USDT; EVM uses it to pick USDT/USDC).

**Build gotcha:** go-ethereum's ethclient/core-types pull deps this env's Go proxy 403'd; built with
`GOPROXY=direct GOSUMDB=off go build -mod=mod` once to populate the cache + go.sum. Plain `go build` works
after. **A fresh machine may need `GOPROXY=direct` for the first build.**

## Phase 3c — what shipped (2026-07-05)
The **.NET↔Go money path is now network + token aware**, all EVM still DORMANT, **TRON byte-identical** (Go
build/vet/test green; .NET build 0 warn / 0 err). Nothing runs differently until a chain is activated.

1. **Go contract generalized (registry routing).** `internal/api/handlers`:
   - `GetAddressBalance` reads `?network=&token=` (both optional) and routes through the registry adapter's
     `Balance()`. Response gains a **generalized shape** (`token_balance`/`token_symbol`/`native_balance`/
     `native_symbol`/`native_smallest`) **plus** the original TRON keys (`usdt_balance`/`trx_balance`/
     `trx_sun`, mapped token→usdt, native→trx) so existing callers are unchanged.
   - `HandleCheckBalance` / `HandleTransferUSDT` / `HandleTransferTRX` take optional `network`/`token` in the
     body and route via a shared `resolveAdapter(network)` helper (empty → the bound/default network → TRON
     adapter, which delegates to the same services → identical). Non-empty-but-unregistered network → 400.
     Response shapes preserved. `/transfer/trx` now sends the network's **native** coin (TRX/BNB/ETH/POL;
     `amount_sun` = the chain's smallest unit).
2. **`WalletServiceClient`** (`Services/WalletServiceClient.cs`): `GetAddressBalanceAsync` /
   `CheckBalanceAsync` gained optional `network`+`token` (query for GETs, body for the POST);
   `GetTreasuryBalance*` gained optional `network`. `TreasuryPostAsync` / `WalletCallAsync` stay
   body-passthrough, so callers add `network`/`token` to the transfer JSON directly. Empty → TRON-identical.
3. **Network-scoped treasury** (`Services/AdminFinanceService.cs`): `GetActiveAsync(role, network)` filters
   `platform_wallets` by network (null → the active network via `active_network_dbvalue()`, so it never
   returns >1 row once a chain is live); generate/set-active **demote scoped to `(role, network)`**;
   `GenerateWalletAsync` stamps `platform_wallets.network` + passes the network to the Go mint; delete
   verifies emptiness on the wallet's own network.
4. **Handler transfer routing** (`DrawService.cs`, `TicketPaymentHandler.cs`, `SubscriptionPaymentHandler.cs`
   + the `ticket_payment` enqueue in `LotteryWriteService.cs`): each resolves the fee/gas wallet by the
   **lottery's** network, passes `network`+the lottery's `token` to every Go balance/transfer, and uses a
   **per-network gas profile** (new `Services/ChainGas.cs`). `ChainGas.For(network)` returns TRON's **exact**
   constants for `tron_*` (5 TRX/transfer funding, 3 TRX buyer top-up @<10 TRX, 3 TRX payout floor) and
   conservative native amounts for EVM. The env-fallback treasury wallet is TRON-only now, so an unfunded EVM
   chain safely skips (platform fee skipped + logged) rather than paying from a TRON wallet.

**Still open in Phase 3:** the optional **EVM deposit monitor** (task 5) — the Go `AddressMonitor` polls
TronGrid and is TRON-only; EVM deposits need a `FilterLogs`/`eth_getLogs` watcher so users can *fund* EVM
wallets. Not required to draw/pay on EVM; can land with activation.

**Deferred (known, unchanged from before):** `transactions.network` is still stamped from
`active_network_dbvalue()` (not the lottery's `network`) in the draw/treasury tx inserts — correct today
(active == the lottery's network == the Go bound network at draw time) but should stamp the lottery's own
network for full multi-network volume-stat segregation (the network-switcher P4 scope-limit). And `ChainGas`
treats every non-`tron_*` code as EVM, so **Solana (Phase 4) will need its own `ChainGas` branch**.

**Then ACTIVATION (Ramin):** flip a chain's `is_active`, set its `EVM_RPC_*` env (provider key), fund gas +
platform wallets on that chain (generate them via the admin panel — now stamped with the chain), run a
create→publish→buyTicket→draw testnet E2E — **untestable here, so this MUST pass a testnet E2E before any
mainnet use.**

## Reference
Memory `multichain-initiative`. Recon output: workflow `wrjc3kp9p`. Related: `docs/perf-reliability-plan.md`
(the pgmq queue the ticket/draw jobs ride on), `docs/scale-topology-plan.md`, `docs/backend-migration-status.md`.
