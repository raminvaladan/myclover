# Performance & Reliability Plan — MY CLOVER

> **Read this first.** Phased tracker for the load-reliability + request-optimization
> initiative (started session 47, 2026-06-08). Driven by Ramin's two hard rules:
>
> 1. **No wallet may ever be created in a broken/unmanageable state** — funds must never
>    become impossible to access (past incident: a lottery wallet crashed mid-creation
>    and a prize could not be paid).
> 2. **No operation may be recorded incompletely under traffic** — money must never move
>    without a matching DB record, and counters must never be lost/double-counted.
> 3. Plus: cut request volume so a server sized for ~1000 users does not fall over at ~100.
>
> **Process:** one phase at a time. Each phase = its own commit + `.lotto_context.md`
> update. **Get Ramin's confirmation before starting the next phase.**

---

## ▶ NEXT SESSION — START HERE

Phases 1 + 2 are **shipped & committed** (atomic ticket purchase; on-chain caching +
polling). **The Phase 3 OPEN decision is resolved: Ramin chose (a) full async queue** —
it is the global industry standard for on-chain ops and better satisfies R1/R2 — **with
the UX rolled out phase-by-phase.** Phase 3 is split into sub-phases:

- **3a — queue infrastructure ✅ SHIPPED** (pgmq + service_role wrappers + NestJS
  QueueModule/worker). Worker confirmed live (`✓ healthcheck`).
- **3b — draw / prize payout → queue + crash recovery ✅ SHIPPED** (idempotent draw,
  never-double-pay marker, scheduler re-queues expired AND crash-stuck draws).
- **3c — ticket buy → queue + "processing" UX ✅ SHIPPED** (reserve + balance in-request,
  pay/finalize on the queue, idempotent; frontend polls a status endpoint).
- **3d — Pro subscription → queue + cleanup ✅ SHIPPED** (reserve a `pending` row + balance
  in-request, pay/finalize on the queue via the atomic idempotent `finalize_subscription_payment`
  RPC; frontend polls a status endpoint. Removed the subscription in-request sleep; the buyTicket
  sleep was already moved in-worker by 3c; the admin-sweep sleep is kept synchronous on purpose —
  admin-only + off the hot request path, same call as the 3b draw sleeps).

🏁 **Phase 3 is COMPLETE (3a–3d).**

🏁🏁 **THE WHOLE PLAN IS COMPLETE — Phases 1, 2, 3 (a–d), and 4 are all shipped.** Nothing
queued next. Any further work is new/out-of-plan (e.g. a Go-side wallet→lottery back-link to
fully close the R5 orphan edge; or a shared Redis cache if the web tier is ever scaled to
multiple instances — the P4 cache is process-local today). All of it still needs the standard
backend rebuild+restart, webapp :3001 rebuild+restart, and testnet E2E by Ramin.

---

## Audit baseline (what was found)

Already-mitigated (good): Go `GenerateLotteryWallet` hard-fails unless the encrypted seed
is persisted (no more "unsignable wallet"); `draw.service` records unpaid winners as
`pending` prize_claims (nothing stranded) and uses crypto randomness; dashboard uses
Supabase Realtime (not polling); DB has `unique_user_per_lottery` + `(lottery_id,
ticket_number)` + `(lottery_id, place)` unique constraints; `/api/stats` sends a
Cache-Control header.

Open issues feed the phases below.

---

## Phase 1 — Atomic ticket purchase  🔴 (R1 + R2)   — STATUS: ✅ DONE (2026-06-08)

**Problem.** `lottery.service.ts buyTicket()` transfers USDT on-chain (line ~218) *before*
inserting the transaction/ticket rows, and increments `tickets_sold`/`total_collected`
with a non-atomic read-modify-write. Failures or concurrency → "paid but no ticket",
duplicate ticket numbers, lost counter updates, oversell.

**Goal.** No money moves without a reserved slot; no oversell; no duplicate numbers; no
lost counters — even under concurrent buys.

**Approach (reserve → pay → finalize).**
1. Atomic **reserve** in one Postgres function/transaction: re-check active/not-own/
   not-sold-out/not-already-owned, atomically `tickets_sold = tickets_sold + 1 RETURNING`
   to claim a unique ticket number, insert the ticket in a `pending` state.
2. Do the on-chain USDT transfer (outside the DB tx).
3. Atomic **finalize**: mark ticket active + write the `transactions` row with `tx_hash`,
   bump `total_collected`.
4. On transfer failure: **release** the reservation (free the slot, decrement counters) —
   money never moved, so it is safe. A reserved-but-unfinalized ticket whose transfer
   actually succeeded is reconcilable from the on-chain tx_hash (never silently dropped).

**Touch:** `supabase/migrations/*` (reserve/finalize/release RPCs + any `lottery_tickets`
status column), `backend/src/lottery/lottery.service.ts`, possibly `lottery.dto.ts`.

**Verify:** concurrent-buy test (no oversell / no dup number); simulated finalize failure
leaves no money-without-record; happy path unchanged.

**Shipped:** migration `20260608130000_atomic_ticket_purchase.sql` adds
`lottery_tickets.status` (default `'active'`, back-compat) + `reserve_lottery_ticket`
(row-locked: re-checks all rules, atomic `tickets_sold++ RETURNING` for a unique number,
inserts a `'reserved'` ticket, reclaims stale reservations) + `finalize_lottery_ticket`
(idempotent: records tx, activates ticket, bumps `total_collected`) + `release_lottery_ticket`
(frees an unpaid slot). EXECUTE granted to `service_role` only. `lottery.service.buyTicket`
rewritten reserve→pay→finalize with release-on-pre-payment-failure + 3× finalize retry;
on post-payment finalize failure it never releases (reconcile-safe). `draw.service` now
filters `status='active'` so abandoned reservations are never participants. Verified:
reserve/release atomicity + counter math in a rolled-back tx; validation raises. Finalize
(needs a real on-chain tx) covered by testnet E2E. **⚠️ backend rebuild+restart required.**

---

## Phase 2 — On-chain balance caching + polling cadence  🟠 (P2)   — STATUS: ✅ DONE (2026-06-08)

**Problem.** `/api/balance` + `/api/trx-transactions` hit Go→TronGrid uncached on every
call; `lottery/[id]` polls the wallet balance every 15s per viewer; dashboard does 2
on-chain calls per load.

**Goal.** Slash repeated external on-chain load.

**Approach.** Short-TTL cache (5–15s) on address balance/tx lookups (in-memory on the Go
service or the Next API layer); lottery-detail poll 15s→30s and pause while the tab is
hidden (Page Visibility API); dedupe in-flight requests for the same address.

**Touch:** `webapp/app/api/balance/route.ts`, `.../trx-transactions/route.ts`,
`webapp/app/(dashboard)/lottery/[id]/page.tsx`, possibly the Go balance handler.

**Verify:** balance still correct; repeated loads serve from cache; poll pauses when hidden.

**Shipped:** new `webapp/lib/ttl-cache.ts` (process-local TTL cache + single-flight dedup).
`/api/balance` (10s), `/api/trx-transactions` (12s) and the heavy `/api/lottery-wallet`
(15s) now cache per-address with a `?refresh=1` bypass and `Cache-Control: no-store`
(balance/trx switched `X-User-ID` to `system` — the Go `GetAddressBalance` is address-only,
verified). **No-confusion guarantee:** the dashboard realtime tx handler pulls a FRESH
balance + trx on every new tx (deposit/prize/buy/withdraw), and the Go `AddressMonitor`
records each deposit as a `transactions` row with the user's id — which fires that realtime
event — so a user waiting on a deposit sees the balance update the instant it lands, never
a stale cached number. Lottery page polls `/api/lottery-wallet` 15s→30s, only while the tab
is visible, with an immediate refresh on tab-focus. `next build` clean. **⚠️ webapp :3001
rebuild+restart to serve.**

---

## Phase 3 — Async queue for on-chain ops  🟠 (P1)   — STATUS: ✅ DONE (3a + 3b + 3c + 3d)

**Problem.** Buy/withdraw/claim/draw run their multi-second on-chain work *inside* the HTTP
request (plus `setTimeout` sleeps), holding a worker for seconds — the main scalability
ceiling under concurrency.

**Goal.** Free request workers; absorb spikes; respond fast.

**Decision — RESOLVED: option (a) full async queue.** Ramin chose the global industry
standard: on-chain txs are inherently async (broadcast → block → confirmations), so every
serious exchange/payment gateway enqueues and shows pending → confirmed rather than holding
the request open. The transactional-queue/outbox pattern also strengthens R1/R2 (atomic
enqueue + idempotent retrying worker). The UX shift to "processing → notify" is rolled out
**phase-by-phase** so the money paths migrate one at a time, lowest-risk first.

### 3a — Queue infrastructure  — STATUS: ✅ DONE (2026-06-08)

Migration `phase3a_onchain_queue_pgmq`: enable **pgmq** 1.5.1 + create queue `onchain_ops`
+ five `public` wrapper RPCs (`queue_send`/`queue_read`/`queue_delete`/`queue_archive`/
`queue_set_vt`), all `SECURITY DEFINER` with `search_path = ''` and **EXECUTE granted to
`service_role` only** (the NestJS backend connects via PostgREST/RPC and can't reach the
`pgmq` schema directly; revoked from anon/authenticated → advisor confirmed no new warning).
New `backend/src/queue/`: `queue.service.ts` (enqueue + read/remove/archive/setVisibility +
handler registry), `queue.worker.ts` (one in-process consumer, polls every 2s, dispatches up
to **4 jobs concurrently, fire-and-forget without blocking** — a slow draw never holds up a
fast ticket payment, while MAX_INFLIGHT caps wallet-service load; vt 90s; exponential-backoff
retry up to 5× then archive as dead-letter), `queue.types.ts` (at-least-once → handlers MUST
be idempotent), `queue.module.ts` (registers a `healthcheck` self-test handler). Registered in
`app.module`. Verified: DB round-trip (send→read→delete, queue_length 0); `nest build` clean,
all 4 `dist/queue/*` compiled; security advisor clean. A `healthcheck` job sits queued (msg #2)
to log `✓ healthcheck` on first worker boot. **⚠️ backend rebuild+restart to bring it live.**

### 3b — Draw / prize payout → queue + crash recovery  — STATUS: ✅ DONE (2026-06-08)

Migration `phase3b_draw_queue_recovery`: `lotteries.draw_enqueued_at` + `lottery_winners.
payout_attempted_at` + atomic `claim_lottery_for_draw(lottery_id, stale_seconds=600)`
(active→drawing, or re-claim a STALE `drawing` for recovery; only the claim winner enqueues
→ no duplicate jobs). `draw.service`: `executeDraw` is now a guard wrapper (in-process `Set`
blocks a concurrent/duplicate draw of the same lottery) around `runDraw`, made **idempotent** —
no-op if already completed/cancelled; reuses already-drawn winners instead of re-drawing (seed
+ winner set fixed); before any payout checks prize `tx_hash`/`payout_attempted_at` (and fees
check for an existing tx) → **never double-pays**; winners are persisted up-front and a
`payout_attempted_at` marker is set BEFORE each transfer so a crash in the transfer↔record gap
goes to manual reconcile, never a blind re-pay. Registers a `draw_execute` handler + an
`enqueueDraw` method.

**Crash recovery (Ramin's explicit requirement):** `lottery.scheduler` no longer calls
`executeDraw` directly — it `enqueueDraw`s BOTH expired-active AND stuck-`drawing` lotteries.
So if the server is down while several draws are due, they are re-queued and drawn/paid once
it's back online (pgmq is durable → enqueued jobs survive restarts; `claim` only re-claims a
stale draw, so an in-flight one isn't disturbed). `lottery.module` now imports `QueueModule`.

**In-draw `setTimeout`s kept on purpose** — they wait for on-chain TRX settlement before USDT
payout; now that the draw runs in-worker (not in-request) they cost no request capacity, and
removing them would only cause needless pending-claims. (The in-request sleeps targeted by
Phase 3 are buyTicket/subscription → Phase 3c/3d.)

Manual draw routes (`creator/:id/draw`, `admin/:id/draw`) still run synchronously for now
(UX untouched, per "UX phase-by-phase") — they share the same guarded, idempotent engine.

Verified: `nest build` clean; `claim_lottery_for_draw` logic in a rolled-back tx
(active→claim ✓, fresh→skip ✓, stale→recover ✓).

### 3c — Ticket buy → queue + UX  — STATUS: ✅ DONE (2026-06-08)

Migration `phase3c_ticket_payment_marker`: `lottery_tickets.payment_attempted_at`.
`buyTicket` now does the fast bits in-request — atomic **reserve** + a USDT **balance check**
(so "no wallet"/"insufficient funds" still fail instantly) — then enqueues a `ticket_payment`
job and returns `{ status: 'processing', ticket }`. The worker (`processTicketPayment`) does
the slow on-chain work off the request path: re-check balance → gas top-up (sleep now in-worker)
→ set `payment_attempted_at` marker → USDT transfer → finalize (3× retry, idempotent RPC) →
referral/points/notify. **Idempotent + at-least-once safe:** active→done; gone/not-reserved→done;
marker-already-set (still reserved)→reconcile, never re-pay; pre-payment failure→release;
post-payment finalize failure→never release (reconcile-safe via the marker). This holds even if
the reserve gets reclaimed (Phase 1 reclaim is same-user and doesn't clear the marker).

New `GET /lottery/ticket/:ticketId/status` (reserved→`processing`, active→`active`, missing→
`gone`). Frontend `lottery/[id]/page.tsx`: `handleBuy` handles the "processing" response, shows
a gold "⏳ Processing…" banner, and polls the status endpoint every 3s (≤90s) → success on
active, error on gone, refresh on timeout. No new i18n keys (reused `dashboard.buy.processing`,
`lottery.purchaseSuccess`, `lottery.buyFailed`) so the 22-locale gate stays green.

Manual draw routes unaffected. Verified: `nest build` + `next build` both clean.

### 3d — Subscription + cleanup  — STATUS: ✅ DONE (2026-06-08)

Migration `phase3d_subscription_queue`: adds `'pending'` to `subscriptions_status_check` +
`subscriptions.payment_attempted_at` + a **partial unique index `uniq_subscription_pending_per_user`**
(one in-flight purchase per user → a double-click / concurrent POST fails cleanly instead of
charging twice; the old synchronous flow had NO such guard) + the atomic, idempotent
`finalize_subscription_payment` RPC (records the tx + activates/extends the subscription in ONE
transaction → a rolled-back retry never leaves a duplicate tx; a renewal stacks the new days on
remaining active time, then supersedes the previous active row so there is always exactly one
active subscription; EXECUTE granted to `service_role` only → advisor stays clean).

`subscription.service.purchasePro` now does the fast bits **in-request** — resolve the fee
wallet + the buyer's wallet + a USDT **balance check** (so "no wallet" / "insufficient funds"
still fail instantly) — then reserves the `pending` row and enqueues a `subscription_payment`
job, returning `{ status: 'processing', subscription_id }`. The worker (`processSubscriptionPayment`)
does the slow on-chain work off the request path: re-check balance → gas top-up (sleep now
in-worker) → set `payment_attempted_at` marker → USDT transfer → `finalize_subscription_payment`
(3× retry) → notify. **Idempotent + at-least-once safe** (mirrors the 3c ticket flow): row
gone / already active → done; not pending → skip; marker-already-set → reconcile, never re-pay;
pre-payment failure → release the reservation; post-payment finalize failure → never release
(reconcile-safe via the marker).

New `GET /subscription/purchase-status/:id` (pending→`processing`, active→`active`, missing→
`gone`) + a `webapp/app/api/subscription/purchase-status/[id]` proxy. Frontend `/pro`: `handlePurchase`
handles the "processing" response, keeps the "Processing…" button state, and polls the status
endpoint every 3s (≤90s) → success on active, error on gone. **No new i18n keys** (reused
`pro.cta.processing` / `pro.errors.purchaseFailed`) so the 22-locale gate stays green.

**Mobile app kept compatible:** the Expo app calls the backend directly and expected the old
synchronous `{ expires_at }`. `usePurchasePro` (`apps/mobile/src/hooks/useSubscription.ts`) +
`subscriptionApi.getPurchaseStatus` (`api.ts`) now detect the `processing` response and poll the
new status endpoint inside the mutation until it settles — so `pro.tsx` is unchanged (same
`onSuccess`/`onError`, button stays loading during the poll). `tsc --noEmit` clean. (Needs its own
Expo build/test by Ramin.)

**Cleanup outcome:** the subscription in-request sleep is gone; the `buyTicket` gas-topup sleep
was already moved in-worker by 3c (the plan note was stale); the **admin-finance sweep sleep is
kept synchronous on purpose** — it is admin-only and rare, its auto path already runs off the
request on `TreasuryScheduler`, and a manual sweep wants its tx_hash back synchronously. This is
the same reasoning that kept the 3b draw `setTimeout`s ("cost no request capacity"). Can be
queued later if desired.

Verified: migration applied to remote (constraint/column/index/grant confirmed; security
advisor clean); `nest build` + `next build` both clean (new route present).

---

## Phase 4 — Hardening & cleanup  🟡 (R3, R4, R5, P3, P4, P5)   — STATUS: ✅ DONE (2026-06-08)

No migration — all code.

- **R3** effective draw lock ✅ — `executeDraw` now routes through the atomic
  `claim_lottery_for_draw` (active→drawing, affected-rows based) before running. The queue
  path already claimed in `enqueueDraw` so it passes `{ alreadyClaimed: true }`; a manual
  creator/admin draw claims here. So two backend instances — or a manual draw racing a queued
  one — can't both draw the same lottery (the claim only succeeds for `active` or a STALE
  `drawing`). With `runDraw`'s existing DB idempotency this can never double-pay.
- **R4** ✅ — deleted dead `lotteryService.triggerDraw` (biased `Math.random`, no on-chain
  payout). Confirmed no callers; the controller's draw route actually calls
  `drawService.executeDraw` (its handler was renamed `triggerDraw`→`creatorDraw` for clarity).
- **R5** `publish()` idempotency ✅ — if the lottery is already `active` with a wallet, return
  it instead of minting a SECOND wallet (a double-click/retry must never orphan funds in an
  abandoned wallet; also skips re-charging the Pro quota). The go-live update is now conditional
  (`.eq('status','draft')`) so a truly-concurrent double-submit can't mint two wallets — the
  race loser returns the live row and leaves its fund-less mint as a harmless orphan rather than
  overwriting the live wallet. (Note: lottery wallets carry no back-link to the lottery in the
  `wallets` table, so a mint-succeeded-but-update-failed orphan can't be auto-reused — a future
  Go-side wallet→lottery link would close that last edge.)
- **P3** ✅ — `/api/lotteries` now sends `Cache-Control: public, s-maxage=20, swr=60`.
- **P4** CDN-independent cache ✅ — `/api/lotteries` (20s) and `/api/stats` (5m) wrapped in the
  Phase 2 `createTtlCache` (process-local + single-flight). The platform is **user-hosted**, so
  `s-maxage` alone does nothing without a CDN; the in-process cache serves repeat hits from
  memory and collapses concurrent loads into one query.
- **P5** ✅ (kept exact, cached) — the heavy `/api/stats` `count: 'exact'` scans
  (users/lotteries/tickets) were **deliberately NOT switched to estimates**: the platform's
  positioning is live, real, transparent stats (no fake/estimated numbers). Instead the P4
  cache reduces those full scans to at most once per 5-minute window — the load win without the
  accuracy/transparency loss.

**Verified:** `nest build` + `next build` both clean; all `executeDraw` callers reviewed
(queue=alreadyClaimed, manual=claims, scheduler=enqueueDraw). **⚠️ backend rebuild+restart +
webapp :3001 rebuild+restart to serve.**

---

## Log

- **2026-06-08 (session 47):** Plan recorded. Pre-work already shipped this session:
  disabled `pg_graphql`; admin delete-wallet button.
- **2026-06-08 (session 47):** **Phase 1 shipped** (atomic ticket purchase). Confirmed
  working by Ramin (built, restarted, lottery + ticket purchase OK).
- **2026-06-08 (session 47):** **Phase 2 shipped** (on-chain caching + polling cadence,
  with a realtime fresh-refresh so deposits are never shown stale).
- **2026-06-08 (session 47):** Phases 3 + 4 **deferred to a new session** at Ramin's
  request. He'll do the project review there, then tell me to implement Phase 3 (resolve
  the (a)/(b) decision first). Related pre-launch backlog noted while here: a
  privacy/cookie-consent banner + Privacy Notice — only strictly needed once analytics/ads
  are added, but legal review is advised for a real-money lottery/crypto platform.
- **2026-06-08 (session 48):** Phase 3 OPEN decision **resolved → (a) full async queue**
  (global standard; UX rolled out phase-by-phase per Ramin). **Phase 3a shipped** — pgmq
  queue infrastructure + service_role wrapper RPCs + NestJS QueueModule/worker (in-process
  consumer, 4 concurrent fire-and-forget, idempotent at-least-once, backoff + dead-letter).
  DB round-trip + `nest build` + advisor all verified clean. Backend rebuild+restart needed
  to bring the worker live. **Next: Phase 3b** (draw/prize payout → queue) after approval.
- **2026-06-08 (session 48):** **Phase 3b shipped** — draw/prize payout moved onto the queue
  with idempotency + crash recovery. Migration adds `draw_enqueued_at`, `payout_attempted_at`,
  and atomic `claim_lottery_for_draw`. `runDraw` is idempotent (reuse drawn winners, skip
  already-paid, attempt-marker → never double-pay) behind an in-process concurrency guard. The
  scheduler now re-queues expired AND crash-stuck (`drawing`) lotteries, so draws/payouts
  always complete once the server is back (durable pgmq jobs). Worker confirmed live earlier
  (`✓ healthcheck`); `nest build` clean; claim logic verified in a rolled-back tx. **Next:
  Phase 3c** (ticket buy → queue + "processing" UX) after approval.
- **2026-06-08 (session 48):** **Phase 3c shipped** — ticket buy moved onto the queue.
  buyTicket does reserve + balance-check in-request then enqueues `ticket_payment`; the worker
  pays + finalizes idempotently (`payment_attempted_at` marker → never double-pay; reconcile-safe
  on post-pay finalize failure). New `GET /lottery/ticket/:id/status`; frontend shows a
  "processing" banner and polls until active/gone. Migration `phase3c_ticket_payment_marker`,
  no new i18n keys. `nest build` + `next build` both clean. **Next: Phase 3d** (Pro subscription
  + remaining in-request sleep cleanup) after approval.
- **2026-06-08 (session 49):** **Phase 3d shipped — Phase 3 COMPLETE (3a–3d).** Pro subscription
  moved onto the queue. `purchasePro` reserves a `pending` row + balance-checks in-request then
  enqueues `subscription_payment`; the worker pays + finalizes via the atomic idempotent
  `finalize_subscription_payment` RPC (`payment_attempted_at` marker → never double-pay; a partial
  unique index makes a double-click fail instead of double-charging; a renewal stacks on remaining
  time then supersedes the old active row). New `GET /subscription/purchase-status/:id` + a webapp
  proxy; `/pro` shows a "processing" state and polls until active/gone. Migration
  `phase3d_subscription_queue`, no new i18n keys. The `buyTicket` sleep was already in-worker (3c);
  the admin-sweep sleep is kept synchronous on purpose (admin-only, off the hot path — same call as
  3b's draw sleeps). `nest build` + `next build` both clean; security advisor clean. **Next:
  Phase 4** (R3/R4/R5/P3/P4/P5) after Ramin's approval.
- **2026-06-08 (session 49):** **Phase 4 shipped — 🏁 ENTIRE PLAN COMPLETE (Phases 1–4).** No
  migration, all code. R3: `executeDraw` routes through the atomic `claim_lottery_for_draw`
  (queue passes `alreadyClaimed`, manual draws claim) → no cross-instance double-draw. R4:
  deleted dead `lotteryService.triggerDraw` (controller handler renamed `creatorDraw`). R5:
  `publish()` is idempotent (already-active → return; reuse over re-mint) + conditional go-live
  update (`.eq('status','draft')`) so a concurrent double-submit can't orphan a wallet. P3:
  `Cache-Control` on `/api/lotteries`. P4: process-local `createTtlCache` on `/api/lotteries`
  (20s) + `/api/stats` (5m) — CDN-independent for the user-hosted deploy. P5: stats counts kept
  EXACT but cached (transparency > estimates). `nest build` + `next build` both clean. **Backend
  + webapp :3001 rebuild+restart to serve.**
