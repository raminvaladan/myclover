# Native-Coin-Only Plan (remove tokens, add Ethereum)

**Goal:** Remove all non-native tokens (USDT/USDC) as a *settlement asset*; every lottery settles ONLY in its chain's **native coin** (TRX/BNB/ETH/POL/SOL). Add **Ethereum L1** (native ETH). Reverses the token part of the multichain work.

**Why (Ramin):** tokens force (1) user pays gas in a 2nd coin, (2) admin funds gas to pay prizes, (3) user must first acquire the token, (4) admin stuck in a gas-supply cycle. A native transfer pays its own gas from the same balance → all four vanish.

## Decisions (2026-07-06)
1. **Pricing = DIRECT native** — creator prices in the native coin (e.g. "50 TRX"). No USD oracle. Accepts USD-value volatility.
2. **Pro subscription = SET ASIDE** — neuter the Pro payment path; revisit later.
3. **Ethereum = Mainnet (chain_id 1) + Sepolia (11155111)**, both seeded `is_active=false` (dormant).
4. **Cutover = FORWARD-ONLY CLEAN** — historical USDT rows stay read-only (never rewritten); new code is native-only; USDT plumbing removed. Safe: pre-launch/testnet, no real money.

## 🚨 Dominant risk — the 6-decimal assumption
All money math hardcodes `value*1e6` / `Sun=1_000_000` / `ProPriceSun` / `long` amounts. TRX=6dp (silently correct today) but native **ETH/BNB/POL=18dp, SOL=9dp**. An 18dp lottery on 6dp math mis-scales up to **1e12×** and 18dp wei **overflows C# `long`** (~9.2e18). Money type → `decimal`/`BigInteger`; decimals sourced per-chain from `chains.native_decimals`. Must be correct + tested before ANY non-6dp chain activates. TRON-first cutover is safe at 6dp; ETH/Solana stay dormant until their decimals-correct path is proven.

## Other danger points (from scope map `wf_cb0f65d9-8e5`)
- **coin_type hardcoded 195 (TRON)** in .NET wallet mint → ETH needs **60** or funds derive on the wrong chain, UNRECOVERABLE. Single most dangerous ETH detail.
- **No native deposit monitor** — `AddressMonitor` polls TRC-20 USDT only; native (TRX/ETH/SOL) deposits credited to nobody. New monitor required (hard blocker for TRON native-only).
- `notify_on_transaction` trigger silently skips non-USDT tx.
- `ResolveNetworkTokenAsync` / `LotteryWriteService.cs:103,123-127` + `settlementTokens` (`chains.ts:208`) currently REJECT native coins → must invert.
- `DrawService.cs:460` stamps value tx with `active_network_dbvalue()` not the lottery's network → latent per-network bug, fix alongside.
- Withdraw path hardcodes TRON 'T'/34-char validation → use `isValidAddress` by `address_format` or a 0x/Solana withdrawal loses funds.

## Working style
Each phase = **code + migration FILES, then commit + push**. The **live cutover** (apply migrations to Supabase + rebuild + `pm2 restart` + testnet E2E) is a final **Ramin-owned runbook**, testnet-first — so the current running testnet stack never breaks mid-refactor. Mirrors the multichain-activation pattern.

## Phases
- [ ] **P1 — DB registry & schema** — new forward migrations: deactivate (`is_active=false`, non-destructive) the ~15 non-native token rows; add `ethereum_mainnet`+`ethereum_sepolia` chains + native ETH token rows (dormant); drop `'USDT'` DEFAULT on `lotteries.token` + `transactions.currency`; forward create-or-replace `finalize_lottery_ticket` (currency ← chain native_symbol), `notify_on_transaction` (stop skipping non-USDT), `transaction_summary`/alert bodies (per-chain decimals). Commit+push.
- [~] **P2 — .NET backend native-only** — drop token requirement in `ResolveNetworkTokenAsync`/`LotteryWriteService`; repoint the value legs (DrawService payout, TicketPaymentHandler, AdminFinance sweep) to the native transfer endpoint; per-chain decimals (`decimal`/`BigInteger`); coin_type per family (60 EVM/ETH, 195 TRON, 501 Solana); network param on wallet mint (provision ETH gas/fee wallets); ChainGas ethereum branch; fix DrawService network-stamp bug; neuter Pro payment. Commit+push.
    - **REVISED pricing (2026-07-06): USD price → LIVE conversion at purchase via oracle** (Ramin). Creator enters USD; buyer pays live-rate native at purchase; draw decided by coin COUNT in pool (not USD value) → accounting stays native. `ticket_price` (micro-USD, USDT≈USD 6dp) is REUSED as the USD price — no schema change for the price itself.
    - **Amount contract (.NET→Go):** native transfers send `amount_smallest` as a STRING (native smallest-unit integer) — overflow-safe for 18dp, no float. Go parses big.Int (P3).
    - **Scope call:** P2 makes the LIVE chain (TRON, 6dp) fully correct; the full `long`→`numeric`/`BigInteger` rework for 18dp (ETH/BNB/POL) + `total_collected`→numeric is a GATE before EVM/Solana activation (they stay dormant until then), consistent with how EVM/Solana are already handled.
    - ✅ **P2 part 1 SHIPPED:** `PriceOracleService` (CoinGecko USD→native, 60s cache, **fail-closed**, `UsdToNativeSmallestAsync`→BigInteger) + DI wired (api + worker), build 0/0.
    - ✅ **P2 part 2 SHIPPED (this block):** `ResolveNetworkTokenAsync` inverted → native symbol (`is_native`, no token pick); `WalletServiceClient.CoinTypeFor(network)` per-family (195/60/501) on all 3 mint calls; **TicketPaymentHandler** = oracle USD→native at settlement + native balance check + native gas subsidy (recorded as `gas_topup` for monitor dedup) + `/transfer/trx amount_smallest` + finalize `p_amount`=native paid; **DrawService** value legs → `/transfer/trx amount_smallest`, ledger `currency`=lottery.token + `network`=lottery.network (**stamp bug fixed**), gas-funding leg → amount_smallest, recipient min-gas gate + token-model network-fee balance-diff block **removed** (both were token-model artifacts wrong/dead under native); **ChainGas** TRON `MinNativeForPayout` 3→0 (recipient needs no native to receive); **AdminFinance** sweep → native (`bal.Trx`, `/transfer/trx amount_smallest`, drop gas-topup) + auto-sweep/treasury-alert on `bal.Trx`; **Pro neutered** (PurchaseProAsync + handler, non-const guard keeps body compilable). Build 0/0.
- [x] **P3 — Go wallet native-only + native deposit monitor SHIPPED (this block):** `HandleTransferTRX` accepts `amount_smallest` (big-int string, preferred, **fail-closed >int64**) + legacy `amount_sun`; `CheckBalance` native-only (gates on native balance; usdt/trx fields both = native); **NEW `NativeDepositMonitor`** (polls `GetTRXTransactions` type "in", `tx_hash`+user dedup skips recorded internal inflows: prizes/fees/gas-subsidy) wired into `WorkerManager`. Go build + vet + tests green. **Deferred to P4 (coupled with webapp):** hard-error `TransferToken` (webapp withdraw/claim-prize still use `/transfer/usdt`); `Balance()` display semantics; ETH activation (dormant).
- [ ] **P4 — Webapp + i18n native-only** — invert `settlementTokens`/creator picker (native coin, no token select); deposit/balance UI native=spendable; withdraw via `isValidAddress` by format; parameterize `USDT`/`TRC-20` strings → `{symbol}` across 22 locales; `FAMILY_LABEL['evm']`/ETH surfacing; genericize marketing copy. Commit+push.
- [ ] **P5 — Hardening + guards + docs** — optional DB guard (a lottery's token = chain native_symbol, tolerate historical USDT); remove dead USDT plumbing; update `.lotto_context.md` + README; final cutover runbook. Commit+push.

## Cutover runbook (Ramin, after all phases — testnet first)
_TBD at P5: apply migrations → set `ETHEREUM_*` RPC env (only if activating ETH) → `next build` + `pm2 restart` all services → confirm no in-flight USDT lottery → create→deposit→buyTicket→draw→withdraw E2E in native coin on tron_nile → verify ledger currency = native symbol._
