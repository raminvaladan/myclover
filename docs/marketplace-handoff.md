# Marketplace — everything shipped, everything owed, and where it goes next

**Updated 2026-08-25, at the close of the session that shipped A6.**
Read this first, then `docs/marketplace-plan.md` for the full 18-phase plan.
**Every number below was read off the live database and the deployed box, not from memory.** Where
something is unproven, it says so.

## ▶ START HERE IF YOU ARE THE NEXT SESSION

**The auction is complete end to end, and it now has the things a stranger needs in order to trust
it.** A creator lists an item, strangers browse, bid, ask a question or take the instant price, the
clock (or a Buy-It-Now) decides, the winner's payment is captured on-chain, an escrow opens and the
M3/M4 fulfilment core delivers it — and the buyer rates the seller, which shows on every listing they
have open. **Read §3k for what A5 built and what it found**, then §3h (A4's capture, which A5's
Buy-It-Now routes through rather than duplicating) and §2 (what is actually live on the box).

**A6 is done and the machine has been proven under load — but the switch is still OFF. Read §3m.**
Three concurrency storms against the deployed SQL (180 contended transactions on one row, an anti-snipe
storm, and 40 simultaneous Buy-It-Now-versus-bid races) all held the A1 invariant with zero deadlocks;
the auction routes now carry three named rate-limit buckets with the numbers argued in writing; the
grant audit closed the one hole it found. **A6 built the door and deliberately did not open it.**

**One sentence of orientation:** every phase that had to exist now does and the thing has been proven
under load — what remains is a human running one real capture, and then a boolean.

🩸 **The one thing A5 got right, and the reason it cost so little: Buy-It-Now is a CAPTURE, not a bid.**
It routes through A4's existing settlement path, so it wrote no money-moving code at all. Had it gone
through `claim_auction_bid` there would now be two ways to close an auction, which is where every
invariant in A1 and A4 lives. §3k has the shape, and §3j the brief it was built from.

🩸 **A5 found and fixed a real A4 defect on the shared cascade path** — a defaulting winner could be
offered their own item back, seconds after being struck for not paying for it. It was invisible until
the mutation run, and the probe's first version passed while the bug was still there. §3k.

🚨 **`auctions_enabled` IS STILL `false`, and A6 did not change that either — deliberately.** Nothing
is missing: the money leg has simply never been run by a human against a real wallet, which §3l.0 named
as the precondition A6 must not flip without. See §7 for the conditions.

🩸🩸 **A6's largest finding is not about auctions at all.** Every anonymous caller on the platform
shared ONE rate-limit bucket — the api binds loopback behind nginx, so `auth-login` was ten logins a
minute *for the entire internet*. Proven on production with four different client addresses, the fourth
of which 429'd. Fixed. §3m.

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
| **P2 — Public page + gated purchase** | ✅ built, deployed, probed | `98fa89f` + `d694e3e` |
| **A1 — Auction hold engine (dark)** | ✅ built, deployed, probed | `d520e55` |
| **A2 — Bidding UX (dark)** | ✅ built, deployed, probed | `c7c46ec` + `43f20a0` |
| **A3 — Listings + discovery (dark)** | ✅ built, deployed, probed | `6a5e444` |
| **A4 — Capture + settlement (dark)** | ✅ built, deployed, probed | `136efd1` |
| **AD2 — Marketplace admin consoles** | ✅ built, deployed, probed | `ca88a1d` |
| **A5 — eBay parity** | ✅ built, deployed, probed | `0e4d733` + `eee78b0` |
| **A6 — hardening (storms, buckets, grant audit)** | ✅ built, deployed, probed — **switch NOT flipped** | `HEAD` |
| — open `auctions_enabled` | ⏸ **blocked on one real mainnet capture by a human** | — |
| **P3 — Draw + resolution** | ✅ **ABSORBED INTO P1 + P1b** — shipped and deployed, see below | `8e82416` |
| P4 — Polish + open (announcement, E2E, the flip) | not started | — |

⚠️ **P3 is not a phase anybody still has to build, and the plan's row for it is stale.** The plan
scoped P3 as "Draw + resolution" (size L), but **P1 built all of it** rather than leaving it: the draw
fork is `DrawService.FundProductEscrowAsync`, the scheduler already seals `product_prize`, and all five
resolution legs (release, compensation, postage, refund, fund) live in `MarketplaceEscrowService`.
Verified in code 2026-08-25, not inferred from either document — the two disagreed, and the code settled
it. **What is genuinely left of the lottery half is P4: the announcement, the E2E, and the flip.**

The box (`54.37.99.20`) is at the same code, 8/8 pm2 processes online, `https://myclover.win` → 200,
worker showing zero `tick failed`.

### 🎯 The one sentence that explains the state

**Both product lines are now complete machines; one is public and one is still dark.** A creator can
file a product-prize lottery, and separately can list an auction: the item, the terms, a public page,
a browsable list, a live price board, a working bid box, an optional instant price and a public Q&A. The clock closes it, names a winner,
**captures their payment on-chain, opens an escrow and hands it to the fulfilment core** — address,
shipping, confirmation, dispute, compensation, every deadline — with no code of its own. If the winner
cannot pay, the item cascades down the book to the next bidder as a second-chance offer — and never
back to the bidder who just defaulted, which A5 had to fix. Once the parcel arrives the buyer rates the
seller, beside the delivery record the platform computes for itself. The surface stays dark because
nobody has yet run it with a real wallet, not because anything is missing.

### The ledger, in one place

| | Done | Owed |
|---|---|---|
| **Money floor** | spendable balance (M0), fee console (F1), auction holds (A1) | — |
| **Product lottery** | model (M2), escrow + fulfilment (M3), disputes (M4), creation + draw (P1), reminders + forfeit (P1b), public page + country gate (P2) | nothing |
| **Auction** | hold engine + sweeper + reconciler ownership (A1), bidding UX + item page + API (A2), create wizard + listings + discovery + watchlist + SEO (A3), capture + escrow + second chance (A4), Buy-It-Now + ratings + Q&A + seller page + saved searches (A5), **hardening: storms + rate limits + grant audit (A6)** | the switch, and the E2E on the surface |
| **Admin** | primitives (AD1), dispute arbitration (M4), **control room + escrow monitor + auction console + the §2.5 wallet split (AD2)** | the escrow-wallet SWEEP (its own phase), a product-lottery panel in `/admin/lotteries/[id]`, the category manager |
| **Switches** | `products_enabled` **ON** | `auctions_enabled` **OFF** — A6 did the hardening and deliberately did not flip; it now waits only on a human's first real capture |

⚠️ **Ramin's, not a phase's:** the product-lottery path is live on mainnet and has never been run
end to end by a human. See §7.

### 📋 Everything that remains, in one list

Ordered by what blocks what. Nothing above the line can be skipped to reach the switch.

**Phases, in order**

1. ✅ **A6 — hardening.** DONE, §3m. The three storms, the three rate-limit buckets, the grant audit,
   the `/my-auctions` sidebar entry. **The switch was deliberately NOT flipped.**
2. ⏸ **Open `auctions_enabled`.** ▶ **THE NEXT THING, and it is one `UPDATE`** — blocked only on a
   human running one real capture on mainnet (below). Everything technical that gated it is done.
   🩸 Before flipping: the sweeper reads no switch, so turning it back off hides the surface but does
   not stop the machine — "we can always switch it off again" is true only **before the first bid**.
   §3l.5. Whoever authorises the flip should be told that in those words.
3. **P3–P4** — the product-lottery announcement, and Ramin's own end-to-end run.

**Owed, but not blocking a phase**

- **The escrow-wallet SWEEP.** AD2 made the platform/user split computable (`escrow_wallet_accounting`);
  spending it is not built and must not be bolted on. Its own phase, its own probe, Ramin's sign-off.
  The wallets stay out of `SWEEP_ROLES` until then.
- **A product-lottery panel in `/admin/lotteries/[id]`**, where the cash money panel does not apply.
- **The category manager**, and per-seller reputation surfacing in admin.
- 🩸 **Dust-sized fee payouts on the LOTTERY side.** A4 gave auctions a settlement floor (~5 TRX on
  TRON); a lottery pot has no equivalent, and the 2026-08-18 incident (two 0.302 TRX fee legs parked
  STALLED against a 0.5 TRX reserve) still has no product answer. Not caused by this initiative.
- 🩸 **`BuyNowAsync` and `RespondToSecondChanceAsync` hold a pooled DB connection across the wallet
  HTTP hop** — the defect A6 fixed on `BidAsync` and `AffordabilityAsync`, at half the severity (one
  connection, not two). Left for a phase that can run them end to end. §3m.
- 🩸 **The auth rate-limit NUMBERS want a second look.** A6 fixed their KEYING (they were
  platform-wide; they are now per client IP), but 10 logins / 5 registrations / 3 resets per minute
  were numbers chosen for a bucket everyone shared. Per-IP they have never been exercised. Worth
  settling before the Telegram channel's 5,432 subscribers are pointed at the site.

**Ramin's, and the most valuable thing outstanding**

- 🎯 **Run one real auction to completion on mainnet.** The capture leg has never been executed by a
  human. Everything about it is proven in `BEGIN … ROLLBACK`, mutation-tested, and was watched running
  live via the dust guard with **0 broadcast** — but no real TRX has ever moved through it. Conditions
  are in §7. **A6 should not flip the switch before this happens.**
- **The product-lottery E2E**, which has also never been run end to end by a person.

---

## 2. Live database state, read on 2026-08-23 (after AD2)

```
tables    products, product_images, escrows, fulfillments, disputes, dispute_evidence,
          marketplace_strikes, lottery_redraws, lottery_redraw_entries, escrow_refunds,
          fulfilment_reminders                                            ← M-phase, 11
          auctions, auction_bids, auction_ledger                          ← A1, 3
          auction_watchers                                                ← A3, 1
          auction_second_chances                                          ← A4, 1
          marketplace_reviews, auction_questions, auction_saved_searches   ← A5, 3   (19 total)
rows      EVERY marketplace table is EMPTY. products=0 escrows=0 fulfillments=0 disputes=0
          redraws=0 auctions=0 auction_bids=0 auction_ledger=0 auction_watchers=0
          auction_second_chances=0 marketplace_strikes=0 marketplace_reviews=0
          auction_questions=0 auction_saved_searches=0
          ← the machinery is COMPLETE and nobody has walked through it yet
grants    browser privileges across all 19 tables ............................ 0   ← THE check
buckets   product-images (public) · dispute-evidence (PRIVATE)
settings  marketplace_settings = { products_enabled: TRUE,  auctions_enabled: FALSE,
                                   address_days: 7, ship_days: 7, confirm_days: 30,
                                   silent_winner_resolution: "redraw", silent_winner_max_redraws: 3,
                                   auction_anti_snipe_secs: 300, auction_max_days: 14,
                                   auction_second_chance_hours: 48,           ← A4
                                   auction_capture_max_attempts: 3 }          ← A4
fees      fee_settings.product_lottery = { platform 10, creator 90 }
          fee_settings.auction         = { commission 10 }
wallets   lottery_escrow_wallet  TSnTrExwZP6XcCgyW9y1bXnpxzwbLHzKs1  (tron_mainnet)
          auction_escrow_wallet  TX4ewcMnoJG26Y5v8uQvDrjgTTNSuLZRzT  (tron_mainnet)
cols      auctions gained `buy_now_price_sun` + `auctions_buy_now_sane` (A5)
enum      lottery_type = time_based, target_based, product_prize
          tx_type gained escrow_fund/release/compensation/refund/postage (M3,P1) + auction_capture (A1)
          A4 minted NO tx_type — every leg it moves already had one (see 20260822100000's header)
          A5 minted NO tx_type either — Buy-It-Now settles through A4's `auction_capture`
          notification_type gained auction_bought_now/auction_question/auction_answered/
                                   marketplace_review (A5)
escrows   source_kind now ('lottery','auction'); escrows_source_arm is a REAL XOR; auction_id + a
          partial UNIQUE mirroring escrows_lottery_key
balance   spendable_balance_parts → TABLE(available, in_flight, frozen, game_hold, auction_hold)
audit     escrow_settlement_audit() rows: 0 · open MARKETPLACE alerts: 0
pm2       8/8 online
```

⚠️ **Nothing tracks applied migrations** — there is no `schema_migrations` table, so a file sitting in
`supabase/migrations/` is **not** applied. Ask `pg_proc` / `information_schema` on the box.
Applied for this initiative: `20260816120000` (M0), `20260816180000` (F1), `20260816200000`,
`20260816210000` (M1), `20260817120000` (M2), `20260817180000`+`20260817180100` (M3),
`20260818090000` (the ruling), `20260818120000`+`20260818120100` (M4),
`20260819100000`+`20260819100100` (P1), `20260819160000` (P1b),
`20260819180000` (country mandatory), `20260820100000` (P2 — the country gate),
`20260821100000`+`20260821100100` (A1 — the auction hold engine),
`20260821200000` (A3 — the watchlist + three listing indexes),
`20260822100000`+`20260822100100` (A4 — the capture, the escrow arm and the second chance),
`20260823100000` (AD2 — the escrow-wallet accounting split; **no new table, no new label**),
`20260824100000`+`20260824100100` (A5 — Buy-It-Now, reviews, Q&A, saved searches, and the cascade fix).

✅ **What A4 found missing and fixed, measured 2026-08-21 and closed 2026-08-22:** `escrows` accepted
ONLY a lottery — `escrows_source_kind_check` was `CHECK (source_kind = 'lottery')`, `escrows_source_arm`
hard-coded `lottery_id IS NOT NULL`, and there was no `auction_id` column. All three are now the
two-armed XOR, proven with real rows and a positive control. **What was NOT missing, and this is the
measured half of §2.3:** `fulfilment_open`, `escrow_settlement_audit` and `fulfilment_expire_deadlines`
key on `escrows.id` alone with no join to `lotteries` anywhere, so the entire M3/M4 core works on an
auction escrow **unchanged** — the migration asserts that and will fail loudly if anybody adds one.

### SQL functions live on the box (read from `pg_proc`, 2026-08-20)

`spendable_balance_sun` · `spendable_balance_parts` · `product_images_reorder` ·
`product_images_compact` · `products_normalize` · `products_block_delete_when_live` ·
`marketplace_settings_int` · `fulfilment_open` · `fulfilment_provide_address` ·
`fulfilment_mark_shipped` · `fulfilment_confirm_receipt` · `fulfilment_choose_cash` ·
`fulfilment_expire_deadlines` · `fulfilment_fail` · `fulfilment_open_dispute` · `fulfilment_notify` ·
`dispute_rule` · `seller_fulfilment_stats` · `escrow_settlement_audit` ·
`marketplace_run_alert_checks` · **P1:** `fulfilment_forfeit_to_redraw` · `escrow_open_redraw` ·
`escrow_apply_redraw` · `escrow_begin_refund` · `escrow_redraw_exhausted` · **P1b:**
`fulfilment_reminders_due` · `fulfilment_send_reminders` · **P2:** `coverage_admits` ·
`product_ships_to` (+ the gate inside `reserve_lottery_tickets`'s 4-arg overload) · **A1:**
`auction_hold_sun` · `claim_auction_bid` · `release_auction_hold` · `retract_bid` ·
`auction_close_due` · `auction_ledger_block_rewrite` · `auction_bids_block_rewrite` · **A4:**
`auction_settle_due` · `auction_offer_next_runner_up` · `auction_capture_confirmed` ·
`auction_capture_failed` · `auction_second_chance_respond` · `auction_second_chance_expire` ·
**AD2:** `escrow_wallet_accounting` · **A5:** `auction_buy_now` · `marketplace_review_leave` ·
`seller_review_stats` · `auction_question_ask` · `auction_question_answer` ·
`auction_question_dismiss` (+ `auction_offer_next_runner_up` REPLACED — see §3k)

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
- **Webapp (P2)**: `lib/marketplace/public.ts` + `public-read.ts`,
  `components/marketplace/ProductPrizePanel.tsx`, the product block in `SsrLotteryHero`, the
  `PRODUCT_PRIZE_EMBED` in `lib/seo/snapshots.ts` and `/api/lottery-detail`, `productPrizeJsonLd` in
  `lib/seo/jsonld.ts`, the third type branch in both browse cards, `.cl-pp-*` in `app/globals.css`
- **.NET (P2)**: `MapReserveError`'s two gate tokens + `CountryFromToken`, and the
  `country_not_covered` arm of `ResolveRecipientAsync`
- **.NET (A4)**: `AuctionSettlementService.cs` (capture + the settlement floor),
  `AuctionService.RespondToSecondChanceAsync`, the `auction_capture` arms in
  `MarketplaceEscrowService.ConfirmAsync`/`RevertAsync`, `PendingLeg`'s `WalletRole` + `Currency`,
  `AuctionBoardService`'s `you.second_chance` + the live-claim guard on `winner`
- **Webapp (A4)**: `SecondChancePanel.tsx`, `respondToSecondChance()` in `auctions-client.ts`,
  `AuctionYou.second_chance`, `.cl-au-box--offer` in `auction.css`
- **Admin (AD2)**: `lib/admin/marketplace-console.ts`, `app/(admin)/admin/marketplace/page.tsx`,
  `.../escrows/page.tsx`, `.../auctions/page.tsx`, `.../auctions/[id]/page.tsx`, plus the
  `marketplace` category + deep links in `lib/admin/audit.ts`, three category labels in
  `AlertsBoard.tsx`, and the sidebar entry. **English-only, like the whole admin panel — 0 i18n keys.**
- **Webapp (A5)**: `QandA.tsx`, the Buy-It-Now slot + confirm step in `BidBox.tsx`, the reserve/stars
  blocks in `AuctionClient.tsx`, `ReviewForm.tsx` + `app/api/fulfilments/[id]/review`,
  `app/(dashboard)/my-auctions` (+ its `protectedRoutes` entry), the `cl-al-save` link in
  `AuctionsGrid.tsx`, the `cl-al-bin` badge in `AuctionCardSsr.tsx`, the Buy-It-Now field in the
  create wizard, `seller_record` + listings on `/u/[username]`
- **.NET (A5)**: `AuctionService.BuyNowAsync` / `AskQuestionAsync` / `AnswerQuestionAsync` /
  `DismissQuestionAsync` / the saved-search CRUD, seven routes on `AuctionsController`,
  `buy_now_*` + `your_reserve_sun` + `reviews` + `questions` on `AuctionBoardService`, the `seller=`
  list filter, and `seller_record` in `FollowService.GetProfileJsonAsync`
- **i18n**: the `marketplace` namespace, 144 keys × 22 locales, plus 15 P1 keys in `createLottery`/`nav`,
  plus P2's 20 (`productPrize`, `lotteryCard.productPrize`, one `buyTicket.recipient.reason`),
  plus A4's 10 (`auctions.secondChance.*`, no ICU plurals), plus **A5's 85** (`auctions.buyNow.*`,
  `auctions.qna.*`, `auctions.mine.*`, `marketplace.review.*`, `profile.seller.*` — two ICU plurals,
  every branch opening with `#`)

---

## 3. ✅ What P2 built — the record

P1 made a product lottery creatable and drawable. P2 made it **visible, and buyable only by people it
can actually be sent to.** Both halves shipped; the second was the money-adjacent one, because a winner
nobody can post to is an escrow whose only remaining outcome is failure.

### 3.1 The public product page ✅

`ProductPrizePanel` on `/lottery/[id]` (client) plus a product block in `SsrLotteryHero` (the crawled
copy): gallery with thumbnails, estimated value, condition, category, shipping coverage, and the
seller's `seller_fulfilment_stats()` record.

- ✅ **No `revalidate` was added anywhere.** `getLotterySnapshot` is React `cache()` — per-request only.
- ✅ **Nothing was added to the page BODY.** The product rides on the snapshot the existing `<Suspense>`
  hero child already awaits, and the interactive panel lives inside `LotteryDetailClient`, which was
  already a client sibling. The hydration-hang shape was never approached.
- 🩸 **Reputation is stated honestly.** A new seller and a seller who failed everything both have
  `delivered = 0`; `hasTrackRecord()` picks between real counts and a neutral "first item" line, because
  rendering "0 delivered" for the first is an accusation the data does not support.
- 🩸 **The gold prize-pool block is suppressed for a product lottery, and that is a correctness fix.**
  `lotteries_product_no_prize_pool` forces `winners_percent = 0`, so the page's most prominent number
  read "0% of the pool" over 0.00 — a page about a physical object announcing that the prize is nothing.
- 🩸 **`nativeSymbolForNetwork` moved from `lib/seo/snapshots.ts` to `lib/chains.ts`.** `jsonld.ts`
  needed it and is deliberately free of `import 'server-only'`; a VALUE import from snapshots would have
  pulled the service-role client into a module the client bundle can reach.

### 3.2 ✅ The country gate

Migration `20260820100000_p2_country_gate.sql`. Three objects: `coverage_admits()` (the rule),
`product_ships_to()` (the rule applied to a stored product), and the gate inside
`reserve_lottery_tickets(uuid, uuid, int, uuid)`.

- ✅ **The 4-arg overload ONLY**, and the proof block asserts the gate is *absent* from the 3-arg
  wrapper. The probe then showed the wrapper refuses anyway — because it delegates. One door, one gate.
- ✅ **The OWNER's country** (`p_user_id`), never the payer's. Mutation-tested: injecting
  `coalesce(p_purchased_by, p_user_id)` failed **exactly one** assertion, the gift one, and left the
  other five groups passing — so the probe discriminates rather than failing on anything.
- ✅ **Placed after every cheap refusal and BEFORE the `tickets_sold` bump**, so a refusal writes nothing.
  Asserted directly (`tickets_sold` unchanged, zero ticket rows).
- 🩸 **The rule is TWO functions on purpose.** This database holds zero products, so a single
  `product_ships_to(uuid, text)` would have had a branch no fixture-free proof could reach. Splitting the
  pure predicate out means the whole truth table runs **on zero rows**, every apply.
- 🩸 **Two error tokens**, for the same reason `OWN_LOTTERY` and `RECIPIENT_IS_HOST` are two. In C#
  the ORDER is load-bearing: `COUNTRY_NOT_COVERED` is a substring of `RECIPIENT_COUNTRY_NOT_COVERED`.
- 🩸 **`NONE` must not be compared by its first two characters — "NO" is Norway.** The first
  `CountryFromToken` truncated to 2 chars and would have told every Norwegian buyer "your country".
- ✅ **The pre-check is in two places**, both advisory: the detail page (client, via `productShipsTo()`)
  and `ResolveRecipientAsync` (server, via `product_ships_to()`, answering `country_not_covered` at the
  recipient search box — where every other refusal in that flow is already said).
- ⚠️ **The gate reads NO feature switch**, per rule 5. `products_enabled` gates product *creation*; this
  protects a promise already made on a lottery that is already selling.

### 3.3 ✅ The rest

- ✅ `Product` + `Offer` JSON-LD. **The Offer's price is the TICKET price, not the item's value** — what
  is for sale here is an entry, and publishing the item's worth as the price would advertise a £500 item
  on a page where nothing costs £500. The worth goes in `priceSpecification`; `shippingDestination` is
  the machine-readable half of the gate (worldwide publishes no country list at all).
- ✅ Product badge on both browse cards. 🩸 **Both cards treated `type` as a two-way question**
  (`isTimeBased ? … : …`), so a product lottery was LABELLED "Target Based", drew a bullseye and counted
  down to "draw closes in". The SSR card is the crawled copy, so that error was heading for the index.
- ✅ **The sitemap row already existed** and was not invented. `app/sitemap.ts` and
  `lib/seo/public-lotteries.ts` both state the RULE (`status <> 'draft'`) rather than an allow-list of
  types, so a product lottery is included by construction. Verified rather than assumed.
- ✅ 20 new keys × 22 locales, **no ICU plurals**: every count is phrased so one and many read the same,
  so 22 locales do not each need plural categories for a number that is almost always 0 or 1.

### What P2 leaned on, and what it proved about the stack

- `productShipsTo()` (M2) and `seller_fulfilment_stats()` (M4), both used rather than re-derived.
- 🔬 **The embed shape was MEASURED, with a negative control.** `product:products!product_id(…)` returns
  an **object or null** (to-one FK), and a deliberately misspelled relationship answered **400** — which
  is what makes the 200 evidence instead of a coincidence. `seller_fulfilment_stats` through PostgREST
  returns an **array** even for its single row, the mirror image of M4's trap.

### 3.4 🩸 What the deploy probe found that nothing else could

Deployed as `98fa89f`, then `d694e3e`. The probe built ONE real product lottery on production
(`hidden = true`), read the deployed page back, and deleted it.

**Three defects survived tsc, eslint, `next build`, 1226 .NET tests and the SQL proof.** All three were
found by reading the WHOLE rendered page as text rather than by checking the thing I had just edited:

| What it said | Why it was wrong |
|---|---|
| `🎯 Target Based` | The detail page has its **own** type badge, separate from the two browse cards. Third copy of the two-way `type` question. |
| `DRAW CLOSES IN` | Same place, same cause. A product lottery ends on a deadline; it is neither of the two. |
| `PRIZE DISTRIBUTION · 1st Place · 100% · 0.00 TRX` | The constraints force that config, so the table was an itemised claim that the winner receives nothing. |
| `POOL SPLIT · Prize Pool (0%) · 0.00 TRX` | Same. The platform/creator rows are real and were kept. |

🎯 **The lesson worth carrying: I fixed the gold hero block and reported it as though it were the set.**
There were four money-shaped sections on that page. A targeted check on the one you just edited cannot
find the other three — only reading the whole surface can. The control after the fix is that
`Platform Fee (10%)` and `Creator Fee (90%)` **survived**, and a cash lottery on the same build still
renders every section untouched.

🩸 **Three of my own probes were wrong first and had to be corrected**, which is its own warning:

1. `strings` found **zero** of the new .NET literals in both the live dll and the backup. .NET stores
   string literals in the `#US` heap as **UTF-16** — `strings -el` found 2/1/1 live and 0/0/0 in the
   pre-deploy backup, with `RECIPIENT_IS_HOST` present in both as the control.
2. A `limit 6` on the country query returned six IR rows and cut off the **US** row — which was the
   entire control. Without it, "the gate refuses everybody" would have passed.
3. "272 web errors" was a grep with no date filter. The newest was **2026-08-09**; after the deploy,
   **zero**.

🩸 **A new deploy trap:** `webapp/scripts/deploy-web.sh` is tracked at mode **100644**, so every
`git archive` extract lands it non-executable and the runbook's `./scripts/deploy-web.sh` dies with
`Permission denied`. Worked around with `bash ./scripts/deploy-web.sh`.

🩸 **The teardown proved a guard, too.** `products_block_delete_when_live()` refused to delete a
`listed` product, and because the teardown ran `--single-transaction` the whole thing rolled back —
including the lottery delete that had already succeeded. Set `status = 'draft'` first, then delete.

✅ Green at the end: 8/8 pm2 online + `pm2 save`, **0** worker `tick failed`, **0** sweeper
`tick failed`, **0** web errors after the reload, `/` `/browse` `/faq` all 200, **0** open alerts,
**0** settlement-audit rows, and the database back to 0 products / 0 images / 0 escrows / 16 lotteries.

## 3d. ✅ A1 — the auction hold engine (dark)

Migrations `20260821100000` (labels) then `20260821100100` (the engine). Ships with
`auctions_enabled = false`, no routes and no pages: A1 is the money floor everything above stands on.

**Three tables** — `auctions`, `auction_bids` (append-only), `auction_ledger` (append-only, cloned from
`game_ledger` rather than adding a third XOR arm to it). **Five functions** — `auction_hold_sun`,
`claim_auction_bid`, `release_auction_hold`, `retract_bid`, `auction_close_due`. **One sweeper**,
ticking every ten seconds.

### The design decisions worth knowing

- 🎯 **Only the TOP bidder holds funds.** A new highest bid writes the new hold and releases the
  previous one *in the same transaction*, so an outbid bidder's coin is free before they finish reading
  the notification. The consequence: the platform is only ever guaranteed ONE bidder's funds — which is
  what A4's second-chance offer to the runner-up exists for.
- 🎯 **With proxy bidding the hold covers the MAX, not the visible bid.** The platform may be asked to
  capture the authorised ceiling, so that is what must be reserved. Holding the board price would let
  somebody authorise 500 with 50 in their wallet, and the failure would land *after* the seller has been
  told they sold it.
- 🩸 **The anti-snipe extension is in `claim_auction_bid`, NOT the sweeper** — the phase table says
  sweeper and the phase table is wrong. An extension has to be inside the transaction that accepts the
  late bid; a sweeper only ever sees an auction whose clock has already run out, by which point the
  snipe has worked.
- 🩸 **Retraction is refused inside the anti-snipe window.** Otherwise a bidder runs the price up, pulls
  out in the last seconds, and leaves the item to a partner at the underbid.
- 🩸 **A SOLD auction keeps its winner's hold** until A4's capture confirms on-chain — the loser-side
  asymmetry `GameEscrowService` already uses. An UNSOLD one (reserve not met) releases every hold: that
  bidder owes nothing.
- **The sweeper ticks every 10s, not 60s.** Every other deadline here is measured in days; the last ten
  seconds of an auction are the whole event.
- ✅ **`auction_capture` entered BOTH reconcilers in this commit** — excluded by `DrawService`, claimed
  by `MarketplaceEscrowService` — though nothing writes one until A4. A leg the lottery reconciler
  ignores and nobody watches sits `confirming` for ever. Two new tests; removing the denylist entry
  fails two of them.

### 🩸 What the probe found that the gates could not

15 assertion groups, whole fixture inside `BEGIN … ROLLBACK` on production, zero rows left. It found
**two real bugs on its first two runs**:

1. **`retract_bid` promoted every one of a bidder's `outbid` rows**, not the one being restored — and
   `auction_bids_one_active_per_bidder` then refused the second with a unique violation. Any retraction
   on an auction where somebody had bid twice would have thrown. Fixed by promoting **by id**.
2. **The `RETURNS TABLE` scope trap, again.** `auction_close_due`'s OUT columns `auction_id` and
   `amount_sun` shadow real columns on `auction_bids`, so `WHERE auction_id = …` was ambiguous — **at
   runtime only**. Every OUT column now carries a `res_` prefix and every table in the body is aliased.

And **one bug in the migration's own proof block**: `information_schema.columns` does not list a
function's OUT parameters, so the check that `spendable_balance_parts` had gained `auction_hold`
answered 0/5 for a function that was perfectly correct. It failed loudly on the first apply, which is
the argument for writing assertions that can fail.

**Mutation-tested twice.** Neutering every hold release was caught by `claim_auction_bid`'s own
invariant (it refuses to commit a state with more than one live hold). Breaking *only* the bulk release
— a bug that invariant cannot see, because closing never calls it — failed **exactly one** assertion,
15c, and left the other fourteen groups passing. That is the discrimination that makes the probe worth
having.

### 🔬 And then the sweeper was watched doing it, on the box

Bytes prove a deploy; behaviour proves a service. Two auctions were armed on production with expired
clocks and then **left alone**:

| | |
|---|---|
| no bidder | closed `unsold_no_bids` **8.5s** after its clock ran out |
| one real bid (20 authorised, board at 10) | closed `sold` → `settling` **7.5s** after, winner recorded, bid marked `won`, notification written |

Both inside the ten-second tick, both logged by the sweeper itself
(`Auction <id>: sold (winner <id>, 10000000 sun)`). **The winner's hold was still 20000000 afterwards** —
the authorised max, not the board price, and still held because a sold auction keeps it until A4
captures. Torn down: 0 auctions / 0 bids / 0 ledger / 0 products / 0 notifications.

🩸 **Two marker probes were wrong before they were right, and the control is what said so.** `strings`
found zero of the new SQL literals (they are UTF-16 in the `#US` heap → `strings -el`), and then
`strings -el` found zero of the new CLASS names (those are UTF-8 in the `#Strings` heap → plain
`strings`). Each time, `MarketplaceEscrowSweeper` — which predates this deploy and must be present in
BOTH dlls — read 0/0 and gave the probe away.

⚠️ **Four `warn` alerts appeared during this session and are NOT from A1 or P2.** A real user's lottery
(`0eb42c84…`, "Lucky Carnival") drew on its own timer at 18:35; the winner was paid, but both fee legs
are 0.302 TRX against TRON's 0.5 TRX fee reserve, so they parked as STALLED with an alert. The
machinery behaved correctly. What is unanswered is a product question — what should happen to a fee
smaller than the cost of sending it — and it is queued as its own task.

## 3e. 📋 The brief A2 was given (kept for the record — see §3f for what was built)

**A1 built the engine; A2 gives it a face.** Almost every RULE already exists and is proven on
production — proxy bidding, the anti-snipe extension, the retraction guard, the hold swap. A2 is the
surface plus the API routes, and its job is mostly to *not re-implement* what SQL already decides.

### 3e.1 The routes

There are none yet. A1 ships zero HTTP surface. A2 needs, at minimum:

- `POST /api/auctions/[id]/bid` — reads the bidder's chain balance **outside** the transaction, then
  calls `AuctionService.PlaceBidAsync`. The .NET half already exists and is unused.
- `POST /api/auctions/[id]/retract` — `AuctionService.RetractAsync`.
- `GET /api/auctions/[id]` — the board, the bid history, the viewer's own position.

🩸 **Every one of these sits behind `auctions_enabled`**, via a guard shaped like
`requireProductAccess()` in `lib/marketplace/guard.ts` — feature-switch FIRST, then auth, so a dark
route is indistinguishable from one that does not exist. (Rule 5: a FEATURE gets a fail-closed switch.
Note the asymmetry A1 already encodes — the *sweeper* reads no switch, because closing an auction
somebody has bid on is an obligation, not a feature.)

### 3e.2 The live bid feed

- Copy `components/draw/useDrawState.ts` — the event-table + poll-backstop shape.
- 🩸 **Poll-only for anonymous spectators.** The reasoning is written out in
  `app/[locale]/tournaments/[id]/PublicBracketClient.tsx`; do not open a realtime socket per logged-out
  visitor.
- ⚠️ **`REPLICA IDENTITY FULL` is already set** on all three auction tables. It was set in A1 while they
  were empty precisely so A2 does not have to discover the filtered-realtime-UPDATE trap the hard way.
  The tell for getting this wrong is "the price only updates when I refresh".

### 3e.3 The bid box

- 🩸 **A number field must never rewrite what was typed.** `type="text"` + `inputMode`, keep the raw
  string, REPORT validity. `components/marketplace/ProductFields.tsx` already does this for the
  estimated-value field — copy it, do not invent a second approach.
- The box collects a **MAXIMUM**, and the UI has to say so. `claim_auction_bid` holds the authorised
  max, not the board price, so a bidder who thinks they are bidding the visible number will be
  surprised by how much of their balance is reserved. This is the single most likely support ticket A2
  can create, and it is a copy problem, not a code problem.
- `too_low:<min>` comes back with the minimum in the token — parse it and say the number.

### 3e.4 What NOT to rebuild

Every one of these is already decided in SQL and must not be re-derived in TypeScript:

| Already done | Where |
|---|---|
| proxy resolution (who wins the board, at what price) | `claim_auction_bid` |
| the anti-snipe extension | `claim_auction_bid` — **not** the sweeper |
| the retraction guard inside the window | `retract_bid` |
| the hold swap + the one-live-hold invariant | `claim_auction_bid` |
| closing, reserve-not-met, sold→`settling` | `auction_close_due` |
| the balance a bidder actually has | `spendable_balance_parts` (5 OUT columns now) |

A2's client may *predict* an outcome for responsiveness, but the server's token is the truth.

### 3e.5 The rest

- 22-locale strings for everything, no ICU plurals unless genuinely needed (see P2's note).
- `/auction` and `/auctions` must go in `proxy.ts` **`localizedRoutes`** — and 🩸 **`protectedRoutes` is
  a prefix match**, so nothing authed may live under those prefixes. A new `(dashboard)` page needs a
  `protectedRoutes` entry instead; `/fulfilments` shipped answering 200 to logged-out requests because
  that was missed, and only a deploy probe found it.
- The public listing page, category pages and JSON-LD are **A3**, not A2.

### 3e.6 Open questions A2 should settle before building

1. **Does an auction show the underbidder's identity?** eBay hides it. The bid history is a public
   price board either way, but naming losers is a product decision nobody has made.
2. **What does the bid box show a member with insufficient balance?** `claim_auction_bid` answers
   `insufficient` with their available figure; whether the UI pre-empts that (and therefore reveals
   their balance to themselves before they commit) is a UX call.
3. **Is there a Buy-It-Now?** The plan puts it in A5. If A2's layout does not leave room for it, A5
   becomes a redesign.

## 3f. ✅ A2 — the auction's face (dark)

Three commits: the surface, an ordering fix the probe found, and a correction to the reasoning behind
it. **No migration** — A2 is code only.

**What exists now.** `AuctionsController` at `/api/v1/auctions/{id}` — board (anonymous), `bid`,
`retract`, `affordability` — plus `AuctionBoardService` (the public projection), the client data layer
in `lib/marketplace/auctions{,-client}.ts`, and the page at `/auction/[id]` with its SSR hero, live
board, bid box and price history. `/auction` and `/auctions` are both registered in `proxy.ts`
`localizedRoutes`, so **A3 does not have to touch middleware**. 22 locales, 79 keys.

### The decisions worth knowing

- 🏗️ **The money routes are .NET, not Next.** `AuctionService` was already there, the chain-balance
  read is there, and A6 wants the ASP.NET rate limiter. The public page is Next and reads the same
  API with no credentials — one visibility story rather than two that can drift.
- 🎯 **Bidders are anonymous, permanently.** "Bidder N" per auction, `dense_rank` over first bid.
  The handoff left this open; naming losers beside what they were willing to pay publishes a person's
  budget on an indexed page and cannot be undone. The **seller is named** (they are the counterparty);
  the **winner** is named to the seller and to themselves only.
- 🎯 **Three things the projection never says:** the reserve's value (only met/unmet), another
  bidder's `max_sun` (publishing the leader's ceiling makes proxy bidding pointless), and anybody's
  identity. All three live in `AuctionBoardService` — rule 7, because RLS cannot hide a COLUMN.
- ⏱️ **The clock is the server's.** Every response carries `server_time`; the client keeps the skew
  and every deadline comparison goes through it. A phone two minutes fast would otherwise show an
  auction as finished while it was still taking bids, hiding the bid box exactly when it matters.
- 💰 **`affordability` is its own route, deliberately not a board field.** It reads the chain over
  HTTP; folding it into a surface every spectator polls would put a wallet-service round trip on the
  hot path. It also **adds back the caller's own live hold**, as `claim_auction_bid` does — without
  that, a serious bidder is told they cannot raise their own bid.
- ⚠️ **`min_next_sun` is a PREDICTION.** It restates `claim_auction_bid`'s rule (including the
  incumbent's exemption from the increment) so the box can show a number. The server's
  `too_low:<min>` token is the truth and the client is written to believe it over that field.

### 🩸 What the probe and the gates found that nothing else could

1. **A dark write route was announcing itself.** The controller documented "switch first, then auth"
   and did the opposite: the API's `FallbackPolicy` is middleware and 401'd before any action code
   ran. Fixed with `[AllowAnonymous]` + a nullable caller resolved by hand. **Then the probe measured
   the premise and it was wrong too** — on this API an anonymous request to a *nonexistent*
   `/api/v1` path answers **401**, not 404, so a 404 does not camouflage anything. The ordering is
   still right (dark is one answer for everybody; 401 keeps its real meaning once open), but the
   stated reason was corrected rather than left to mislead the next phase.
2. **🩸 There is no realtime, and the brief said there would be.** §3e.2 said `REPLICA IDENTITY FULL`
   was already set so A2 would not meet the filtered-UPDATE trap. It is set — and it is not
   sufficient. Read off the live DB: `anon`/`authenticated` hold **zero grants** on all three auction
   tables, RLS is on with **zero policies**, and none is in the `supabase_realtime` publication. A
   browser channel would have delivered nothing to anyone, **silently**. Granting would also punch
   through the surface switch, since no policy can see `auctions_enabled`. **So: poll, for everybody**
   — the conclusion the tournaments phase reached for the same reason.
3. **eslint caught two real defects `tsc` and `next build` could not**: `Date.now()` during render
   (`react-hooks/purity`) and setState in an effect body. The correct pattern was already in the repo.
4. **`i18n:check` caught a third**: its placeholder scanner reads `/\{\s*(\w+)/` and **cannot tell an
   ICU plural BRANCH from a variable**, so `=0 {No bids yet}` registers a phantom placeholder named
   `No`. Every plural here starts its branches with `#` for exactly that reason. It also caught
   pt-BR using `{step}` twice — placeholder COUNT is compared, not just the set.
5. **A probe assertion was wrong before it was right.** `LIKE '%25000000%'` fired because the
   fixture's estimated value was `250000000` — a substring, not a leak. **Choose probe constants that
   cannot be substrings of each other**, or the strongest assertion in the file is the flakiest.

### 🔬 How it was verified on production

A real product + auction were committed on the box (10 TRX opening, 40 TRX reserve, 300s anti-snipe,
2h clock), then:

| | |
|---|---|
| dark, on a **real** auction row | board `404`, bid `404`, page 200 rendering "not available" **and no title** |
| switch flipped on | board `200`, anonymous bid `401`, affordability `401` |
| board content | reserve reported met/unmet with **`40000000` absent from the payload**, seller named, `server_time` present |
| the rendered page, read back as **text** | "Opening bid : 10 TRX · reserve not met · live", the title, the shipping line — via `:3001` **and** via `https://myclover.win` |
| money-shaped sweep | **zero** `0.00 TRX` claims anywhere on the page (P2 shipped four) |

The projection itself was proven by a 9-group probe generated **from the shipped C# source**, run
inside `BEGIN … ROLLBACK` with a real bid through `claim_auction_bid`: hold = the authorised max
(23.7 TRX) not the board price, the leader's ceiling absent from a stranger's board, the bidder's own
ceiling present for them, `min_next` = board+increment for a challenger and board for the incumbent,
`can_retract` true outside the window. **Mutation-tested**: serving `max_sun` to everyone failed
**exactly two** assertions and left the other seven groups passing. **Controls carried**: the seller
IS named, so the "nobody is named" assertions are not passing on an empty projection.

Torn down with assertions: 0 products / 0 auctions / 0 bids / 0 ledger / 0 images, and
`auctions_enabled` back to `false` — verified over HTTP as well as in SQL.

### ⏳ What A2 leaves for A3

- **No way to create an auction.** The seller wizard is A3's, and until it exists nothing can reach
  this surface except by hand.
- **No `Product`/`Offer` JSON-LD, no sitemap entry, no listing page** — deliberate. A page nothing
  links to should not be asking Google to index it.
- **The switch stays OFF.** A3 flips it.
- 🩸 **Nothing authed may live under `/auction` or `/auctions`** — `localizedRoutes` matches on
  PREFIX and returns before the auth logic. A `(dashboard)` page needs a `protectedRoutes` entry.

## 3g. ✅ A3 — listing, browsing, finding (dark)

One commit, one migration (`20260821200000_a3_watchlist.sql`, applied by hand, idempotent).

**What exists now.** `/create/auction` (the seller's wizard), `/auctions` and `/auctions/[category]`
(the public list), `POST /api/v1/auctions` (create), `GET /api/v1/auctions` (list: category, search,
four sorts, paging), `POST|DELETE /api/v1/auctions/{id}/watch`, a watch button and count on the item
page, `Product` + `Offer` JSON-LD, and sitemap entries. 50 new keys × 22 locales.

### The decisions worth knowing

- 🔒 **Listing is a CREATOR privilege**, the same gate `/create` applies to a lottery, enforced in the
  wizard (so a non-creator is sent to the hub) and again in `CreateAsync` (which is the one that
  counts). The platform had already answered "who may offer goods to strangers for money"; a second
  answer here would make it two. It is also the reversible direction.
- 🩸 **Two saves, not one.** The item is created through M2's `/api/products` first, because the
  gallery uploads against a product id. The wizard reuses `ProductFields`, `ShippingCoverage` and
  `ProductGallery` rather than growing a second product form.
- 🩸 **Everything that can drift is SNAPSHOTTED at creation** — commission from `fee_settings.auction`,
  anti-snipe from `marketplace_settings`. Rule 3. **A4 must read them from the ROW, not from settings.**
- 🩸 **The product goes `listed` in the SAME transaction as the auction**, because
  `products_block_delete_when_live()` keys on that status. Left `draft`, the item under a live auction
  would still be deletable.
- 🩸 **`sort` is a NAME against a closed set, never a column.** It comes from a query string, and a
  column name from a query string is an injection however carefully interpolated. An unrecognised
  value falls back to the default rather than 400 — a crawler following a mangled link gets a list.
- 🩸 **The listing pages are 100% SERVER and `force-dynamic`.** A client component inside a server list
  forces a `<Suspense>` that never reveals under this app's async next-intl root layout (`/browse`'s
  scar), and `revalidate` is forbidden here: an auction's price moves every few seconds and a cached
  page would go on advertising a surface an operator had switched off. Everything — sort, search,
  category, page — is in the URL and navigates by `<a>` / a GET form, so it works with JS off.
- 🩸 **`auction_watchers` is the ONLY table in this initiative whose FKs CASCADE.** A bid, a hold and a
  ledger row are somebody's money and are RESTRICT; a watch is a bookmark that reserves nothing, and
  leaving it RESTRICT would let a bookmark block deletion of the auction it points at.
- 🎯 **A watch is a COUNT, never a list.** A watcher has expressed interest without committing to
  anything; naming them would be a worse disclosure than naming a bidder.
- 🎯 **The reserve is still never emitted** — not on a card, not in the list payload, not in JSON-LD.
  Structured data is more public than the page: machine-read, cached and re-syndicated.

### 🩸 What the gates and the probe found

1. **eslint caught two more defects `tsc` and `next build` could not**: `Date.now()` in a card's
   render (`react-hooks/purity`) and a watch count mirrored into state and synced by an effect
   (`react-hooks/set-state-in-effect`). Both were fixed at the source rather than silenced — the list
   payload now carries the DATABASE's `now()` so every card counts from one instant, and the watch
   button reads the board directly instead of keeping a second copy of one number.
2. **Reused `common.search`, `common.back`, `browse.prev`, `browse.next`, `browse.allCategories`**
   rather than minting synonyms — 5 keys × 22 locales that did not need to exist.

### 🔬 How it was verified on production

A real product + auction were armed on the box, then:

| | |
|---|---|
| dark | list API **200 with `total: 0`** (not 404 — an empty list is what a dark section looks like), create **404**, watch **404**, `/auctions` renders the empty state and **not the item's title**, sitemap mentions `/auctions` **0 times** |
| switch on | create **401** anonymous, watch **401** — switch passed, session did not |
| the list | `total: 1`, correct price/reserve-state/category/image/seller, **`40000000` absent from the payload** |
| filters | real category **1**, wrong category **0**, `q=telescope` **1**, `q=zzzznope` **0** — each one demonstrably able to EXCLUDE |
| `sort=;drop table` | **200**, falls back to the default |
| rendered pages | `/auctions` and `/auctions/art-design` both show the item; **zero `0.00 TRX` claims** anywhere |
| JSON-LD | `Product` + `Offer`, `price=10 TRX`, `InStock`, `priceValidUntil` set, `UsedCondition`, **no reserve** |
| sitemap | 0 references while dark → present once open, including this auction's own URL |

**Mutation-tested.** Deleting the `(v.is_admin or c.is_on)` clause from the list query made the dark
list return the auction — **0 → 1**. That is the evidence the clause is what hides it, rather than the
absence of data.

⚠️ The sitemap counts in the probe read 432 and 24 rather than 1: `grep -c` counts LINES, and every URL
carries a 22-locale hreflang cluster. Inflated count, correct behaviour — worth knowing before somebody
reads it as a bug.

Torn down with assertions: 0 products / 0 auctions / 0 bids / 0 ledger / 0 images / 0 watchers, switch
verified back to `false`.

### ⏳ What A3 leaves for A4

- **The capture.** An auction can be won and cannot be paid for. Everything else waits on this.
- 🩸 `auctions_one_live_per_product` covers `scheduled|live|ended|settling`, so a product stays locked
  until settlement finishes — A4 moving the status past `settling` is what releases it.
- 🩸 `escrows.amount_sun` is the pot MINUS one fee reserve (P1's rule). The auction capture must book
  the same way or `escrow_settlement_audit()` fails on every escrow.
- **The switch is A6's**, after A4.

## 3h. ✅ A4 — capture + settlement (dark)

Two migrations (`20260822100000` labels, then `20260822100100` the engine), one new .NET service, one
new panel, 10 keys × 22 locales. **The auction is now a complete machine.**

**What exists now.** `auction_settle_due()` reports who still owes money; `AuctionSettlementService`
captures it from the winner's own wallet into `auction_escrow_wallet`; `auction_capture_confirmed()`
releases the hold, books the capture and the commission, **opens the escrow and calls
`fulfilment_open()`**; and when a capture provably fails, `auction_capture_failed()` strikes the
defaulter and offers the item down the book through `auction_second_chances`. `POST
/api/v1/auctions/{id}/second-chance` and `SecondChancePanel` are the human half.

### The decisions worth knowing

- 🩸 **The claim is on the AUCTION, not on an escrow row — the one place A4 departs from P1.** P1
  writes its escrow first and gates on `escrows.fund_transaction_id`, because the pot it escrows is
  already the platform's and the only question is which wallet holds it. A capture takes coin out of a
  MEMBER's wallet and can be refused outright, so an escrow written before the answer is a promise
  about money nobody has — and it names a beneficiary a second-chance offer would then have to
  rewrite. `auctions.capture_transaction_id` is the gate (the `game_matches.collect_tx_id` shape), and
  **the escrow is born `held`, at confirmation.** There is no `funding` state for an auction escrow
  and the audit never had to be taught to forgive one.
- 🎯 **A capture is owed while the claimant's own bid still says `won`.** That single condition is all
  `auction_settle_due()` tests, and it is why no extra flag exists: a failed capture marks the bid
  `lost` and the work disappears; an accepted second chance marks the new bidder's `won` and it comes
  back. The invariant is readable off the data rather than trusted to a status field.
- 🩸 **The hold is released at CONFIRMATION, never at broadcast.** Until the transfer is in a block the
  winner's chain balance still shows the coin — releasing earlier lets them spend it twice, releasing
  later freezes money they no longer have. `GameEscrowService.ConfirmAsync` does exactly this on a
  collected stake, and it is why A1 deliberately kept the hold through `settling`.
- 🩸 **Three outcomes, not two, and conflating the last two is how one auction charges two people.**
  A hash → `confirming`, the reconciler owns it. A REFUSAL (the wallet service answered) → nothing was
  signed, so the claim is released and the item cascades. **UNKNOWN** (timeout, dropped connection,
  ambiguous broadcast) → the claim STAYS, the row keeps its null hash, a `crit` alert is raised and a
  person resolves it. `auction_capture_failed()` is called only on proof that nothing moved.
- 🎯 **A second chance is an OFFER, not a fallback.** A1 established that only the TOP bidder ever
  holds funds, so the runner-up's coin was never reserved — accepting is a money action that re-reads
  their chain balance and takes a fresh hold. `insufficient` deliberately does **not** consume the
  offer: their wallet may be funded ten minutes from now, and taking the item away for looking at it
  while short would punish checking.
- 🎯 **The offer price is `least(their authorised max, the last hammer price)`.** Their ceiling is what
  they told the platform they would pay; the hammer is what the item actually made. Charging above
  either would invent a price nobody agreed to, and the `least` makes a cascade monotonically
  non-increasing — an item cannot get more expensive as it runs out of buyers. The reserve still binds.
- 🩸 **One offer per member per auction, EVER** — not one live one. That unique index is the cascade's
  terminator: eligibility is "has no row here", so a member who declined cannot be asked again and the
  loop is impossible rather than merely unlikely.
- 🩸 **The product goes `archived` on a sale, and that is a guard.** `auctions_one_live_per_product`
  only covers `scheduled|live|ended|settling`, so moving to `sold` FREES the product — a seller could
  have listed the same physical object again while its fulfilment was still running, owing it to two
  people. An unsold auction puts it back to `draft` so it can be relisted honestly.
- 🧮 **The dust question finally has an answer, and it is a floor at LISTING time.** Both escrow payout
  legs withhold a network fee reserve, so a hammer price whose 10% commission is under 0.5 TRX
  produces an escrow that can never be closed. `AuctionSettlementService.MinimumHammerSun()` is
  enforced in `ValidateTerms` (≈**5 TRX** on TRON at 10%) and again at capture, because
  `commission_percent` is snapshotted per auction and an older listing may carry a percentage the
  first check never saw. This is §7's open question answered for auctions; it remains open for lottery
  fees.
- 🩸 **A strike points at its auction.** `marketplace_strikes` gained `auction_id`, because A4 mints
  the first strike with neither a dispute nor a fulfilment behind it, and rule 11 says evidence is a
  row. A partial unique index makes a retry loop unable to turn a transient wallet problem into a
  permanent reputation.
- ⏱️ **Two clocks, deliberately apart.** The capture runs on `AuctionSweeper`'s **ten-second** tick, so
  a winner watching the clock hit zero sees their payment taken while they are still on the page. The
  second-chance expiry runs on `MarketplaceEscrowSweeper`'s **one-minute** tick, with every other
  deadline on the platform — nothing about an offer nobody has answered gets more urgent by being
  checked six times a minute.
- 🩸 **`AuctionSettlementService` is a separate class from `AuctionService`, and that is not tidiness.**
  Everything on `AuctionService` asks `auctions_enabled` first; the capture reads **no switch at all**,
  because collecting a payment somebody authorised is an obligation and an operator must not be able
  to strand a reserved coin by flipping a flag (rule 5). Keeping them apart is what stops a later hand
  from "consistently" adding a switch check to a money path that must not have one.

### 🩸 What reading the WHOLE settle path found — two real defects, neither caught by a gate

P2's lesson applied deliberately rather than re-learned. Before writing anything, `SettleAsync` /
`SendLegAsync` were read end to end rather than only where A4's diff would land, and **both halves of
the M3 payout leg were wrong for an auction escrow**:

| What it did | Why it breaks on an auction |
|---|---|
| `where role = 'lottery_escrow_wallet'` — hardcoded | An auction escrow's coin is in `auction_escrow_wallet`. Paying its seller would have spent the **lottery** wallet's balance — the exact cross-contamination §2.5 minted two independent wallets to prevent — and left neither wallet's invariant true. |
| `currency` = `(select token from lotteries join escrows …)` | An auction has no lottery, so the subquery returns NULL. `transactions.currency` is **nullable**, so it would have inserted silently and produced a payout row with no currency. |

Both now come from the escrow itself, computed once outside the union: the wallet role from
`auction_id is not null`, the currency from `coalesce(lotteries.token, chains.native_symbol)`. Neither
would have failed `tsc`, the build, 1228 tests or the SQL proof — the only thing that finds them is
reading the path the new data will actually travel.

A third, on the read side: **`AuctionBoardService` would have named the defaulter as the winner.**
`winner_id` survives a failed capture (it is cleared only when the auction goes unsold), so between a
defaulted payment and the next bidder's answer the board would have told the seller their item had
sold to the person who had just failed to pay for it. The projection now requires that bidder's own
bid to still say `won` — the same condition `auction_settle_due()` tests.

### 🩸 What the apply and the probe found

1. **The migration's own proof block would not parse.** `RAISE EXCEPTION 'literal'::text` is a syntax
   error — a RAISE format is a literal, not an expression, so the `::text` that P2's array-concat trap
   demands belongs on the *interpolated argument* and nowhere else. The first apply died on it and
   rolled back whole. The useful half: it proves plpgsql parses **every** branch of a DO block at
   creation, including the ones that never execute.
2. **`products_condition_check` is `new|like_new|used_good|used_fair|refurbished`** — not `used`. A
   probe fixture is a schema assertion whether you meant it as one or not.

### 🔬 How it was verified on production

A real product + auction + three real bidders were built on the box **inside `BEGIN … ROLLBACK`**, and
every bid went through the real `claim_auction_bid`. The board arithmetic was traced by hand first and
then asserted, so the fixture could not quietly drift into proving something else: B authorises 17.3 →
board 8.0; C authorises 11.9 → loses to B's proxy, board 12.9; A authorises 23.7 → beats B's ceiling,
**hammer 18.3**.

| Group | What was proven |
|---|---|
| 1 | close → `settling`, winner named, **hold still 23.7** (the authorised max, not the board) · CONTROL: both losing holds released |
| 2 | `auction_settle_due()` returns exactly this auction, at the hammer, with the **snapshotted** 10% |
| 3 | capture confirmed → escrow `held` with `amount = hammer`, fee and share summing exactly, `lottery_id` NULL, hold released, capture + commission booked, auction `sold`, product **`archived`**, **`fulfilment_open()` ran on an auction escrow**, `escrow_settlement_audit()` silent, and a re-entered capture returns the SAME escrow |
| 4 | capture failed → hold released, bid `lost`, **strike carrying `auction_id`** · CONTROL: no innocent bidder struck · no escrow opened · auction removed from the capture queue |
| 5 | `insufficient` does **not** consume the offer and takes no hold |
| 6 | accept → hold at 17.3, auction re-pointed, **re-enters the capture queue at the offer price** |
| 7 | the same member cannot be offered the item twice — the cascade cannot loop |
| 8 | the escrow arm is a **real XOR**: both arms → refused, mismatched kind → refused, a second escrow over one sale → refused, **and the legitimate insert accepted** (the control without which all three would pass on a constraint that refused everything) |

**Mutation-tested twice, and each mutant was killed by exactly one assertion.** Charging the hammer
instead of `least(max, hammer)` failed **4d** and nothing else (`offer is 18300000 — expected
least(their max 17300000, hammer 18300000)`). Removing the hold release from
`auction_capture_confirmed` failed **3l** and nothing else. Afterwards: zero functions containing the
mutant marker, both real bodies intact, and every marketplace table back to **0 rows**.

### ⏳ What A4 leaves

- **Nothing in the machine.** Every state an auction can reach now has a next move.
- **AD2 has more to show than it did**: `capture_error`, `capture_attempts` and the second-chance
  ledger are all readable and none of them has a screen. A capture parked as UNKNOWN raises a `crit`
  alert and is resolved by hand against the chain — that is the one operator path with no UI at all.
- **A5** — Buy-It-Now (the bid box still leaves its layout slot), seller ratings, Q&A.
- **A6** — concurrency load test, rate limits on bidding, an RLS audit over
  `auctions`/`auction_bids`/`auction_ledger`/`auction_watchers`/**`auction_second_chances`** per the
  column-grant recipe, full E2E — **and A6 is what flips `auctions_enabled`.**


## 3i. ✅ AD2 — the operator's screens (the marketplace control room)

One migration (`20260823100000`, applied by hand), one data layer, four pages, and the wiring that
puts a marketplace verdict back into the audit log where it belongs.

**What exists now.** `/admin/marketplace` (the control room), `/admin/marketplace/escrows` (every pot
and the clock on it), `/admin/marketplace/auctions` + `/[id]` (the console, and the page that resolves
a stuck capture), plus `escrow_wallet_accounting()` — the first thing on this platform that can say
**whose money is in an escrow wallet**.

### 🎯 The gap AD2 closed, stated plainly

Every phase from M3 onward added operator-visible state and no operator screen. By the close of A4 an
operator could see exactly one marketplace surface — the dispute queue — while the platform was
holding strangers' money in two wallets, running delivery deadlines, and capable of parking an auction
payment in a state **nothing retries by design**. Three things had no screen anywhere:

1. **Whose money is in `TSnTrEx…` / `TX4ewc…`.** `/admin/finance` showed a chain balance and nothing
   else. A wallet holding 400 TRX of sellers' proceeds looked exactly like 400 TRX of profit.
2. **Escrows and their deadlines.** Every state resolves on a clock except a dispute, which stops it
   deliberately — so "money that has stopped moving" was a question with no answer.
3. 🩸 **A capture whose outcome came back UNKNOWN.** A4 keeps its claim on purpose (re-sending a
   transfer that may have landed is how one auction charges two people), so the sweeper refuses to
   retry and **nothing moves until a person looks** — and there was nowhere to look. `capture_error`,
   `capture_attempts` and the transaction hash existed only in the database.

### The decisions worth knowing

- 🩸 **The split is computed as `funded − provably paid out`, NOT as "legs booked and unpaid".** This
  is `game_wallet_accounting()`'s own scar, borrowed rather than re-learned: its first version counted
  tournament money only once it had been booked OUT as a prize, so between a buy-in confirming and the
  tournament settling the players' stakes read as the platform's — and with auto-sweep on, an 8×10 TRX
  field would have been swept to cold storage before a prize was paid. The escrow equivalent is an
  escrow sitting at `held` while its fulfilment runs: **nothing has been booked out of it and its whole
  amount is a stranger's.** Subtracting from `funded` counts it correctly by construction.
- 🎯 **"Provably paid" means a `transactions` row at `completed`.** NULL, `pending`, `confirming` and
  `failed` are all still owed. Treating "confirming" as gone is how a wallet reports money it still
  holds.
- 🎯 **The platform's share is deliberately UNDER-counted, and the users' share is the RESIDUAL.** A
  `refunding` escrow's commission is never claimed, because that pot goes back to its buyers. And the
  user side is `owed_total − platform_owed` rather than its own sum: two independent sums are free to
  disagree with the total, and the way they would disagree is by leaving coin unattributed — which on
  this screen reads as the platform's. A residual cannot do that. **Any error lands on the users'
  side, which is the only safe direction for a number a sweep might one day read.**
- ⚠️ **AD2 does NOT make the escrow wallets sweepable, and that is the point.** They stay out of
  `SWEEP_ROLES`. §2.5 named computing the platform's share as the *precondition* for a sweep, not the
  permission — moving coin out of a wallet holding customer money is its own money path and deserves
  its own phase, its own probe and Ramin's sign-off, exactly as the game wallet's sweep got one.
- 🩸 **The auction detail page is READ-ONLY on purpose.** The obvious next button is "retry the
  capture", and it is exactly the button that must not exist: the reason the sweeper refuses to retry
  is that the transfer *may* have landed, and a button knows no more than the sweeper does. The page
  hands over the hash and stops.
- 🎯 **The reserve's VALUE still never leaves the server** — even here. `getAuctionDetail` computes
  met/unmet server-side; an admin screen is not a reason to start carrying the number in a payload.
  The bidders' authorised maxima *are* served here, because resolving a settlement needs them and this
  is the one surface where that is true.
- 🩸 **A missing wallet renders as a GAP, never as zeroes.** `getGameWallets` paid for that after the
  mainnet cutover left the game escrow on testnet: the section vanished, and the screen telling
  operators to "generate one in Settings" pointed at a button that was not on the page. Balance and
  headroom stay `null` when unknown, because on a money screen "unknown" and "nothing" must not look
  alike.
- **A deadline belongs to the ROW, not to the settings.** Each was stamped when its state was entered,
  so changing `ship_days` now cannot retroactively make a parcel late — or give a late one more time.

### 🩸 What reading the existing admin found

- **A marketplace verdict had no home in the audit log.** `marketplace.rule_dispute` has audited under
  resource `dispute` since M4, and `categoryOf()` mapped it to `other` with `targetHref` returning
  `null`. So the one marketplace action that **moves real funds** was filed under a chip nobody clicks,
  with no link to what it ruled on. It now has its own `marketplace` category, its own filter chip and
  a deep link — and `escrow`/`auction` are listed alongside for the day something audits under them.
- **Three alert categories rendered as raw keys.** `escrow`, `shipping` and `marketplace` were absent
  from `AlertsBoard`'s label map, so an alert read `escrow` where every other row read `Payouts` —
  which looks like a bug in the alert rather than a fact about the escrow.
- **The sidebar's M4 comment was right and had expired.** It said one entry was enough because "a menu
  of empty pages is not a section". True when arbitration was the only actionable surface; A4 gave this
  section escrowed pots, live auctions and captures needing a human, so Marketplace moved out of
  Communication and up beside Games as its own control room.

### 🔬 How it was verified

The migration's own proof block can only run on an **empty** database, so it proves the function
parses, returns `res_`-prefixed OUT columns, sums to itself and is revoked from the browser — **not
that the arithmetic is right.** A separate probe did that, on production inside `BEGIN … ROLLBACK`,
with five escrows each chosen to exercise one clause:

| | | expected | got |
|---|---|---|---|
| A | lottery · `held` · nothing paid | the WHOLE pot owed | 47.0 owed, 4.7 platform / 42.3 user ✅ |
| B | auction · `releasing` · seller leg **completed** | only the fee still owed | counted at 74.7 paid out ✅ |
| C | auction · `refunding` · nothing paid | owed in full, **0 to the platform** | ✅ |
| D | lottery · `released` (closed) | contributes nothing | ✅ |
| E | lottery · `funding`, `funded_at` NULL | contributes nothing | ✅ |

Auction arm: 144.0 funded − 74.7 paid = **69.3 owed**, split **8.3 platform / 61.0 user** — and 61.0
is exactly C's whole pot, two independent facts agreeing. **Controls carried**: `tron_nile` returns
zeroes (the network filter can EXCLUDE) and the lottery arm does not return the auction total (the
`source_kind` filter discriminates) — without them every assertion would pass on a function that
returned zeroes.

**Mutation-tested.** Dropping the status filter so a `refunding` escrow's commission counts as the
platform's — the dangerous direction, claiming buyers' refund money as profit — was killed by exactly
assertion **2e** (`platform-owed = 14400000 — expected 8300000`), and by no other. The real function
was verified intact afterwards and the database left at 0 rows.

The fixture also found a schema assertion doing its job: `auctions_sold_has_winner` refused a `sold`
auction with no winner, which is A1 enforcing exactly what it exists to enforce.

### ⏳ What AD2 leaves

- **The escrow-wallet SWEEP.** The split is now computable; spending it is not built and should not be
  bolted on. Its own phase.
- **A product-lottery panel in `/admin/lotteries/[id]`**, where the cash money panel does not apply.
- **The category manager**, and per-seller reputation surfacing.
- 🩸 **No admin ACTION was added at all** — AD2 is entirely read-only. Every marketplace write still
  goes through M4's arbitration path with its `requireCapability` + approval queue. That is deliberate:
  a screen that only reads cannot make a settlement worse, and it was the missing half.


## 3j. ⛔ What A5 must do — the brief

**A5 is eBay parity: the things a seller expects that the machine does not need.** Every phase before
it was load-bearing — the auction cannot work without a hold engine, a bid box, a listing or a
capture. A5 is the first phase where nothing breaks if it is not built, which changes what "done"
means: the bar is *does this make a stranger trust the listing*, not *does the money balance*.

The plan's row (§321): **Buy-It-Now, reserve-price UX, seller ratings + reviews (post-fulfilment only,
one per transaction), public Q&A on listings (moderated via the existing comment rails), a seller page
(active listings + reputation), saved searches.**

### 3j.1 🩸 Buy-It-Now is a CAPTURE, not a bid — and that is the whole design

The tempting shape is "a bid that happens to equal the BIN price", routed through
`claim_auction_bid`. **It is the wrong one.** A bid reserves money and waits for a clock; a BIN ends
the auction *now* and owes payment immediately. Routing it through the bidding path would mean a
second way to close an auction, and closing is where every invariant in A1 and A4 lives.

**The shape that reuses everything:** BIN is `auction_second_chance_respond`'s accept arm,
generalised. That function already does exactly the right sequence, and it is proven:

1. read the buyer's chain balance **outside** the transaction (the `claim_game_stakes` shape),
2. take the auction's row lock, then the user's, in that order,
3. check affordability against `spendable_balance_sun` minus the fee buffer,
4. write a `bid_hold` ledger row,
5. re-point `winner_id` / `winning_bid_sun`, mark their bid `won`, and stop.

…and then **the existing capture path picks it up on the next ten-second tick**, because
`auction_settle_due()` tests one thing: *is a capture owed while the claimant's own bid says `won`*.
A5 writes no money-moving code at all if it lands here. It inherits the claim column, the three-outcome
discipline, the escrow born `held`, `fulfilment_open()`, and the second-chance cascade on failure.

🎯 **So: a BIN sets `status = 'settling'` and a winner. It does not transfer anything.**

### 3j.2 The four BIN rules that are product decisions, not code

Nobody has made these. A5 must, and must write down which it chose:

1. **Does BIN survive the first bid?** eBay removes it once bidding starts (or once the reserve is
   met). Keeping it means somebody can end an auction over other people's live bids; removing it means
   the seller loses the option the moment one person bids 1 TRX above the opening.
2. **BIN vs the reserve.** A BIN below the reserve makes the reserve meaningless. It should be
   refused at listing — a schema CHECK, not a form validation.
3. **BIN vs the board.** A BIN at or below `current_bid_sun` would sell the item under a standing
   bid. Refuse at the moment of purchase, in SQL, under the row lock.
4. **The settlement floor still binds.** `AuctionSettlementService.MinimumHammerSun()` (≈5 TRX on
   TRON at 10%) applies to the BIN price exactly as it does to the opening price — an item bought
   instantly for 2 TRX produces an escrow that can never be paid out.

### 3j.3 Ratings — and the trap P2 already paid for

`seller_fulfilment_stats()` has been live since M4 and is **already on the auction board** (as
`reputation`) and on the product-lottery page. It is the OBJECTIVE record: delivered, failed,
disputed-lost, strikes, in-flight. A5 adds the SUBJECTIVE layer on top of it.

- 🩸 **A rating must key off a `fulfillments` row, and only a `confirmed` or `cash_settled` one.** One
  per transaction, enforced by a UNIQUE index rather than by the API. A rating from somebody who never
  received anything is not a rating, and a rating that can be left twice is a campaign.
- 🩸 **Stars must not REPLACE the objective record — P2's `hasTrackRecord()` scar.** A new seller and a
  seller who failed everything both have `delivered = 0`, so rendering "0 delivered" for the first is
  an accusation the data does not support. "No ratings yet" has exactly the same problem. Whatever A5
  renders for an unrated seller must be a neutral first-item line, not an empty five-star row.
- ⚠️ **`in_flight` is busy, not suspect** — the type comment in `auctions.ts` says so, and any new
  reputation display has to keep saying it.

### 3j.4 Q&A — reuse the moderation rails, and do not undo A2's anonymity

- ✅ `lib/admin/comment-moderation.ts` already has `findFirstViolation()` / `normalizeRules()`, and
  `getCommentModeration()` in `lib/admin/comments.ts` reads the operator's configured rules. **Use
  them.** A second answer to "what may a stranger post" is a second thing to keep in step.
- 🩸 **A question on an auction listing is PUBLIC and indexed.** A2 made bidders permanently anonymous
  ("Bidder 2", per auction, nowhere else) precisely so that naming losers beside what they were
  willing to pay cannot publish somebody's budget. **A Q&A that shows a username beside a question,
  on a page that also shows the bid history, undoes that** — the reader can align the two lists. Decide
  the identity rule for Q&A *before* building it, and state it.
- The seller answering is named already; they are the counterparty.

### 3j.5 The seller page — do not mint a second identity surface

`/u/[username]` exists. A "seller page" is that profile plus their live listings and their fulfilment
record. Creating `/seller/[id]` would give one person two public pages that disagree the moment either
is edited.

### 3j.6 Traps A5 will meet, all already paid for

| | |
|---|---|
| A new SQL function | every `RETURNS TABLE` OUT column gets a `res_` prefix — it shadows a real column and fails at **runtime only**. Four phases have paid for this. |
| A new enum label | **its own migration**, applied first. A label cannot be USED in the transaction that adds it. |
| A new table | `pg_default_acl` grants ALL to anon/authenticated — the REVOKE is load-bearing, and the proof must check **all three** counts (table, column, function EXECUTE). |
| A `RAISE` | a decision is **RETURNED**, never raised — a RAISE rolls back the function's own writes. And `RAISE EXCEPTION 'literal'::text` is a syntax error. |
| i18n | 22 locales, **no ICU plurals** unless genuinely needed; every plural branch starts with `#` or `i18n:check` reads it as a phantom placeholder. |
| eslint | catches what `tsc` and `next build` cannot — `Date.now()` in render, setState in an effect body. **Run `npx eslint app lib` before deploying.** |
| Routing | nothing authed may live under `/auction` or `/auctions` (prefix match in `proxy.ts` `localizedRoutes`); a new `(dashboard)` page needs a `protectedRoutes` entry. |
| The UI | **read the WHOLE surface back, not your diff.** P2 fixed one of four money-shaped sections and reported it as the set. |
| Any shared path | if it gains a second consumer, **read the path the NEW data travels.** `SendLegAsync` hardcoded the lottery wallet and would have paid an auction seller out of it. |

### 3j.7 What A5 must NOT do

- **It must not flip `auctions_enabled`.** That is A6's, after the hardening pass.
- **It must not add a second money path.** If a feature needs coin to move, it routes through the A4
  capture — see §3j.1.
- **It must not publish the reserve's value.** Not on a card, not in a payload, not in JSON-LD. "Reserve
  UX" means saying *met / not met* more clearly, never saying the number.


## 3k. ✅ A5 — eBay parity (Buy-It-Now, ratings, Q&A, the seller page, saved searches)

**Shipped 2026-08-24.** Migrations `20260824100000` (four notification labels) **then**
`20260824100100`. A5 is the first phase whose absence would have broken nothing — which changed the
bar: *does this make a stranger trust the listing*, not *does the money balance*.

### 🎯 The one sentence

**Buy-It-Now landed as a CAPTURE, and A5 wrote no money-moving code at all.** `auction_buy_now()`
takes a hold, marks a bid `won`, sets `settling` and STOPS; A4's `auction_settle_due()` picks the
auction up on the next ten-second tick because its one condition — *a capture is owed while the
claimant's own bid says `won`* — is now true. The claim column, the three-outcome discipline, the
escrow born `held`, `fulfilment_open()` and the second-chance cascade are all inherited unchanged, and
the probe asserts that handoff directly rather than assuming it.

### The four Buy-It-Now rules, which were product decisions nobody had made

1. **Does it survive the first bid?** eBay's rule, taken as-is: **with no reserve the option dies on
   the first bid; with a reserve it survives until the reserve is MET.** The reasoning is expectation —
   before anyone has bid nobody is prejudiced by an instant sale, and a bid below the reserve has not
   yet reached a price the seller agreed to accept, so the seller keeps the option until the auction is
   genuinely on. Stated **once**, inside `auction_buy_now()`; `AuctionBoardService` restates it as
   `buy_now_available` and says in its own comment that this is a PREDICTION, exactly as `min_next_sun`
   is with `claim_auction_bid`.
2. **Below the reserve is refused at LISTING**, by `auctions_buy_now_sane` — a CHECK, not form
   validation, because a Buy-It-Now under the reserve makes the reserve meaningless, and "meaningless"
   is a state a database should refuse rather than one a form should discourage.
3. **At or under the standing bid is refused at PURCHASE**, in SQL under the row lock
   (`board_moved:<bid>`). ⚠️ **It is currently unreachable**, and that is written down rather than
   pretended otherwise: rule 1 already implies it (reserve ≤ buy-now, and a bid at or over the reserve
   closes the option). It is kept because the first phase that lets a seller EDIT a reserve upward after
   listing makes it reachable — and because an implication is not a guard.
4. **The settlement floor binds the instant price**, checked at listing in `ValidateTerms` and again
   under the lock. The floor is a C# calculation over the auction's SNAPSHOTTED commission
   (`AuctionSettlementService.MinimumHammerSun`), so it comes in as a parameter.

### 🩸 What reading the SHARED path found — a real A4 defect, on A5's failure route

Rule 12 of this initiative says *when a shared path gains a second consumer, read the path the NEW data
travels — not your diff*. A failed Buy-It-Now cascades through `auction_offer_next_runner_up()`, so A5
read it. **It had a hole that predates A5.**

`auction_capture_failed()` marks only the defaulter's `won` bid `lost`. But a bidder accumulates an
`outbid` row **every time they raise their own ceiling** — which A1's own header calls "the most common
thing a serious bidder does". The cascade selects the best `outbid` bid whose owner has no
`auction_second_chances` row, and a fresh defaulter has none. **So the item could be offered straight
back to the person who had just failed to pay for it**, seconds after being struck for failing to pay
for it, at their own earlier ceiling.

The fix is one predicate: exclude any bidder holding a `lost` bid on this auction. `lost` is written in
exactly three places — the defaulter's `won` row here, the terminal unsold arm, and
`auction_close_due`'s reserve-not-met arm — and the last two are terminal states after which nothing is
offered at all. So "has a `lost` bid here" means precisely "has already been refused on this auction".
⚠️ A strike row was the other candidate and is **wrong**: `auction_capture_failed` can be called with
`p_strike = false` (a platform-side refusal such as the dust floor), and re-offering that buyer the same
item at the same price would fail the same way.

### 🩸 What the MUTATION run found that the probe alone did not

The probe's first version went **green with A4's buggy body restored** — the assertion had no teeth.
The fixture was wrong, not the code: b3 bid 15 then 40, leaving a 15 behind, while b2 stood at 20. The
unguarded cascade therefore picked b2 *for innocent reasons*, and the assertion passed while the bug was
still there. Corrected to b3 bidding 40 then 50 against b2's 20, so **b3's leftover row outranks every
other bidder's** — and the fixture now verifies ITSELF (assertion `4a2`) instead of trusting the
author's arithmetic. With that in place the mutant fails on both `4c` and `4d`.
🎯 **An assertion that has never been watched failing is a comment — including one whose subject is a
real bug you have just fixed.**

### The decisions worth knowing

- **A review keys off a `fulfillments` row, and the table is `marketplace_reviews`, not
  `auction_reviews`.** A fulfilment is opened by BOTH product lines, so an auction-scoped rating table
  would have forced the lottery half to grow a second one. §2.3's "one fulfilment core", applied to the
  trust layer.
- 🩸 **One per transaction is a UNIQUE constraint, not an API promise.** A rating that can be left twice
  is a campaign. Only the BUYER rates, and only on `confirmed` / `cash_settled` — `failed` is already in
  the objective record, and `disputed` belongs to an arbiter, which a star must not pre-empt.
- ⚠️ **`seller_review_stats().res_average` is NULL when there are no ratings, and stays NULL to the
  pixel.** P2's `hasTrackRecord()` scar in its second form: coalescing to 0 hands the renderer a number
  that looks like the worst possible score, and an empty five-star row on a first listing is an
  accusation the data does not make. Stars sit **on top of** `seller_fulfilment_stats()`, never instead
  of it — both are served side by side, on the board and on the profile.
- 🎯 **Q&A: a question is PRIVATE until the seller answers it**, and answering publishes the pair. That
  does three jobs at once — the seller controls their own listing, an unanswered question cannot publish
  anything on somebody else's page, and spam nobody answers is seen by nobody.
- 🩸 **Nobody is named on a question. Not even by a sequence number.** A2 made bidders permanently
  anonymous so that naming losers beside what they were willing to pay could not publish somebody's
  budget; a handle beside a question, on a page that also shows the bid board, lets a reader align the
  two lists. The SELLER sees no name either — a seller who could align it is a reader who could, and
  answering has never needed to know who asked. An operator can see, through the admin panel.
- ✅ **Moderation is the existing rails.** `CommentModeration` in C# (a literal port of
  `lib/admin/comment-moderation.ts`, reading the same `platform_settings.comment_moderation` row the
  admin panel edits) for questions and answers; the TS original for a review body, because reviews live
  in the webapp. Not a third copy in SQL.
- **The seller page is `/u/[username]`**, not a new `/seller/[id]`: one person with two public pages is
  two pages that disagree the moment either is edited. The profile gained a `seller_record` block
  (objective + subjective, side by side) and their live listings, fetched through the SAME auction list
  endpoint with a new `seller=` filter — **so the `auctions_enabled` switch stays inside one query**. A
  separate "seller's listings" reader would have had to restate the switch, and a restated switch is a
  switch that can be forgotten.
- **Saved searches notify nobody, on purpose.** "Email me when something matches" is a sweeper, a digest
  and a delivery preference — its own phase. They are stored as PARTS rather than a URL so they survive
  a route change, and are unique per normalised query, so saving the same list twice renames rather than
  duplicates.
- ⚠️ **`/my-auctions`, never `/auctions/mine`.** `localizedRoutes` matches by prefix and returns before
  any auth logic runs, so an authed page under `/auctions` would be served with no guard at all. It has
  its own `protectedRoutes` entry — the step `/fulfilments` missed at M3.
- 🩸 **"Save this search" is a LINK, not a button.** `/auctions` is 100% server-rendered; a client
  component there forces a `<Suspense>` boundary that never reveals (`/browse`'s scar). The search
  travels in a query string to `/my-auctions`, which is a client page and can save it.
- **No sidebar entry for `/my-auctions`**, deliberately — the same call M3 made for `/fulfilments`.
  While `auctions_enabled` is false the page is empty for every member on the platform, so the link is
  A6's to add when it flips the switch.

### 🔬 How it was verified

- Both migrations applied on production with `ON_ERROR_STOP=1 --single-transaction`; both proof blocks
  green. The step-2 block asserts the cascade fix **on `prosrc`**, not on "the file ran" — a
  re-application of A4 afterwards would silently restore the defect with every other check still green.
  That assertion was mutation-tested on its own, before the phase's probe existed.
- An 8-group probe on **production**, in `BEGIN … ROLLBACK`, with real accounts and real fixtures: the
  buy-now happy path and the handoff to `auction_settle_due()`; the `own_auction` / `insufficient` /
  floor / `buy_now_closed` controls; the reserve arm; the cascade fix; reviews (five refusals and one
  acceptance, plus the computed average); Q&A (nine assertions including the flood cap and the
  dismissed-stays-private rule); saved-search uniqueness; and the three grant counts.
- **Mutation-tested three times.** (1) A4's cascade body restored → caught, once the fixture was
  corrected. (2) the standing bid marked `lost` instead of `outbid` → caught by `3c`. (3) the winner's
  bid flipped off `won` → caught by `1g` + `1h`, which is this phase's central claim.
- `npm run i18n:check` green across 22 locales (85 new keys each), `tsc --noEmit` clean, `npx eslint`
  clean on every A5 file (the four `react-hooks/static-components` errors in `UserProfileClient.tsx`
  are pre-existing — verified by linting the stashed tree), `next build` green.

### ⏳ What A5 leaves

- **`auctions_enabled` is still `false`.** A5 did not touch it and must not have — that is A6's, after
  the hardening pass and after a human has run one real capture on mainnet.
- The `board_moved` guard is unreachable until a reserve becomes editable. Written down above so the
  next reader does not delete it as dead code.
- No sidebar entry for `/my-auctions` (A6's).
- Saved searches do not notify. Its own phase, if it is ever wanted.


## 3l. ⛔ What A6 must do — the brief

**A6 is the phase that opens the door.** Every phase before it built the machine; A6 proves the machine
survives contact and then flips one boolean. That makes it the only phase in this initiative whose
output is mostly *evidence* rather than code — and the only one that can hurt strangers if it is done
optimistically.

The plan's row: **concurrency load test, rate limits on bidding, an RLS audit, full E2E — and A6 is
what flips `auctions_enabled`.**

### 3l.0 🚨 The precondition, and it is NOT A6's to satisfy

**No human has ever run the capture leg against a real wallet.** Everything about it is proven in
`BEGIN … ROLLBACK`, mutation-tested, and was watched running live through the dust guard with **0
broadcast** — but no real TRX has ever moved through `AuctionSettlementService`. **A6 must not flip the
switch before that has happened.** Conditions are in §7: two accounts (a seller cannot bid on their own
item — refused in SQL), an opening price at or above the ~5 TRX settlement floor, and the bidder's
wallet holding the price **plus** 0.5 TRX. Watch `pm2 logs clover-api | grep -i auction`.

A6 can do all four of its own jobs before that run. It just cannot finish.

### 3l.1 The concurrency load test — what is actually being tested

**The contended object is one row.** Every bid takes `FOR UPDATE` on its `auctions` row, and an
auction's last minutes are precisely when every bidder in the world wants that row. So the test is not
"can the API take N requests" — it is **"does the A1 invariant still hold after N bidders have raced
for one row"**.

Assert *after* the storm, not during it:
- exactly **one** live `bid_hold` on the auction, and it belongs to whoever is showing as top bidder
  (this is `claim_auction_bid`'s own closing assertion — the load test proves it holds under contention
  rather than in isolation);
- `auction_bids_one_active_per_bidder` never violated;
- `auction_ledger_one_live_hold` never violated;
- **zero deadlocks** in the Postgres log.

🩸 **A load test with one bidder proves nothing.** The deadlock A1's header warns about is between two
*different* bidders outbidding each other — it is prevented by locking both affected users in ONE
statement with `ORDER BY id`, and it would only ever appear under exactly this load. The test needs at
least two bidders racing, and ideally a third joining mid-race.

⚠️ **There are TWO paths and they fail differently.** `claim_auction_bid` takes the chain balance as a
parameter, so SQL can be hammered directly with no wallet service at all — that tests the lock. But it
does **not** test `AuctionService.BidAsync`, whose whole point is the ORDER of things: switch, wallet
lookup, chain read (an HTTP hop), and only then the lock. Driving only the SQL would miss a stall
caused by the wallet service, which is the failure this ordering exists to prevent. Test both.

🩸 **The anti-snipe extension is inside the bid transaction.** A load test aimed at the last 300 seconds
must assert that `ends_at` moved and `extension_count` rose **exactly once per accepted bid** — not once
per request, and not once per storm. A double extension is as wrong as none.

🩸 **Race a Buy-It-Now against a bid.** They take the same row lock and both close the auction. Whoever
loses must come back with a clean token (`buy_now_closed` / `too_low:<min>`), never a half-write: after
the race there is still exactly one `won` bid and one live hold.

### 3l.2 Rate limits on bidding — what exists, and the number nobody has justified

**Read off the deployed config (2026-08-24):** `Clover.Throttle` is `Enabled: true`, a **global**
fixed-window bucket of **60 requests / 60 s** keyed per authenticated user (per client IP when
anonymous), plus four named policies — `auth-register` 5, `auth-login` 10, `auth-forgot` 3,
`buy-ticket` 10. **`AuctionsController` carries no `[EnableRateLimiting]` at all**, so every auction
route today sits under the global 60/min and nothing tighter.

- 🩸 **The route that most needs a limit is not `bid`, it is `affordability`.** It reads the chain over
  HTTP on **every** call and is anonymous-callable (it 401s without a session, but the switch is asked
  first). It is the cheapest way to make this platform hammer the Go wallet service on somebody else's
  behalf. `bid` at least takes a lock and does real work.
- ⚠️ **A tight per-user bucket on bidding is NOT obviously correct, and the reason is the anti-snipe
  window.** The endgame is exactly when a legitimate bidder bids most — a limit that refuses a genuine
  last-second bid hands the item to whoever bid earlier, which is the *same harm sniping causes*.
  Whatever number A6 picks has to be justified against the 300 s window and written down, not guessed.
- ⚠️ **Buckets are per-process.** `clover-api` is a single PM2 **fork** instance today (verified
  2026-08-24), so in-process is correct. If it is ever scaled, back these with the Redis already on the
  box — and keep the in-memory path as the graceful fallback, because the limiter must never be a SPOF.
- 🎯 The 429 body shape and `Retry-After` are already established by `RateLimitingExtensions`; a new
  policy inherits both. Do not invent a second rejection shape.

### 3l.3 The RLS audit — eight tables, and the audit is NOT "add policies"

**Read off the live database, 2026-08-24:**

```
auctions · auction_bids · auction_ledger · auction_watchers · auction_second_chances ·
marketplace_reviews · auction_questions · auction_saved_searches
    → RLS enabled on all 8, POLICIES on all 8: zero, browser table/column privileges: zero
```

That is already the correct posture, and it is deliberate: **the closed door is the GRANT, not the
policy** (rule 6). `service_role` only; the API is the only reader. So A6's audit is not "write
policies" — writing them would be actively wrong, because a row policy cannot see
`marketplace_settings.auctions_enabled` and a signed-in client could then read an auction from a
surface the operator had switched off. That is the trade A2 refused, in writing.

**The audit is: prove the door is still shut, and that it stays shut.**
- All **three** counts, per table: table privileges, **column** privileges, and function **EXECUTE**.
  `pg_default_acl` on this stack grants `ALL ON TABLES` *and* `EXECUTE ON FUNCTIONS` to
  `anon`/`authenticated`, so every new object is open by default and every REVOKE is load-bearing.
  See [[rls-column-grants-critical]] §2026-07-25 — that is the recipe, and it was written after a
  migration that granted only column-scoped SELECT still left 30 table and 252 column grants behind.
- 🩸 **"No policy permits it" ⇏ "nobody uses it".** SECURITY INVOKER triggers run with the *caller's*
  privileges, so a user writing a child row can need UPDATE on a parent table it appears in no policy
  for. Revoking on that reasoning once broke posting a comment and following a user on live prod.
  Check every trigger on the eight tables for `SECURITY INVOKER` before concluding a grant is dead.
- ⚠️ **A `no_client_access` policy is PERMISSIVE with `USING(false)`** — testing a policy's mere
  *existence* counts it as a real path. Test `qual <> 'false'`.
- 🎯 Put the smoke test **inside** the dry-run transaction: `BEGIN; <changes>; SET LOCAL ROLE
  authenticated; SET LOCAL request.jwt.claims = …; <real user actions>; ROLLBACK;`

### 3l.4 The E2E, end to end and by a person

List → browse → watch → ask a question → get it answered → bid → be outbid → raise → win on the clock
**and separately** win by Buy-It-Now → the capture confirms on chain → the escrow opens → address →
postage → confirmation → the escrow releases → **rate the seller** → see the rating on their profile
and on their next listing. Then the unhappy paths: reserve not met, a capture that fails, a
second-chance offer accepted and declined, a dispute.

⚠️ **Do it on the surface, not through SQL.** Every phase so far has been proven in `BEGIN … ROLLBACK`,
which is the right tool for an invariant and the wrong one for a product: it cannot tell you that a
button is unreachable on a phone, that a countdown hides the bid box, or that a token renders as a raw
key. P2's deploy probe found three defects by reading the whole page — see
[[read-the-whole-surface-not-your-diff]].

### 3l.5 🩸 Flipping the switch is less reversible than it looks

One `UPDATE platform_settings … 'auctions_enabled' = true`. But:

**`AuctionSweeper` and `AuctionSettlementService` read NO switch at all** — closing an auction somebody
has bid on, and collecting a payment somebody authorised, are *obligations*, and rule 5 of this
initiative says an operator flipping a flag must never be able to strand reserved coin. So:

🎯 **Turning the switch back off hides the surface; it does not stop the machine.** Once a bid exists,
the clock still closes it, the capture still runs, the escrow still opens and the fulfilment clock still
ticks. That is correct and must stay correct — but it means "we can always turn it off again" is only
true *before the first bid*. A6 should say this out loud to whoever authorises the flip.

### 3l.6 What else A6 owns

- **The `/my-auctions` sidebar entry.** A5 deliberately left it off: while the surface is dark that page
  is empty for every member on the platform, which is the same call M3 made for `/fulfilments`. The
  moment the switch flips, the link should exist — today the only way in is the "Save this search" link
  on `/auctions`.
- **A last read of `marketplace_settings`** before the flip: the fulfilment clocks (`address_days` 7,
  `ship_days` 7, `confirm_days` 30), `auction_max_days` 14, `auction_anti_snipe_secs` 300,
  `auction_second_chance_hours` 48, `auction_capture_max_attempts` 3. These are the numbers strangers
  will live under, and nobody has reviewed them since they were defaults.

### 3l.7 What A6 must NOT do

- **It must not flip the switch before a human has run one real capture on mainnet.** §3l.0.
- **It must not add RLS policies to the auction tables.** §3l.3 — that would punch a hole through the
  surface switch, not close one.
- **It must not "fix" the sweeper to read the switch.** §3l.5 — that is rule 5, and it exists so an
  operator cannot strand somebody's coin.
- **It must not pick a bid rate limit without justifying it against the anti-snipe window.** §3l.2.


## 3m. ✅ A6 — hardening: the storm, the buckets, the audit (the switch is NOT flipped)

**Deployed 2026-08-25.** A6 did all four of its own jobs and deliberately stopped short of the fifth.
`auctions_enabled` is **still `false`**, because §3l.0's precondition has not been met: no human has
run the capture leg against a real wallet. That was never A6's to satisfy, and flipping without it
would open a surface whose money leg has never moved a single real TRX.

### 🎯 The one sentence

**The machine survives contact.** Three storms against the deployed SQL proved the A1 invariant holds
under real contention; the auction routes now carry rate limits whose numbers are argued rather than
guessed; the grant audit found and closed the one hole in an otherwise correct posture; and the door
into `/my-auctions` exists the moment the switch is thrown. What A6 could not do is the part that
needs a person and a funded wallet.

### ① The concurrency load test — three storms, all green

🩸 **It could not run on production, and the reason is §3l.5.** `AuctionSweeper` and
`AuctionSettlementService` read no switch, so a `live` auction row inserted on the production database
would have been closed by the sweeper and its winner's payment **captured for real**. A load test that
charges somebody is not a load test. So the storms ran against a **schema clone** — `pg_dump
--schema-only` of `public` restored into a scratch database on the same instance, which is also the
more faithful test: it exercises the **deployed** function bodies, not the repo's copies of them.

⚠️ **The clone is only evidence if it is complete, and the first one was not.** Supabase installs
`uuid-ossp` into an `extensions` schema; without it every table defaulting `id` to
`extensions.uuid_generate_v4()` failed to create, and `users`, `transactions` and `lottery_categories`
were silently absent. A fixture that inserts nothing into tables that do not exist reports zero grants,
zero rows and zero problems. **Asserted before trusting it:** both invariant unique indexes present,
both append-only triggers present, `products`' foreign keys identical to production, and zero
auction/marketplace objects in the restore error log.

| Storm | What it did | Result |
|---|---|---|
| **A — the lock** | 3 bidders × 60 bids = **180 contended transactions on ONE `auctions` row**, each its own transaction | 120 bid rows, **exactly 1 live hold**, **exactly 1 active bid**, both the top bidder's, **0 deadlocks**, 0 errors |
| **B — anti-snipe** | 3 bidders × 40 bids, every one inside a 300 s window | 54 accepted, **52 extensions** (never more than one per accepted bid), clock **exactly 300 s past the last bid** |
| **C — the race** | 40 auctions, a Buy-It-Now and a bid fired **simultaneously** at each | buy-now won 7, the bid won 33, **7 + 33 = 40**, complementary clean tokens both ways, **0 half-written** |

🩸 **Each bid has to be its OWN transaction.** A `DO` block looping N bids holds the row lock for the
whole loop and serialises perfectly — it would have "passed" while testing nothing. Each session is one
psql connection fed N separate statements on stdin, autocommit.

🩸 **The fixture has to assert its own danger.** Storm A's assertion block refuses to pass unless at
least **three distinct bidders actually landed a bid** — if one bidder had swept every round, the
`ORDER BY id` two-user lock A1 exists for was never exercised and a green result would mean nothing.

🔬 **Every assertion was mutation-tested, with an unmutated control.** A second live hold, a board
pointing at a non-holder, a second `active` bid, a stray extension, and a released winning hold on a
settled race — **all five caught**; the control (no mutation) passes. An assertion that cannot fail is
a comment.

#### 🩸 Storm B's 54-accepted-but-52-extensions, and why it is CORRECT

The obvious reading is two missed extensions. It is not. **The extension is conditional because it must
never SHORTEN the clock**, and that was settled deterministically rather than argued:

| Case | clock before | outcome | extensions |
|---|---|---|---|
| 400 s remain, window 300 s | 400 s | `ok` | **0** — extending to `now()+300` would have cut 100 s off |
| pulled inside the window | 100 s | `ok` | **1**, and `ends_at` is exactly `now()+300` |
| a **refused** bid (`too_low`) | — | `too_low:…` | **still 1** — a refusal never moves the clock |
| another accepted bid, **new transaction** | — | `ok` | **2**, never 3 |

Under concurrency the same condition declines when a transaction whose `now()` predates another's
commit finds the clock already pushed further out than it would have set it. Leaving it is right.
🩸 **And the probe that "disproved" this first was wrong twice**: once because all four cases shared a
single transaction, which **freezes `now()`** so the second accepted bid correctly declined to
re-extend; once because a subquery in the target list uses the snapshot from **before** the function in
the `FROM` clause ran, so it reported the state one step stale. *A multi-step clock test cannot live in
one transaction, and a state read belongs in its own statement.*

⚠️ **What the storms did NOT test: `AuctionService.BidAsync` over HTTP.** That needs funded mainnet
wallets, which is §3l.0's precondition and Ramin's. Reading the path instead found the defect below.

### 🩸🩸 What reading the HTTP bid path found — a stall the ordering does NOT prevent

A2 was careful that no auction **row lock** is held across the wallet-service hop, and that is still
true. **But holding no lock is not the same as holding nothing.** `BidAsync` kept a **pooled database
connection** open across `ReadChainSunAsync` and then called `PlaceBidAsync`, which opens a **second**
connection while the first is still in scope — **two connections per bid at peak, out of a pool of ten**
(`Maximum Pool Size=10`, read off production). **Five concurrent bidders exhausted the pool** and the
sixth blocked for up to the 15 s connection timeout.

🎯 **That is exactly the failure §3l.1 says the ordering exists to prevent — "a stall caused by the
wallet service" — arriving through the POOL instead of through the lock.** An auction's last minutes
are when every bidder in the world is on this path at once.

Fixed on the two routes A6's brief names: `BidAsync` (2 connections → 1, and none held across the hop)
and `AffordabilityAsync` (a pure read, so it simply hands the connection back and takes a fresh one).
⏳ **`BuyNowAsync` and `RespondToSecondChanceAsync` have the same shape and are NOT fixed** — they hold
one connection across the hop, and each wraps a money DECISION this session cannot exercise end to end.
They are named in §7 for the phase that can.

### ② Rate limits — three named buckets, and the number nobody had justified

`AuctionsController` carried **no** `[EnableRateLimiting]` at all; every auction route sat under the
global bucket and nothing tighter. Ten routes now carry one:

| Policy | Limit | Routes | Why that number |
|---|---|---|---|
| `auction-bid` | **20/min/user** | `bid` | 100 permitted bids inside a full 300 s anti-snipe window. A bidder must read the board, pick a number and submit; one every three seconds sustained is already past deliberate bidding. Cuts by 3× the row-lock contention one account can aim at a single row — and the cheap abuse is a flood of **refused** bids, which take the same lock for free |
| `auction-quote` | **25/min/user** | `affordability` | 🩸 The route that most needed one: it calls the wallet service over HTTP on **every** request. Legitimate use is one call when the bid box opens plus one per bid, so it sits just above `auction-bid` — 20 bids plus five openings |
| `auction-write` | **10/min/user** | buy-now, retract, second-chance, ask, answer, dismiss, create, save/delete search | `buy-ticket`'s shape. None is a thing a person does twice in six seconds, and the Q&A pair runs moderation per call |

⚠️ **The read routes deliberately get NO named policy.** `Board` is **polled every 2 s** inside the
anti-snipe window — 30 requests a minute from a spectator doing nothing wrong. Throttling that is
throttling *watching an auction end*. **`Watch`/`Unwatch` are exempt too**: watching is a per-card
toggle on a grid, and a dozen presses a minute is ordinary browsing.

### 🩸🩸 …which forced a finding nobody was looking for: the global ceiling was too low to bid under

**A named policy stacks ON TOP of the global limiter rather than replacing it.** At the old **60/min**,
**two open endgame tabs spent the entire budget on polling and the bidder's own bid came back 429** —
in the endgame, which is precisely the harm the bid limit was chosen to prevent. Raised to **180/min**:
three simultaneous endgames (90) plus a full bid and quote budget, still only 3 requests a second. The
real protection did not move — every route that costs something carries a named bucket far tighter.

### 🩸🩸 AND THE ONE THAT IS NOT ABOUT AUCTIONS AT ALL — every anonymous caller shared ONE bucket

**Proven on production, not reasoned:** four `POST /auth/forgot-password` requests carrying four
**different** `X-Forwarded-For` and `X-Real-IP` values — and the **fourth came back 429**. Separate
clients, one bucket.

The api binds `127.0.0.1:5080` behind nginx, so `Connection.RemoteIpAddress` is the **loopback address
on every request**, and `TrustForwardedFor` is false (its default, and what production runs). So
`auth-login` was not "ten attempts per attacker per minute" — it was **ten logins a minute for the
entire internet**; `auth-register` five; `auth-forgot` three; the global bucket sixty. **Nobody had
noticed because the box has never carried enough anonymous traffic to reach any of them** — *zero* 429s
in the entire nginx log history. The first burst of real visitors would have been the discovery, and
this platform has 5,432 Telegram subscribers who have never been posted to.

🎯 **`X-Real-IP` is the header to trust, and the reason is specific.** nginx sets it with
`proxy_set_header X-Real-IP $remote_addr`, which **overwrites** whatever the caller sent — unspoofable.
`X-Forwarded-For` is the opposite trap: nginx **appends** with `$proxy_add_x_forwarded_for`, so the
leftmost hop is the client's own and keying on `Split(',')[0]` hands an attacker a fresh bucket per
request. And `set_real_ip_from` over the Cloudflare ranges means nginx's `$remote_addr` is already the
true visitor rather than an edge node.

⚠️ **My first probe of this said "zero 429s ever" for the wrong reason** — `grep ' 429 '` matched the
**response-size** column, not the status. The five hits it found were all `200` responses of 429 bytes.
Re-run against the status field only: still zero, but now for a reason that is true.

### ③ The RLS audit — the door was shut, with one hole in it

**Read off the live database, all three counts, over all 19 marketplace tables:**

```
table privileges held by anon/authenticated/PUBLIC ...... 0
column privileges ....................................... 0
function EXECUTE ........................................ 2   <- the hole
```

`auction_bids_block_rewrite()` and `auction_ledger_block_rewrite()` held `EXECUTE` to **PUBLIC, anon
and authenticated**. `pg_default_acl` grants `EXECUTE ON FUNCTIONS` to the browser roles, so **every
function in `public` is born executable** and every REVOKE is load-bearing. A1 revoked the functions it
listed; these two were not on the list.

⚠️ **The exposure is defence-in-depth, not an open door, and saying so precisely matters.** Both are
`RETURNS trigger`, and PostgreSQL refuses a direct call to a trigger function — **proved in the probe**,
not assumed (`trigger functions can only be called as triggers`). It is fixed anyway because the posture
is what was being audited, and a family where the revoke discipline is *nearly* complete is one where
the next function — a callable one — is missed the same way.

🩸🩸 **The real lesson is A1's PROOF BLOCK, not A1's REVOKEs.** A1 asserted "browser roles can EXECUTE
0 of the new functions" **over a hardcoded list of six names**. The two trigger functions it had just
created were not in the list, so the assertion **passed while being false about the schema it guarded**
— the same shape as the `lotteries_select` policy that enumerated status labels and went stale as the
enum grew. Migration `20260825100000` states the **rule** instead: no function matching
`(auction|marketplace)`, whatever it is called and whenever it was added, may be EXECUTEd by a browser
role. A function added next year is covered on the day it is created.

🎯 **The audit adds NO policy, and that is the point.** All eight tables run `rls = true` with zero
policies, and that is correct: the closed door here is the GRANT. A row policy cannot see
`auctions_enabled`, so writing one would let a signed-in client read an auction out of a surface the
operator had switched off — the trade A2 refused in writing.

**How it was verified** — one production `BEGIN … ROLLBACK` carrying: a **control** (the direct call
already refused), the apply, the grants gone, a **smoke test inside the transaction** proving the
append-only guard *still fires* after the revoke **and still accepts a legal `status` change** (a guard
that refused everything would pass the first half and look healthy), a **replay** of the whole file,
and a **mutation** — re-granting one function, which the audit rule caught. Then applied for real and
re-verified **from a fresh session**: `fn_execute_open=0, guards_live=2, table_grants=0,
column_grants=0`.

🩸 **The probe's first draft listed six table names that do not exist on this database**
(`marketplace_disputes`, `product_categories`, `fulfilment_events`, …) and cheerfully reported zero
grants on all of them. **A count of 0 on a table that is not there is an audit looking at a wall.** The
migration now asserts every audited table exists before counting anything.

### 🩸🩸 What the DEPLOY probe found — the dark-route leak A5 believed it had closed

A5 fixed one half of this and its commit message says so. **The other half was still open, and A6's
post-deploy probe walked straight into it.** A nullable *property* does not make the *parameter*
optional: with **no body at all**, model binding answered `"The body field is required."` as a **400 —
before a line of the action ran, and so before the switch was ever consulted.**

Measured on the deployed surface with an empty body, and it was the **controls** that made it legible:

```
bid · second-chance · questions · answer · saved-searches · create ....... 400   ← leaking
buy-now · retract · dismiss   (these three take no body at all) .......... 404   ← correct
```

Six leaking against three correct. The 400s **on their own would have read as ordinary validation**;
only the three routes that take no body showed that the surface was answering two different things.

Every `[FromBody]` parameter on the controller is nullable now, so binding always succeeds and the
switch always decides — all nine answer 404. 🩸 **`RespondToSecondChanceAsync` takes `bool?` rather
than defaulting to `false`**: silently reading a missing answer as "no, I decline" would throw away
somebody's claim on an item because a request lost its body, so it is refused after the switch has
spoken rather than defaulted before it.

⚠️ **What is NOT fixed, and why it is not a leak — settled with a control rather than argued.**
Deliberately malformed JSON (`not-json-at-all`, a wrong type, an unmapped property) still answers 400
on these routes. It is tempting to call that the same bug. It is not, because **every JSON-bodied route
on this API answers exactly the same way**:

```
POST /auth/login        (open, public)  + garbage ....... 400
POST /auth/forgot-password (open)       + garbage ....... 400
POST /auctions/…/bid    (DARK)          + garbage ....... 400   ← identical to the open ones
POST /api/v1/<absent route>             + garbage ....... 401
```

So a 400 there separates "a route that parses JSON" from "no route" — it does **not** separate a dark
auction route from an open lottery one, which is the only distinction the switch exists to hide. And
the existence of these endpoints was never secret: `/auction/[id]` is a deployed public page whose own
client bundle names them. The switch protects the auction **data**, not the fact that auctions are
being built.

### ④ The E2E — Ramin's, and it is unchanged

Not done, not doable here: §3l.4 is explicit that it must happen **on the surface, not through SQL**,
and it needs the surface open. It stays owed.

### ⑤ The switch — NOT flipped, deliberately

§3l.0 and §3l.7. `auctions_enabled` is still `false`. **A6 built the door and did not open it.**

### What else A6 shipped

- **The `/my-auctions` sidebar entry**, gated on the switch and fail-closed. 🎯 It rides the **switch**,
  not the viewer's own activity — a different rule from Deliveries directly above it, deliberately: a
  delivery is an errand that happens *to* you, so an entry before there is one leads nowhere, whereas a
  watchlist is somewhere you go to **start**. While dark, A5 left the page reachable only through the
  "Save this search" link on `/auctions`. `auctionsEnabled` now rides the existing
  `/api/marketplace/settings` endpoint — one more boolean on a route that already carries one, gating
  nothing (the .NET API asks the same row on every auction route).
- **`nav.myAuctions` × 22 locales**, copied from each locale's existing `auctions.mine.title` rather
  than invented — the same string, already translated by A5. `i18n:check`: 2594 keys, all in sync.
- **Four new contract tests**, each **mutation-tested**: the three auction buckets are independent; four
  different clients do not share an anonymous bucket (*and the same client is still limited* — without
  that half, a keying bug giving every request its own bucket would pass); a spoofed `X-Forwarded-For`
  cannot buy a fresh bucket; and the global ceiling clears three endgame polls plus a full bid budget.
  1232 tests green.

### ⏳ What A6 leaves

1. 🚨 **The switch.** Blocked on one real mainnet capture by a human. §7 has the conditions.
2. **The full E2E on the surface.** §3l.4.
3. **`BuyNowAsync` and `RespondToSecondChanceAsync` still hold a pooled connection across the wallet
   HTTP hop.** Same shape as the `BidAsync` defect above, half the severity (one connection, not two).
   Left because each wraps a money decision that wants an end-to-end run, which needs the surface open.
4. 🩸 **The auth rate limits were keyed platform-wide and are now keyed per client** — but nothing has
   ever exercised them at volume. The numbers (`login` 10, `register` 5, `forgot` 3 per minute per IP)
   were chosen for a **shared** bucket that turned out to be global; **per-IP they may now be too
   tight or too loose, and nobody has looked.** Worth a pass before the Telegram channel is used.
5. **A last read of `marketplace_settings` before the flip** (§3l.6). Read 2026-08-25 and unchanged
   from defaults: `address_days` 7, `ship_days` 7, `confirm_days` 30, `auction_max_days` 14,
   `auction_anti_snipe_secs` 300, `auction_second_chance_hours` 48, `auction_capture_max_attempts` 3.
   **Still nobody has reviewed these as product decisions** — they are the numbers strangers will live
   under.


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

## 3c. ⏳ Owed, and NOT by the lottery half

Listed apart so P2 does not absorb them by accident.

- ✅ **AD2 — DONE.** The control room, the escrow/fulfilment monitor and the auction console all
  shipped, and `escrow_wallet_accounting()` computes the §2.5 platform-owed / user-owed split. ⚠️ The
  wallets are **still absent from `SWEEP_ROLES` and must stay absent**: §2.5 named computing the
  platform's share as the precondition for a sweep, not the permission to run one. Building that sweep
  is its own phase. Still owed here: a product-lottery panel in `/admin/lotteries/[id]`, where the cash
  money panel does not apply, and the category manager. See §3i.
- **P4** — the announcement, and Ramin's own E2E.
- **A5–A6** — eBay parity, and the hardening pass that opens the switch. A1–A4 are done: the engine,
  the bidding surface, the listings and the money leg all ship dark.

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
| 🆕 **An assertion whose FAILURE branch has never run is a comment** | In plpgsql `text_array \|\| 'a sentence'` binds to `anyarray \|\| anyarray` → "malformed array literal", **on the failure path only**. P2's proof block had it: every assertion passed, the migration printed OK, and it was invisible until a deliberately-broken function was injected to watch the block fail. Cast every message `::text`. |
| 🆕 **`information_schema.columns` does not list a function's OUT parameters** | A1's proof asked it whether `spendable_balance_parts` had gained `auction_hold` and got 0/5 for a function that was correct. Use `pg_get_function_result`. |
| 🆕 **The `RETURNS TABLE` scope trap, a SECOND time** | A1's `auction_close_due` named OUT columns `auction_id` and `amount_sun`; both shadow real `auction_bids` columns → ambiguous **at runtime only**. Prefix every OUT column and alias every table in the body. |
| 🆕 **A UI change needs the WHOLE surface read back, not the bit you edited** | P2 suppressed the gold prize-pool block and reported it as the fix. There were FOUR money-shaped sections; the detail page had its own type badge, its own countdown label, a PRIZE DISTRIBUTION table saying "0.00 TRX" and a POOL SPLIT row saying "0%". All passed tsc, eslint, `next build`, 1226 tests and the SQL proof. |
| 🆕 **.NET dll markers need TWO different `strings` invocations** | SQL/user literals are UTF-16 in the `#US` heap (`strings -el`); CLASS names are UTF-8 in `#Strings` (plain `strings`). Carry a pre-existing symbol that must be >0 in BOTH dlls — it exposed two wrong probes in one session. |
| 🆕 **`RAISE EXCEPTION 'literal'::text` is a SYNTAX ERROR** | A RAISE format is a literal, not an expression, so the `::text` that the array-concat trap demands goes on the *interpolated argument* only. A4's first apply died on it and rolled back whole — which also proves plpgsql parses **every** branch of a DO block at creation, including the ones that never run. |
| 🆕 **A wallet's BALANCE is not a number you may present on its own** | An escrow wallet holds sellers' proceeds and buyers' refunds; showing the total with no split is the exact shape of an accidental sweep. And the split must be computed as `funded − provably paid out`, never as "legs booked and unpaid" — an escrow at `held` has booked nothing out and its whole amount is a stranger's. `game_wallet_accounting()` learned this the expensive way and its body still carries the comment. |
| 🆕 **A shared payout path can hardcode the thing that is about to stop being shared** | `SendLegAsync` read `role = 'lottery_escrow_wallet'` and took its currency from a `lotteries` join. Correct for every escrow that had ever existed; both silently wrong the moment an auction funded one — the first would have paid a seller out of the **other** product line's wallet, the second inserts NULL because `transactions.currency` is nullable. `tsc`, the build, 1228 tests and the SQL proof were all green. Only reading the path the NEW data travels finds these. |
| 🆕 **`webapp/scripts/deploy-web.sh` is tracked at mode 100644** | Every `git archive` extract lands it non-executable → `Permission denied`. Run `bash ./scripts/deploy-web.sh`. |
| 🆕 **A heredoc inside a heredoc over ssh yields NO output** | And if the script created rows first, they survive. A probe's teardown must not depend on the plumbing that created the fixture. Ship the script as a file, `tr -d '
'` on the way. |
| 🆕 **`psql -Atc "INSERT … RETURNING id"` returns the id AND `INSERT 0 1`** | The captured variable holds two lines and every later query fails on an invalid uuid. `\| head -1`. |
| 🆕 **Deleting a probe product needs `status='draft'` first** | `products_block_delete_when_live()` refuses a `listed` one, and under `--single-transaction` its RAISE rolls back deletes that already succeeded. |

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

### Owed by P1 — nothing
Everything on P1's list shipped: both wallets minted on mainnet, the draw fork, all five coin-moving
legs, the automatic re-draw, the replacement of M3's address-expiry arm, the wizard and the switch. The
one item that was outstanding when this section was first written — the day-1/3/6 reminder before a
forfeit — shipped as P1b (`5896618`) and was watched firing on the box (`2064c8f`).

### Owed by later phases
- ✅ **A2/A3 — DONE.** The bidding surface and the listings both shipped and were probed on
  production. ⚠️ The note that used to sit here — "A2 is where `REPLICA IDENTITY FULL` starts
  mattering" — turned out to be wrong in an instructive way: it is set and it is **not sufficient**,
  so there is no realtime anywhere in the auction surface. See §3f.
- ✅ **A4 — DONE.** The capture leg, the escrow arm and the second-chance cascade all shipped and were
  probed on production with a mutation test. ⚠️ The note that used to sit here — "it must book
  `amount_sun` the way P1 does, the pot MINUS a reserve" — turned out to be **wrong for an auction**,
  and instructively so: P1 subtracts a reserve because the sending wallet's whole balance IS the pot,
  whereas a bidder's wallet was made to keep a fee buffer back by `claim_auction_bid`. So an auction
  escrow's `amount_sun` is the hammer price **exactly**, which is still "what the wallet receives".
  See §3h.
- ✅ **AD2 — DONE.** Control room, escrow monitor, auction console, and the §2.5 wallet split. The
  SWEEP is deliberately NOT built — see §3i.
- ✅ **A5 — DONE.** Buy-It-Now, reserve UX, ratings, Q&A, the seller page and saved searches, all
  probed on production and mutation-tested three times. ⚠️ The note that used to sit here — "eBay parity
  and the hardening pass" as one line — understated it: A5 also **found and fixed a real A4 defect on
  the shared cascade path**, and its first probe went green while the bug was still there. See §3k.
- ✅ **A6 — DONE, except the switch. Record in §3m.** Three concurrency storms (the lock, the anti-snipe
  window, and Buy-It-Now racing a bid), three named rate-limit buckets with justified numbers, the
  three-count grant audit, and the `/my-auctions` sidebar entry. ⚠️ The note that used to sit here —
  "its four jobs can all be done before the mainnet capture run" — held, and A6 stopped exactly there.
  🩸 Two of its three biggest findings were **not** what it went looking for: a pooled DB connection
  held across the wallet HTTP hop (five concurrent bidders exhausted a ten-connection pool), and every
  anonymous caller on the platform sharing **one** rate-limit bucket. Both fixed.
- ⏸ **The switch itself.** One `UPDATE`. Blocked only on the mainnet capture run below.

### Not caused by this initiative, still true
- 🩸 **The whole site serves soft 404s.** `/lottery/<bogus>` and paths matching no route return
  **HTTP 200** with the not-found body, so a crawler can index invented URLs. Prime suspect is
  `webapp/proxy.ts`. A background task is queued; it is a middleware change with site-wide blast
  radius and deserves its own verification.
- ⚠️ `/transactions` and `/support` are absent from `protectedRoutes` for the same reason
  `/fulfilments` was. Pre-existing; deliberately not touched from inside a feature phase.
- 🚨 **The local `webapp/.env.local` points at the retired cloud project.** Ramin's environment,
  gitignored, left alone — but it is why local verification proves compilation only.
- 🟡 ⚠️ **Dust-sized fee payouts — ANSWERED for auctions, still open for lotteries.** A4 added a
  settlement FLOOR (`AuctionSettlementService.MinimumHammerSun`, ≈5 TRX on TRON at 10%): an auction
  whose commission would be smaller than the network fee reserve is refused at listing, and refused
  again at capture before a member's coin is taken. A lottery pot has no equivalent floor and the
  original incident stands: on 2026-08-18 a real lottery (`0eb42c84…`) drew
  on its own timer; the winner was paid, but both fee legs were 0.302 TRX against TRON's 0.5 TRX fee
  reserve, so they parked as STALLED with `warn` alerts. **The machinery behaved correctly** — it did
  not retry for ever and did not silently drop the coin. What is unanswered is a product question:
  what should happen to a fee smaller than the cost of sending it? Queued as its own task. Not caused
  by any marketplace phase, but it will recur on every small pot.

### 🆕 The auction half, and what can honestly be tested today

**Nothing, by a normal member — and that is deliberate.** `auctions_enabled` is `false`, so every
auction route answers 404 and `/auctions` renders an empty list.

**An admin bypasses the switch**, so the whole surface can be walked on production before it is
opened: sign in as `myclover.win@gmail.com`, go to `/create/auction`, list a real item, and the
public page, the price board, the bid box, the watch button and `/auctions` all work.

✅ **A4 REPLACES the warning that used to sit here.** It said: do not let a test auction close on
mainnet, because it would sit in `settling` with the winner's hold stranded and no way forward. That
was true and it is now false — an auction that closes captures the winner's payment, opens an escrow
and starts a fulfilment. **Letting one close is now the single most valuable thing anybody can do
with this feature**, because the capture is the one leg no human has ever run.

⚠️ **What to know before doing it, on mainnet, with real TRX:**
- The capture moves the **full hammer price** out of the winning bidder's own wallet. Two accounts are
  needed — the seller cannot bid (`own_auction` is refused in SQL).
- The opening price must be at least **~5 TRX** (the settlement floor); the wizard refuses less.
- The bidder's wallet needs the hammer price **plus** a 0.5 TRX fee reserve, which is what
  `claim_auction_bid` already makes them keep back.
- After it closes, the capture is attempted within **ten seconds**. Watch it with
  `pm2 logs clover-api | grep -i auction`, then check `escrows`, `fulfillments` and `/fulfilments`.
- From there it is the ordinary M3 fulfilment: address → ship → confirm, on `address_days` /
  `ship_days` / `confirm_days`. Shorten those settings first if a week is too slow, and put them back.

### Ramin's — and there IS something to test now

**The creator path is live and testable end to end**: `/create` → the third type tile → describe the
item and its shipping coverage → photos → publish. It sells tickets like any other lottery, and at
its end date the draw runs, the pot moves into the escrow wallet, and the winner is asked for an
address on `/fulfilments`.

✅ **And the BUYER path is live too, as of P2.** The lottery's page now shows the item itself, and a
member in a country the seller did not tick cannot buy a ticket at all — the button says so, and the
database refuses it even if the API is called directly. ⚠️ Worth knowing while testing: the gate reads
the ticket HOLDER's country, so gifting to somebody in an uncovered country is refused at the recipient
search box, not at payment. On mainnet, a real draw moves real TRX into
`TSnTrExwZP6XcCgyW9y1bXnpxzwbLHzKs1`. A small-value test lottery is the sensible first run.

⏱️ **The clocks are in days, so a full manual E2E takes a week** unless the deadlines are shortened.
`marketplace_settings.address_days` / `ship_days` / `confirm_days` are settings precisely so a test
can move at a sensible pace — and the reminder schedule (1/3/6) intersects with whatever window is
set, so shortening it does not break the forfeit guard. Put them back afterwards.
