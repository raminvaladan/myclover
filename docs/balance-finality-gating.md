# Balance Finality Gating (phased plan)

**Status:** PLANNED. Phases 0–5 below, one per session, ship + verify each. Ramin approved the direction
2026-07-18 ("موجودی رو هم پشت finality ببر"). Ramin runs the deployed E2E; Claude self-verifies (unit +
live-DB/chain probe + adversarial review).

---

## Why

Ramin's mainnet test (2026-07-18) showed: the deposit **ledger** is now finality-gated (the "Deposit
completed" row appears only at ~19 confs — verified: a 10 TRX deposit's `created_at` was 65 s / ~21 confs
after its block). **But the balance the user sees and spends is read straight from the chain**, so it
reflects a deposit the instant it lands in a block, before finality:

- **Display** — the dashboard card ("TOTAL BALANCE … live · on-chain") calls `/api/balance` →
  `GetAddressBalance` → `GetTRXBalance` (raw on-chain balance of the deposit address).
- **Withdraw** — the withdraw route reads the same endpoint for `p_chain_balance` (what `claim_withdrawal`
  checks), so a user can withdraw against an un-finalized deposit.
- **Ticket** — the ticket handler's `CheckBalanceAsync` → `/transfer/check-balance` →
  `TransferService.CheckBalance` → `GetTRXBalance` (raw), so a ticket can be bought against one too.

Goal: **the displayed AND spendable balance count only CONFIRMED funds** =
`on-chain balance − Σ(incoming deposits still < 19 confs deep)`.

### Honest risk framing (read before prioritising)

This is primarily an **honesty/consistency** fix, not a loss-prevention one. Every spend is a transfer
**from the user's own deposit address** — the same address the deposit landed in — so a deposit and any
spend from it are **reorg-coupled**: if the deposit reorgs out, the address never held the coin and the
spend is invalid in the new chain and drops too. Combined with TRON's strong 19-block SR finality (deep
reorgs need 2/3+ SR collusion), the direct loss risk from spending an un-finalized deposit is very low.
The genuine loss vector — a ticket booked valid + the prize pool credited before its transfer finalizes —
is handled separately by `docs/ticket-confirming-lifecycle.md`. So this plan closes the "we told the user
they have X before it was final" gap, which Ramin explicitly wants, without being the critical money fix.

---

## Key facts (verify at execution)

- `confirmed = max(0, raw − U)` where `U = Σ incoming transfers to the address with `head − blockNumber <
  cfg.Tron.Confirmations` (19)`. Anything older than ~1 min is already ≥ 19 confs, so a **~5-minute
  transfers window** covers every possibly-un-finalized deposit. The wallet service already has the
  pieces: `GetTRXBalance` (raw), `GetLatestBlock` (head), `GetTRXTransfersSince` (window).
- The on-chain balance **already includes** un-finalized deposits (TRON balance reflects non-solidified
  blocks), which is why we SUBTRACT `U`. Un-finalized OUTGOING is already deducted from `raw`; leave it
  deducted (conservative — don't count coin that might reorg back).
- ⚠️ The balance endpoint is **shared with the wallet-delete gate**, which must keep **RAW** (never delete
  a wallet holding an un-finalized deposit). And the withdraw route's **network-fee computation**
  (`before − after − amount`) must use **RAW** to stay exact. So confirmed-gating is **opt-in per
  consumer**, not a blanket change to `adapter.Balance`.
- Dust is already filtered at the deposit monitor (`minCreditSun` = 1000 sun); that is committed
  separately and is not part of this plan.

---

## Phases

### Phase 0 — Audit balance consumers (NO code)
Enumerate every reader of `/api/v1/wallets/address/{addr}/balance` and `/transfer/check-balance`, and
classify each **CONFIRMED-wanting** (dashboard display, withdraw `p_chain_balance`, ticket spend check) vs
**RAW-wanting** (wallet-delete gate, withdraw fee computation, admin/pool + lottery-wallet balances).
Deliverable: the classification table appended here. Grep `native_balance|trx_balance|/balance|check-balance`
across webapp + backend-dotnet + the Go handlers.

### Phase 1 — Wallet service: `GetConfirmedTRXBalance` (inert, no caller)
Add `BlockchainService.GetConfirmedTRXBalance(ctx, addr) (confirmedSun, rawSun int64, err error)` per the
formula above. **Fail-open to raw** (best-effort: the ledger + withdrawal-finality + ticket plan are the
real safety nets, and failing a balance read closed would break legit withdrawals during a TronGrid blip).
Unit-test the arithmetic; **live-probe against Ramin's real address** right after a deposit to confirm
`confirmed = raw − the un-finalized amount`. No wiring yet.

### Phase 2 — Expose confirmed, opt-in (inert until Phase 3)
Balance endpoint gains `?confirmed=true` → returns `confirmed` as `native_balance`/`trx_balance` **and
always** an explicit `onchain_balance` (raw). Without the param → raw, unchanged (delete-gate safe). Gate
the `/transfer/check-balance` endpoint to confirmed (the ticket spend path has no delete-gate ambiguity).
Ship — still no user-visible change until consumers pass the param.

### Phase 3 — Wire the consumers (the behaviour change)
- webapp `/api/balance` (dashboard) → pass `?confirmed=true` (card now waits for finality).
- webapp withdraw route → use `confirmed` for `p_chain_balance` (the claim), but `onchain_balance` (raw)
  for the fee computation.
- .NET ticket check → already gated via Phase 2.
- Leave the delete gate + admin/pool reads on raw.
Ship + **Ramin's deployed E2E**: deposit → card shows the pre-deposit balance for ~1 min, then jumps;
withdraw/ticket refused against the un-finalized deposit for ~1 min, allowed after.

### Phase 4 — (optional) show "pending" deposits
Surface `onchain_balance − confirmed` as a "+X pending / confirming" line so the user sees their deposit
is on the way, not missing. Purely UX.

### Phase 5 — Cleanup, docs, E2E
Update `.lotto_context.md`, `README.md`, memory. Consider a short TTL cache on the confirmed computation if
the dashboard polls heavily (it adds 2 node calls — head + transfers — per balance read).

---

## Gotchas
- `GOTOOLCHAIN=local` for every `go` command (go.mod toolchain pin 403s from Iran).
- The delete gate MUST stay on raw — gating it would let a wallet with an un-finalized deposit be deleted.
- Fail-open to raw on the balance read — never fail a withdrawal because a transfers scan hiccuped.
- Touches the Go wallet service AND webapp AND .NET → not a web-only deploy ([[production-server-launch]]).
- Related: `docs/ticket-confirming-lifecycle.md` (the ticket loss vector), [[confirmation-finality-initiative]].
