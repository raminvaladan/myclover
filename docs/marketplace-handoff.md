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
| **M3 — Escrow + fulfilment** | ▶ **NEXT** | — |
| M4, P1–P4, A1–A6, AD2 | not started | — |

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

## M3 — Escrow + fulfilment (the next phase)

From the plan §2.3/§2.5: `fulfillments` (the `awaiting_address → address_provided → shipped →
confirmed | disputed | failed | cash_settled` state machine, `address jsonb` per fulfilment with **no
address book** — less stored PII), `escrows`, the two independent escrow platform wallets
(`lottery_escrow`, `auction_escrow`), and the sweepers whose silence auto-confirms.

### What M3 builds on, now live
- **`products.estimated_value_sun`** — sizes the compensation arm when delivery fails.
- **`products.cash_alternative`** — the unshippable-winner fallback the state machine branches on.
- **`spendable_balance_parts()`** — every new hold goes there and nowhere else.
- **The fee console** — `fee_settings.product_lottery` is seeded 10 / 90 and validated (there is no
  winners share because the prize is the product). Escrow resolution is where both shares move.
- ⚠️ New tx_types (`escrow_fund`, `escrow_release`, `escrow_compensation`, `auction_capture`) go into
  the `DrawService.cs` denylist **in the same commit that starts writing them**.

---

## Open items, honestly listed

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
