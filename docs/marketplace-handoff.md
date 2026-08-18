# Marketplace — everything shipped, everything owed, and how P2 starts

**Rewritten 2026-08-19, at the close of the session that shipped P1.**
Read this first, then `docs/marketplace-plan.md` for the full 18-phase plan.
**Every number below was read off the live database and the deployed site on 2026-08-19, not from
memory.** Where something is unproven, it says so.

---

## 1. Where the initiative stands

| Phase | State | Commit |
|---|---|---|
| **M0 — Spendable balance** | ✅ built, deployed, verified | `6934ece` |
| **AD1 — Admin primitives** | ✅ built, deployed, verified | `7dba975` |
| **F1 — Fee console** | ✅ built, deployed, verified | `b297ccd` |
| **M1 — Categories live** | ✅ built, deployed, verified | `cc0040a` |
| **M2 — Product model** | ✅ built, deployed, verified | `fdf6376` |
| **M3 — Escrow + fulfilment engine** | ✅ built, deployed, verified | `cf03c59` |
| **M3 — the two fulfilment forms** | ✅ built, deployed, verified | `0860c12`, `f6ac7b3` |
| **M4 — Disputes + arbitration** | ✅ built, deployed, verified | `fd8540f` |
| **P1 — Product-prize lottery** | ✅ built, deployed, probed | `8e82416` + `f27771f` |
| **P1b — Forfeit reminders** | ✅ built, deployed, probed | `5896618` |
| **P2 — Public page + gated purchase** | ▶ **NEXT** | — |
| P3–P4, A1–A6, AD2 | not started | — |

`master` is clean and pushed at `2064c8f`. The box (`54.37.99.20`) is at the same code, 8/8 pm2
processes online, `https://myclover.win` → 200.

### 🎯 The one sentence that explains the state

**The creator half is reachable; the public half is not.** P1 connected the machinery to the product:
a creator can file a product-prize lottery from the wizard, it sells tickets like any other, and at
the draw the pot moves into escrow and the delivery clock starts. What a BUYER still cannot see is
the product itself — there is no product variant of the lottery detail page, and no country gate
stopping somebody winning an item that cannot be posted to them. **That is P2, and it is next.**

---

## 2. Live database state, read on 2026-08-19

```
tables    products, product_images, escrows, fulfillments, disputes, dispute_evidence,
          marketplace_strikes, lottery_redraws, lottery_redraw_entries,
          escrow_refunds, fulfilment_reminders                                 ← all 11 exist
rows      products=0  escrows=0  fulfillments=0  disputes=0  redraws=0  refunds=0
                                            ← still nothing real; P1 opened the door, nobody walked in
grants    browser privileges across all 10 tables ......................... 0   ← THE check that matters
buckets   product-images (public) · dispute-evidence (PRIVATE)
settings  marketplace_settings = { products_enabled: TRUE, address_days: 7, ship_days: 7,
                                   confirm_days: 30, silent_winner_resolution: "redraw",
                                   silent_winner_max_redraws: 3 }
fees      fee_settings.product_lottery = { platform 10, creator 90 }
wallets   pro, platform_fee, backgammon_wallet (×2 networks)
          + lottery_escrow_wallet  TSnTrExwZP6XcCgyW9y1bXnpxzwbLHzKs1  (tron_mainnet)
          + auction_escrow_wallet  TX4ewcMnoJG26Y5v8uQvDrjgTTNSuLZRzT  (tron_mainnet)
enum      lottery_type = time_based, target_based, product_prize
audit     escrow_settlement_audit() rows: 0 · open marketplace alerts: 0
```

⚠️ **Nothing tracks applied migrations** — there is no `schema_migrations` table, so a file sitting in
`supabase/migrations/` is **not** applied. Ask `pg_proc` / `information_schema` on the box.
Applied for this initiative: `20260816120000` (M0), `20260816180000` (F1), `20260816200000`,
`20260816210000` (M1), `20260817120000` (M2), `20260817180000`+`20260817180100` (M3),
`20260818090000` (the ruling), `20260818120000`+`20260818120100` (M4),
`20260819100000`+`20260819100100` (P1).

### SQL functions live on the box

`spendable_balance_sun` · `spendable_balance_parts` · `product_images_reorder` · `fulfilment_open` ·
`fulfilment_provide_address` · `fulfilment_mark_shipped` · `fulfilment_confirm_receipt` ·
`fulfilment_choose_cash` · `fulfilment_expire_deadlines` · `fulfilment_open_dispute` ·
`dispute_rule` · `seller_fulfilment_stats` · `escrow_settlement_audit` ·
`marketplace_run_alert_checks` · **P1:** `fulfilment_forfeit_to_redraw` · `escrow_open_redraw` ·
`escrow_apply_redraw` · `escrow_begin_refund` · `escrow_redraw_exhausted` · **P1b:**
`fulfilment_reminders_due` · `fulfilment_send_reminders`

### Code surfaces

- **Webapp**: `lib/marketplace/{products,fulfilments,disputes,settings,guard}.ts`,
  `app/api/products/**`, `app/api/fulfilments/**`, `app/(dashboard)/fulfilments`,
  `components/marketplace/*`, `app/(admin)/admin/marketplace/disputes/**`,
  `lib/admin/{marketplace,marketplace-actions}.ts`
- **.NET**: `MarketplaceEscrowService.cs`, `MarketplaceEscrowSweeper.cs` (ticks every minute inside
  `clover-api`), plus the FIVE escrow tx_types in `DrawService`'s reconciler denylist
- **.NET (P1)**: `DrawService.FundProductEscrowAsync` / `SealRedrawAsync` / `RevealRedrawAsync`,
  `MarketplaceEscrowService.SettleAsync` / `DriveRedrawsAsync`, `LotteryWriteService`'s product arm
- **Webapp (P1)**: `app/(dashboard)/create/page.tsx` (third type tile + product section),
  `app/api/marketplace/settings`, the `/fulfilments` nav entry in `Sidebar.tsx`
- **i18n**: the `marketplace` namespace, 144 keys × 22 locales, plus 15 P1 keys in `createLottery`/`nav`

---

## 3. ⛔ What P2 must do — the brief

P1 made a product lottery **creatable and drawable**. P2 makes it **visible, and buyable only by
people it can actually be sent to.** Those are the two halves, and the second is a money-adjacent
correctness problem rather than a UI one: a winner nobody can post to is an escrow that can only ever
resolve as a failure.

### 3.1 The public product page

A product variant of `/lottery/[id]`: gallery hero, estimated value, condition, shipping coverage,
category, and the seller's fulfilment reputation (`seller_fulfilment_stats()` is already live).

- ⚠️ **100% server-rendered.** A client component in that page's body strands its client sibling
  behind this app's async next-intl layout — a blank screen with **no console error**. Any fetch goes
  inside a `<Suspense>` child. See `server-page-fetch-hydration-hang` in memory.
- ⚠️ **No `next: { revalidate: N }` on it.** A cached public read outlives what it read; a product
  whose lottery has since drawn would keep rendering as buyable. `lib/games/public.ts` still has the
  shape to copy from.
- The gallery is `product_images` ordered by `sort_order`; the browser holds **no grant** on it, so
  the page reads through the service role like every other marketplace surface.

### 3.2 🚨 The country gate — the part that has to be right

The ticket **OWNER's** country must be in the product's coverage.

- 🩸 **Owner, not payer.** A gift is bought by one person for another and only `lottery_tickets.user_id`
  can win, so gating on the buyer would let somebody gift a phone to a country the seller cannot post
  to. `users.country` exists; the owner is `p_user_id`, the payer is `p_purchased_by`.
- 🩸 **`reserve_lottery_tickets` has TWO overloads and they are ONE door.** `(uuid, uuid, int)` is a
  two-line wrapper that delegates to `(uuid, uuid, int, uuid)`, which holds all 72 lines of real
  logic — and the .NET path (`LotteryWriteService:465`) calls the 4-arg one directly. **Put the gate
  in the 4-arg function only.** Adding it to both would double-check it; adding it only to the
  3-arg wrapper would leave the live path ungated.
- 🩸 **Call `productShipsTo()`; never re-derive coverage.** `ships_worldwide` DOMINATES `ships_to`,
  and the list is deliberately never cleared when worldwide is switched on — a re-derivation that
  reads `ships_to` alone would refuse everybody on a worldwide product. It is one implementation in
  `lib/marketplace/products.ts`; the SQL gate needs the same rule stated once, not a second copy that
  can drift.
- **A client-side pre-check too**, so nobody discovers this at the payment step — but the SQL gate is
  the enforcement, because the pre-check is advisory and the API is callable directly.
- ✅ **ANSWERED 2026-08-19 — the question no longer exists.** Ramin made country **mandatory**
  (`20260819180000_country_is_mandatory.sql`): a trigger on `public.users` refuses to mark an account
  complete without one, and refuses to let one be cleared. So P2's gate can assume every account it
  can see has a country, and does not need a "what about members without one" branch at all.
  ⚠️ The one case that still exists is a half-finished OAuth account (`onboarded_at IS NULL`) — but
  `proxy.ts` holds those on `/onboarding`, so they cannot reach a purchase.

### 3.3 The rest

- `Product` + `Offer` JSON-LD on the detail page; a product badge on the browse/category cards; the
  sitemap row. M1's `CollectionPage` JSON-LD only renders on a NON-empty category, so it stays
  unexercised until a creator files the first product lottery under one.
- 22-locale strings for everything above.

### What P2 can lean on, already proven

- `productShipsTo()` — the ONE coverage implementation (M2).
- `seller_fulfilment_stats()` — reputation, live since M4.
- The whole creation → draw → escrow → delivery → settlement → re-draw path, probed end to end on the
  live database with a control and a mutation test (P1), and the reminder step watched actually
  firing on the box (P1b).

---

## 3b. ✅ Everything P1 + P1b shipped, in one list

So a later phase can tell what exists without reading five commits.

**Schema** — `lotteries.product_id` + three shape constraints (product ⟺ `product_prize`, one winner,
zero prize pool) · `lottery_redraws` + `lottery_redraw_entries` · `escrow_refunds` ·
`fulfilment_reminders` · `escrows` gained `redraw_count`, `postage_award_sun`,
`postage_transaction_id`, the `refunding`/`refunded` statuses and the `buyer_refund` resolution ·
`fulfillments` gained `round` and traded UNIQUE(escrow_id) for a partial "one LIVE per escrow" index.

**SQL** — `fulfilment_forfeit_to_redraw` (RETURNS text) · `escrow_open_redraw` · `escrow_apply_redraw`
· `escrow_begin_refund` · `escrow_redraw_exhausted` · `fulfilment_reminders_due` ·
`fulfilment_send_reminders` · rewritten `fulfilment_open`, `fulfilment_expire_deadlines`,
`escrow_settlement_audit`, `marketplace_run_alert_checks`.

**.NET** — `DrawService.FundProductEscrowAsync` (the draw fork) · `SealRedrawAsync` /
`RevealRedrawAsync` (the re-draw engine, own commitment + beacon per round) ·
`MarketplaceEscrowService.SettleAsync` (all five transfer-initiating legs) · `DriveRedrawsAsync` ·
`SendRemindersAsync` · `LotteryWriteService`'s product arm + `AssertProductIsGiveableAsync` ·
`LotteryController.ValidateStep2`'s product branch · `LotteryDrawScheduler` seals `product_prize` ·
the sweeper now runs six steps per tick in a deliberate order.

**Webapp** — the create wizard's third type tile (behind the switch) and product section rendering
M2's `ProductFields`/`ShippingCoverage`/`ProductGallery` · `GET /api/marketplace/settings` · the
`/fulfilments` nav entry, shown only to somebody who is a party to one · all four unions in
`types/index.ts` rebuilt from the live enums · 15 keys × 22 locales.

**Operations** — both escrow wallets minted on mainnet, `products_enabled` flipped ON.

---

## 3c. ⏳ Owed, and NOT by P2

Listed apart so P2 does not absorb them by accident.

- **AD2** — the §2.5 admin surface: both escrow wallets in `/admin/finance` with the platform-owed /
  user-owed split, and per-wallet sweep management. ⚠️ They are absent from `SWEEP_ROLES` and **must
  stay absent** until the sweep can compute the platform's share — a sweep that could move user-owed
  coin is the one thing §2.5 forbids. Also: a product-lottery panel in `/admin/lotteries/[id]`, where
  the money panel does not apply, and an escrow/fulfilment monitor.
- **P4** — the announcement, and Ramin's own E2E.
- **A1–A6** — auctions on the same fulfilment core.

---

## 4. The rules this initiative established

A later phase is most likely to break one of these by accident.

1. **Every new hold goes into `spendable_balance_parts()` — nowhere else.** Auction bid holds are
   next. The formula was hand-copied into five places and two had drifted; that is why
   `GameStakeHold.cs` was deleted rather than left as a second front door.
2. **Every new admin page needs its own `requireCapability(...)`** and is built on the AD1 primitives.
   The admin layout proves you are an admin; it does not read your grants.
3. **Every new fee is a section in the F1 console, snapshotted at creation.** A change must never
   reach an entity that already exists.
4. **A category slug is the indexed URL. Never change one.**
5. **A FEATURE gets a fail-closed switch; an OBLIGATION must not.** M2's product routes sit behind
   `products_enabled`, because a route is callable whether or not a page links to it. M3's fulfilment
   routes deliberately read **no switch at all** — a toggle over "confirm you received your prize"
   would let an operator strand a winner's compensation. The gate there is being a party to it.
6. **The closed door is the GRANT, not the policy.** `pg_default_acl` grants ALL on every new table
   and EXECUTE on every new function to anon/authenticated, so the `REVOKE` is load-bearing. Verify
   with **all three counts** — table, column, function EXECUTE — after applying.
7. **RLS cannot hide a COLUMN.** "The seller sees the address only from `address_provided` onward" is
   a projection rule (`addressVisibleTo`), enforced where a row becomes a response.
8. **Silence resolves in THREE directions now.** An overdue *shipment* fails and compensates the
   winner; an overdue *confirmation* CONFIRMS and pays the seller (getting that one backwards would
   hold a seller who did everything right hostage to a winner who never clicks); an overdue *address*
   **forfeits and re-draws** — but only if the day 1/3/6 reminders provably went out, else it defers.
9. 🆕 **A decision must be RETURNED, never signalled by RAISE.** A RAISE rolls back the function's own
   writes, so a deferral that raised undid the very deadline extension and alert that carried it.
   Any future "refuse, and record why" path has to return a value.
10. **A dispute is the one state with no timer.** Every other state resolves on a deadline; this one
    deliberately stops the clock, because "did it arrive?" is a question no timer can answer.
11. 🆕 **Evidence is a ROW, never a counter.** A strike, a reminder — anything a later decision must
    *prove* happened. A timestamp cannot say which of three reminders went out.

---

## 5. 🩸 Traps this initiative has already paid for

Each of these cost an apply, a build or a deploy. They are listed because P1 will meet most of them.

| Trap | What it looks like |
|---|---|
| **An enum label + code that uses it = TWO migrations** | `ALTER TYPE … ADD VALUE` is legal in a transaction, but the label **cannot be USED until it commits**. Hit three times now (M3, M4, P1). Worse: a proof that merely CASTS a literal fails on run 1 and passes on run 2 — green only when re-run. |
| **A constraint can make a terminal state unreachable** | P1's `lottery_redraws_sealed_is_committed` demanded a commitment for every status except `pending` — but a round becomes `exhausted` while SEALING, before a commitment exists, so `escrow_begin_refund()` would have raised instead of refunding the buyers. Found by the deploy probe; **no local test could have**, because the fixture only exists on a real database. |
| **A `RETURNS TABLE` OUT column shadows your own variable** | P1's probe declared `v_action` and called `fulfilment_expire_deadlines()`, whose OUT column is also `v_action` → "column reference is ambiguous", **at runtime only**. The migration warns about this for the function's own body; it bites callers too. Alias the function (`… f LIMIT 1` → `f.v_action`). |
| **A RAISE rolls back the function's own writes** | P1b's deferral extended a deadline and raised an alert, then signalled itself with `RAISE` — which undid both. The deferral did nothing at all and the same row would have deferred every minute for ever. Caught by the migration's own proof block on its first run. **Return the decision.** |
| **Two overloads can be ONE door — check before gating both** | `reserve_lottery_tickets` exists as 3-arg and 4-arg, but the 3-arg is a two-line wrapper that delegates, and the live .NET path calls the 4-arg. P2's country gate goes in the 4-arg only. |
| **`SET search_path = ''` forbids temp tables** | A SECURITY DEFINER function cannot `CREATE TEMP TABLE` without putting `pg_temp` back on the path, which undoes the hardening. Use a CTE. |
| **`tar -x` as root re-owns PARENT directories** | Fired on all four deploys. The build then dies on `EACCES: mkdir .next-staging`. `find webapp -user root …` must be **empty** before building. |
| **PostgREST returns a UNIQUE reverse embed as an OBJECT** | Not an array. Reading `[0]` gives `undefined`; the query succeeds, nothing errors, and the data is silently invisible. tsc and build both green. **Drive every new embed through PostgREST once and print the shape.** |
| **A new `(dashboard)` page needs a `proxy.ts` `protectedRoutes` entry** | `/fulfilments` shipped answering **200** to logged-out requests. No leak (the API 401s regardless) but a broken shell. Only a deploy probe found it. |
| **A component declared inside another's render** | Loses the caret on every keystroke. eslint `react-hooks/static-components` catches it; shipped, it reads as "the form is broken". |
| **The Iran link resets mid-transfer** | Ship the tar as a FILE and compare `sha256sum` on both sides **before extracting**. It has caught a truncated transfer more than once. |
| **A `CREATE OR REPLACE` on a function you did not write** | A silent revert. `admin_run_alert_checks()` was deliberately left alone; the marketplace has its own checks called alongside it. |

---

## 6. How to verify anything here (this initiative's method)

1. **A probe needs a control.** M2's dark gate answered 404 — indistinguishable from a route that does
   not exist. Flipping the switch ON and getting 401 is what proved the route was real.
2. **Mutation-test the probe itself.** An audit that finds nothing is indistinguishable from a healthy
   one. `escrow_settlement_audit()` was proven by breaking rows on purpose and watching it complain.
3. **SQL ≠ PostgREST.** The migration proves a function in psql; the routes call it through
   supabase-js. A stale schema cache or a named-arg mismatch fails only on that path.
4. **A private bucket needs the negative control.** "The signed URL worked" does not prove the public
   one is refused. (`dispute-evidence`: public 400, signed 200.)
5. **Verify on the box.** `webapp/.env.local` locally still points at the retired cloud project, so a
   local render proves a route compiles, never what it shows.
6. 🆕 **A money-path probe can run on PRODUCTION if it rolls back.** P1's put its whole fixture and all
   eight assertions inside `BEGIN … ROLLBACK`, so it exercised the real functions against real data
   and left zero rows — no product, no escrow, not even a notification. That is strictly better than a
   staging copy, because the thing being tested is the live schema.
7. 🆕 **Mutation-test the probe, and carry a control.** P1's key assertion was proven by injecting M3's
   old behaviour and watching it fail; and it carries a control (the SHIP deadline must still
   compensate), without which "we stopped compensating anybody" would have passed every other check.

---

## 7. Open items, honestly listed

### Owed by P1 — done, except one thing
Everything on P1's list shipped: both wallets minted on mainnet, the draw fork, all five
coin-moving legs, the automatic re-draw, the replacement of M3's address-expiry arm, the wizard and
the switch. **What did NOT ship is the day-1/3/6 reminder before a forfeit** — see §3.

### Owed by later phases
- **P2** — the public product page and the country gate (see §3).
- **AD2** — the remaining five admin toolbars, and the §2.5 escrow-wallet surface in `/admin/finance`
  (platform-owed / user-owed split, sweep management).
- **A1–A6** — auctions, on the same fulfilment core. ⚠️ An auction escrow must book `amount_sun` the
  same way P1 does — what the wallet RECEIVES, not the headline pot — or the settlement audit fails
  on every row.

### Not caused by this initiative, still true
- 🩸 **The whole site serves soft 404s.** `/lottery/<bogus>` and paths matching no route return
  **HTTP 200** with the not-found body, so a crawler can index invented URLs. Prime suspect is
  `webapp/proxy.ts`. A background task is queued; it is a middleware change with site-wide blast
  radius and deserves its own verification.
- ⚠️ `/transactions` and `/support` are absent from `protectedRoutes` for the same reason
  `/fulfilments` was. Pre-existing; deliberately not touched from inside a feature phase.
- 🚨 **The local `webapp/.env.local` points at the retired cloud project.** Ramin's environment,
  gitignored, left alone — but it is why local verification proves compilation only.

### Ramin's — and there IS something to test now

**The creator path is live and testable end to end**: `/create` → the third type tile → describe the
item and its shipping coverage → photos → publish. It sells tickets like any other lottery, and at
its end date the draw runs, the pot moves into the escrow wallet, and the winner is asked for an
address on `/fulfilments`.

⚠️ **What a tester should know before trying it:** there is no public product page yet (P2), so a
buyer sees an ordinary lottery card with no photo of the item, and **nothing yet stops somebody in an
uncovered country buying a ticket** — that gate is P2's. On mainnet, a real draw moves real TRX into
`TSnTrExwZP6XcCgyW9y1bXnpxzwbLHzKs1`. A small-value test lottery is the sensible first run.

⏱️ **The clocks are in days, so a full manual E2E takes a week** unless the deadlines are shortened.
`marketplace_settings.address_days` / `ship_days` / `confirm_days` are settings precisely so a test
can move at a sensible pace — and the reminder schedule (1/3/6) intersects with whatever window is
set, so shortening it does not break the forfeit guard. Put them back afterwards.
