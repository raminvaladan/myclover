# Marketplace — state of play, and what M2 starts from

**Written 2026-08-16 at the end of the session that shipped M0, AD1, F1 and M1.**
Read this first, then `docs/marketplace-plan.md` for the full 18-phase plan.
Everything below was verified against the **live** database and the deployed site, not against memory.

---

## Where the initiative stands

| Phase | State | Commit |
|---|---|---|
| **M0 — Spendable balance** | ✅ built, deployed, verified | `6934ece` |
| **AD1 — Admin primitives** | ✅ built, deployed, verified | `7dba975` |
| **F1 — Fee console** | ✅ built, deployed, verified | `b297ccd` |
| **M1 — Categories live** | ✅ built, deployed, verified | `cc0040a` |
| **M2 — Product model** | ✅ built, deployed, verified | `fdf6376` |
| **M3 — Escrow + fulfilment** | 🟡 **engine + both forms built and deployed**; the wallets and the transfer-initiating legs remain | `cf03c59`, see `git log` |
| **M4 — Disputes + arbitration** | ✅ built, deployed, verified | see `git log` |
| P1–P4, A1–A6, AD2 | not started | — |

`master` is clean and pushed. The box (`54.37.99.20`) is at the same code, 8/8 pm2 processes online,
`https://myclover.win` → 200.

### Database state on the box, re-verified at hand-off

```
M0  spendable_balance_parts fn : 1     M0  spendable_balance_sun fn  : 1
F1  fee_settings key           : 1     F1  fee_settings_guard trigger: 1
SEC system account role        : user  SEC human admins              : 1
M1  categories                 : 17    M1  fully translated (22 loc) : 17
M2  products / product_images  : 0/0   M2  products_enabled switch   : false
M2  client grants: table 0, column 0, function EXECUTE 0
M2  product-images bucket      : public, 5 MB, image mimes only
M3  escrows / fulfillments     : 0/0   M3  deadline knobs            : 7 / 7 / 30 days
M3  client grants: table 0, column 0, function EXECUTE 0
M3  escrow wallets minted      : 0     M3  silent_winner_resolution  : redraw (max 3)
M4  disputes / evidence / strikes: 0/0/0   M4  dispute-evidence bucket : PRIVATE
M4  client grants: table 0, column 0, function EXECUTE 0
```

Re-verified 2026-08-17 after the M2 deploy, on the box. The **three zero grant counts are the check
that matters** — `pg_default_acl` hands `ALL` to anon/authenticated on every new table *and*
`EXECUTE` on every new function, so a migration that only writes `GRANT` statements leaves all three
non-zero. Ask `information_schema` after applying; the migration text is not evidence.

⚠️ **Nothing tracks applied migrations** — there is no `schema_migrations` table. A file in
`supabase/migrations/` is *not* applied. The four applied this session are
`20260816120000` (M0), `20260816180000` (F1), `20260816200000` (system account), `20260816210000` (M1).

---

## The four rules this initiative has established

These are the things a later phase is most likely to break by accident.

1. **Every new hold on a balance goes into `spendable_balance_parts()` — nowhere else.**
   Auction bid holds are the next one. The formula used to be hand-copied into five places and two had
   already drifted; that is why `GameStakeHold.cs` was *deleted* rather than left as a second front
   door that answers for one term of the list.

2. **Every new admin page needs its own `requireCapability(...)` and is built on the AD1 primitives.**
   The admin layout proves you are an admin; it does **not** read your grants. A hidden sidebar link is
   a tidier menu, not a permission. Primitives live in `webapp/app/(admin)/admin/`: `AdminTable`,
   `AdminPager` (server), `AdminToolbar`, `AdminModal`, `useGatedAction`.

3. **Every new fee is a section in the F1 console, snapshotted at creation.**
   `platform_settings.fee_settings` for lottery / product / auction; games + tournament fees stay in
   `games_settings` and are edited *in place*. A change must never reach an entity that already exists.

4. **A category slug is the indexed URL. Never change one.**
   Renaming a category changes its display name only (`technology` still routes as `technology`).

---

## M2 — Product model (shipped)

`products` + `product_images` + the `product-images` bucket + the CRUD and gallery routes +
`ProductFields` / `ShippingCoverage` / `ProductGallery`. **No consumer — it ships dark.** P1 turns it
into a product-prize lottery.

Migration: `supabase/migrations/20260817120000_m2_product_model.sql`. Code:
`webapp/lib/marketplace/`, `webapp/app/api/products/`, `webapp/components/marketplace/`.

### The five things M2 decided that a later phase can break

1. **Dark is a switch, not a promise.** M2 has no page but it does have routes, and a route is
   callable whether or not anything links to it — without a gate this phase would have handed every
   signed-in account a free image host months before the first product page. So
   `platform_settings.marketplace_settings.products_enabled` is seeded **false**, read fail-closed,
   and checked **before authentication** so the answer is `404` rather than `401`: while the feature
   is dark, the endpoints must be indistinguishable from routes that do not exist. **P1 flips it.**

2. **The closed door is the GRANT, not the policy.** Per the 2026-07-25 recipe, a new table in
   `public` is born with `ALL` granted to anon/authenticated by `pg_default_acl`, so the `REVOKE` is
   the load-bearing statement. M2 grants the browser **nothing** on either table — everything goes
   through the routes on the service role. RLS is on and seller-scoped SELECT policies exist anyway,
   so that the day P2 grants a column the row scope is already right. **If P2 opens a browser read,
   it must list columns by name; a `select('*')` will fail loudly the moment a private column lands,
   and that is the feature.**

3. **Gallery order is a permutation, so it moves in one statement.** `UNIQUE (product_id,
   sort_order)` is `DEFERRABLE INITIALLY DEFERRED` on purpose — an immediate index is checked row by
   row even inside a single `UPDATE`, so a swap fails halfway. `product_images_reorder()` does the
   whole permutation at once, refuses a partial/duplicate/foreign list, and **returns the row count
   so the caller can assert it actually mutated**. Deleting from the middle is re-compacted by an
   `AFTER DELETE ... FOR EACH STATEMENT` trigger with a transition table, not by the route.

4. **`ships_worldwide` dominates `ships_to`, and the list is never cleared.** Toggling worldwide off
   restores what the seller picked. That is only safe because `productShipsTo()` — the ONE
   implementation, which **P2's country gate must call rather than re-derive** — never reads both at
   once. A product with empty coverage is refused by the schema, not just the form: it has no
   possible legitimate winner.

5. **The storage key deviates from the plan's `{uid}/{productId}/{n}.webp`, deliberately.** `{n}` is
   the display position and display position is the one thing that changes; a key encoding it turns
   every reorder into a copy-and-delete of real blobs. The key carries a uuid; the order lives in the
   column.

### Still true, and still worth copying
- **i18n**: the `support_categories` / `lottery_categories` model — a `*_i18n` jsonb with 22 keys and
  an English fallback column. M2's own strings are the `marketplace` namespace, 50 keys × 22 locales.
- **Any dropdown**: `components/ui/Listbox.tsx`, never a native `<select>`.
- **Any numeric field**: `type="text"` + `inputMode`, keep the raw string, report validity — never
  rewrite what was typed. `coinToSun()` does string arithmetic and returns `null`, never a coerced 0.

## M3 — Escrow + fulfilment: the engine and both forms are built and live

The plan sizes M3 at **L ≈ 4+ sessions**, and it is a money path, so it shipped as coherent slices
rather than one pass. **Slice 1 — the whole server-side engine — and slice 2 — the two fulfilment
forms — are deployed.** What is left is listed under "What M3 still owes" below.

Migrations: `20260817180000_m3_enum_labels.sql` **then** `20260817180100_m3_escrow_fulfilment.sql`.
Code: `MarketplaceEscrowService.cs`, `MarketplaceEscrowSweeper.cs`, the `DrawService` denylist entry,
`AlertsService`, `ReconcilerOwnershipTests`, `lib/admin/finance.ts`.

### What is live

- **`escrows`** — the pot, plus the split **snapshotted at draw**, with `seller_share_sun +
  platform_fee_sun = amount_sun` as a CHECK rather than an intention. One escrow per lottery.
- **`fulfillments`** — `awaiting_address → address_provided → shipped → confirmed | disputed | failed
  | cash_settled`, with `address jsonb` entered per fulfilment and **no address book** (less stored
  PII). A shipped row must carry a tracking number; a row past `awaiting_address` must carry an
  address. Both enforced by CHECKs.
- **Nine transition functions**, one transaction each, every one taking the ACTING user and refusing
  the wrong party. They RAISE rather than return a soft failure, because a transition that quietly
  does nothing is the bug that took nine days to find in the lotteries policy.
- **`fulfilment_expire_deadlines()`** + `MarketplaceEscrowSweeper` (every minute) — the clock.
- **`escrow_settlement_audit()`** + `marketplace_run_alert_checks()` (categories `escrow`,
  `shipping`) — raised as a crit, auto-resolved when clean, wired into the alerts scheduler.
- **Three new tx_types**, added to `DrawService`'s reconciler exclusion list *in the same commit that
  minted the labels* — i.e. before a row of any of them could exist.

### The six things M3 decided that a later phase can break

1. **🩸 The enum labels are their own migration, and the split is not cosmetic.** `ALTER TYPE … ADD
   VALUE` is legal inside a transaction on PG12+, but the new label **cannot be USED until that
   transaction commits** — so the proof block writing a `fulfilment_address_needed` notification fails
   with *"unsafe use of new value"*. Dropping `--single-transaction` is not the alternative. **Any
   future phase adding an enum label plus code that uses it needs the same two files.** Worse than the
   error is the near-miss: had the proof merely *cast* a literal, it would have failed on run 1 and
   passed on run 2 — a migration that only goes green when re-run.

2. **Silence resolves, and it resolves in BOTH directions.** An overdue address or shipment *fails* the
   delivery and compensates the winner. An overdue confirmation **confirms** and pays the seller. Get
   that second one backwards and a seller who did everything right is punished by a winner who never
   clicked anything. The codebase's own rule is that a hold nothing releases is indistinguishable from
   taking the money.

3. **A money path gets exactly one owner, and the owner shipped with the labels.**
   `MarketplaceEscrowService.InFlightSql` claims the three escrow types; `DrawService` excludes them;
   `ReconcilerOwnershipTests` reads both and fails if that stops being true (mutation-tested: removing
   one entry fails the suite). Nothing here *initiates* a transfer — P1 funds, and the confirmation
   half is what is live.

4. **An escrow closes only when the COMPLETED transfers sum to the pot.** The seller's leg and the
   platform's fee are separate transfers, so `CloseIfFullyPaidAsync` makes the close conditional on the
   arithmetic. That is the audit's own rule asserted at write time — which is what makes the audit able
   to find *only* rows that bypassed the machine.

5. **The escrow wallets are `lottery_escrow_wallet` / `auction_escrow_wallet`, not the plan's bare
   names.** The `%_wallet` shape is `platform_wallets`' own extension point, so the CHECK and the admin
   generate action accept them with **no code change**. ⚠️ That shape is also how a per-game wallet is
   recognised, so `roleDisplayName()` names them explicitly — without that an operator would see a pot
   of escrowed customer money labelled as if it were a game. They are **absent from `SWEEP_ROLES` and
   must stay absent** until a sweep can compute the platform-owed share (§2.5).

6. **`admin_run_alert_checks()` was not touched.** The marketplace's checks are their own function
   called alongside it, with its own try/catch. A `CREATE OR REPLACE` on 5 KB of rules this phase did
   not write is a silent revert waiting to happen, and that has happened on this database before.

### ❓ Ramin's open call, encoded as a setting

§7 decision **#6** — the winner never provides an address at all. Who gets the seller's share?
`marketplace_settings.silent_winner_resolution` is seeded `'seller'` (the plan's proposal: they were
ready to ship); `'platform'` is the alternative. It is a **setting** precisely so the answer costs one
`UPDATE` rather than a migration, and nothing reads it until P1 can create an escrow.

### The two forms — built

`/fulfilments` (dashboard), `GET/POST /api/fulfilments[/id]`, `AddressForm`, `TrackingForm`,
`FulfilmentPanel`, `lib/marketplace/fulfilments.ts`, 71 keys × 22 locales.

- 🎯 **No feature switch on these routes, and it is the OPPOSITE call from M2's products.** A product
  is a feature and sits behind `products_enabled`. A fulfilment is money somebody is already owed:
  gating "confirm you received your prize" on a toggle would let an operator strand a winner's
  compensation behind it. The only gate is being a party to it — which is also what keeps this dark,
  since no fulfilment can exist until P1 funds an escrow.
- 🩸 **"The seller sees the address only from `address_provided` onward" is a PROJECTION rule, and it
  could not be an RLS rule.** RLS scopes rows, never columns. `addressVisibleTo()` is where it lives,
  applied at the one place a row becomes a response; the seller loses sight of the address once the
  delivery has failed or settled in cash, because no parcel is going anywhere and the platform should
  stop handing out a home address.
- 🩸 **A tracking number is required, and that is a fairness rule rather than tidiness.** Pressing
  "posted" starts the winner's 30-day clock, and when that clock runs out the escrow pays the SELLER —
  so it is the moment a seller's own claim starts earning them money. A claim with nothing to check is
  indistinguishable from a false one.
- ⚠️ **There is no nav link to `/fulfilments` yet, deliberately.** A sidebar entry would point at an
  empty page for every member on the platform. **P1 adds the link** at the same time it makes the page
  able to hold something.
- 🩸 **A component declared inside another component's render loses the caret on every keystroke.**
  `AddressForm`'s `Field` started life inside the render and eslint's `react-hooks/static-components`
  caught it; shipped, it would have read as "the address form is broken". Hoisted to module level.

### What M3 still owes

- **The two wallets.** The roles are legal and generatable through the existing admin action, but a
  wallet is a KEY minted by the Go service and no migration can honestly invent one. **Neither exists
  yet**, and `escrow_fund` cannot be sent before they do.
- **The transfer-initiating legs.** Funding at draw is P1's fork; sending the release / compensation
  transfers belongs with the phase that has a funded escrow to release.
- **The §2.5 admin surface** — both wallets in `/admin/finance` with the platform-owed / user-owed
  split and per-wallet sweep management that can move **only** the platform share. That is an admin
  slice (AD2/P4), not M3's row.
- **Disputes** are M4. `fulfillments.status = 'disputed'` exists and freezes the clock; nothing can
  currently set it, and the alert checks report any that appear.

---

## Open items, honestly listed

### ✅ "The winner vanished" — DECIDED 2026-08-18, and it is now WORK rather than a blocker

The plan asked "creator or platform?" and **neither answer won.** Both leave the lottery unfinished:
the creator keeps the phone *and* the money, or the platform profits from a member disappearing.
Ramin's ruling makes the lottery **complete** instead — the draw runs again.

It splits on a question M3's state machine already answers — *did the winner ever give an address?* —
so it needs no redesign, only new arms. Full rules, rationale and guard-rails: `docs/marketplace-plan.md` §7.1.

**Case A — never appeared.** `awaiting_address` expires ⇒ the draw re-runs **automatically** (never a
creator button: that is a lever, and a creator who would rather keep the item could simply never press
it and leave the buyers' money in escrow for ever). **Max 3 re-draws, then refund the buyers.** Each
re-draw needs **its own commitment + beacon and must publish the excluded winner** — "we drew again,
trust us" would break the one claim this product sells. Don't burn a winner the platform failed to
reach: reminders at day 1/3/6 must be provably sent. **Owner: P1.**

**Case B — gave an address, never took delivery.** Admin arbitration — this *is* the M4 dispute path,
no new architecture. The arbiter's form asks one mandatory question, **"did the parcel come back?"**:
returned ⇒ the seller has the goods, so re-draw as in Case A and reimburse their postage; not returned
⇒ release the pot to them **less the 10% platform fee**. **Owner: M4.**

⚠️ **Case B also closes a hole in live code**: M3's 30-day auto-confirm assumes a shipped parcel
arrived, so on silence it pays the seller — which, if the parcel bounced back, pays them for goods
they still hold.

🩸 **P1 MUST REPLACE AN ARM M3 ALREADY SHIPPED.** `fulfilment_expire_deadlines()` resolves an expired
address deadline to `failed` + compensate-the-winner. Under this ruling a vanished winner forfeits and
is compensated nothing. Left in place deliberately — the replacement needs the re-draw only P1 can
build, and a half-built machine is worse than an honestly labelled one.

Settings recorded (`20260818090000_m3_silent_winner_rule.sql`, applied + idempotent):
`silent_winner_resolution = 'redraw'`, `silent_winner_max_redraws = 3`. **Nothing reads them yet.**

### Ramin's, and only Ramin's — live E2E after deploy
None of these are blocked; they need a real signed-in person and real money movement.
- **M0** — a user with a live game hold: the wallet card should show the held line, and both a
  withdrawal and a ticket reserve should refuse the held amount. A hold-free control user unaffected.
- **F1** — open `/admin/finance/fees`, change one number, create a new lottery, confirm the new row
  carries the new split **and the existing rows do not**.
- **M1** — create a lottery with a category, then confirm it appears on that `/browse/[category]` page.
  That first categorized lottery also exercises the `CollectionPage` JSON-LD, which no page emits yet.

### Real defects found this session, not caused by it
- 🩸 **The whole site serves soft 404s.** Verified on production: `/games/does-not-exist`,
  `/lottery/<bogus>` and even a path matching no route all return **HTTP 200** with the not-found body.
  A crawler can therefore index unlimited invented URLs. M1's `[category]` wildcard would have made
  this worse, so unknown slugs now return `robots: noindex` as a stopgap — the status code itself is
  unfixed. Prime suspect is `webapp/proxy.ts` returning its own `NextResponse`. **A background task is
  already queued for this**; it is a middleware change with site-wide blast radius and deserves its own
  verification, which is why it was not slipped into a feature phase.
- 🚨 **The LOCAL `webapp/.env.local` still points at the retired cloud project**
  (`hqgpmgdfwzajmsgdoxab`) while the box correctly uses `db.myclover.win`. Every DB-backed page tested
  on this laptop silently reads the dead database. Left alone — it is Ramin's environment and
  gitignored — but it means **a local render proves the route compiles, never the content**. Verify on
  the box. See `local-env-points-at-dead-cloud-db` in memory.

### Smaller notes
- `CollectionPage` JSON-LD renders only on a non-empty category (by design — an empty collection
  should not advertise itself), so it is currently unexercised.
- AD2 still owes the remaining admin toolbars (users, comments, matches, support, audit) their
  migration onto the AD1 primitives; only the lotteries pages were migrated, as the proof case.
- The admin dashboard (`/admin/page.tsx`) has no capability gate because there is no capability finer
  than "is an admin" for it. Deliberate, not an oversight — but if a `dashboard.view` capability is
  ever added, that page is where it goes.

---

## How to pick this up tomorrow

1. Read this file, then `docs/marketplace-plan.md` (M2 row + §2.3 for the fulfilment core it feeds).
2. `git log --oneline -6` — the four commits above carry long messages explaining *why*, not just what.
3. Deploys and migrations are **Claude's job, not Ramin's**:
   `ssh -i /c/Users/RAMIN/.ssh/clover_server root@54.37.99.20` — the `-i` is mandatory; without it the
   connection times out and looks like the box is unreachable.
4. Verify on the box, with a control, before claiming anything works.
