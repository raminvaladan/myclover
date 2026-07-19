# Ticket Purchase — Confirming Lifecycle (phased plan)

**Status:** ✅ **CODE-COMPLETE (Phases 0–7).** Phases 0–5 COMPLETE + DEPLOYED to mainnet (Phase 5's E2E PASSED
2026-07-19 — a real purchase went `confirming` → `active` in ~69 s, pool credited). **Phase 6** (frontend
"processing" UI + a read-only status-poll tweak) and **Phase 7** (dropped 4 dead ticket fns, refund-of-
confirming verified safe, stale comments/docs refreshed) both CODE-COMPLETE 2026-07-19. The purchase shows
"processing" ~1 min before it is active + counts toward the pool. **Phases 6+7 DEPLOYED to mainnet 2026-07-19
~10:27 UTC** (api+web, `21ee0b1`, wallet untouched; backup `/home/clover/deploy-backup-20260719-102321`;
verified green). **The one remaining item is Ramin's full deployed E2E** (buy / draw / target-seal /
refund-of-a-confirming-ticket) — the last line per the final-testing policy.
- **Phase 6** — ✅ **DONE (code)**, see the block under Phase 6. Two webapp surfaces render a ticket's own
  state (`BuyTicketModal` + dashboard "My Tickets"); `lottery/[id]`/`u/[username]` are aggregate-only. The
  **mobile buy bar was intentionally left** (it's USDT-era stale — flagged for Ramin separately).
- **Phase 7** — ✅ **DONE (code)**, see the block under Phase 7. Migration
  `20260719120000_drop_dead_ticket_finalize_functions.sql` applied; `finalize_lottery_tickets` + the singular
  legacy trio dropped (proven callerless); `RefundService` confirmed safe for confirming tickets;
  `CreatorPlan`/`CreatorInvite` handlers left as-is (still book on broadcast — out of scope, no bug).
- **The dust flag** — `docs/onchain-dust-display-flag.md`: filter address-poisoning dust from the lottery
  wallet's on-chain transparency card (low severity, no money/draw impact; independent of the confirming flow).
  Still open — a separate task.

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

> ✅ **DONE 2026-07-18** — `20260718170000_add_confirming_to_ticket_status_check.sql` applied via
> `apply_migration`. Live constraint is now
> `CHECK (status = ANY (ARRAY['reserved','active','confirming']))`. Verified: rolled-back probe INSERT with
> `status='confirming'` **accepted** (`confirming_accepted=t`, nothing written); the 48 existing rows
> untouched (still 48 `active`, 0 others); `get_advisors` unchanged from baseline. Zero behaviour change —
> no code writes `confirming` yet.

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

> ✅ **DONE 2026-07-18** (committed; deploy is a no-op, see below). The Phase 0 audit found the codebase
> already excludes `confirming` almost everywhere by construction — the draw freezes on `status='active'`
> (`DrawService.cs:86`), and every release path (`release_lottery_tickets`, `OnClaimLostAsync`,
> `ReleaseReservedTicketsAsync`) DELETEs only `status='reserved'`. The `tickets_sold` count family
> legitimately includes `confirming` (a held slot, counted from reserve — DR2), so it is deliberately left.
> **The one real gap fixed:** the draw-complete "you didn't win" notify (`DrawService.cs:1146`) selected
> ticket users with **no status filter** → it is now `select distinct user_id … and status = 'active'`
> (excludes `confirming` *and* lingering `reserved` non-participants, and dedupes a multi-ticket buyer to a
> single notice — a latent duplicate-notification fix).
>
> **Verify:** rolled-back live-DB probe planting a `confirming` ticket on a real lottery →
> `in_active_query=0` (invisible to the active/draw/notify query, invariant #1), `survives_release=t`
> (the reserved-only release path did not delete it, invariant #2). `dotnet build` green (Core/Api/Worker,
> 0/0); **47/47** contract tests pass. No Go/TS changed, so `go test`/`tsc` are unaffected. Because nothing
> writes `confirming` until Phase 5, the only *observable* change today is that a losing multi-ticket buyer
> now gets one close-notification instead of N — a fix, not a regression. Frontend "processing" rendering
> stays **Phase 6** (holistic).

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

> ✅ **DONE 2026-07-18** — `20260718180000_ticket_confirming_finalize_split.sql`, applied to the live DB;
> all three functions `SECURITY DEFINER`, ACL `postgres | service_role` (identical to
> `finalize_lottery_tickets`). **Inert — no callers** (Phase 4 wires the reconciler, Phase 5 the handler).
> The Phase-0 design requirements are built in: `finalize_confirmed_ticket_purchase` carries **DR1** (returns
> `lottery_not_active:<status>` and mutates nothing unless the lottery is still `active`, so the Phase-4
> reconciler refunds an orphaned confirming ticket instead of finalizing it into a dead lottery), and
> `release_reverted_ticket_purchase` carries **DR2** (decrements `lotteries.tickets_sold` itself, since
> `release_lottery_tickets` only decrements for `reserved` rows). Returns are string signals the reconciler
> branches on (`finalized` / `already_finalized` / `lottery_not_active:*` / `released:<n>` /
> `already_released` / …).
>
> **Verify (rolled-back live-DB probes, all `ok=t`):** ① `record_` leaves `total_collected` at 0 and the tx
> `confirming`; `finalize_` then credits it **exactly once** (500000, and a 2nd call → `already_finalized`)
> and stamps points. ② **DR1**: `finalize_` on a lottery flipped to `completed` → `lottery_not_active:completed`,
> nothing mutated. ③ **DR2 + revert**: `release_` deletes the batch, drops `tickets_sold` 2→0, fails the tx,
> `total_collected` untouched, 2nd call → `already_released`. A probe **caught a real bug** first —
> `transactions.ticket_id` FK-blocks deleting the anchor ticket, so `release_` now nulls `ticket_id` before
> the DELETE (a confirming-flow hazard the reserved-only `release_lottery_tickets` never hit). Advisors back
> to baseline (the ACL fix: `revoke … from public` does NOT drop Supabase's default anon/authenticated
> EXECUTE grant — must revoke those roles explicitly). Nothing persisted (all rolled back).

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

> ✅ **DONE 2026-07-18** (committed; `DrawService.cs` only — no migration). **Folded into
> `ReconcileConfirmingPayoutsAsync`, not a sibling** — its query has no type filter, so it already selects
> confirming `ticket_purchase` rows (and `FinalizeConfirmedPayoutAsync` would have mis-marked them
> `completed` without crediting); routing by `tx.TxType == "ticket_purchase"` at the outcome switch was the
> one safe change, reusing the loop + outcome-fetch + `PayoutReconcilerScheduler`.
> - **success →** `FinalizeConfirmedTicketPurchaseAsync`: calls `finalize_confirmed_ticket_purchase`; on
>   `finalized` fires the side effects **once** (best-effort, isolated): +10 points/ticket, target-seal
>   (`SealAsync` if credited `total_collected ≥ target`), creator "🎟️ New Ticket Sold", and the buyer
>   "🎫 Ticket Purchased" (**DR3** — sent in C# matching the trigger's content, because making
>   `notify_on_transaction` fire on UPDATE would non-inertly change withdrawal/deposit notifies).
> - **`lottery_not_active` (DR1) →** the buyer paid into a now-closed lottery: raise a **crit alert** (dedup
>   per tx) with refund remediation and hold it (money safe in the lottery wallet). A bespoke on-chain
>   auto-refund was judged too risky/duplicative for a rare edge in an inert phase — deferred; the alert is
>   consistent with every other "can't auto-resolve" money case.
> - **reverted →** `ReleaseRevertedTicketPurchaseAsync` (release + a "didn't go through" buyer nudge).
> - **stuck →** `EscalateIfStuckAsync` made ticket-aware (free the batch, don't reissue).
> - **Referral stays in the handler (Phase 5), NOT the reconciler** — `referral_entries` is written but
>   **never read by the backend draw** (grep-verified; only admin display), so it's cosmetic and doing it at
>   record time avoids plumbing `referral_code` through the confirming tx.
>
> **Verify:** `dotnet build` green (0/0), **47/47** contract tests. Live-DB rollback probe: after
> `record_`+`finalize_`, the reconciler's exact side-effect data query returns `qty=2, last=6, tc=500000,
> creator ✓, type=time_based, symbol=TRX`, and `award_points_for_ticket` runs — `ok=t`. The finalize/release
> DB calls themselves were proven in Phase 3. Inert (no confirming `ticket_purchase` rows until Phase 5) —
> not deployed.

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

> ✅ **CODE DONE 2026-07-19** (`TicketPaymentHandler.cs` only). The flip:
> - the finalize loop now calls **`record_confirming_ticket_purchase`** (batch → `confirming`, a `confirming`
>   ticket_purchase tx, no `total_collected` credit, no active tickets);
> - the post-broadcast side effects (creator/buyer notify, +10 points, target seal) are **removed** — the
>   Phase-4 reconciler owns them now. **Referral stays** (best-effort, at record time — it needs the code);
> - **`accept_unconfirmed = true`** on the transfer, plus a `catch (WalletAmbiguousException) when TxHash != null`
>   that records `confirming` (self-heal). A hashless ambiguous / shutdown still `HoldUnresolvedAsync`;
> - the pre-check gains an explicit `confirming` skip (a redelivery whose batch is already recorded is the
>   reconciler's, not re-charged — the atomic claim marker is unchanged, so at-most-once charging holds);
> - dead deps removed (`NotificationService`, `DrawService`) now their side effects live in the reconciler.
>
> **Verify:** `dotnet build` green (0/0), **47/47** contract tests. The DB functions this path calls were
> proven by the Phase 3 rollback probes; the reconciler that finalizes these rows was verified in Phase 4.
> README updated (ticket purchase is now described as two-step confirmed).
>
> **✅ DEPLOYED to MAINNET 2026-07-18 ~21:00 UTC + verified green** (commit `92b0457`, .NET-only api+worker;
> rebuilt `-c Debug`, process start > build, UTF-16LE dll markers present + `finalize_lottery_tickets` gone,
> 0 `tick failed`, `/api/v1/tx-outcome`→401, site 200; rollback `/home/clover/deploy-backup-20260718-205403`).
>
> **✅ SHIP GATE MET — Ramin's mainnet E2E PASSED 2026-07-19.** Bought a real ticket on *Hermes 17*: it
> showed **"processing"**, and the reconciler finalized it ~69 s later — the DB shows the `ticket_purchase`
> tx `created_at 09:04:04` (confirming) → **`confirmed_at 09:05:13`** (≈19 confs) → `status=completed`,
> `total_collected=3068369` credited, `tickets_sold=1`, ticket `active`. The full confirming lifecycle works
> end-to-end on mainnet. **⚠ One unrelated issue surfaced** (NOT the confirming flow): the on-chain
> transparency card shows a `+0.00 Unknown` **address-poisoning dust** row per purchase — flagged for a new
> session in `docs/onchain-dust-display-flag.md` (low severity, no money/draw impact).

---

### Phase 6 — Frontend: the "processing" ticket state

`BuyTicketModal` + every "My Tickets" surface (`dashboard/page.tsx`, `u/[username]`, `lottery/[id]`,
mobile) render a `confirming` ticket as **"Processing — confirming on-chain (~1 min)"** with the hash +
explorer link, distinct from `active`. The purchase receipt shows `pending` (the `ReceiptModal` already
supports it, like withdrawals now do). Confirm the funding-progress bar uses confirmed `total_collected`.

**Verify:** browser-pane check of the buy flow + tickets list in both states (processing → active).

**Ship gate:** deployed; Ramin confirms the UX reads well.

> ✅ **CODE DONE 2026-07-19** (frontend + a read-only backend status tweak; display-only, no money path). The
> audit found only **two** webapp surfaces actually render an individual ticket's state — `BuyTicketModal` and
> the dashboard "My Tickets" list; `lottery/[id]` and `u/[username]` show only aggregates (`total_collected`/
> `tickets_sold`, already confirmed-gated after Phase 5) and the target progress bar reads `total_collected`
> directly, so both need no change.
> - **Backend** `GetTicketStatusAsync`: the poll endpoint now returns a **distinct `confirming`** status
>   carrying `tx_hash`+`network` (previously any non-`active` collapsed to a hashless `"processing"`), so the
>   popup can show an explorer link during the wait. Additive; the only status-poll consumer is `BuyTicketModal`.
> - **`BuyTicketModal`**: the processing step reveals the short hash + a "View on explorer" link once
>   `confirming` arrives; the poll window is **90s → 180s** (19 confs + a ≤60s reconciler tick ≈ 1–2 min); on
>   timeout with a known hash it shows a **PENDING receipt** (codes + hash + explorer) instead of an error; and
>   the **× / backdrop now close during processing** (tickets are paid — `paidRef` makes close release-safe —
>   and `onComplete` fires so the list refreshes), with the hint reworded to "~a minute, safe to close".
> - **Dashboard "My Tickets"**: the direct Supabase query now selects the ticket's own `status` (verified on
>   the live DB that `authenticated` has column-level SELECT on `lottery_tickets.status` first — the
>   RLS-column-grants lesson); a `confirming` ticket gets a distinct gold **"Processing"** badge over the
>   lottery-status badge, its receipt renders **pending** (not CONFIRMED), and the Overview live-entries preview
>   gets a "Processing" chip.
> - **Mobile (`apps/mobile`) deliberately untouched** — it is several initiatives stale (still USDT-era:
>   `BuyBar` says "USDT from your wallet", `icons.usdt`), so a token confirming patch there would be meaningless.
>   Flagged for Ramin as its own effort.
> - **i18n**: 3 keys (`buyTicket.processingHint` reworded, new `buyTicket.viewOnChain`, new
>   `dashboard.tickets.confirming`) across all 22 locales; `i18n:check` green.
>
> **Verify (self):** webapp `tsc --noEmit` **0**, `dotnet build` Api **0/0**, `npx next build` **green** (all
> routes), `i18n:check` **green**. The live buy→Processing→active behaviour can't be exercised locally (Supabase
> is geoblocked from Iran + it's a real mainnet money path), so the **deployed E2E is Ramin's** (final-testing
> policy). **⏳ awaiting deploy + Ramin's E2E, then Phase 7.**

---

### Phase 7 — Cleanup, docs, final E2E

Retire `finalize_lottery_tickets` if it now has zero callers (grep .cs/.ts/DB first — creator plan / invite
payment handlers may still use the immediate pattern; decide whether they get the same treatment or stay
as-is, since those are also internal platform payments). Update `.lotto_context.md`, `README.md`, and the
relevant memory. Ramin's full deployed E2E across buy / draw / target-seal / refund-of-a-confirming-ticket.

**Ship gate:** committed; README tells the truth; memory updated; Ramin's E2E green.

> ✅ **DONE 2026-07-19** — migration `20260719120000_drop_dead_ticket_finalize_functions.sql` applied to the
> live DB + committed.
> - **Dropped 4 now-dead functions**, each proven callerless first: `finalize_lottery_tickets(uuid[],…)` (the
>   old one-shot finalize — Phase 5 replaced its only caller with `record_confirming_ticket_purchase`) and the
>   pre-batch singular legacy `finalize_lottery_ticket` / `release_lottery_ticket` / `reserve_lottery_ticket`.
>   **Proof of zero callers:** a grep of `.cs/.ts/.tsx/.go` found only two *comments* naming
>   `finalize_lottery_tickets` (both updated to the current fn), and a live-DB scan of every `pg_proc` body
>   (`prosrc ~ '<name>\('`) returned **empty** — nothing in the DB calls any of the four. Post-drop the live DB
>   holds exactly the 5 expected: the confirming trio (`record_confirming` / `finalize_confirmed` /
>   `release_reverted`) + the still-used **plural** `reserve_lottery_tickets` / `release_lottery_tickets`.
>   Advisors unchanged.
> - **Refund-of-a-confirming-ticket — checked, safe by construction, no code change.** `RefundService`
>   (`RunRefundAsync`, `RefundService.cs:129-136`) builds the buyer set from `transactions` where
>   `type='ticket_purchase' AND status='completed'`. A `confirming` purchase's tx is `status='confirming'`, so
>   it is **excluded** — a refund never returns coin that may not have landed. The orphan case (a confirming
>   ticket that resolves *after* its lottery flips to `refunding`/`refunded`) is already owned by
>   `finalize_confirmed_ticket_purchase`'s **DR1** guard (finalizes only if the lottery is still `active`, else
>   the Phase-4 reconciler raises a crit alert + holds for a manual refund). So the coin is caught, never
>   double-refunded, never refunded-when-unmoved.
> - **Stale comments fixed** — `TicketPaymentHandler.cs` had two comments still naming `finalize_lottery_tickets`
>   (the atomic-claim idempotency + lock-order reasoning); both now name `record_confirming_ticket_purchase`,
>   which carries the identical properties (idempotent via `transaction_id`, `… order by id for update`).
> - **`CreatorPlanPaymentHandler` / `CreatorInvitePaymentHandler` deliberately left as-is** — they still book
>   on broadcast (internal platform transfers, same argument as tickets). Out of scope; the same confirming
>   treatment could be applied later if Ramin wants consistency, but there is no correctness bug today.
> - **Verify (self):** `dotnet build` Api **0/0**; live-DB post-drop inventory correct (5 fns, 4 gone);
>   advisors clean. **The remaining ship-gate item is Ramin's full deployed E2E** (buy / draw / target-seal /
>   refund-of-a-confirming-ticket) — the last line per the final-testing policy.
>
> **The confirming-ticket lifecycle (Phases 0–7) is now code-complete.**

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

---

## Phase 0 output — audit checklist (completed 2026-07-18)

Read-only audit, grounded against the **live DB** (functions/triggers/constraints/enums) and every
`.cs`/`.ts`/`.tsx` reader of `lottery_tickets.status`, `total_collected`, and `tickets_sold`. Marker key:

- **✓ already excludes/handles confirming** — no change needed; keep it this way (Phase 2 must not regress it).
- **⚠ must change** — a phase has to touch this; the phase is named.
- **📋 note** — product/display decision or low-severity; listed for completeness.

### 0.1 Design requirements the later phases MUST honour (the non-mechanical findings)

These are the ones a blind "add `and status <> 'confirming'`" sweep would MISS. They are why Phase 0 exists.

- **DR1 — the orphaned confirming ticket (Phase 4, CRITICAL).** A ticket is `confirming` for ~1 min. In
  that window its lottery can **seal** (target hit / time end) or **refund** (target missed) — both freeze/
  pay out on the confirmed set only, because the seal query filters `status='active'`
  (`DrawService.cs:86`) and the refund sums `ticket_purchase` txns `status='completed'`
  (`RefundService.cs:129-136`). So a confirming ticket that resolves **after** its lottery left `active`
  would, under a naïve reconciler, be `finalize`d into a `sealed`/`drawing`/`completed`/`refunding`/
  `refunded`/`cancelled` lottery: buyer charged, coin in the lottery wallet, **no draw entry, never
  refunded.** ⇒ `finalize_confirmed_ticket_purchase` (Phase 3) + the reconciler branch (Phase 4) MUST, on
  SUCCESS, re-check `lotteries.status`: finalize ONLY if still `active`; otherwise **refund that buyer**
  (their coin really did move). The revert path is symmetric-safe (nothing moved → delete + release). This
  is the single most important output of this audit.
- **DR2 — `tickets_sold` is a stored counter, and revert must decrement it (Phase 3).**
  `lotteries.tickets_sold` (integer) is NOT derived from a status query: `reserve_lottery_tickets` does
  `tickets_sold += qty` up front, and `release_lottery_tickets` does `tickets_sold -= n` **only for rows it
  actually deletes, which it filters to `status='reserved'`.** A reverted confirming purchase is deleted by
  the NEW `release_reverted_ticket_purchase` (Phase 3) — which therefore **must decrement `tickets_sold`
  itself**, or a revert permanently inflates the count (false `SOLD_OUT`, wrong target math). Corollary
  (good news): because the slot is counted from *reserve* and never dips through reserved→confirming→active,
  **there is no over-sell window** and every sold-out/`max_tickets` calc stays correct with no change.
- **DR3 — the buyer "🎫 Ticket Purchased" notify won't fire on an UPDATE (Phase 4).** Trigger
  `trg_notify_on_transaction` is `AFTER INSERT ... WHEN status='completed'`. Phase 3 credits the ticket via
  a `confirming → completed` **UPDATE**, which the trigger ignores. The reconciler (Phase 4) must send that
  notification itself, or a new `AFTER UPDATE` notify path must be added. (Payouts already learned this —
  the reconciler is their single notify point.)
- **DR4 — trigger `trg_sync_profile_tickets` counts ALL statuses (📋).** It recomputes
  `profiles.tickets_bought = count(*) of lottery_tickets` for the user on every INSERT/DELETE/UPDATE, with no
  status filter → a confirming ticket transiently inflates the vanity counter (it already counts `reserved`
  today). Self-heals on confirm/revert (the delete/update refires it). Low severity; leave as-is unless a
  product decision says otherwise.

### 0.2 DB functions & triggers (live DB, verified 2026-07-18)

| Object | Status filter today | Marker | Phase |
| --- | --- | --- | --- |
| `finalize_lottery_tickets(uuid[],…)` | idempotent on `status='active'`; sets active, credits `total_collected`. Caller: `TicketPaymentHandler.cs:255` | ⚠ | P5 stops calling it; P3 adds the split; P7 drops |
| `release_lottery_tickets(uuid[])` | DELETE `where status='reserved'`, then `tickets_sold -= deleted`. Callers: `LotteryWriteService.cs:399,527`, `TicketPaymentHandler.cs:414` | ✓ | can't touch a confirming row (invariant #2 holds at DB); P3 adds the revert sibling (see DR2) |
| `reserve_lottery_tickets(…)` | inserts `status='reserved'`, `tickets_sold += qty`. Caller: `LotteryWriteService.cs:325` | 📋 | establishes tickets_sold semantics (DR2) |
| singular `finalize/reserve/release_lottery_ticket` | **ZERO callers** (grep-confirmed) | ⚠ | P7 DROP |
| trigger `trg_sync_profile_tickets` → `sync_profile_tickets()` | none (counts all) | 📋 | DR4 |
| trigger `trg_notify_on_transaction` → `notify_on_transaction()` | `AFTER INSERT … status='completed'` | ⚠ | DR3 (P4) |

`record_confirming_ticket_purchase` / `finalize_confirmed_ticket_purchase` / `release_reverted_ticket_purchase`
do not exist yet (P3 creates them). No client (webapp/mobile) calls any ticket RPC directly — all go through
the .NET API.

### 0.3 Backend — draw / seal / scheduler / refund

| Site | Behaviour | Marker | Phase |
| --- | --- | --- | --- |
| `DrawService.cs:82-88` SealAsync participant freeze | `where t.status='active'` → confirming excluded from the frozen line | ✓ | keep (do NOT widen) |
| `DrawService.cs:162-172` writes `lottery_draw_entries`; reveal/`DrawShowService` read only the frozen entries | post-seal never touches live tickets | ✓ | — |
| `DrawService.cs:1146-1147` draw-complete "you didn't win" notify list | `select user_id from lottery_tickets where lottery_id=@id` — **no status filter** | ⚠ (minor) | P2/P4 — add `and status='active'` |
| `LotteryDrawScheduler.cs:47-53,66` seal/refund decision | keyed off `total_collected ≥/< target_amount` | ✓ | total_collected is confirmation-gated after P5 → only confirmed money seals/targets |
| `RefundService.cs:129-136` RunRefundAsync buyer set | sums `ticket_purchase` txns `status='completed'` → a confirming purchase is excluded, but the lottery flips `refunded` (`:167-169`) | ⚠ CRITICAL | **DR1** (P4) |

### 0.4 Backend — TicketPaymentHandler (Phase 5 flips this)

| Site | Behaviour | Marker | Phase |
| --- | --- | --- | --- |
| `TicketPaymentHandler.cs:96-101` pre-check | `active→done`, `!=reserved→skip` | ⚠ | P5 — add the `confirming` case (redelivered job whose tickets are already `confirming` = recorded, leave for reconciler) |
| `TicketPaymentHandler.cs:137-154` atomic claim | filters `status='reserved'` + lottery active | ✓ | reserved→confirming happens after the claim |
| `TicketPaymentHandler.cs:255` finalize call | `finalize_lottery_tickets` | ⚠ | P5 → `record_confirming_ticket_purchase` |
| `TicketPaymentHandler.cs:279-318` side effects | referral (`:281`), creator notify (`:290-293`), +points (`:299-300`), target-seal (`:306-318`) | ⚠ | P4 moves ALL to the reconciler (fire once, at confirmation) |
| `TicketPaymentHandler.cs:392-395` OnClaimLost release | `status='reserved' and payment_attempted_at is null` | ✓ | — |

### 0.5 Backend — read / display surfaces

| Site | Behaviour | Marker |
| --- | --- | --- |
| `LotteryReadService.cs:114` GetTicketStatus (buy-popup poll) | `if status != "active" → {status:"processing"}` — confirming already renders as "processing" | ✓ (P6 may split a distinct sub-state) |
| `LotteryReadService.cs:82-95` GetMyTickets · `:152-171` creator ticket view | no status filter; dump `to_jsonb(t)` incl. status | 📋 confirming tickets surface → frontend render (P6) |
| `LotteryWriteService.cs:487` PayReservedTickets | rejects `status!='reserved' \|\| attempted` → refuses to re-pay a confirming ticket | ✓ |
| `LotteryWriteService.cs:289-291, 592-593` Cancel / AdminCancel | `count(*) from lottery_tickets` no filter → a confirming (or reserved) ticket blocks cancel | 📋 conservative/safe |
| `FollowService.cs:109-110` · `NotificationService.cs:112` · `DrawService.cs:870` | pass `tickets_sold`/`total_collected` from the row (feed/notify/prize-pool) | 📋 passthrough |

### 0.6 Frontend & mobile (display only — nothing hard-breaks; all Phase 6)

**No frontend reads a ticket's OWN status, and no TS union enumerates ticket status** (`webapp/types/index.ts`
has no `Ticket` type; `apps/mobile/src/types/index.ts:134-144` `Ticket` has no `status` field). Every
per-ticket UI state derives from `ticket.lottery.status`, and `tickets_sold`/`total_collected` are pure
passthrough. So adding `'confirming'` cannot break `tsc`/`next build`. Highest-value render sites to handle it:

- `webapp/app/(dashboard)/dashboard/page.tsx:373` — "My Tickets" fetch reads **directly from Supabase**
  (`from('lottery_tickets').select(...)`, RLS-governed), with **no status filter** and it does **not select
  the `status` column**. Confirming tickets appear in the list (`:1274-1314`), are badged by their lottery's
  status (`:1275,:1282,:1311`), and counted in the live/all totals (`:531-539,:598,:1229`). ⚠ P6 — decide the
  "Processing" badge + whether to count them.
- `webapp/components/lottery/BuyTicketModal.tsx:115,122` — the poll lumps `confirming` into generic
  "processing" (only `'active'`→receipt, `'gone'`→error). ⚠/📋 P6 — this is where a distinct "confirming ~1
  min" state + hash/explorer link goes.
- `apps/mobile/src/components/lottery/BuyBar.tsx:44-47,81-92` (+ `hooks/useBuyTicket.ts:16-21`) — shows an
  instant "You're in!" without awaiting confirmation → a still-`confirming` ticket reads as fully secured. ⚠ P6.
- Sold-out / remaining-cap math — `webapp/app/(dashboard)/lottery/[id]/page.tsx:999`,
  `dashboard/page.tsx:1452`, `BuyTicketModal.tsx:51`. ✓ **safe** (per DR2 the slot is counted from reserve).
- `webapp/components/lottery/TicketReceiptModal.tsx` — has its OWN `status:'success'|'pending'` from tx-hash
  presence (`:81,:94`), independent of DB ticket status. 📋 already models pending, like withdrawals.
- If mobile is to show ticket state, add `status` at `apps/mobile/src/types/index.ts:134-144`. 📋 P6.
- `total_collected` display sites (all 📋 passthrough): webapp `types/index.ts:50`,
  `lottery/[id]/page.tsx:77,360-361`, `dashboard/page.tsx:43-44,395,787,872,1127,1421`,
  `u/[username]/page.tsx:45,316`, `components/ui/LotteryCard.tsx:31,137,263,278`,
  `LotteryFilterBar.tsx:13,45,77`, `app/api/lotteries/route.ts:30`, `app/api/stats/route.ts:47,60`,
  `lib/admin/{users.ts:238,310, stats.ts:133,172,177,257, lotteries.ts:82,188}`; mobile
  `types/index.ts:80`, `app/lottery/[id].tsx:191`, `app/(app)/home.tsx:124`, `app/(app)/lotteries.tsx:49`,
  `components/lottery/LotteryCard.tsx:21,211`.
- `tickets_sold` display sites (all 📋 passthrough): webapp `types/index.ts:51`,
  `lottery/[id]/page.tsx:72,394`, `dashboard/page.tsx:43-44,395,787,872,1126,1420`,
  `u/[username]/page.tsx:44,316`, `app/api/lotteries/route.ts:30`,
  `lib/admin/{users.ts:225,312, stats.ts:113,135,258, lotteries.ts:56,84, draws.ts:43,53,163,234}`; mobile
  `types/index.ts:81`, `app/lottery/[id].tsx:185`, `app/(app)/home.tsx:123`, `app/(app)/lotteries.tsx:48`,
  `components/lottery/LotteryCard.tsx:19,204,258`.

### 0.7 Phase 1 facts re-verified against the live DB (2026-07-18)

- Ticket-status constraint name = **`lottery_tickets_status_check`** =
  `CHECK (status = ANY (ARRAY['reserved'::text, 'active'::text]))` — `text`, so P1 is a plain DROP + re-ADD
  with `'confirming'` (no `ALTER TYPE`).
- `tx_status` enum already = `pending, confirming, completed, failed, refunded` → **no transaction-side
  migration**.
- `lottery_status` = `draft, active, drawing, completed, cancelled, refunded, refunding, sealed` — the
  non-`active` set DR1's reconciler must treat as "refund, don't finalize".
- Live ticket state: **48 active, 0 reserved, 0 confirming** — clean starting point.

**Phase 0 ship gate: met.** The checklist above is complete and reviewed; Phase 1 (the inert CHECK-constraint
migration) can start in a new session.
