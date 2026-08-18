# Marketplace — everything shipped, everything owed, and how P1 starts

**Rewritten 2026-08-18, at the close of the session that shipped M2, M3 and M4.**
Read this first, then `docs/marketplace-plan.md` for the full 18-phase plan.
**Every number below was read off the live database and the deployed site on 2026-08-18, not from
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
| **P1 — Product-prize lottery** | ▶ **NEXT** | — |
| P2–P4, A1–A6, AD2 | not started | — |

`master` is clean and pushed at `444ae30`. The box (`54.37.99.20`) is at the same code, 8/8 pm2
processes online, `https://myclover.win` → 200.

### 🎯 The one sentence that explains the state

**Everything is built and nothing is reachable.** Six phases of machinery are live — the product
model, the escrow, the delivery clock, the disputes, the arbitration desk — and **not one member of
the platform can touch any of it**, because nothing creates the first row. P1 is what does that.

---

## 2. Live database state, read on 2026-08-18

```
tables    products, product_images, escrows, fulfillments, disputes, dispute_evidence,
          marketplace_strikes                                                   ← all 7 exist
rows      products=0  escrows=0  fulfillments=0  disputes=0  strikes=0          ← nothing real yet
grants    browser privileges across all 7 tables .......................... 0   ← THE check that matters
buckets   product-images (public) · dispute-evidence (PRIVATE)
settings  marketplace_settings = { products_enabled: false, address_days: 7, ship_days: 7,
                                   confirm_days: 30, silent_winner_resolution: "redraw",
                                   silent_winner_max_redraws: 3 }
fees      fee_settings.product_lottery = { platform 10, creator 90 }
wallets   pro, platform_fee, backgammon_wallet (×2 networks) · escrow wallets minted: 0  ← P1 mints them
enum      lottery_type = time_based, target_based                           ← P1 adds the third
audit     escrow_settlement_audit() rows: 0 · open marketplace alerts: 0
```

⚠️ **Nothing tracks applied migrations** — there is no `schema_migrations` table, so a file sitting in
`supabase/migrations/` is **not** applied. Ask `pg_proc` / `information_schema` on the box.
Applied for this initiative: `20260816120000` (M0), `20260816180000` (F1), `20260816200000`,
`20260816210000` (M1), `20260817120000` (M2), `20260817180000`+`20260817180100` (M3),
`20260818090000` (the ruling), `20260818120000`+`20260818120100` (M4).

### SQL functions live on the box

`spendable_balance_sun` · `spendable_balance_parts` · `product_images_reorder` · `fulfilment_open` ·
`fulfilment_provide_address` · `fulfilment_mark_shipped` · `fulfilment_confirm_receipt` ·
`fulfilment_choose_cash` · `fulfilment_expire_deadlines` · `fulfilment_open_dispute` ·
`dispute_rule` · `seller_fulfilment_stats` · `escrow_settlement_audit` ·
`marketplace_run_alert_checks`

### Code surfaces

- **Webapp**: `lib/marketplace/{products,fulfilments,disputes,settings,guard}.ts`,
  `app/api/products/**`, `app/api/fulfilments/**`, `app/(dashboard)/fulfilments`,
  `components/marketplace/*`, `app/(admin)/admin/marketplace/disputes/**`,
  `lib/admin/{marketplace,marketplace-actions}.ts`
- **.NET**: `MarketplaceEscrowService.cs`, `MarketplaceEscrowSweeper.cs` (ticks every minute inside
  `clover-api`), plus the three tx_types in `DrawService`'s reconciler denylist
- **i18n**: the `marketplace` namespace, 144 keys × 22 locales

---

## 3. ⛔ What P1 must do — the brief

P1 is **the phase that makes all of the above reachable**. In rough order:

1. **Mint the two escrow wallets.** `lottery_escrow_wallet` and `auction_escrow_wallet`. The roles
   already match `platform_wallets`' `%_wallet` extension point, so the existing admin generate action
   accepts them with **no code change** — but a wallet is a KEY the Go service creates and no
   migration can invent one. **Nothing can be escrowed until these exist.**
2. **Extend `lottery_type`.** It is a Postgres enum, currently `time_based, target_based`. Adding the
   product arm is `ALTER TYPE … ADD VALUE`, which means **its own migration file** — see §5.
3. **Fork the draw.** A product lottery pays nobody at draw: the pot moves per-lottery-wallet → escrow
   wallet (`escrow_fund`, claim-row-first), an `escrows` row is written, and `fulfilment_open()` starts
   the clock. The draw itself does **not** change — same engine, same verifier bytes.
4. **Build the transfer-initiating legs.** `escrow_release` (seller), the platform fee, and
   `escrow_compensation` (winner). M3 built the state machine and the sweeper; nothing initiates a
   transfer yet. The tx_types are already minted and already in the denylist.
5. **The automatic re-draw** (Ramin's ruling — §7.1 of the plan, and `silent-winner-redraw-rule` in
   memory). Automatic on the deadline, max 3, then refund the buyers, and **each re-draw needs its own
   commitment + beacon and must publish the excluded winner.**
6. 🩸 **REPLACE an arm M3 already shipped.** `fulfilment_expire_deadlines()` resolves an expired
   ADDRESS deadline to `failed` + compensate-the-winner. Under the ruling a vanished winner forfeits
   and gets **nothing**. It was left in place deliberately because the replacement needs the re-draw
   only P1 can build.
7. **Creator wizard**: the product type, the M2 field components (`ProductFields`,
   `ShippingCoverage`, `ProductGallery` — already built, never rendered), and the country gate is P2.
8. **Flip `products_enabled`** and **add the `/fulfilments` nav link** (deliberately absent today: it
   would point at an empty page for every member).

### What P1 can lean on, already proven

- `spendable_balance_parts()` — every hold subtracts here and nowhere else.
- `fee_settings.product_lottery` — 10 / 90, validated, snapshotted onto the entity at creation.
- The whole delivery machine, with every transition and refusal exercised against the live database.
- `MarketplaceEscrowSweeper` — already running in production, every minute, with **0 tick failures**.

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
8. **Silence resolves in BOTH directions.** An overdue address or shipment FAILS; an overdue
   confirmation CONFIRMS and pays the seller. Getting the second one backwards would hold a seller who
   did everything right hostage to a winner who never clicks.
9. **A dispute is the one state with no timer.** Every other state resolves on a deadline; this one
   deliberately stops the clock, because "did it arrive?" is a question no timer can answer.

---

## 5. 🩸 Traps this initiative has already paid for

Each of these cost an apply, a build or a deploy. They are listed because P1 will meet most of them.

| Trap | What it looks like |
|---|---|
| **An enum label + code that uses it = TWO migrations** | `ALTER TYPE … ADD VALUE` is legal in a transaction, but the label **cannot be USED until it commits**. Hit twice (M3, M4). **P1 hits it again** on `lottery_type`. Worse: a proof that merely CASTS a literal fails on run 1 and passes on run 2 — green only when re-run. |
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

---

## 7. Open items, honestly listed

### Owed by P1 (see §3)
The two wallets, the coin-moving legs, the draw fork, the automatic re-draw, and the replacement of
M3's address-expiry arm.

### Owed by later phases
- **P2** — the country gate on ticket purchase (owner's country ∈ coverage, **the owner, not the
  payer** — gifts exist). Must call `productShipsTo()`, never re-derive it.
- **AD2** — the remaining five admin toolbars, and the §2.5 escrow-wallet surface in `/admin/finance`
  (platform-owed / user-owed split, sweep management).
- **A1–A6** — auctions, on the same fulfilment core.

### Not caused by this initiative, still true
- 🩸 **The whole site serves soft 404s.** `/lottery/<bogus>` and paths matching no route return
  **HTTP 200** with the not-found body, so a crawler can index invented URLs. Prime suspect is
  `webapp/proxy.ts`. A background task is queued; it is a middleware change with site-wide blast
  radius and deserves its own verification.
- ⚠️ `/transactions` and `/support` are absent from `protectedRoutes` for the same reason
  `/fulfilments` was. Pre-existing; deliberately not touched from inside a feature phase.
- 🚨 **The local `webapp/.env.local` points at the retired cloud project.** Ramin's environment,
  gitignored, left alone — but it is why local verification proves compilation only.

### Ramin's — and there is nothing to test yet
**Nothing on this initiative is testable by a person until P1 ships.** No product can be created, no
escrow funded, no delivery started, no dispute raised. The only visible surface is `/fulfilments`,
which correctly says there is nothing there. **P1 is the first phase that ends with something to
click.**
