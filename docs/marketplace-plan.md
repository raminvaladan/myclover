# Marketplace Plan — Product-Prize Lotteries + Auctions

**Status: APPROVED by Ramin 2026-08-16. M0, AD1, F1, M1 and M2 are BUILT AND DEPLOYED. M3 and M4 are
BUILT AND DEPLOYED except the coin-moving legs, which are P1's.**
§8's category list was reconciled with the 10 live rows by MERGING them (Ramin's call): 17 categories,
no existing slug changed. Written after a
four-way code reconnaissance (lottery domain, money paths, admin panel, frontend/SEO).
Every file reference below was verified against the working tree at commit `9997dd2`.
Amendments on approval: dedicated, mutually independent escrow wallets (§2.5) and
the platform fee console (§2.4, phase F1). **18 phases; next up: P1 — and it is GATED on §7.1 already being answered, which it now is.**

Two features, one shared core:

1. **Product-prize lottery** — a third `lottery_type` where the creator lists a
   physical product (a PS5, a 10-pack of skincare, anything) as the prize. Tickets are
   still paid in the native coin; the winner receives the product by mail.
2. **Auction house** — an eBay-style auction system. Bids reserve funds in the
   bidder's wallet; funds are released on outbid/retraction/loss and captured into
   escrow on a win, followed by the same shipping/confirmation flow as (1).

---

## 0. Ground truth (what the code says today)

Facts the whole plan is built on — re-verify these if the plan is picked up much later.

- **There is no internal balance.** A user's money *is* the on-chain balance of their
  custodial wallet; `transactions` is an audit ledger, not a source of truth
  (`supabase/migrations/20260726120000_games_p5_escrow_settlement_rake.sql:8-29`,
  `GameEscrowService.cs:13-18`). A "hold" is therefore a **ledger row that every spend
  path must subtract**, never a column decrement.
- The prior art for holds is `game_ledger.stake_lock` (append-only, unique per
  subject, `released_at IS NULL` = live, summed by `game_escrow_hold_sun()`), with the
  asymmetric release rule: the loser's hold is released **only when the collect
  transfer confirms on-chain** (`GameEscrowService.cs:698-704`), never at decision time.
- The available-balance formula (`chain − in-flight withdrawals − frozen − game holds
  − fee reserve`) is **hand-copied in five places**, and two spend paths are already
  inconsistent: the ticket *reserve* pre-check omits game holds
  (`LotteryWriteService.cs:397-398`) and **tournament buy-in checks nothing at all**
  (`TournamentMoneyService.cs:59-179`). There is no shared `spendable_balance` function.
- `DrawService.ReconcileConfirmingPayoutsAsync` is a **greedy reconciler with a
  denylist** (`DrawService.cs:601-632`). Any new `tx_type` must be added to that
  denylist **in the same commit** that first writes it, and `ReconcilerOwnershipTests`
  guards this.
- `lottery_type` is a Postgres enum (`'time_based' | 'target_based'`,
  `backup/2026-07-12_2014/schema.sql:56`) — extending it is `ALTER TYPE … ADD VALUE`,
  which is non-transactional and must ship in its own migration.
- The DB enforces `platform_fee_percent + creator_fee_percent + winners_percent = 100`
  (`schema.sql:2099`); DrawService computes the split from the row, not constants
  (`DrawService.cs:1252-1255`).
- `lottery_winners` is entirely money-shaped — no fulfilment state, no shipment ref
  (`schema.sql:2238-2254`).
- **No shipping address exists anywhere.** The only geo datum is `users.country`
  (ISO alpha-2, set at onboarding, `schema.sql:2421-2423`).
- **Categories already exist end-to-end except the UI**: `lottery_categories` (10 live
  rows), `lotteries.category_id`, `GET /api/v1/lottery/categories`, and
  `CreateLotteryStep1Dto.CategoryId` are all wired — the create wizard never sends it
  and nothing renders it (`LotteryController.cs:23-31,337`, `create/page.tsx`).
- One `cover_image` per lottery; the upload route overwrites on re-upload
  (`app/api/lottery-cover/route.ts:73`). A product gallery is new work.
- The settlement fork for all lottery types is one query in
  `LotteryDrawScheduler.cs:39-54` (+ the refund decision at `:65-66`).
- Admin has a complete RBAC + approval-queue + alert bus. The games dispute flow
  (`games.moderate` / `games.adjudicate` split, `MatchVerdicts.tsx`, one-transaction
  DB settlement functions) is the exact precedent for dispute arbitration.
  Admin UI primitives are near-zero, though: tables/toolbars/pagers/modals are
  copy-pasted across ~26 files against `admin.css`, and `listLotteries` fetches every
  row and paginates in JS (`lib/admin/lotteries.ts:54-122`).
- Frontend patterns to copy are documented in §5; the Expo mobile app is parked and
  both features ship **web-only** (the responsive web app is the mobile experience).

---

## 1. The three trust problems, and the answers

### Problem 1 — What guarantees the creator ships the product?

**Escrow: the creator is paid from the ticket revenue only after confirmed delivery.**
The money already sits in the per-lottery wallet; the change is simply that a product
draw does *not* pay the creator at draw time. Concretely:

- At draw: winner is drawn exactly as today (same fair-draw engine, same verifier
  bytes — the draw does not change), but **no prize transfer happens and no creator
  fee is paid**. The pot moves from the per-lottery wallet into the **dedicated
  lottery-escrow platform wallet** (§2.5), tracked by an `escrows` row.
- On confirmed delivery (or auto-confirmation timeout, see Problem 2): creator
  receives their share, platform receives its fee, escrow closes.
- On confirmed non-delivery (dispute upheld, or creator never ships within the
  deadline): the creator's share of the pot is paid **to the winner as cash
  compensation** instead, the creator takes a strike (visible fulfilment stats,
  escalating to suspension of product lotteries), and the platform fee still applies.
  Participants' money therefore always becomes either product-to-winner or
  cash-to-winner — it can never end up with a non-shipping creator.
- Product lotteries are creator-gated (already true for all lotteries) and behind a
  per-creator allowlist knob at first (see P1). A refundable creator **bond** for
  high-value items is deliberately deferred to v2 — the escrowed pot already exceeds
  what participants paid, so the bond adds friction before it adds safety.

### Problem 2 — What guarantees the winner confirms receipt?

**Deadlines with auto-confirmation, so silence can never freeze money forever**
(the codebase's own rule: *"a hold that nothing releases is indistinguishable from
taking the money"*, `GameRecoverySweeper.cs:9-13`):

- Winner must provide a shipping address within **N_addr days** of the draw
  (default 7). No address → treated as forfeit → cash-compensation path is offered,
  and if the winner stays silent entirely, escrow resolves per the forfeit rule in §7.
- Creator must submit shipment + tracking number within **N_ship days** of receiving
  the address (default 7). No shipment → non-delivery path of Problem 1.
- After shipment, the winner has **N_confirm days** (default 30) to press
  "received" or open a dispute. **Silence = auto-confirm**: escrow releases to the
  creator. Confirming early is encouraged (small loyalty-points bonus).
- A dispute freezes the clock and lands in the admin arbitration queue (M4), which
  reuses the games adjudication pattern: mandatory written verdict, `approvable`
  capability, settlement via a single DB function that asserts the escrow invariant
  in the same transaction.
- Every deadline is enforced by a **sweeper** (not queue messages), mirroring
  `GameSettlementSweeper`, and surfaced via `admin_run_alert_checks()` before it
  expires (warn at T-24h, crit at breach).

### Problem 3 — The winner lives somewhere the product can't reach

**Prevention at purchase time, plus a cash fallback:**

- At creation the creator declares **shipping coverage**: worldwide, or an explicit
  ISO-2 country list (multi-select with regional presets). Shown prominently on the
  lottery page ("Ships to: …").
- **Ticket purchase is gated on the ticket OWNER's country** being inside the
  coverage — the owner, not the payer, because gifts exist and only
  `lottery_tickets.user_id` can win. A user without `users.country` set is asked to
  complete their profile first. The recipient-lookup step of the gift flow performs
  the same check server-side.
- **Cash alternative**: the creator can enable "winner may choose the cash value
  instead" at creation (default ON, recommended). If delivery to the winner proves
  impossible despite the gate (war, carrier suspension, an emigrated winner), the
  winner receives the creator-share of the pot in coin — the same compensation rail
  as Problem 1, so no new money path.

These three answers share one machine: **escrow + fulfilment state machine +
dispute arbitration**. Auctions need the identical machine after a win. That is why
the plan builds a shared core (M-phases) before either feature ships.

---

## 2. Architecture decisions

### 2.1 Money: one availability function, then holds

**M0 creates `spendable_balance_sun(user, network, chain_balance) → bigint`** in SQL
— the single formula for "chain balance minus everything already committed" — and
rewires all five duplicated sites onto it, fixing the two live gaps (ticket-reserve
pre-check, tournament buy-in) as a bonus for the existing product. Every later hold
(auction bids, anything else) is added **in this one place**. The displayed balance
(`app/api/balance/route.ts`) also starts returning `{ total, available }` so a user
with a live hold sees why they can't spend.

### 2.2 Auction bid = a hold row; win = capture-then-release

- New `auction_ledger` table cloned from the `game_ledger` shape: `kind`
  (`bid_hold | capture | release | …`), `amount_sun`, `network`, `released_at`,
  append-only trigger, one-live-hold-per-(auction,user) unique index. Summed into
  `spendable_balance_sun`. (A third XOR arm on `game_ledger` was considered;
  a separate table keeps the games invariant untouched.)
- **Bid placement follows the `claim_game_stakes` shape, not `claim_withdrawal`**:
  chain balances read *outside* the transaction and passed in as parameters; inside,
  `auctions FOR UPDATE` then affected `users` rows locked `ORDER BY id` in a single
  statement; conditional writes; invariant asserted before commit. Only the **top
  bidder holds funds**: a new highest bid atomically writes the new hold and releases
  the previous one in the same transaction (with proxy bidding, the hold covers the
  bidder's **max** bid).
- **Outbid / retraction / loss** release is a `released_at` stamp — nothing moved,
  nothing to wait for.
- **Win capture is the hard leg**: transfer winner-wallet → auction escrow wallet,
  written claim-row-first (`write the claim row BEFORE the side effect`), and the
  hold is released **only when the capture confirms on-chain** — the exact
  loser-side asymmetry of `GameEscrowService.cs:698-704`. Capture failure (drained
  wallet despite holds — should be impossible once M0 lands, but code defensively)
  → strike + second-chance offer to the runner-up.
- New tx_types (`auction_capture`, `escrow_release`, `escrow_compensation`) go into
  the `DrawService.cs:628-629` denylist **in the same commit**, with
  `ReconcilerOwnershipTests` updated.

### 2.3 One fulfilment core, two consumers

Shared tables (M2–M4), used by both product lotteries and auctions:

- `products` — title, description, condition, `estimated_value_sun`, `category_id`,
  `ships_worldwide bool` + `ships_to text[]`, `cash_alternative bool`, seller/creator
  id. A lottery or an auction references a product; the product doesn't know which.
- `product_images` — gallery (path `{uid}/{productId}/{n}.webp` in a new
  `product-images` bucket; the existing single-cover route overwrites and can't do
  galleries). Cap ~6 images, sharp → WebP like the cover route.
- `fulfillments` — the state machine:
  `awaiting_address → address_provided → shipped → confirmed | disputed |
  failed | cash_settled`, with `address jsonb` (entered per-fulfilment, **no address
  book** — less stored PII), `tracking_carrier/tracking_number`, per-state deadline
  timestamps. RLS: winner sees own; seller sees address only from
  `address_provided` onward; admin all. Strict column grants per the RLS recipe
  (row policy + named-column grants, never blanket).
- `escrows` — amount, source wallet, beneficiary resolution
  (`seller | winner_compensation`), status, links to lottery-or-auction.
- `disputes` — opened-by, reason, evidence (images), verdict, arbiter, timestamps;
  arbitration via the admin approval-queue precedent.
- Seller/creator **fulfilment reputation**: shipped-on-time count, disputes lost,
  strikes; shown on profile and on every product page.

### 2.4 Fees: admin-configurable, snapshotted per entity *(Ramin, 2026-08-16)*

Defaults keep the one-product-one-answer rule: **the platform keeps 10% everywhere.**

- Product lottery: `winners_percent = 0, creator = 90, platform = 10` — satisfies the
  existing `=100` CHECK unchanged; "creator fee" simply *is* the sale revenue, and
  DrawService's formula yields a zero prize pool naturally. Neither share is paid at
  draw; both move at escrow resolution.
- Auction: platform commission 10% of the hammer price, deducted at escrow release
  (seller nets 90%). Listing is free at launch.

**These are seeded defaults, not constants.** Phase F1 builds a single Finance
console where every split on the platform is managed: classic-lottery
platform/creator/winners %, product-lottery platform/creator %, auction commission,
plus a window onto the existing games rake / tournament fee knobs. The load-bearing
semantic: **splits are snapshotted onto the entity at creation** (lotteries already
store their percentages on the row and DrawService reads the row, not a constant —
`DrawService.cs:1252-1255`). A fee change therefore affects only entities created
after it; nobody who already bought a ticket or placed a bid has their split changed
under them. That is what makes an admin fee knob compatible with the
transparency-first positioning.

### 2.5 Wallet topology: dedicated, independent escrow wallets *(Ramin, 2026-08-16)*

Two **new** `platform_wallets` roles, each its own wallet, deliberately independent
of the game wallet **and of each other**:

- **`lottery_escrow`** — holds every product-lottery pot from draw until resolution.
  Funded at draw by an on-chain transfer per-lottery-wallet → escrow wallet (new
  tx_type `escrow_fund`, claim-row-first, reconciled like every payout; the
  per-lottery wallet then closes out normally via the existing residual sweep).
- **`auction_escrow`** — receives every winner capture (§2.2) and pays out sellers /
  compensations from there.

Why separate wallets instead of reusing the game wallet: **accounting isolation**
(each wallet's chain balance answers exactly one question) and **blast-radius
containment** (a defect in one product line can't touch another's funds).

**The invariant, per escrow wallet** (the game wallet's rake model, generalized):

```
chain_balance = Σ open escrows (user-owed: sellers + pending compensations)
              + accrued platform fees not yet swept   (platform-owed)
              ± in-flight transfers
```

asserted by a periodic audit in the escrow sweeper (the `game_settlement_audit()`
pattern) and raised as a `crit` alert on drift.

**Admin (Finance section, exactly like the existing wallets):** both wallets appear
in `/admin/finance` with the platform-owed / user-owed split displayed (the same
way game finance shows rake vs player funds); `/admin/finance/settings` gets
per-wallet **sweep management** (cold-address target, threshold, auto-sweep toggle,
manual sweep action through the approval-gated registry). Sweeps may move **only the
platform-owed share** — the sweep endpoint computes it from the escrow ledger and
refuses more, so user-owed funds are structurally unsweepable.

### 2.6 Rollout switches

Each feature gets a `platform_settings` master switch cloned from `games_settings`
(fail-closed registry read, per-audience visibility), so both can be dark-launched,
admin-tested in production, then opened — the pattern that already worked for Games.

---

## 3. Phases

Five initiatives, **18 phases total** (AD2 is a continuous slice, counted once).
Strict order: **M0 → AD1 → F1 → M1 → M2 → M3 → M4 → P1 → P2 → P3 → P4
→ A1 → A2 → A3 → A4 → A5 → A6**, with **AD2 continuous**. Each phase is deployable and
gated on `next build` + `npx eslint app lib` + `i18n:check` green; money phases
additionally get a live-DB probe with a control (per the standing verification
policy). Sizes: S ≈ a session, M ≈ 2–3, L ≈ 4+.

### Initiative M — Marketplace core

| Phase | Contents | Size |
|---|---|---|
| **M0 — Spendable balance** ✅ | `spendable_balance_sun()` SQL function; rewire the 5 call sites; fix ticket-reserve + tournament-entry gaps; `/api/balance` returns `{total, available}`; UI shows held amounts. **Pure win for the existing product; prerequisite for every hold that follows.** — *Built 2026-08-16: migration `20260816120000_m0_spendable_balance.sql` (+ a `spendable_balance_parts()` companion so callers needing the breakdown don't become copy six), `SpendableBalance.cs`, 6 C# sites rewired, `GameStakeHold.cs` deleted as a redundant second front door, `/api/balance` + wallet card, 22 locales.* | M |
| **M1 — Categories go live** ✅ | Reconcile the 10 live `lottery_categories` rows with the proposed list (§8, live-DB read first); wizard category picker (required for the future product type, optional for existing types); `/browse/[category]` server-rendered pages (copy `/games`+`/games/[slug]` pair); category chips on browse; `CollectionPage` JSON-LD; sitemap rows; 22-locale names via the `support_categories` i18n model. — *Built 2026-08-16 (`cc0040a`). Ramin chose to MERGE the two lists, not replace: **17 categories** (10 themes + 7 product types), 5 renamed. 🚨 **No existing slug changed, and none ever may** — a slug is the indexed URL. `lib/seo/categories.ts` is the reader; `/browse/[category]` + `CategoryChips` are 100% server. ⏳ `CollectionPage` JSON-LD only renders on a NON-empty category, so it is unexercised until the first lottery is filed under one.* | M |
| **M2 — Product model** ✅ | `products`, `product_images` (+ bucket + upload route with gallery, order, delete), shipping-coverage picker component, condition/value fields. No consumer yet — dark. — *Built 2026-08-17: migration `20260817120000_m2_product_model.sql`, `lib/marketplace/{products,settings,guard}.ts`, `app/api/products/**`, `components/marketplace/{ProductFields,ShippingCoverage,ProductGallery}.tsx`, 50 keys × 22 locales. 🩸 **Dark is enforced by a fail-closed `marketplace_settings.products_enabled` switch seeded FALSE and checked BEFORE auth (404, not 401)** — a route is callable whether or not a page links to it. Browser holds **no grant** on either table. Gallery order permutes in one statement against a DEFERRABLE unique constraint (`product_images_reorder()`, returns the row count); deletion re-compacts via a statement trigger. Storage key uses a uuid, not the plan's `{n}` — `{n}` is display order and display order changes.* | M |
| **M3 — Escrow + fulfilment engine** 🟡 | Provision the `lottery_escrow` + `auction_escrow` platform wallets (§2.5) incl. the `escrow_fund` tx_type + DrawService denylist entry; `escrows`, `fulfillments` tables + state machine as SQL functions (one transaction per transition, invariants asserted); address form (winner-side) with strict RLS; tracking entry (seller-side); auto-confirm/deadline **sweeper** (IntervalService clone) incl. the per-wallet balance audit; alert checks in `admin_run_alert_checks()` (categories `escrow`, `shipping`); notifications to both parties at every transition. — *ENGINE built + deployed 2026-08-17: migrations `20260817180000_m3_enum_labels.sql` **then** `20260817180100_m3_escrow_fulfilment.sql`, `MarketplaceEscrowService/Sweeper.cs`, the 3 tx_types + denylist + `ReconcilerOwnershipTests`, `marketplace_run_alert_checks()`, `escrow_settlement_audit()`.* 🩸 **The enum labels needed their OWN migration** — a new label cannot be USED in the transaction that added it, and the proof block writes a notification. 🩸 **Silence resolves in BOTH directions**: overdue address/shipment FAILS and compensates the winner; overdue confirmation CONFIRMS and pays the seller. 🩸 **RLS cannot hide a COLUMN**, so the address rule is a projection rule and the browser holds no grant at all. ⚠️ Wallet roles are `%_escrow_wallet` (the schema's own extension point) and are **absent from `SWEEP_ROLES`**. ⏳ **Still owed: the two forms + 22 locales, the two minted wallets, the transfer-initiating legs, and the §2.5 admin surface.** | L |
| **M4 — Disputes + arbitration** 🟡 | `disputes` + evidence upload; user-side dispute UI inside the fulfilment view; admin queue as a filter chip (games precedent); capabilities `marketplace.moderate` / `marketplace.adjudicate` (approvable); settlement DB functions (release-to-seller / compensate-winner) wired through the approval registry; strikes + fulfilment reputation on profiles. — *Built + deployed 2026-08-18: migrations `20260818120000` **then** `20260818120100`, `fulfilment_open_dispute` / `dispute_rule` / `seller_fulfilment_stats`, `/admin/marketplace/disputes`, `DisputePanel`, 23 keys × 22 locales.* 🚨 **A third verdict, `redraw`, comes from §7.1** and hangs on the arbiter's MANDATORY "did the parcel come back?" — enforced as a biconditional in the schema, not just the UI. 🩸 **A dispute is the one state with no timer**; the sweeper cannot reach it, proven. 🩸 **PostgREST returns a UNIQUE reverse embed as an OBJECT, not an array** — the first version read `[0]`, got `undefined`, and silently showed no dispute at all. ⏳ **Money still moves in P1**: a verdict parks the escrow in `releasing`/`compensating`/`awaiting_redraw`; no transfer is initiated here. | L |

### Initiative F — Platform fee console

| Phase | Contents | Size |
|---|---|---|
| **F1 — Fee management console** ✅ *(built 2026-08-16: `fee_settings` seeded from the LIVE values + a `fee_settings_guard` trigger enforcing sum-100 where the value is edited; capability `finance.fees` separate from `finance.settings`; `LotteryWriteService` reads it inline with a per-field coalesce. 🩸 The console REFUSES a tournament host fee above `max_creator_fee_bps` — `TournamentSettings.From()` falls back to the default rather than clamping, so saving it would look like it worked and silently wouldn't.)* | New `/admin/finance/fees` page (Finance section): classic-lottery split (platform/creator/winners, sum-100 validated) + referral boost; product-lottery split (platform/creator, winners fixed 0); auction commission; and read/write panels for the existing `games_settings` rake + tournament fee knobs (**those keys stay where they are** — this page is the one console, not a second source of truth). New `platform_settings.fee_settings` jsonb seeded with today's values (`jsonb_set` idiom). `LotteryWriteService.CreateStep1JsonAsync` stops hardcoding `10,10,80,10` (`:53-54`) and reads `fee_settings` at insert; P1/A3 creation paths read their sections the same way. Governance: capability `finance.fees` with `approvable: true`, registry action + audit row + info-level alert on every change, bounds validation. **Snapshot-at-creation semantics per §2.4 — existing rows never change.** | M |

### Initiative AD — Admin rewrite (starts early, finishes continuous)

| Phase | Contents | Size |
|---|---|---|
| **AD1 — Primitives** ✅ | Extract `AdminTable`, `AdminToolbar` (debounced search + chips + sort), `AdminPager`, `AdminModal`, `useGatedAction()` from the 7 copy-pasted implementations; migrate the **lotteries** pages onto them as proof; move `listLotteries` to server-side filtering/pagination (it currently loads every row); add the missing capability gates on `/admin/alerts`, `/admin/audit`, `/admin/monitoring`. Done *before* new admin surfaces so nothing new is built on copy-paste. — *Built 2026-08-16. The three pages had NO gate at all (the layout proves admin-ness, not grants, so the URL was reachable). The shared toolbar also retires the native `<select>` — `Listbox` + an `.adm-lb` token remap — and `AdminModal` adds the Escape / scroll-lock / focus-move that all seven copies were missing. ⏳ AD2 migrates the remaining toolbars.* | M |
| **AD2 — Marketplace + auction consoles** | Built per-phase on AD1 primitives as their features land: escrow monitor (state, age, deadline), fulfilment board, dispute queue, category manager, product-lottery detail (fulfilment panel replacing the money panel where it doesn't apply), auction list/detail (bids, holds, captures), `hydrate()` target labels for `dispute`/`auction`/`escrow`, alert categories in `AlertsBoard`. Finance console: both escrow wallets listed in `/admin/finance` with the platform-owed / user-owed split (game-finance model), and per-wallet sweep management in `/admin/finance/settings` that can only ever sweep the platform-owed share (§2.5). | continuous |

### Initiative P — Product-prize lottery

| Phase | Contents | Size |
|---|---|---|
| **P1 — Third type, dark** | `ALTER TYPE lottery_type ADD VALUE 'product_prize'` (own migration); wizard branch: type tile #3 → product step (reuses M2 model; category **required**; coverage required; cash-alternative toggle); backend `ValidateStep2` + `CreateStep2JsonAsync` branch (`winners_percent=0/90/10` split); `platform_settings.marketplace_settings.product_lotteries_enabled` master switch + per-creator allowlist; stale `webapp/types/index.ts` status union fixed while touching it. | M |
| **P2 — Public page + gated purchase** | Detail page product variant (gallery hero, value, coverage, category, seller reputation); **country gate** in `reserve_lottery_tickets` (owner's country ∈ coverage, gifts included) with a clear client-side pre-check message; `Product` + `Offer` JSON-LD; browse/category cards show product badge; 22-locale strings. | M |
| **P3 — Draw + resolution** ✅ **ABSORBED INTO P1 (2026-08-19) — this row is kept for the record, not as work.** `DrawService.FundProductEscrowAsync` is the draw fork, the scheduler already seals `product_prize`, and all five resolution legs live in `MarketplaceEscrowService`. │ `LotteryDrawScheduler` third arm (product = time-based seal; no target logic); DrawService product branch: draw winner, **skip prize + creator-fee transfers**, open `escrow` + `fulfillment` rows instead; resolution payouts (seller / compensation / cash-alternative) through M3/M4 functions; refund path unchanged (product lottery with zero sales at end → simple cancel). Live-DB probe: full lifecycle on testnet incl. a compensation path, **with a control** (a normal time-based draw in the same probe stays byte-identical — `draw-verify.ts` must not change). | L |
| **P4 — Polish + open** | Admin fulfilment tooling complete (AD2 slice); E2E on the box; flip the master switch; README + landing/how-it-works updated; Telegram announcement (Ramin posts). | S |

### Initiative A — Auctions

| Phase | Contents | Size |
|---|---|---|
| **A1 — Hold engine, dark** | `auctions`, `auction_bids` (append-only), `auction_ledger`; `claim_auction_bid` / `release_auction_hold` / `retract_bid` SQL functions (locking idiom §2.2); holds wired into `spendable_balance_sun`; new tx_types + DrawService denylist + `ReconcilerOwnershipTests` same commit; `AuctionSweeper` (end-of-auction, anti-snipe extension, deadline alerts); REPLICA IDENTITY FULL on tables consumed by filtered realtime. Probe: two concurrent bidders, mutation-tested. | L |
| **A2 — Bidding UX** | Auction detail page: live bid feed (event table + poll backstop, copy `useDrawState`; poll-only for anonymous spectators per `PublicBracketClient` reasoning); bid box (raw-string numeric input rules); **proxy bidding** (enter max, system bids increments); increment table; anti-snipe window (+5 min if bid in final 5, configurable); **retraction** button while live *except* inside the anti-snipe window (prevents hide-the-price griefing), instant hold release; outbid notifications. | L |
| **A3 — Listings + discovery** | Seller create-auction wizard (M2 product model; start/reserve/duration; schedule); public `/auctions` list + `/auction/[id]` (prefixes must not nest with authed routes — register in `proxy.ts` `localizedRoutes`); category pages, search, sort (ending-soon, price, newest); watchlist + "watching" counts; `Product`+`Offer` JSON-LD with `priceValidUntil`/`availability`; sitemap; 22-locale strings; master switch `auctions_enabled`. | L |
| **A4 — Settlement + fulfilment** | Winner capture (§2.2) into a dedicated auction escrow platform wallet; second-chance offer to runner-up on capture failure or winner forfeit; reserve-not-met → no sale; then **hand off to M3/M4** — fulfilment, confirmation, disputes, compensation all shared. Probe: capture-confirm-release ordering verified on-chain. | L |
| **A5 — eBay parity** | Buy-It-Now (instant capture path), reserve price UX, seller ratings + reviews (post-fulfilment only, one per transaction), public Q&A on listings (moderated via existing comment-moderation rails), seller page (active listings + reputation), saved searches. | M |
| **A6 — Hardening + open** | Concurrency load test on bidding (scripted parallel bidders on testnet); rate limits on bid endpoints (existing ASP.NET RateLimiter); RLS audit per the column-grant recipe on every new table; `eslint` + full E2E on the box; flip the switch. | M |

### Dependency notes

- M0, AD1 and F1 are independent of each other — order among them is preference;
  M0 first because it is the security fix.
- P can ship fully before A starts (recommended: validates the fulfilment core with
  the simpler consumer — one winner per lottery, no bidding concurrency).
- A1 depends only on M0 (holds); A4 depends on M3/M4.
- AD2 is not a phase to schedule; it is a slice inside every M/P/A phase that has an
  admin surface, built on AD1 primitives.

---

## 4. UI/UX guardrails (from the codebase's own scars)

- Native `<select>`/date inputs never appear — `components/ui/Listbox.tsx` + themed
  pickers; popups must escape `overflow:hidden` ancestors.
- Numeric fields (bid amount, product value): `type="text"` + `inputMode`, keep the
  raw string, report validity — never rewrite what was typed.
- Multi-step wizards: two conditional buttons in one slot are one DOM node — distinct
  `key` per step action.
- Public pages: a body that `await`s must contain zero client components — fetch in a
  `<Suspense>` child, client islands as siblings; JSON-LD sibling of the SSR hero.
- Light theme only; ivory + forest green + gold tokens from `globals.css`; per-route
  CSS files (`marketplace.css`, `auction.css`) with BEM-ish prefixes.
- Fill the two known gaps once, in M-phases, instead of a sixth copy: a shared toast
  and a shared skeleton/shimmer component.
- Countdown/urgency UI (auction ending) follows `LotteryCard`'s cleared-interval
  pattern; live regions announce outbid events for a11y.
- Images through `coverThumb()`/`ogImageUrl()` rewriting (always `resize=contain`
  square box), plain `<img>` + lazy/decoding attrs, CSP `img-src` already covers the
  Supabase origin.

## 5. SEO plan (both features)

- Server-rendered, crawlable list pages with `<a>` pagination (copy
  `/browse/page.tsx`), `revalidate` 30–60s; detail pages dynamic with the TTL-cache
  reader pattern (`lib/seo/snapshots.ts` shape) — mind the cached-read-outlives-source
  trap when anything gates visibility.
- `localizedAlternates()` hreflang clusters + one sitemap row per canonical URL;
  register public prefixes in `proxy.ts` before the auth check, never nested with an
  authed prefix.
- JSON-LD: `Product` + `Offer`/`AggregateOffer` (product lotteries),
  `Product` + `Offer` with `priceValidUntil`/`availability` (auctions — schema.org
  has no auction type; Merchant-listing rich results on Product are the play),
  `CollectionPage`+`ItemList` for categories, `BreadcrumbList` everywhere.
- Category landing pages are the SEO backbone: `/browse/[category]` and
  `/auctions/[category]` with localized titles/descriptions.
- New long-form explainers ("How product lotteries work", "How bidding works") via
  `ContentPage.tsx`, English-first with the deferred-locale precedent.

## 6. Security checklist (applies to every phase)

- Every new table: RLS row policy **plus named-column grants** (never blanket) per
  the §2026-07-25 recipe; revoke function EXECUTE from `anon, authenticated` unless
  deliberately granted; verify on the **live** DB.
- Every money mutation: claim row **before** the side effect; conditional write must
  assert it landed (`if linked != 1 → rollback`).
- Every new tx_type: DrawService denylist + `ReconcilerOwnershipTests`, same commit.
- Every new claim function: network family gated with `is distinct from`; chain
  balance passed in as a parameter, never read inside the lock.
- Filtered realtime UPDATE consumers: REPLICA IDENTITY FULL on the table.
- New GET endpoints with query params: the `[...path]` proxy drops `?query=` — route
  accordingly and test the param end-to-end.
- Bid/dispute endpoints behind the existing ASP.NET RateLimiter with sensible
  per-user policies.
- Fulfilment addresses: minimum retention (purge `address` jsonb N days after
  `confirmed`/`cash_settled`), never in URLs, never in logs, RLS-verified with a
  live probe including a **control** (stranger sees zero rows).
- Dapper row classes for new queries: every snake_case column `as PropertyName`.
- `make_interval`: int casts for every field but `secs`.

## 7. Open product decisions (Ramin)

| # | Decision | Proposal on the table |
|---|---|---|
| 1 | Product-lottery split | seeded 10/90/0 — adjustable in the F1 console after it ships |
| 2 | Auction commission | seeded 10% of hammer price, free listing — adjustable in F1 |
| 3 | Retraction rule | free while live, blocked inside anti-snipe window |
| 4 | Deadlines | address 7d · ship 7d · auto-confirm 30d |
| 5 | Cash alternative default | ON, creator may disable |
| 6 | Winner silent on address | ✅ **DECIDED 2026-08-18 — and neither option on this table won.** The draw RE-RUNS. See §7.1. |
| 7 | Creator bond for high-value items | deferred to v2 |
| 8 | Anti-snipe window | 5 min trigger / +5 min extension, configurable |
| 9 | Category list (§8) | confirm/trim before M1 |
| 10 | Digital goods (gift cards, codes) | out of scope v1 — fulfilment is postal-only |

### 7.1 ✅ "The winner vanished" — DECIDED 2026-08-18

**The plan asked the wrong question.** §7 #6 offered "pay the creator" or "pay the platform", and both
answers share one flaw: **the lottery never happens.** Either the creator keeps the phone *and* takes
the money, or the platform profits from a member disappearing. This session also proposed a third —
refund the ticket buyers — which is fairer but still unwinds the lottery instead of finishing it.

**Ramin's ruling makes the lottery COMPLETE instead.** The prize goes to a real participant, the
creator sells what they listed, and nobody is enriched by somebody else's silence.

The ruling splits on a question the M3 state machine already answers — **did the winner ever give an
address?** — so it needs no redesign, only new arms.

#### Case A — the winner never appeared (no address, ever)

`awaiting_address` expires ⇒ **the draw runs again without them, automatically.**

| Rule | Why it is that way |
|---|---|
| **Automatic on the deadline, never a button.** | A creator-triggered re-draw is a lever: they could re-draw or not depending on who came up next. Worse, a creator who would rather keep the item can simply never press it, and the buyers' money sits in escrow for ever — the one outcome this whole design forbids. |
| **At most 3 re-draws, then refund the ticket buyers.** | "Until someone turns up" has no upper bound, and every cycle is another 7 days of blameless buyers waiting. The tail case has to terminate. |
| **Each re-draw carries its own commitment + beacon, and publishes the excluded winner.** | The platform's claim is a draw a stranger can verify. "We drew again, trust us" breaks exactly the thing this product sells. **This is the load-bearing part of the ruling, not a detail.** |
| **The vanished winner forfeits — no compensation, no ticket refund.** | They won and walked away. |
| **Do not forfeit a winner the platform failed to reach.** | Reminders at day 1, 3 and 6 must be *proven sent* before the deadline can burn someone. People are on holiday, or in hospital. |

#### Case B — the winner gave an address but never took delivery

Goes to **admin arbitration** (the M4 dispute path — no new architecture, this is what M4 is).
The arbiter's form asks one **mandatory** question:

| Did the parcel come back to the seller? | Outcome |
|---|---|
| **No** — lost, destroyed, still at a depot | The seller genuinely lost the goods ⇒ **release the pot to them, less the 10% platform fee.** |
| **Yes** — returned to sender | The seller has the item back, so paying in full is the double-benefit flaw again ⇒ **re-draw as in Case A**, and reimburse the seller's wasted postage from the pot. |

⚠️ **This also fixes a hole in code that is already live.** M3's 30-day auto-confirm assumes a shipped
parcel arrived: on silence it pays the seller. If the parcel bounced back, that pays them for goods
they still hold. The returned-parcel question is what closes it.

#### Settings, and what is still owed

`marketplace_settings.silent_winner_resolution = 'redraw'`, `silent_winner_max_redraws = 3`
(migration `20260818090000_m3_silent_winner_rule.sql`, applied). **Nothing reads them yet.**

🩸 **P1 MUST replace one arm of code M3 already shipped:** `fulfilment_expire_deadlines()` currently
resolves an expired address deadline to `failed` + compensate-the-winner. Under this ruling a vanished
winner is compensated nothing. It was left in place deliberately — the replacement needs the re-draw
that only P1 can build, and a half-built machine is worse than one honestly labelled.

**Owners:** Case A ⇒ P1 (it owns the draw). Case B ⇒ M4 (it owns arbitration).

## 8. Proposed categories (~12, reconcile with the 10 live rows first)

Electronics & Gadgets · Phones & Accessories · Gaming & Consoles · Beauty & Personal
Care · Fashion & Clothing · Watches & Jewelry · Home & Kitchen · Sports & Outdoors ·
Toys & Hobbies · Collectibles & Art · Books & Media · Other

(Localized names for all 22 locales via the `support_categories` i18n model; slugs
stay English for URLs.)

## 9. Kickoff — the next session starts with M0

**M0 — Spendable balance.** Goal: one SQL function is the only place "available
balance" is computed, and every spend path uses it.

1. **Migration**: `spendable_balance_sun(p_user uuid, p_network text,
   p_chain_balance bigint) returns bigint` — chain balance − in-flight withdrawals
   (network-scoped, non-failed, ≤180s) − `users.frozen_amount` −
   `game_escrow_hold_sun(user, network)`. Fee reserve stays a caller-side add-on
   (it varies per operation). `is distinct from` network gating; revoke EXECUTE from
   `anon, authenticated`. Applied **by hand on the box** per the deploy runbook.
2. **Rewire the SQL claimants**: `claim_withdrawal`
   (`20260726120000:584-675`) and `claim_game_stakes` (`:254-362`) call the shared
   function instead of inlining the formula. Behavior must be provably identical —
   replay both with literals on the live DB before/after, **mutation-test the probe**.
3. **Rewire the app-level pre-checks** onto the same subtraction list:
   `LotteryWriteService.cs:397-406` (adds the missing game-hold term),
   `CreatorInviteService.cs:273-283`, `CreatorPlanService.cs:134-144`,
   `TicketPaymentHandler.cs:196-206`.
4. **Close the tournament gap**: `TournamentMoneyService.ChargeEntryAsync`
   (`:59-179`) gets a real availability check before the claim write.
5. **Surface it**: `webapp/app/api/balance/route.ts` returns
   `{ total, available, held }`; dashboard balance shows held amounts (small line
   under the balance, existing token styles). New GET params — mind the
   `[...path]` proxy query-string trap.
6. **Gates**: `next build` + `npx eslint app lib` + live-DB probe with a control
   (a user with a live game hold: withdrawal and ticket reserve both refuse the held
   amount; a hold-free control user is unaffected). `.lotto_context.md` + README
   check + commit.

Out of scope for M0: any new table, any auction/product code. It must be a pure
correctness/refactor phase deployable on its own.
