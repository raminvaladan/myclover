# Multi-chain + Multi-token — Plan & Tracker

**Goal:** cut the user's felt network-fee (TRON USDT ticket ≈ $10 + ~$4 energy) by supporting
**cheaper chains** and **two stablecoins**, so a user can transact wherever fees are lowest.

## ▶️ RESUME — next session (start here)

**Where we are (2026-07-05, session 68):** Phases 1, 2, 3 (a/b/c), 4 (Solana) **and 5 (UX+i18n+admin)** are
**done, committed, pushed**. Working tree clean. All EVM **and Solana** are still **dormant** (chains
`is_active=false`, no RPC env) — TRON is unaffected and everything runs exactly as before (webapp `next build`
+ `tsc` green, `i18n:check` green across 22 locales, .NET 0/0, Go tests incl. the Solana derivation vector pass).
Commits: `38d8cfb` (P1) · `8aab155` (P2) · `d25aeca` (P3a) · `db23b15` (P3b) · `87f1ed0` (P3c) · `9ad5c61` (P4) ·
**`dda9f1b`+`5a6caf9`+`5762d1d`+`2ac6e67`+`<this>` (P5 a–d + review fixes)**.

**Phase 5 is DONE — the rails are USABLE from the UI (see "Phase 5 — what shipped" below).** Creator picks a
(chain, token) at create (backend validates against the registry); the deposit tab has a per-chain picker +
QR + a money-critical wrong-network warning + address-format hint, eager multi-chain wallets, and a unified
balance + per-chain breakdown; `/admin/network` is a grouped-by-family command center with activate/deactivate.
All strings localized across 22 locales. Registry-driven off `chains.is_active`, so it lights up automatically
on activation with zero code change; fully backward-compatible on TRON (single option, unchanged UX).

**➡️ CURRENT CODE PHASE = Phase 6 (hardening) — IN PROGRESS.** ✅ **Item 1 DONE (session 68): the pre-launch
rate-limiter** — ASP.NET built-in `RateLimiter` in `Clover.Api` (GlobalLimiter per user-or-IP 60/min + named
buckets register 5 / login 10 / forgot 3 [per IP] + buyTicket 10 [per user]; NestJS 429 body + Retry-After;
`Throttle.*` config; `UseRateLimiter` after `UseAuthentication`; 3 in-process tests pass; build 0/0; per-process,
Garnet-backable via `RedisUrl` if the api scales past fork×1). See memory `launch-throttler-rate-limit`.
What's left in Phase 6: per-chain gas alerts + native-token price oracle, reconciliation, optional TRON
energy-rental, KMS — plus the **optional EVM/Solana deposit monitors** (Go `AddressMonitor` is
TRON-only; EVM needs `FilterLogs`, Solana needs an SPL-transfer/`getSignaturesForAddress` watcher) so users
can *fund* those wallets, and the **deferred per-chain treasury WRITE-path** (generate/sweep on a chosen
non-active chain — the DB + `AdminFinanceService` are already `(role,network)`-scoped; only exercisable once a
second chain is active).

**Parallel track = ACTIVATION (Ramin's part), per chain — UNTESTABLE here, so testnet/devnet E2E is mandatory before mainnet:**
- ⚠️ **Verify each seeded contract/mint address** against the official source (explorer / Circle / Tether).
  For Solana: eyeball USDT mint `Es9v…` on Solscan; there is **no canonical devnet USDT** (test USDC-only on
  devnet, or mint a synthetic 6-dp SPL token and seed it clearly-labeled).
- **EVM:** set `is_active=true`, `EVM_RPC_<CODE>` env, fund gas + platform_fee wallets on the chain.
- **Solana:** set `is_active=true`, `SOLANA_RPC_<CODE>` env (e.g. `SOLANA_RPC_SOLANA_DEVNET`), fund the SOL
  gas + platform_fee wallets, and ensure the source (treasury/lottery) wallet has an existing, funded token
  ATA for the mint. Confirm `cfg.Security.MnemonicPassphrase` (affects the Phantom import escape-hatch), then
  E2E: mint wallet → fund gas → fund USDC → SPL payout to a fresh recipient (creates its ATA) → poll to
  `finalized` → native SOL transfer. Tune the `ChainGas` `solana` constants after measuring real CU on devnet.

**Also still open:** Ramin owes a **Phase-2 testnet E2E on nile** (create→publish→buyTicket→draw) — should
behave exactly as before (all `tron_nile`). And the pre-existing pre-launch items (KMS) are Phase 6
(rate-limiter is DONE).

## Testnet activation runbook (🟡 CODE+DB PREP DONE session 69 — Ramin owes restart+fund+E2E)

> **✅ EXECUTED (session 69, 2026-07-05):** RPC keys received + all endpoints live-tested (chain IDs
> correct). **Provider mapping: Alchemy = Base/Arbitrum/Polygon + Solana; QuickNode = BSC (Alchemy
> has no BSC); Helius = Solana rail (Ramin's pick).** Scope chosen = Base Sepolia + Arbitrum Sepolia
> + Polygon Amoy + Solana devnet (BSC deferred — no canonical testnet USDC). Done: the 3 EVM testnet
> USDC contracts verified on-chain (symbol=USDC, decimals=6); seed migration `20260705180000`
> applied (3 EVM testnet chains + USDC + native, is_active later flipped true); the `creatorChainOptions`
> brand-collapse fix + `chainBrand()` helper + deposit dedup (tsc green); `chains.is_active=true` for
> the 4 chains; `EVM_RPC_*` (Alchemy) + `SOLANA_RPC_SOLANA_DEVNET` (Helius) set in
> `crypto-wallet-service/.env`. **Remaining (Ramin, untestable here):** `next build` + `pm2 reload
> clover-web`; **`pm2 restart clover-wallet`** (Go binary already has the adapters — restart re-reads
> env + is_active; look for "EVM adapter registered"×3 + "Solana adapter registered" in the log); fund
> gas + platform_fee wallets per chain from faucets; then the create→deposit→buyTicket→draw→withdraw
> E2E per chain (Solana on Solscan). The rest of this section is the original grounded runbook.


**Context:** all multichain CODE is done (Phase 5 UX + Phase 6 rate-limiter, committed+pushed). EVM+Solana
are code-complete but DORMANT. Ramin is registering for RPC providers and will bring the API keys in a fresh
session; then we seed testnet chains + activate + run live E2E (create → deposit → buyTicket → draw → withdraw)
on each chain's testnet. Mirror in memory `multichain-testnet-activation`.

**RPC providers Ramin is registering with (testnet):**
- **Alchemy** (https://www.alchemy.com) — one account covers base-sepolia, arbitrum-sepolia, polygon-amoy,
  solana-devnet (per-network URLs). No BSC.
- **BSC testnet** — public (no key) `https://data-seed-prebsc-1-s1.bnbchain.org:8545`, or **QuickNode**
  (https://www.quicknode.com) / **Ankr** (https://www.ankr.com/rpc).
- **Helius** (https://www.helius.dev) — optional, best for Solana devnet.
- QuickNode alone can cover all five if he prefers one dashboard.

**Faucets (funds):** USDC (settlement) — Circle https://faucet.circle.com (all four testnets + Solana devnet).
Native gas — tBNB https://www.bnbchain.org/en/testnet-faucet · Base Sepolia ETH https://www.alchemy.com/faucets/base-sepolia
· Arbitrum Sepolia ETH https://www.alchemy.com/faucets/arbitrum-sepolia · Amoy POL https://faucet.polygon.technology
· devnet SOL https://faucet.solana.com.

**Env var names** (Go wallet service, `EVM_RPC_<CODE>` / `SOLANA_RPC_<CODE>`, CODE = chain code uppercased):
`EVM_RPC_BSC_TESTNET`, `EVM_RPC_BASE_SEPOLIA`, `EVM_RPC_ARBITRUM_SEPOLIA`, `EVM_RPC_POLYGON_AMOY`,
`SOLANA_RPC_SOLANA_DEVNET`. The `main.go` dual gate needs BOTH `chains.is_active=true` AND the env → so the
Go service must be **rebuilt + restarted** after setting them.

**⚠️ Prerequisite — SEED the testnet chains (not seeded yet).** The registry only has mainnet EVM +
solana_mainnet/devnet. Add a migration (ADD rows like the tron_nile/tron_mainnet split, don't mutate mainnet):

| code | chain_id | native (dp) | address_format | explorer_base | confirmations |
|---|---|---|---|---|---|
| `bsc_testnet` | 97 | BNB (18) | evm | https://testnet.bscscan.com | 1–3 |
| `base_sepolia` | 84532 | ETH (18) | evm | https://sepolia.basescan.org | 1–3 |
| `arbitrum_sepolia` | 421614 | ETH (18) | evm | https://sepolia.arbiscan.io | 1–3 |
| `polygon_amoy` | 80002 | POL (18) | evm | https://amoy.polygonscan.com | 1–3 |
| `solana_devnet` | — | SOL (9) | solana | (already seeded) | finalized |

Settlement token = **USDC (6 dp)**. ⚠️ **VERIFY each contract on Circle's official page
(https://developers.circle.com/stablecoins/usdc-on-test-networks) + the explorer BEFORE seeding** — recalled
candidates: base_sepolia `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, arbitrum_sepolia
`0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d`, polygon_amoy `0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582`,
solana_devnet `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (seeded). **BSC testnet has NO canonical Circle
USDC** → use a verified BSC-testnet mock/faucet token (check its decimals!) or defer BSC. USDT testnet is not
standardized → USDC-first.

**🐞 REQUIRED code fix before activation (TRON-safe, do anytime):** `webapp/lib/chains.ts`
`creatorChainOptions` collapses by `family` — fine for TRON but WRONG for EVM (BSC/Base/Arbitrum/Polygon all
`family='evm'` → they'd merge into ONE "EVM" option in the CREATE picker + deposit coming-soon list). Fix:
collapse by **brand = chain code before the last underscore** (`bsc_testnet`→`bsc`, `base_sepolia`→`base`,
`tron_nile`→`tron`), so each chain shows once and only testnet/mainnet variants of the same brand collapse.
Dedup the deposit coming-soon list by code afterward. TRON is unchanged (tron brand == tron family).

**Sequence (per chain):** set RPC env → apply verified seed migration (MCP + save file) → do the brand fix +
`next build`/`tsc` green → `is_active=true` (admin `/admin/network` or SQL) → **rebuild Go**
(`GOPROXY=https://proxy.golang.org,direct GOSUMDB=off go build`) + restart `clover-wallet` (PM2), confirm the
adapter registers in the startup log → fund gas + USDC from faucets + generate/fund the chain's platform_fee +
gas treasury via `/admin/finance` (per-chain treasury WRITE-path may need the `network` param threaded — the
DB + service are already `(role,network)`-scoped) → **E2E:** create → eager wallet → deposit USDC (QR) →
buyTicket → draw + payout → withdraw. Solana: eyeball ATA/transfer on Solscan (devnet). Tune `ChainGas.cs`
per-chain after measuring real gas/CU.

## Phase 5 — execution plan (shipped — kept for reference)

**Goal:** make the multi-chain rails *usable* from the UI. Creators pick a (chain, token) at lottery
creation; buyers/depositors see per-chain deposit addresses + QR + warnings and a unified balance; admins
manage per-chain treasury. All strings localized across the 22 live locales. **Backward-compatible:** with
only TRON active, every picker shows a single option and the UX is effectively unchanged.

**Runnable here:** unlike Phases 1–4 (dormant chains), Phase 5 is front-end and CAN be built + verified with
the dev server + preview tools on the live TRON path. Rebuild rules: webapp is served via `next start` on
:3001, so source changes need `next build` (see memory `webapp-run-via-prod-build`); fonts via Fontsource,
never `next/font/google` (memory `webapp-fonts-fontsource`).

**What Phases 1–4 already provide (Phase 5 consumes, doesn't rebuild):** `chains`+`tokens` registry
(public read via RLS); `lotteries.network/token` + `platform_wallets.network` columns; per-lottery wallet
minted on the lottery's network on publish; `.NET↔Go` network+token routing on every balance/transfer;
`AdminFinanceService` treasury already scoped by `(role, network)` (generate/set-active/delete stamp +
filter by network). So Phase 5 is mostly UI + a few thin backend accept-the-choice edits.

### ⚠️ Decisions to get from Ramin BEFORE coding (this session deferred them)
1. **Which chains to surface in the creator/deposit pickers while dormant?** Options: (a) only
   `is_active=true` chains (today = TRON only → pickers are single-option/no-op until he activates one);
   (b) show all seeded chains but disable/"coming soon" the inactive ones. Recommend (a) — pickers are
   registry-driven off `chains.is_active`, so they light up automatically on activation with zero code change.
2. **Per-user multi-chain wallet model.** Today a user has ONE active wallet (on the active network,
   `wallets` UNIQUE on `(user_id, network)`). To deposit/receive on chain X a user needs a wallet on X.
   Decide: mint a user's chain-X wallet **lazily on first need** (first time they open the deposit picker
   for X, or join/win a lottery on X) vs. eagerly. Recommend lazy mint via a new
   `POST /wallet` (network param) that calls the existing Go `CreateWallet` (which already routes by
   network through the registry). The Go/DB already support multiple wallets per user across networks.
3. **Creator token choice** — expose both USDT+USDC where a chain has both, or start USDT-only? (registry
   already has per-chain token lists; Base is USDC-only, Solana devnet is USDC-only.)

### Subtasks (each: build + verify on TRON, then commit + push)
1. **Creator (chain, token) picker.** `webapp/app/(dashboard)/create/page.tsx` step 1 currently POSTs
   `/lottery/creator/step1` with `{title, description, category_id, cover_image, tags}` and the backend
   **hardcodes** `network = active_network_dbvalue(), token = 'USDT'` (`LotteryWriteService.CreateStep1JsonAsync`,
   ~line 46). Add a chain+token selector (fed by `GET`ing active `chains`/`tokens`), send `network`+`token`,
   and change the backend to **accept + validate** them (must be an `is_active` chain + an active token on
   it; fall back to the active network default when omitted). This is the ONE place the settlement chain is
   chosen — everything downstream (publish mint, buy, draw) already honors `lotteries.network/token`.
2. **Deposit UI: chain/token picker + address + QR + warnings + validation.**
   `webapp/components/dashboard/AccountTab.tsx` (currently TRON-only). Add a chain picker → show that
   chain's deposit address (minting the user's wallet on that chain on demand — decision #2), a
   `qrcode.react` QR (dep already present), a **prominent "only send {TOKEN} on {CHAIN} — wrong-network
   sends are lost" warning**, and per-chain **address-format** display. Related surfaces: `dashboard/page.tsx`,
   `components/wallet/ReceiptModal.tsx`, `app/api/wallet/route.ts`, `app/api/withdraw/route.ts` (withdrawal
   currently TRON — make network-aware or keep TRON-only for v1 and note it).
3. **Unified balance + per-chain/token breakdown.** Aggregate the user's balances across their chain
   wallets (Go balance endpoint already carries `network`+`token`) into one "total" + a per-chain/token
   list. Surfaces: `AccountTab.tsx`, `dashboard/page.tsx`, `app/api/wallet/route.ts`.
4. **Admin network page grouped by chain + per-chain treasury.**
   `webapp/app/(admin)/admin/network/{page.tsx,NetworkClient.tsx}` (today = the testnet/mainnet switcher,
   see memory `network-switcher`). Extend to: list chains grouped by family with is_active + activate/
   deactivate; per-chain treasury (generate/set-active/delete **gas** + **platform_fee** wallets **per
   chain** — the backend `AdminFinanceService` is ALREADY `(role,network)`-scoped, so this is mostly UI +
   passing the chosen network); per-chain balances/alerts. Keep the existing NON-DESTRUCTIVE rule (testnet
   + its stats never lost).
5. **i18n across all 22 locales.** New keys for every string above (chain display names, token names,
   deposit warnings, picker labels, admin chain-management labels) in `webapp/messages/*.json` (22 files:
   en, fa, ar, he, de, fr, it, ro, tr, es, pt-BR, pt-PT, ru, uk, bg, el, zh-CN, zh-SG, ja, ko, th, hi).
   Follow the established conventions in memory `i18n-initiative` + `docs/i18n-status.md`/`i18n-glossary.md`
   (per-locale formality, blockchain-term handling, plural forms). Chain/token proper nouns (TRON, Solana,
   USDT, BNB…) generally stay Latin except where the glossary localizes blockchain/on-chain.

### Constraints / gotchas for the next session
- **TRON stays default + unchanged** when only TRON is active; every picker degrades to a single option.
- Pickers are **registry-driven** off `chains.is_active` / `tokens.is_active` — no hardcoded chain lists in
  the UI, so activation is a DB flag flip, not a code change.
- Deposit **wrong-network warning is money-critical** — a user sending USDT to their Solana address (or
  TRON USDT to a BSC address) loses funds. Make it unmissable + per-chain-specific.
- Address-format validation per chain: TRON `T…` (34, base58check), EVM `0x…` (42, hex), Solana base58
  (32–44, no checksum). `chains.address_format` (`tron`|`evm`|`solana`) is the switch.
- Follow the webapp build/run + fonts memories; commit + push at the end of each subtask (or the phase),
  update `.lotto_context.md` + this tracker.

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
| 4 | **Solana rail** — `SolanaAdapter` (SPL + ATA + rent), USDT+USDC | ✅ **DONE (2026-07-05)** — SolanaAdapter (ed25519 SLIP-0010, SPL TransferChecked + idempotent ATA, native SOL) via `solana-go` v1.22.0; seed migration (solana_mainnet+devnet, `is_active=false`); .NET ChainGas solana branch; DORMANT; derivation unit-proven; builds green — only Ramin's activation + devnet E2E remain |
| 5 | **UX + i18n + admin** — deposit chain/token pickers, per-chain address validation + QR, unified balance + breakdown, admin network page grouped by chain; i18n across 22 locales | ✅ **DONE (2026-07-05, session 68)** — creator (chain,token) picker + backend accept/validate; multichain deposit UI (picker+QR+wrong-network warning+format) + eager wallets + unified balance; admin/network grouped-by-family + activate/deactivate; i18n 22 locales; builds green; 4 adversarial-review findings fixed. Per-chain treasury WRITE-path deferred to activation. Registry-driven → lights up on activation |
| 6 | **Hardening** — per-chain gas alerts + native-token price oracle, reconciliation, optional TRON energy-rental, rate-limiter (already pending), KMS | 🚧 **IN PROGRESS** — ✅ rate-limiter DONE (session 68, ASP.NET RateLimiter on auth+buyTicket, tests pass); remaining: gas alerts+oracle, reconciliation, energy-rental, KMS, EVM/Solana deposit monitors |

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

## Phase 4 — what shipped (2026-07-05)
The **Solana rail**, DORMANT (chains `is_active=false`, no `SOLANA_RPC_*` env), TRON/EVM unaffected (Go
build/vet/test green incl. a known-vector derivation test; .NET 0/0). Researched + adversarially verified
via workflows before + after coding (derivation path, `solana-go` API from the vendored source, mint
addresses, SPL/ATA/rent mechanics; then a 5-dimension correctness review → 2 findings fixed).

- **`internal/chain/solana_adapter.go`** — `SolanaAdapter` via **`github.com/gagliardetto/solana-go` v1.22.0**.
  Derivation uses solana-go's `PrivateKeyFromMnemonicAtPath(mnemonic, passphrase, m/44'/501'/{hd_index}'/0')`
  (SLIP-0010 ed25519, the Phantom/solana-keygen standard) over the **same** BIP39 mnemonic + AES-GCM
  encryption + `walletStore` the EVM adapter uses; address = base58 pubkey. `TransferToken` derives both
  sides' ATAs, prepends an **idempotent** recipient-ATA create (sender pays rent, no-ops if it exists), and
  uses `TransferChecked` (mint + decimals verified on-chain); rejects self-transfers. `TransferNative` sends
  SOL (lamports). `Balance`/`CheckBalance` read SPL via the owner's ATA (missing ATA → 0) + native lamports,
  all at **`finalized`** commitment. `Confirmations` is commitment-based (only `finalized` → target; reverted
  `Err` → error; not-yet-seen incl. `rpc.ErrNotFound` → 0, pending). `mint`/`privateKey` derive the SAME
  address for the same (mnemonic, index) — proven by `solana_adapter_test.go` (canonical vector
  `abandon…about` → `HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk` at account 0).
- **`internal/chain/solana_config.go`** — `LoadSolanaChains(db)` (clone of `LoadEVMChains`, `family='solana'`,
  mint parsed via `PublicKeyFromBase58`, native token = null mint).
- **`cmd/server/main.go`** — a Solana **both-gates** block after the EVM loop: an adapter per active Solana
  chain that also has `SOLANA_RPC_<CODE>` in env → no-op until Ramin enables one.
- **`adapter.go`** — added `FamilySolana`. `SolanaAdapter` satisfies the existing `Adapter` interface (no
  signature change; native lamports fit the `amountSmallest int64` contract).
- **`.NET Services/ChainGas.cs`** — a `solana` branch (lamports; `NativePerTransferSmallest`/`BuyerTopupSmallest`
  = 2_200_000 to cover the ~2_039_280-lamport ATA rent + fee; `MinNativeForPayout = 0`). **Also corrected the
  EVM branch's `MinNativeForPayout` 0.0005 → 0**: `DrawService` gates on the **RECIPIENT's** native balance,
  and an EVM/Solana recipient needs no native gas to *receive* a token (the sender pays fees + ATA rent), so a
  non-zero value would have spuriously deferred every payout to a zero-native winner to a pending claim.
- **Migration `20260705170000_multichain_p4_seed_solana_chains.sql`** (applied via MCP + saved): `solana_mainnet`
  + `solana_devnet` (family solana, chain_id null, SOL 9-dp, `is_active=false`); tokens USDC (`EPjF…`) + USDT
  (`Es9v…`) mainnet, USDC (`4zMM…`) devnet (**no canonical devnet USDT** — omitted on purpose), native SOL.
  All mints adversarially verified against Circle/Tether + on-chain. Advisors: no new warnings.
- **go.mod** — `solana-go v1.22.0` added (build needs `GOPROXY=https://proxy.golang.org,direct GOSUMDB=off` in
  this env; `go mod tidy` can't run because geth's *test* deps 403, but build/vet/test are green). solana-go
  forces minor upgrades of shared deps (viper 1.18→1.21, `go-bip39` 1.0→1.1) — **verified safe**: go-bip39
  `NewSeed` is the unchanged spec PBKDF2, so TRON/EVM seed derivation is byte-identical.

**Review findings fixed (this phase):** (1) MEDIUM — the shared `toSmallest` (evm_adapter.go) loaded the exact
float64 binary error at 256-bit precision then truncated, underpaying non-terminating-binary amounts by one
smallest unit (1.23 USDT → 1229999) and diverging from TRON → now **rounds half-up** (→ 1230000, TRON-equal;
locked by `TestToSmallestRounding`). (2) LOW — Solana `Confirmations` propagated `rpc.ErrNotFound` (a
`value:null` pending response) as a hard error → now maps it to `(0, nil)` like the EVM/TRON siblings.

**Solana specifics to remember:** ed25519 (coin_type 501), base58 addresses, SPL via ATAs (sender creates +
pays ~0.00204 SOL rent for a missing recipient ATA), USDT/USDC = **6** decimals, SOL = **9** (lamports), no
linear confirmation count (finality = `finalized` commitment). Solana is a **new `ChainGas` family** — when a
non-`tron_*`/non-`solana` code appears it still falls to the EVM branch, so any future chain (or Solana tuning)
needs its own branch.

## Phase 5 — what shipped (2026-07-05, session 68)
The multi-chain rails are now **usable from the UI**, registry-driven off `chains.is_active`, fully
backward-compatible on TRON (single option → unchanged UX), EVM/Solana still dormant. Built + verified here
(webapp `next build` + `tsc` green; `npm run i18n:check` green across 22 locales; .NET 0/0). Ramin's decisions
(session 68): **show ALL chains + "coming soon" for inactive** · **eager mint** · **USDT+USDC where available**.

- **Shared client registry `webapp/lib/chains.ts`** — `Chain`/`Token` types + `CHAIN_COLUMNS`/`TOKEN_COLUMNS`,
  per-format address validation (`isValidAddress` tron/evm/solana, money-critical) + `addressFormatExample`,
  per-family explorer URL builders (handles the Solana devnet `?cluster=` query), `creatorChainOptions`
  (collapses to one servable "brand" per family; TRON single-network → only the active net is servable),
  `isServable`, `settlementTokens`. Read via the anon Supabase client (public-read RLS) exactly like categories.
- **Subtask 1 (`dda9f1b`) — creator (chain, token) picker.** `create/page.tsx` reads chains+tokens+active-network,
  adds Network + Token `<select>`s to step 1 (dormant chains disabled "coming soon"), sends `network`+`token`.
  Backend `CreateLotteryStep1Dto` gained optional `network`+`token`; `CreateStep1JsonAsync` calls the new
  `ResolveNetworkTokenAsync` (blank → active network + USDT; chain must be active; a **TRON chain must equal the
  active network** — else the publish-time Go mint would fail; token must be an active **non-native** stablecoin
  on the chain; else 400) and binds the validated values into the INSERT instead of the hardcoded
  `active_network_dbvalue(),'USDT'`.
- **Subtask 2+3 (`5a6caf9`) — deposit UI + eager wallets + unified balance.** `dashboard/page.tsx` wallet tab:
  moved from a single wallet (`.maybeSingle`, which errored on >1 wallet) to a per-network wallet **array**;
  eager-ensures a wallet on every servable chain (idempotent, best-effort, **per-session dead-network set** so
  it stops retrying a DB-active-but-Go-unwired chain); deposit card has a **per-held-wallet** chain picker (+
  coming-soon dormant families) → QR + copy + address-format hint + a **money-critical wrong-network warning**
  parameterized by `{token}`/`{network}`; hero shows the **total stablecoin across chains** + a per-chain
  breakdown card; primary (active-TRON) wallet drives the gas row + withdraw (TRON-only for v1). `/api/wallet`
  accepts an optional `network`, idempotent per `(user_id, network)`, forwards to Go (coin_type is TRON-legacy,
  ignored by the EVM/Solana adapters). `/api/balance` generalized (network+token pass-through, generalized +
  legacy keys, cache key includes all three; blank native symbol on error → caller resolves from the registry).
- **Subtask 4 (`5762d1d`) — admin/network command center.** `lib/admin/chains.ts` (service-role reader, shows
  dormant chains, grouped by family) + `lib/admin/chains-actions.ts` `setChainActive` (owner-only via
  `system.network`, **non-destructive**, audit-logged, **fails CLOSED** if the active-network read errors so a
  live mainnet chain can't be deactivated on a blip, and refuses deactivating the bound network) +
  `ChainRegistryClient.tsx` (family-grouped cards + activate/deactivate with an activation-readiness warning).
  **Per-chain treasury WRITE-path deferred to activation** — `AdminFinanceService` is already `(role,network)`-scoped;
  generating on a dormant chain fails at the Go adapter and is only testable with a 2nd active chain.
- **Subtask 5 (`2ac6e67`) — i18n.** 10 new keys (`createLottery.step1.{networkLabel,tokenLabel,comingSoon,chainLockedNote}`
  + `dashboard.wallet.{comingSoon,acrossChains,addressFormat,wrongNetworkWarning,preparingAddress,balanceBreakdown}`)
  across all 22 locales (en/fa by hand; the other 20 via a 20-agent workflow, each following its locale's
  formality + glossary). The money-critical `wrongNetworkWarning` keeps exactly 3 `<b>` spans + `{token}`/`{network}`
  in every locale. `i18n:check` green. Admin stays English-only/inline (unchanged convention).

**Adversarial review (5-dimension workflow → 18 agents) → 4 confirmed findings, all fixed this phase:**
(1) eager-mint spam during the activation window → per-session dead-network set; (2) deposit picker collapsed
per-family and would mislabel a multi-EVM user's deposit network → rebuilt from the user's actual held wallets;
(3) `/api/balance` hardcoded `TRX` on a Go error → blank + registry fallback so a Solana/BSC wallet isn't
mislabeled; (4) **chain-deactivation guard failed OPEN** on a transient `platform_settings` read (mainnet +
blip → the live bound chain could be deactivated, breaking all lottery creation) → now **fails CLOSED**. Several
plausible findings (Dapper order-dependence, `/api/wallet` TOCTOU, `isValidAddress` shape-only) were verified as
**not real defects** and left as-is.

**Deferred (documented, not blocking):** per-chain treasury WRITE-path UI (activation-gated); `isValidAddress` is
staged for a future deposit-side/withdraw multichain validator (currently unused — withdraw stays TRON-only v1);
step-2 ticket-price still assumes 6-dp (`* 1_000_000`) — correct for every currently-selectable token, but BSC's
18-dp USDT + the `int32 ticket_price` column need addressing at EVM activation.

## Reference
Memory `multichain-initiative`. Recon output: workflow `wrjc3kp9p`; Phase 5 recon `wu8wj0cj0`, i18n `waammnfh8`,
review `wlbgaq10c`. Related: `docs/perf-reliability-plan.md` (the pgmq queue the ticket/draw jobs ride on),
`docs/scale-topology-plan.md`, `docs/backend-migration-status.md`.
