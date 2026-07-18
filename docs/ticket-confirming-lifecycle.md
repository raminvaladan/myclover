# Ticket Purchase — Confirming Lifecycle (phased plan)

**Status:** PLANNED. Phases 0–7 below. Execute **one phase per session**, ship + verify each before the
next. A new session should start by running **Phase 0**.

**Owner split:** Claude implements + self-verifies (unit tests, live-DB rollback probes, adversarial
review of its own diff). Ramin runs the **deployed** E2E — never a per-phase gate, only after a batch is
actually deployed (see the final-testing-policy memory).

---

## Why this exists

Ramin's mainnet testing (2026-07-18) found that every money path booked its side effect **before the
chain made the transfer irreversible**. Two of the three were fixed in that session:

- **Deposits** — now credited only after 19-confirmation finality (`crypto-wallet-service` deposit
  monitor). ✅ done + committed.
- **Withdrawals** — now held `pending` until `PendingTXChecker` confirms them (19 confs). ✅ done +
  committed.
- **Ticket purchase** — still books on the broadcast 2xx (`finalize_lottery_tickets` runs the instant
  the wallet service returns a hash): the ticket is `active`, `total_collected` is credited, points/
  referral/target-seal all fire — on coin that may not have moved yet. **This document phases the fix.**

### Why tickets are the hard one (and were deliberately deferred)

The ticket transfer is **internal**: buyer's custodial wallet → lottery wallet, both platform-controlled,
both signed by us with a balance re-checked at execution. So the risk (prize-pool inflation if the
internal transfer reverts) is **lower-probability and recoverable** than a deposit (external → us, real
loss) or a withdrawal (us → external, we told the user "sent"). But the fix is the **most expensive and
most dangerous** change in the system:

- It needs a new ticket status that must be **excluded from the draw, the counts, the weight, and the
  reserved-expiry sweeper** — miss one query and a not-yet-paid ticket either wins a draw or gets swept.
- It touches `TicketPaymentHandler`, the most adversarial-review-scarred code in the repo, plus the draw
  engine.
- It changes **product behaviour**: a ticket shows "processing" for ~1 minute, the prize pool grows at
  confirmation, and a target-based lottery seals at confirmation (not at the filling purchase).

Ramin signed off on doing it **phased, phase-by-phase, so nothing breaks** (2026-07-18).

---

## The template to copy (already in the codebase)

Payouts already do exactly this, and it works in production. Mirror it:

- `DrawService.PayRecipientAsync` inserts a `transactions` row `status='confirming'`, `confirmed_at=null`,
  `tx_hash` set — the reconciler's **work item**. It never books the side effect at broadcast.
- `PayoutReconcilerScheduler` (worker, every 60s) → `DrawService.ReconcileConfirmingPayoutsAsync` selects
  `transactions where status='confirming' and tx_hash is not null`, asks the chain via the wallet
  service's `/api/v1/tx-outcome/:hash` (`GetTransactionOutcome`, which requires depth ≥
  `cfg.Tron.Confirmations` = 19), and then either **finalizes** (`status='completed'`, `confirmed_at=now()`,
  side effects fire) or **releases** (`status='failed'`, in-flight markers undone so a retry mints a NEW
  transfer).
- **Accounting only counts `completed`**, so a `confirming` row is invisible to revenue/cost until proven.

The `tx_status` enum **already has `confirming`** — no migration needed for the transaction side. The work
is entirely on the **ticket** side + a reconciler branch.

---

## Key facts (verified against the live DB 2026-07-18 — re-verify at execution, do not trust this note)

**Readiness re-check 2026-07-18 (all green — the new session can start at Phase 0):**
- `tx_status` enum **already contains `confirming`** (`pending, confirming, completed, failed, refunded`)
  → **no transaction-side migration** is needed; the whole migration surface is the ticket side.
- The ticket-status CHECK constraint's real name is **`lottery_tickets_status_check`**
  (`CHECK (status = ANY (ARRAY['reserved'::text, 'active'::text]))`) → Phase 1 = DROP that + ADD it back
  with `'confirming'`. It is `text`, NOT an enum, so no `ALTER TYPE … ADD VALUE` gotchas.
- `lottery_tickets` columns: `id, lottery_id, user_id, transaction_id, ticket_number, referral_entries,
  purchased_at, status, payment_attempted_at, ticket_code, points_at_purchase`. **No `reserved_at` /
  `expires_at`** column.
- 🩸 **There is NO periodic reserved-expiry sweeper** — pg_cron is not installed, no worker scheduler
  releases stale reservations, and `reserve_lottery_tickets` has no cleanup logic. Reserved rows are
  released ONLY by: the payment handler (`OnClaimLostAsync` / pre-payment `ReleaseAsync`) and the user's
  own `ReleaseReservedTickets` endpoint (`LotteryWriteService.ReleaseReservedTicketsAsync`). So the
  `confirming` guard belongs on **those release paths + the draw/counts**, not on a sweeper that doesn't
  exist (this corrects the earlier "reserved-expiry sweeper" framing below).
- The **singular** DB functions `finalize_lottery_ticket` / `reserve_lottery_ticket` /
  `release_lottery_ticket` exist but have **ZERO callers in app code** (dead legacy of the pre-batch
  single-ticket path). Phase 3 only needs the **plural** `…_tickets` versions; Phase 7 can DROP the
  singular three. Phase 0 should still confirm they are unreferenced before dropping.
- Live state at check time: **0 reserved, 48 active** tickets — a clean starting point.
- `finalize_lottery_tickets(p_ticket_ids uuid[], p_wallet_id uuid, p_tx_hash text, p_amount_total bigint,
  p_from text, p_to text, p_note text, p_balance_before bigint, p_balance_after bigint) returns uuid` —
  the current one-shot: `for update` on the tickets → insert `ticket_purchase` tx `status='completed'` →
  tickets `status='active'`, `transaction_id`, `points_at_purchase` → `lotteries.total_collected +=`.
  Idempotent (returns the existing tx if already `active`).
- `reserve_lottery_tickets`, `release_lottery_tickets(p_ticket_ids uuid[])` (DELETEs reserved rows, no
  owner check — the sharp edge the handler comments warn about).
- `notify_on_transaction` trigger fires **AFTER INSERT only** and only when `status='completed'`. So a
  ticket credited via a `confirming → completed` **UPDATE** will NOT notify through the trigger — the
  reconciler (or a new AFTER UPDATE trigger) must own that. Evaluate in Phase 4/6.
- These money tables live **outside** `supabase/migrations/` history in places — **query the live DB, never
  the migrations dir**, before writing any migration (the RLS-column-grants lesson).

---

## Invariants that must hold after every phase

1. **A `confirming` ticket is never counted as real.** Not in the draw, not in `tickets_sold`, not in
   weight/points, not in `total_collected`, not in "active tickets" UI. It is money not yet proven.
2. **A `confirming` ticket is never released as if unpaid.** There is no periodic sweeper (verified
   2026-07-18), so the guard lives on the RELEASE paths: the payment handler's
   `OnClaimLostAsync`/`ReleaseAsync` and the user's `ReleaseReservedTickets` endpoint must refuse to
   release/DELETE a `confirming` row — it is paid, awaiting the chain.
3. **`total_collected` only ever includes confirmed purchases.** It is credited at confirmation, never at
   broadcast.
4. **No double-charge, no lost ticket.** Preserve the handler's existing guarantees: the atomic claim
   (`payment_attempted_at`) still wins the right to charge exactly once; a post-transfer failure never
   releases (coin may have moved); redelivery is idempotent.
5. **A reverted internal transfer charges nobody.** On revert the tickets are released and the buyer keeps
   their coin (it never left their custodial wallet); `total_collected` was never credited.

---

## Phases

### Phase 0 — Audit & inventory (NO code changes)

The measure-twice phase. Produce a definitive checklist of every place a `confirming` ticket must be
handled, so Phase 2 changes them all at once. Grep across `.cs`, `.ts`, `.tsx`, `.sql`, and the live DB
functions for readers of `lottery_tickets.status`, `total_collected`, and `tickets_sold`. Known suspects
to confirm (not exhaustive — the audit is the point):

- **Draw eligibility / weight** — `DrawService` (who is entered, points/weight), `LotteryDrawScheduler`,
  the provably-fair participant set. A `confirming` ticket must NOT be a participant.
- **Reserved-ticket RELEASE paths** (no periodic sweeper exists — verified 2026-07-18): the payment
  handler's `OnClaimLostAsync` / pre-payment `ReleaseAsync`, and the user-facing `ReleaseReservedTickets`
  endpoint (`LotteryWriteService.ReleaseReservedTicketsAsync`). None may release or DELETE a `confirming`
  row.
- **`TicketPaymentHandler`** — `OnClaimLostAsync` / `ReleaseAsync` release `reserved` rows; must not touch
  `confirming`. The pre-check reads `status` ('active' / 'reserved') — add the `confirming` case.
- **Counts / displays** — `tickets_sold`, "My Tickets" (`dashboard/page.tsx`, `u/[username]`,
  `lottery/[id]`), admin lottery views (`lib/admin/*`), mobile app (`apps/mobile`).
- **`total_collected` readers** — target-based seal check, funding-progress UI, admin finance.
- **DB functions** — anything in the live DB that filters tickets by status (list them via pg_proc).

**Deliverable:** a checklist appended to this doc (Phase 0 output), file:line for each, marked
"excludes confirming?" so Phase 2 is a mechanical sweep with nothing missed.

**Verify:** none (read-only). **Ship gate:** the checklist is reviewed and complete.

---

### Phase 1 — Schema: add `'confirming'` to the ticket-status CHECK (inert)

Migration: drop the existing `lottery_tickets` status CHECK and re-add it with `'confirming'` allowed:
`CHECK (status = ANY (ARRAY['reserved','active','confirming']))`. Find the constraint's real name from the
live DB first. Purely additive and **inert** — nothing writes `confirming` yet, so zero behaviour change.

**Verify:** `INSERT … status='confirming'` succeeds in a rolled-back probe; existing rows untouched;
`get_advisors` clean.

**Ship gate:** migration applied to the live DB + committed to `supabase/migrations/`.

---

### Phase 2 — Exclude `'confirming'` everywhere (defensive, still inert)

Apply Phase 0's checklist: every query that treats a ticket as active/counted must exclude `confirming`,
and the reserved-sweeper must skip it. **Still behaviour-preserving** because no `confirming` rows exist
yet — but it makes the world safe for when they do. This ordering (exclude BEFORE anything creates one) is
the whole reason nothing breaks.

**Verify:** with a hand-inserted (rolled-back) `confirming` ticket, confirm it is absent from every count/
draw/weight query and is not swept. Unit-test the changed .cs/.ts paths. Full `dotnet test` + `go test` +
`tsc --noEmit` green.

**Ship gate:** deployed; a manually-planted confirming row (then removed) proves invisibility.

---

### Phase 3 — DB: the finalize split (three functions, inert — no callers yet)

Create, without wiring:

- `record_confirming_ticket_purchase(p_ticket_ids, p_wallet_id, p_tx_hash, p_amount_total, p_from, p_to,
  p_note, p_balance_before, p_balance_after)` — marks the tickets `status='confirming'`, `transaction_id`
  set, and inserts a `ticket_purchase` tx `status='confirming'`, `confirmed_at=null`, `tx_hash` set. Does
  **NOT** credit `total_collected`. Idempotent. (The reconciler's work item.)
- `finalize_confirmed_ticket_purchase(p_tx_id)` — `for update` the tx + its tickets; flips tickets
  `confirming → active`, stamps `points_at_purchase`, credits `lotteries.total_collected += amount`,
  updates the tx `confirming → completed`, `confirmed_at=now()`. Idempotent + guarded on `confirming` so a
  concurrent reconciler tick can't double-credit.
- `release_reverted_ticket_purchase(p_tx_id)` — flips tickets `confirming → (released)` (DELETE, mirroring
  `release_lottery_tickets`) and the tx `confirming → failed`. Buyer not charged; coin never moved.

Keep `finalize_lottery_tickets` for now (Phase 5 stops calling it; Phase 7 retires it).

**Verify:** live-DB **rollback probes** for each function (the `DO` + `raise exception` trick to see output
then roll back). Mutation-test the probes. Prove: `total_collected` unchanged by `record_*`, credited
exactly once by `finalize_*`, and `release_*` charges nobody.

**Ship gate:** functions in the live DB + migration committed; probes green.

---

### Phase 4 — Reconciler: handle `ticket_purchase` confirming rows (inert until Phase 5)

Extend the payout reconciler (or add a sibling `TicketReconcilerScheduler` — decide by whether mixing into
`ReconcileConfirmingPayoutsAsync` stays readable). For `transactions.type='ticket_purchase'`,
`status='confirming'`:

- chain says **success** (`/tx-outcome` = success, depth ≥ 19) → `finalize_confirmed_ticket_purchase` +
  the side effects that used to live in the handler: award points (10/ticket), referral attribution,
  target-based seal check (`SealAsync` if `total_collected >= target`), creator "ticket sold" notify, and
  the buyer's "🎫 Ticket Purchased" notification (the AFTER-INSERT trigger won't fire on the UPDATE — send
  it here, or add an AFTER UPDATE notify path; decide in this phase).
- chain says **reverted** → `release_reverted_ticket_purchase` (+ optional "purchase failed, not charged"
  notify).
- chain says **pending** → leave it; next tick.

Still **inert**: nothing writes confirming `ticket_purchase` rows until Phase 5, so the new branch is a
no-op against production data. Guard it so it never touches the old-style `completed` rows.

**Verify:** unit/integration test the branch with a planted confirming `ticket_purchase` row (rolled back)
against a fake `/tx-outcome`. `dotnet test` green.

**Ship gate:** deployed; no-op confirmed against live data (nothing to reconcile yet).

---

### Phase 5 — Flip `TicketPaymentHandler` to the confirming flow (the behaviour change)

Now the switch. In `TicketPaymentHandler.HandleAsync`, after the transfer broadcast:

- call `record_confirming_ticket_purchase` instead of `finalize_lottery_tickets`;
- **remove** the post-finalize side effects from the handler (they now live in the reconciler, Phase 4);
- the tickets go `reserved → confirming` (claim marker stays set — the double-pay gate is unchanged);
- **opt into `accept_unconfirmed`** on `/api/v1/transfer/trx`: because the side effect is no longer booked
  at broadcast, an ambiguous broadcast **with a known hash** can now be recorded `confirming` and resolved
  by the reconciler (the current hold-and-alert self-heals for that case). A **hashless** ambiguous
  outcome still holds + alerts (no work item without a hash).

Deploy-time safety: an in-flight job that already finalized under the old path is `active` → the pre-check
skips it; a new job goes `confirming`. The idempotency markers make the transition safe.

**Verify:** this is the first phase with a real behaviour change. `dotnet test` green; then **Ramin's
deployed testnet E2E**: buy a ticket → it shows "processing" → ~1 min later `active` + pool grows +
(target-based) seals. Force a revert path if feasible and confirm no charge.

**Ship gate:** Ramin's E2E passes on the deployed build.

---

### Phase 6 — Frontend: the "processing" ticket state

`BuyTicketModal` + every "My Tickets" surface (`dashboard/page.tsx`, `u/[username]`, `lottery/[id]`,
mobile) render a `confirming` ticket as **"Processing — confirming on-chain (~1 min)"** with the hash +
explorer link, distinct from `active`. The purchase receipt shows `pending` (the `ReceiptModal` already
supports it, like withdrawals now do). Confirm the funding-progress bar uses confirmed `total_collected`.

**Verify:** browser-pane check of the buy flow + tickets list in both states (processing → active).

**Ship gate:** deployed; Ramin confirms the UX reads well.

---

### Phase 7 — Cleanup, docs, final E2E

Retire `finalize_lottery_tickets` if it now has zero callers (grep .cs/.ts/DB first — creator plan / invite
payment handlers may still use the immediate pattern; decide whether they get the same treatment or stay
as-is, since those are also internal platform payments). Update `.lotto_context.md`, `README.md`, and the
relevant memory. Ramin's full deployed E2E across buy / draw / target-seal / refund-of-a-confirming-ticket.

**Ship gate:** committed; README tells the truth; memory updated; Ramin's E2E green.

---

## Gotchas / notes for the executor

- **`ALTER TABLE … CHECK` swap** — take the constraint's real name from the live DB; don't guess it.
- **`GOTOOLCHAIN=local`** for all `go` commands (the go.mod toolchain pin 403s from Iran). Local Go 1.26.3
  satisfies `go 1.25.0`.
- **`accept_unconfirmed` is a contract taken at face value** — Go does not (cannot) check that a caller
  reconciles. Only opt in once Phase 4's reconciler is actually deployed (Phase 4 ships before Phase 5).
- **Creator plan / invite payment handlers** (`CreatorPlanPaymentHandler`, `CreatorInvitePaymentHandler`)
  book on broadcast too, same as tickets did. They are out of scope here but note them in Phase 7 — the
  same argument (internal transfer) and the same fix apply if Ramin wants consistency later.
- **Refund of a confirming ticket** — a `confirming` ticket is not yet paid into the pool. Make sure the
  refund path (`RefundService`) either waits for it to resolve or excludes it, so a refund never returns
  coin that never left. Add to the Phase 0 audit.
- **The reconciler is the single writer of `total_collected` for tickets after Phase 5** — same rule
  payouts already follow ("recorded in two steps, never one"). Don't let any other path credit it.
