-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace A5, step 2 of 2 — eBay parity: Buy-It-Now, ratings, Q&A, saved searches.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Run AFTER 20260824100000_a5_enum_labels.sql. This file's functions and proof block CAST the four
-- labels that file adds.
--
-- ── What makes A5 different from every phase before it ──────────────────────────────────────────
-- A1 → A4 were load-bearing: the auction cannot work without a hold engine, a bid box, a listing or
-- a capture. **Nothing here breaks if it is not built.** That changes the bar: the question is not
-- "does the money balance" but "does this make a stranger trust the listing". So the design rule for
-- the whole phase is *add no second answer to a question the machine has already answered*.
--
-- ── 🩸 Buy-It-Now is a CAPTURE, not a bid, and that is the whole design ─────────────────────────
-- The tempting shape is "a bid that happens to equal the Buy-It-Now price", routed through
-- `claim_auction_bid`. It is the wrong one. A bid reserves money and waits for a clock; a Buy-It-Now
-- ENDS the auction now and owes payment immediately. Routing it through the bidding path would mean
-- a SECOND way to close an auction, and closing is where every invariant in A1 and A4 lives.
--
-- `auction_buy_now()` below is `auction_second_chance_respond`'s accept arm, generalised — the same
-- proven sequence: read the chain balance OUTSIDE the transaction, take the auction's row lock then
-- the users', check affordability against `spendable_balance_sun` minus the fee buffer, write a
-- `bid_hold`, re-point `winner_id`/`winning_bid_sun`, mark a bid `won`, and STOP.
--
-- 🎯 **It transfers nothing.** `auction_settle_due()` picks the auction up on the next ten-second
-- tick, because its ONE condition is "a capture is owed while the claimant's own bid says `won`".
-- So A5 inherits the claim column, the three-outcome discipline (confirmed / refused / UNKNOWN), the
-- escrow born `held`, `fulfilment_open()` and the second-chance cascade — and writes no money-moving
-- code at all.
--
-- ── The four Buy-It-Now rules, which are PRODUCT decisions nobody had made ──────────────────────
--   1. **Does it survive the first bid?** eBay's rule, and A5 takes it: with no reserve the option
--      vanishes on the first bid; with a reserve it survives until the reserve is MET. The reasoning
--      is about expectation — before anyone has bid nobody is prejudiced by an instant sale, and a
--      bid below the reserve has not yet reached a price the seller agreed to accept, so the seller
--      keeps the option until the auction is genuinely on. Stated once, in `auction_buy_now`.
--   2. **Below the reserve is refused at LISTING**, by a schema CHECK rather than form validation —
--      a Buy-It-Now under the reserve makes the reserve meaningless.
--   3. **At or under the standing bid is refused at PURCHASE**, in SQL, under the row lock. Rule 1
--      already implies it (reserve ≤ buy-now, and a bid at or over the reserve closes the option),
--      but it is asserted anyway: an implication is not a guard, and this one sells somebody else's
--      standing bid out from under them.
--   4. **The settlement floor still binds.** `AuctionSettlementService.MinimumHammerSun()` (≈5 TRX
--      on TRON at 10%) is a C# calculation over the auction's SNAPSHOTTED commission, so it comes in
--      as a parameter and is refused here, under the lock, exactly as the opening price is at listing.
--
-- ── What else is in this file ───────────────────────────────────────────────────────────────────
--   * A defect found on the SHARED cascade path — see section 3. It predates A5 and A5's failure
--     path travels it.
--   * `marketplace_reviews` — the SUBJECTIVE layer on top of `seller_fulfilment_stats()`, keyed off
--     a `fulfillments` row and therefore shared by BOTH product lines with no branch.
--   * `auction_questions` — public Q&A, with an identity rule stated before it was built.
--   * `auction_saved_searches` — a bookmark, and only a bookmark.
--
-- Applied BY HAND on the box. Idempotent. Run with -v ON_ERROR_STOP=1 --single-transaction.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. the auction learns an instant price ═══════════════════════ */

ALTER TABLE public.auctions ADD COLUMN IF NOT EXISTS buy_now_price_sun bigint;

COMMENT ON COLUMN public.auctions.buy_now_price_sun IS
  'Marketplace A5: the price at which the item may be bought outright, ending the auction. NULL = no '
  'instant purchase. Whether the option is still OPEN is not this column — see auction_buy_now().';

-- 🩸 Rule 2, and it is a CHECK rather than a validator because a Buy-It-Now under the reserve makes
-- the reserve meaningless, and "meaningless" is a state the database should refuse rather than a
-- state a form should discourage. `>= start_price_sun` for the same reason one level down: a
-- Buy-It-Now under the opening price is an opening price nobody would ever bid.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.auctions'::regclass AND conname = 'auctions_buy_now_sane') THEN
    ALTER TABLE public.auctions ADD CONSTRAINT auctions_buy_now_sane CHECK (
      buy_now_price_sun IS NULL
      OR (buy_now_price_sun >= start_price_sun
          AND (reserve_price_sun IS NULL OR buy_now_price_sun >= reserve_price_sun))
    );
  END IF;
END $$;


/* ═══════════════════════ 2. buying it outright ═══════════════════════ */

-- 🩸 Every OUT column carries a `res_` prefix. The FIFTH time this initiative states it: a
-- `RETURNS TABLE` column is IN SCOPE inside the body, so an OUT column named `amount_sun` or
-- `outbid_user` shadows a real column on `auction_bids` / `auction_ledger` and Postgres refuses the
-- statement **at runtime only**, with "column reference … is ambiguous". Every table in the body is
-- aliased as well.
--
-- Returns a DECISION, never signalled by RAISE — rule 9. A RAISE rolls back the function's own
-- writes, and this one writes a hold before it decides anything is final.
CREATE OR REPLACE FUNCTION public.auction_buy_now(
  p_auction_id     uuid,
  p_user_id        uuid,
  p_chain_balance  bigint,            -- read OUTSIDE this transaction, the `claim_game_stakes` shape
  p_fee_buffer     bigint  DEFAULT 0,
  p_min_hammer_sun bigint  DEFAULT 0, -- AuctionSettlementService.MinimumHammerSun() for THIS auction
  p_settle_seconds integer DEFAULT 180
) RETURNS TABLE(
  res_outcome       text,
  res_amount_sun    bigint,
  res_available_sun bigint,
  res_outbid_user   uuid               -- whose coin just came free, so the caller can tell them
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_a      public.auctions%rowtype;
  v_status text;
  v_price  bigint;
  v_avail  bigint := 0;
  v_prev   uuid;
BEGIN
  SELECT * INTO v_a FROM public.auctions a WHERE a.id = p_auction_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'auction_gone'::text, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;

  IF v_a.buy_now_price_sun IS NULL THEN
    RETURN QUERY SELECT 'no_buy_now'::text, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;
  IF v_a.status <> 'live' THEN
    RETURN QUERY SELECT ('auction_not_live:' || v_a.status)::text, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;
  IF v_a.ends_at <= now() THEN
    RETURN QUERY SELECT 'auction_ended'::text, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;
  -- A seller buying their own item is shill bidding wearing a different hat, and A1 refused it in the
  -- database rather than in a route for exactly that reason. Same answer here.
  IF v_a.seller_id = p_user_id THEN
    RETURN QUERY SELECT 'own_auction'::text, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;

  SELECT u.status::text INTO v_status FROM public.users u WHERE u.id = p_user_id;
  IF v_status IS NULL THEN
    RETURN QUERY SELECT 'buyer_gone'::text, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;
  IF v_status IN ('banned','suspended') THEN
    RETURN QUERY SELECT 'account_blocked'::text, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;

  v_price := v_a.buy_now_price_sun;

  -- ── rule 1: does the option survive the first bid? ──────────────────────────────────────────
  -- 🎯 THE product decision of this phase, stated in one predicate so the board, the bid box and the
  -- purchase cannot disagree about it. No reserve ⇒ the first bid closes it. A reserve ⇒ it closes
  -- when the reserve is MET. `AuctionBoardService` restates this for display and says so; THIS is
  -- the one that decides.
  IF v_a.current_bid_sun IS NOT NULL
     AND (v_a.reserve_price_sun IS NULL OR v_a.current_bid_sun >= v_a.reserve_price_sun) THEN
    RETURN QUERY SELECT 'buy_now_closed'::text, v_price, 0::bigint, NULL::uuid; RETURN;
  END IF;

  -- ── rule 3: never sell under a standing bid ─────────────────────────────────────────────────
  -- Implied by rule 1 (the CHECK makes reserve ≤ buy-now, and a bid at or over the reserve already
  -- closed the option above) — asserted anyway, because an implication is not a guard and the thing
  -- it would let through is selling somebody's standing bid out from under them.
  IF v_a.current_bid_sun IS NOT NULL AND v_price <= v_a.current_bid_sun THEN
    RETURN QUERY SELECT ('board_moved:' || v_a.current_bid_sun)::text, v_price, 0::bigint, NULL::uuid; RETURN;
  END IF;

  -- ── rule 4: the settlement floor ────────────────────────────────────────────────────────────
  -- 🧮 Both escrow payout legs withhold a network fee reserve, so a hammer price whose commission is
  -- smaller than that reserve produces an escrow that can never be closed. Checked at listing (C#,
  -- `ValidateTerms`) and again HERE, because `commission_percent` is snapshotted per auction and an
  -- older listing may carry a percentage the listing-time calculation never saw.
  IF p_min_hammer_sun > 0 AND v_price < p_min_hammer_sun THEN
    RETURN QUERY SELECT ('below_settlement_floor:' || p_min_hammer_sun)::text, v_price, 0::bigint, NULL::uuid; RETURN;
  END IF;

  -- ── the money question ──────────────────────────────────────────────────────────────────────
  -- 🩸 Both affected users locked in ONE statement, ORDER BY id — A1's rule. Two statements in
  -- caller-dependent order is a deadlock between a buyer and the incumbent, and it would only ever
  -- appear under exactly the load an auction ending generates.
  PERFORM 1 FROM public.users u
   WHERE u.id IN (p_user_id, coalesce(v_a.current_bidder, p_user_id))
   ORDER BY u.id FOR UPDATE;

  -- The buyer's OWN live hold does not count against them: they may be the standing top bidder
  -- buying the item outright, in which case they are REPLACING that hold, not adding to it. Exactly
  -- `claim_auction_bid`'s add-back, for exactly its reason.
  v_avail := public.spendable_balance_sun(p_user_id, v_a.network::text, p_chain_balance, p_settle_seconds)
           - p_fee_buffer
           + coalesce((SELECT l.amount_sun FROM public.auction_ledger l
                        WHERE l.auction_id = p_auction_id AND l.user_id = p_user_id
                          AND l.kind = 'bid_hold' AND l.released_at IS NULL), 0);

  IF v_avail < v_price THEN
    RETURN QUERY SELECT 'insufficient'::text, v_price, greatest(v_avail, 0), NULL::uuid; RETURN;
  END IF;

  -- ── the writes ──────────────────────────────────────────────────────────────────────────────
  v_prev := v_a.current_bidder;

  -- Order matters, and it is A1's. The buyer's own previous hold is released FIRST so the partial
  -- unique index `auction_ledger_one_live_hold` does not refuse the replacement; a DIFFERENT
  -- bidder's hold is released AFTER the new one exists, because until then nobody is holding the
  -- item and a crash between the two would leave a claimant whose money is not reserved.
  UPDATE public.auction_ledger l
     SET released_at = now(), note = coalesce(l.note,'') || ' [replaced by a Buy-It-Now]'
   WHERE l.auction_id = p_auction_id AND l.user_id = p_user_id
     AND l.kind = 'bid_hold' AND l.released_at IS NULL;

  INSERT INTO public.auction_ledger (auction_id, user_id, kind, amount_sun, network, note)
  VALUES (p_auction_id, p_user_id, 'bid_hold', v_price, v_a.network, 'Held against a Buy-It-Now purchase');

  IF v_prev IS NOT NULL AND v_prev <> p_user_id THEN
    UPDATE public.auction_ledger l
       SET released_at = now(), note = coalesce(l.note,'') || ' [outbid by a Buy-It-Now]'
     WHERE l.auction_id = p_auction_id AND l.user_id = v_prev
       AND l.kind = 'bid_hold' AND l.released_at IS NULL;
  END IF;

  -- 🩸 The standing bids go `outbid`, NEVER `lost`, and that is not cosmetic. If the buyer's capture
  -- fails, `auction_offer_next_runner_up()` cascades the item down the book — and it reads exactly
  -- `status = 'outbid'`. Marking these `lost` would silently make a Buy-It-Now the one way to close
  -- an auction that cannot recover from a default. It is also simply true: they were outbid, by
  -- somebody who paid the seller's asking price.
  UPDATE public.auction_bids b SET status = 'outbid'
   WHERE b.auction_id = p_auction_id AND b.status = 'active';

  -- 🎯 `won` — the ONE line that puts this auction into `auction_settle_due()`. `max_sun = amount_sun`
  -- because a Buy-It-Now authorises exactly the asking price: there is no ceiling to bid up to.
  INSERT INTO public.auction_bids (auction_id, bidder_id, amount_sun, max_sun, kind, status)
  VALUES (p_auction_id, p_user_id, v_price, v_price, 'manual', 'won');

  -- `settling`, a winner, and a stopped clock. It does NOT transfer anything — see the header.
  -- `current_bid_sun`/`current_bidder` move too, so the page's one price expression
  -- (`current_bid_sun ?? start_price_sun`) shows the sale price rather than the last losing bid, and
  -- so `auctions_top_is_a_pair` still holds.
  UPDATE public.auctions x
     SET status          = 'settling',
         current_bid_sun = v_price,
         current_bidder  = p_user_id,
         winner_id       = p_user_id,
         winning_bid_sun = v_price,
         ended_at        = now(),
         updated_at      = now()
   WHERE x.id = p_auction_id;

  PERFORM public.fulfilment_notify(v_a.seller_id, 'auction_bought_now',
    'Your item has been bought outright',
    'A buyer took your Buy-It-Now price, so the auction has ended early. We are collecting their '
    || 'payment now — you will be asked to post the item once it settles.',
    jsonb_build_object('auction_id', p_auction_id, 'amount_sun', v_price));

  -- ── the invariant, asserted before commit ───────────────────────────────────────────────────
  -- A1's invariant, unchanged: exactly one live hold on this auction, and it belongs to the person
  -- who now owes the money. Everything above is written to make this true; this is what refuses to
  -- commit if it is not.
  IF (SELECT count(*) FROM public.auction_ledger l
       WHERE l.auction_id = p_auction_id AND l.kind = 'bid_hold' AND l.released_at IS NULL) <> 1
  OR NOT EXISTS (SELECT 1 FROM public.auction_ledger l
                  WHERE l.auction_id = p_auction_id AND l.kind = 'bid_hold' AND l.released_at IS NULL
                    AND l.user_id = p_user_id) THEN
    RAISE EXCEPTION 'A5 invariant broken on auction %: after a Buy-It-Now the single live hold must be the buyer''s', p_auction_id
      USING ERRCODE = 'internal_error';
  END IF;

  RETURN QUERY SELECT 'ok'::text, v_price, greatest(v_avail - v_price, 0),
                      CASE WHEN v_prev IS DISTINCT FROM p_user_id THEN v_prev ELSE NULL END;
END $$;

COMMENT ON FUNCTION public.auction_buy_now(uuid, uuid, bigint, bigint, bigint, integer) IS
  'Marketplace A5: buy the item outright. Takes a hold, marks a bid `won` and sets `settling` — and '
  'transfers NOTHING: A4''s auction_settle_due() collects on the next tick. Returns a decision.';


/* ═══════════════════════ 3. 🩸 a defect on the shared cascade path ═══════════════════════ */
--
-- Found by reading the path A5's NEW data travels, which is rule 12 of this initiative — not by
-- reading A5's diff. A Buy-It-Now that cannot be captured cascades through
-- `auction_offer_next_runner_up()`, so A5 read it, and it has a hole that predates A5.
--
-- **The hole.** `auction_capture_failed()` marks only the defaulter's `won` bid `lost`. But a bidder
-- accumulates an `outbid` row every time they raise their own ceiling — which A1's own header calls
-- "the most common thing a serious bidder does" — so a defaulting winner who bid twice still has an
-- `outbid` row on the auction. `auction_offer_next_runner_up()` selects the best `outbid` bid whose
-- owner has no `auction_second_chances` row, and a fresh defaulter has none. **So the item could be
-- offered straight back to the person who had just failed to pay for it**, seconds after being
-- struck for failing to pay for it.
--
-- **The fix, and why it is this one.** Exclude any bidder who holds a `lost` bid on this auction.
-- `lost` is set in exactly three places: here on the defaulter's `won` row (`auction_capture_failed`),
-- on the terminal unsold arm below, and by `auction_close_due`'s reserve-not-met arm — and the last
-- two are terminal states after which nothing is offered at all. So "has a `lost` bid here" means
-- precisely "has already been refused on this auction", which is the condition that should have been
-- tested. A strike row would have been the other candidate and is WRONG: `auction_capture_failed`
-- can be called with `p_strike = false` (a platform-side refusal, such as the dust floor), and
-- re-offering that buyer the same item at the same price would fail the same way.
--
-- Everything else in this function is byte-for-byte A4's. Restated in full because
-- CREATE OR REPLACE is a whole-body replacement and a diff-shaped edit here would be a body nobody
-- can read against the original.
CREATE OR REPLACE FUNCTION public.auction_offer_next_runner_up(p_auction_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_a     public.auctions%rowtype;
  v_bid   record;
  v_offer bigint;
  v_hours int := public.marketplace_settings_int('auction_second_chance_hours', 48);
BEGIN
  SELECT * INTO v_a FROM public.auctions a WHERE a.id = p_auction_id;
  IF NOT FOUND THEN RETURN 'auction_gone'; END IF;

  -- The best standing underbid whose owner has never been asked. `outbid` only: `retracted` walked
  -- away on purpose, `lost` was already refused or already asked, `won` is the claimant we are
  -- replacing, and `active` cannot exist on a closed auction.
  SELECT b.id, b.bidder_id, b.max_sun INTO v_bid
    FROM public.auction_bids b
    JOIN public.users u ON u.id = b.bidder_id
   WHERE b.auction_id = p_auction_id
     AND b.status = 'outbid'
     AND u.status::text NOT IN ('banned','suspended')
     AND NOT EXISTS (SELECT 1 FROM public.auction_second_chances s
                      WHERE s.auction_id = p_auction_id AND s.user_id = b.bidder_id)
     -- 🩸 A5: and they must not already have been refused HERE. See this section's header — without
     -- this line the item can be offered back to the bidder whose capture has just failed, because
     -- their earlier ceiling-raise left an `outbid` row behind.
     AND NOT EXISTS (SELECT 1 FROM public.auction_bids l
                      WHERE l.auction_id = p_auction_id AND l.bidder_id = b.bidder_id
                        AND l.status = 'lost')
   ORDER BY b.max_sun DESC, b.created_at ASC
   LIMIT 1;

  IF FOUND THEN
    -- 🩸 `least`: their authorised maximum is what they said they would pay, the last hammer price is
    -- what the item actually made, and neither may be exceeded. It also makes a cascade monotonically
    -- non-increasing — an item cannot get more expensive as it runs out of buyers.
    v_offer := least(v_bid.max_sun, v_a.winning_bid_sun);

    -- The reserve still binds. A seller who set a floor did not agree to sell below it just because
    -- the winner defaulted, and offering under it would be the platform making a promise the seller
    -- never made.
    IF v_a.reserve_price_sun IS NULL OR v_offer >= v_a.reserve_price_sun THEN
      INSERT INTO public.auction_second_chances
        (auction_id, bid_id, user_id, amount_sun, network, due_at)
      VALUES (p_auction_id, v_bid.id, v_bid.bidder_id, v_offer, v_a.network,
              now() + make_interval(hours => v_hours));

      PERFORM public.fulfilment_notify(v_bid.bidder_id, 'auction_second_chance',
        'The item is yours if you still want it',
        'The winning bidder could not complete their payment, so this auction is being offered to you '
        || 'at your own maximum bid. You have ' || v_hours || ' hours to accept.',
        jsonb_build_object('auction_id', p_auction_id, 'amount_sun', v_offer, 'due_hours', v_hours));

      RETURN 'second_chance_offered';
    END IF;
    -- Below the reserve: everyone under this bidder is too, so the cascade is over.
  END IF;

  -- 🎯 Nobody left. The auction is unsold, EVERY remaining hold is released, and the product goes
  -- back to `draft` so the seller can relist it. Leaving it `listed` would leave an item advertised
  -- with no auction behind it.
  PERFORM public.release_auction_hold(p_auction_id, NULL);
  UPDATE public.auction_bids b SET status = 'lost'
   WHERE b.auction_id = p_auction_id AND b.status IN ('active','outbid');
  UPDATE public.auctions x
     SET status = 'unsold', winner_id = NULL, winning_bid_sun = NULL,
         ended_at = coalesce(x.ended_at, now()), updated_at = now()
   WHERE x.id = p_auction_id;
  UPDATE public.products p SET status = 'draft', updated_at = now()
   WHERE p.id = v_a.product_id AND p.status = 'listed';

  PERFORM public.fulfilment_notify(v_a.seller_id, 'auction_ended',
    'Your auction did not complete',
    'The winning bidder could not pay and no other bidder took the item, so it is yours again. '
    || 'You can list it a second time whenever you like.',
    jsonb_build_object('auction_id', p_auction_id));

  RETURN 'unsold_no_runner_up';
END $$;

COMMENT ON FUNCTION public.auction_offer_next_runner_up(uuid) IS
  'Marketplace A4 (amended by A5): offer the item to the best underbidder who has never been asked '
  'AND has not already been refused on this auction, at least(their max, the last hammer price). No '
  'eligible bidder ⇒ unsold, every hold released, the product back to draft. THE CALLER MUST ALREADY '
  'HOLD THE AUCTION ROW LOCK.';


/* ═══════════════════════ 4. ratings — the subjective layer ═══════════════════════ */
--
-- 🩸 **A review keys off a `fulfillments` row, and only a `confirmed` or `cash_settled` one.** A
-- rating from somebody who never received anything is not a rating. One per fulfilment, enforced by
-- a UNIQUE constraint rather than by the API, because a rating that can be left twice is a campaign.
--
-- 🎯 **`marketplace_`, not `auction_`.** A fulfilment is opened by BOTH product lines — a
-- product-prize lottery (P1) and an auction (A4) reach the identical M3 core — so a rating table
-- scoped to auctions would have forced the lottery half to grow a second one. This is §2.3's rule
-- ("one fulfilment core") applied to the trust layer.
--
-- ⚠️ **It does NOT replace `seller_fulfilment_stats()`.** That function is the OBJECTIVE record —
-- delivered, failed, disputed-lost, strikes, in-flight — and it has been on the auction board since
-- M4. Stars sit on top of it. P2's `hasTrackRecord()` scar is why: a brand-new seller and a seller
-- who failed everything both read `0`, so an empty five-star row is an accusation the data does not
-- support. Whatever the UI renders for an unrated seller must be a neutral first-item line.

CREATE TABLE IF NOT EXISTS public.marketplace_reviews (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 🎯 UNIQUE, and this is the whole "one per transaction" rule. RESTRICT because the fulfilment is
  -- the evidence that the rating was earned.
  fulfilment_id uuid NOT NULL UNIQUE REFERENCES public.fulfillments(id) ON DELETE RESTRICT,
  -- Denormalised so the stats read is one index scan rather than a join per seller on every card.
  -- Neither can drift: `fulfillments` never rewrites either column, and the writer asserts both.
  seller_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  rater_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,

  stars         smallint NOT NULL,
  -- Optional. A star with no words is a perfectly good review and the commonest kind.
  body          text,
  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT marketplace_reviews_stars_chk CHECK (stars BETWEEN 1 AND 5),
  CONSTRAINT marketplace_reviews_body_len  CHECK (body IS NULL OR length(body) <= 1000),
  -- Nobody rates themselves. It cannot happen through the writer, and it is refused here as well
  -- because a seller who won their own product lottery is a shape the platform does not forbid.
  CONSTRAINT marketplace_reviews_not_self  CHECK (seller_id <> rater_id)
);

CREATE INDEX IF NOT EXISTS marketplace_reviews_seller_idx
  ON public.marketplace_reviews (seller_id, created_at DESC);

COMMENT ON TABLE public.marketplace_reviews IS
  'Marketplace A5: one buyer rating per delivered fulfilment, for BOTH product lines. The subjective '
  'layer ON TOP of seller_fulfilment_stats() — never a replacement for it.';


-- The writer. A decision, never a RAISE.
CREATE OR REPLACE FUNCTION public.marketplace_review_leave(
  p_fulfilment_id uuid,
  p_actor         uuid,
  p_stars         smallint,
  p_body          text DEFAULT NULL
) RETURNS TABLE(res_outcome text, res_review_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_f  public.fulfillments%rowtype;
  v_id uuid;
BEGIN
  IF p_stars IS NULL OR p_stars < 1 OR p_stars > 5 THEN
    RETURN QUERY SELECT 'bad_stars'::text, NULL::uuid; RETURN;
  END IF;

  SELECT * INTO v_f FROM public.fulfillments f WHERE f.id = p_fulfilment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'fulfilment_gone'::text, NULL::uuid; RETURN;
  END IF;

  -- 🩸 The BUYER rates the SELLER, one direction only. eBay stopped letting sellers rate buyers
  -- because a seller's rating of a buyer is retaliation for an honest bad review, and this platform
  -- has an arbitration path (M4) for the seller's side of a bad delivery instead.
  IF v_f.winner_id <> p_actor THEN
    RETURN QUERY SELECT 'not_the_buyer'::text, NULL::uuid; RETURN;
  END IF;

  -- 🎯 Only a delivery that ENDED WELL. `failed` is already in the objective record as a failure;
  -- `disputed` is M4's to rule on and a star rating must not pre-empt an arbiter. `cash_settled`
  -- counts because the winner did receive what they chose to receive.
  IF v_f.status NOT IN ('confirmed','cash_settled') THEN
    RETURN QUERY SELECT ('not_deliverable:' || v_f.status)::text, NULL::uuid; RETURN;
  END IF;

  IF v_f.seller_id = p_actor THEN
    RETURN QUERY SELECT 'own_fulfilment'::text, NULL::uuid; RETURN;
  END IF;

  -- The UNIQUE constraint is the gate; this is the message. Reported rather than raised so a double
  -- submit reads as "you already rated this" instead of a 500.
  SELECT r.id INTO v_id FROM public.marketplace_reviews r WHERE r.fulfilment_id = p_fulfilment_id;
  IF FOUND THEN
    RETURN QUERY SELECT 'already_reviewed'::text, v_id; RETURN;
  END IF;

  INSERT INTO public.marketplace_reviews (fulfilment_id, seller_id, rater_id, stars, body)
  VALUES (p_fulfilment_id, v_f.seller_id, p_actor, p_stars,
          nullif(btrim(coalesce(p_body, '')), ''))
  RETURNING id INTO v_id;

  PERFORM public.fulfilment_notify(v_f.seller_id, 'marketplace_review',
    'A buyer has rated a delivery',
    'Somebody you sent an item to has left you a rating. It shows on your profile and on every '
    || 'listing you have open.',
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'stars', p_stars));

  RETURN QUERY SELECT 'ok'::text, v_id;
END $$;

COMMENT ON FUNCTION public.marketplace_review_leave(uuid, uuid, smallint, text) IS
  'Marketplace A5: the buyer rates the seller, once per fulfilment, only on confirmed/cash_settled. '
  'Returns a decision — the UNIQUE constraint is the gate, this is the sentence.';


-- The read. Deliberately the same SHAPE as `seller_fulfilment_stats()` so the two sit side by side.
--
-- 🩸 `res_` on every OUT column: `stars` and `count` would both shadow, and `avg` is a function name.
CREATE OR REPLACE FUNCTION public.seller_review_stats(p_seller uuid)
RETURNS TABLE(
  res_count   bigint,
  res_average numeric,     -- NULL when there are none. NOT 0 — see below.
  res_five    bigint,
  res_four    bigint,
  res_three   bigint,
  res_two     bigint,
  res_one     bigint,
  res_latest  timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  -- 🎯 `avg()` over an empty set is NULL, and that is kept rather than coalesced to 0. A seller with
  -- no reviews and a seller rated 0 are different facts, and 0 is not even a rating this table can
  -- hold (stars are 1–5). The UI's job is to render the NULL as "no ratings yet"; coalescing here
  -- would hand it a number that looks like the worst possible score.
  SELECT count(*),
         round(avg(r.stars), 2),
         count(*) FILTER (WHERE r.stars = 5),
         count(*) FILTER (WHERE r.stars = 4),
         count(*) FILTER (WHERE r.stars = 3),
         count(*) FILTER (WHERE r.stars = 2),
         count(*) FILTER (WHERE r.stars = 1),
         max(r.created_at)
    FROM public.marketplace_reviews r
   WHERE r.seller_id = p_seller;
$fn$;

COMMENT ON FUNCTION public.seller_review_stats(uuid) IS
  'Marketplace A5: a seller''s star record, computed on read. The SUBJECTIVE companion to '
  'seller_fulfilment_stats() — shown beside it, never instead of it. NULL average = no ratings.';


/* ═══════════════════════ 5. public Q&A on a listing ═══════════════════════ */
--
-- ── 🩸 The identity rule, decided BEFORE this was built ─────────────────────────────────────────
-- A2 made bidders permanently anonymous — "Bidder 2", per auction, meaningless anywhere else —
-- because naming losers alongside what they were willing to pay puts somebody's budget on an indexed
-- page for ever. A Q&A that showed a username beside a question, on a page that also shows the bid
-- history, would undo that in one step: the reader aligns the two lists.
--
-- 🎯 **So a question is attributed to NOBODY, publicly — not even a sequence number.** The asker
-- sees their own (`is_you`); the seller answering sees no name either, because a seller who could
-- name the asker could align it against the board exactly as a stranger could, and answering a
-- question has never needed to know who asked. An operator can see who asked, through the admin
-- panel, which is where accountability for abuse belongs.
--
-- ── 🩸 A question is PRIVATE until it is answered ───────────────────────────────────────────────
-- The second product decision, and it does three jobs at once: the seller controls what appears on
-- their listing, an unanswered question cannot be used to publish anything on somebody else's page,
-- and a spam question that is never answered is never seen by anybody but the seller. Answering
-- publishes the question and the answer together, as a pair; dismissing resolves it and it stays
-- private for ever.
--
-- ── Moderation is the EXISTING rails ────────────────────────────────────────────────────────────
-- `platform_settings.comment_moderation` — block_links / blocked_domains / blocked_words — applied
-- by `CommentModeration.FindFirstViolation` in the API before the body ever reaches this table. That
-- C# class is a literal port of `lib/admin/comment-moderation.ts` reading the same settings row, so
-- there is one answer to "what may a stranger post" and one place an operator edits it. It is
-- deliberately NOT re-implemented in SQL: a third copy is a third thing to keep in step.

CREATE TABLE IF NOT EXISTS public.auction_questions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auction_id  uuid NOT NULL REFERENCES public.auctions(id) ON DELETE RESTRICT,
  -- Stored, and never projected to anybody but an operator. See the identity rule above.
  asker_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,

  body        text NOT NULL,
  answer      text,

  --   pending   — the seller has it; NOBODY else can see it
  --   answered  — the pair is public on the listing
  --   dismissed — the seller declined to answer; it stays private for ever
  status      text NOT NULL DEFAULT 'pending',
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,

  CONSTRAINT auction_questions_status_chk CHECK (status IN ('pending','answered','dismissed')),
  CONSTRAINT auction_questions_body_len   CHECK (btrim(body) <> '' AND length(body) <= 500),
  CONSTRAINT auction_questions_answer_len CHECK (answer IS NULL OR length(answer) <= 1000),
  -- An answered question HAS an answer, and nothing else does. The pair shape
  -- `auction_second_chances_responded` uses, for its reason: a status that can disagree with the
  -- data beside it is a status nobody can trust.
  CONSTRAINT auction_questions_answer_pair CHECK ((status = 'answered') = (answer IS NOT NULL)),
  CONSTRAINT auction_questions_resolved    CHECK ((status = 'pending') = (resolved_at IS NULL))
);

-- The listing's public read: answered questions, oldest first.
CREATE INDEX IF NOT EXISTS auction_questions_public_idx
  ON public.auction_questions (auction_id, created_at)
  WHERE status = 'answered';

-- The seller's inbox, and the flood check below.
CREATE INDEX IF NOT EXISTS auction_questions_pending_idx
  ON public.auction_questions (auction_id, created_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS auction_questions_asker_idx
  ON public.auction_questions (asker_id, created_at DESC);

COMMENT ON TABLE public.auction_questions IS
  'Marketplace A5: a question about a listing. PRIVATE until the seller answers; the answer publishes '
  'the pair. The asker is never named to anybody but an operator — A2''s bidder anonymity would '
  'otherwise be undone by aligning a name against the bid board.';


CREATE OR REPLACE FUNCTION public.auction_question_ask(
  p_auction_id uuid,
  p_user_id    uuid,
  p_body       text
) RETURNS TABLE(res_outcome text, res_question_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_a      public.auctions%rowtype;
  v_status text;
  v_body   text := btrim(coalesce(p_body, ''));
  v_id     uuid;
BEGIN
  IF v_body = '' OR length(v_body) > 500 THEN
    RETURN QUERY SELECT 'bad_body'::text, NULL::uuid; RETURN;
  END IF;

  SELECT * INTO v_a FROM public.auctions a WHERE a.id = p_auction_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'auction_gone'::text, NULL::uuid; RETURN;
  END IF;
  -- Only while there is still something to decide. A question about an auction that has already
  -- closed cannot change anybody's mind, and it would arrive after the seller stopped looking.
  IF v_a.status NOT IN ('scheduled','live') THEN
    RETURN QUERY SELECT ('auction_not_open:' || v_a.status)::text, NULL::uuid; RETURN;
  END IF;
  IF v_a.seller_id = p_user_id THEN
    RETURN QUERY SELECT 'own_auction'::text, NULL::uuid; RETURN;
  END IF;

  SELECT u.status::text INTO v_status FROM public.users u WHERE u.id = p_user_id;
  IF v_status IS NULL THEN
    RETURN QUERY SELECT 'asker_gone'::text, NULL::uuid; RETURN;
  END IF;
  IF v_status IN ('banned','suspended') THEN
    RETURN QUERY SELECT 'account_blocked'::text, NULL::uuid; RETURN;
  END IF;

  -- 🩸 The flood check, and it counts PENDING rather than total. A member who asks, is answered and
  -- asks again is having a conversation; a member with three unanswered questions on one listing is
  -- filling somebody's inbox. Counting total questions would punish the first behaviour to prevent
  -- the second. The platform-wide rate limiter covers the rest.
  IF (SELECT count(*) FROM public.auction_questions q
       WHERE q.auction_id = p_auction_id AND q.asker_id = p_user_id AND q.status = 'pending') >= 3 THEN
    RETURN QUERY SELECT 'too_many_pending'::text, NULL::uuid; RETURN;
  END IF;

  INSERT INTO public.auction_questions (auction_id, asker_id, body)
  VALUES (p_auction_id, p_user_id, v_body)
  RETURNING id INTO v_id;

  -- 🩸 The seller is told, and the notification carries NO name — the identity rule applies to the
  -- notification exactly as it applies to the page.
  PERFORM public.fulfilment_notify(v_a.seller_id, 'auction_question',
    'Somebody asked about your listing',
    'A buyer has a question about the item you have up for auction. Answering publishes the question '
    || 'and your answer on the listing; you can also dismiss it.',
    jsonb_build_object('auction_id', p_auction_id, 'question_id', v_id));

  RETURN QUERY SELECT 'ok'::text, v_id;
END $$;

COMMENT ON FUNCTION public.auction_question_ask(uuid, uuid, text) IS
  'Marketplace A5: ask the seller about a live listing. The question is PRIVATE until answered. '
  'At most three unanswered per member per auction. Moderation runs in the API, before this.';


CREATE OR REPLACE FUNCTION public.auction_question_answer(
  p_question_id uuid,
  p_seller_id   uuid,
  p_answer      text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_q      public.auction_questions%rowtype;
  v_seller uuid;
  v_ans    text := btrim(coalesce(p_answer, ''));
BEGIN
  IF v_ans = '' OR length(v_ans) > 1000 THEN RETURN 'bad_body'; END IF;

  SELECT * INTO v_q FROM public.auction_questions q WHERE q.id = p_question_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'question_gone'; END IF;
  IF v_q.status <> 'pending' THEN RETURN 'already_resolved:' || v_q.status; END IF;

  SELECT a.seller_id INTO v_seller FROM public.auctions a WHERE a.id = v_q.auction_id;
  IF v_seller IS DISTINCT FROM p_seller_id THEN RETURN 'not_the_seller'; END IF;

  UPDATE public.auction_questions q
     SET answer = v_ans, status = 'answered', resolved_at = now()
   WHERE q.id = p_question_id;

  -- 🎯 This is the moment the asker's words become public, so the person who wrote them is told.
  PERFORM public.fulfilment_notify(v_q.asker_id, 'auction_answered',
    'The seller answered your question',
    'Your question and the seller''s answer are now shown on the listing. Your name is not.',
    jsonb_build_object('auction_id', v_q.auction_id, 'question_id', p_question_id));

  RETURN 'ok';
END $$;

COMMENT ON FUNCTION public.auction_question_answer(uuid, uuid, text) IS
  'Marketplace A5: the seller answers, and THAT is what publishes the question/answer pair.';


CREATE OR REPLACE FUNCTION public.auction_question_dismiss(p_question_id uuid, p_seller_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_q      public.auction_questions%rowtype;
  v_seller uuid;
BEGIN
  SELECT * INTO v_q FROM public.auction_questions q WHERE q.id = p_question_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'question_gone'; END IF;
  IF v_q.status <> 'pending' THEN RETURN 'already_resolved:' || v_q.status; END IF;

  SELECT a.seller_id INTO v_seller FROM public.auctions a WHERE a.id = v_q.auction_id;
  IF v_seller IS DISTINCT FROM p_seller_id THEN RETURN 'not_the_seller'; END IF;

  -- No notification. A dismissed question was never public and telling somebody "your question was
  -- ignored" is a worse experience than silence, which is what they already have on every other
  -- platform. The asker's own view shows it as closed.
  UPDATE public.auction_questions q
     SET status = 'dismissed', resolved_at = now()
   WHERE q.id = p_question_id;

  RETURN 'ok';
END $$;

COMMENT ON FUNCTION public.auction_question_dismiss(uuid, uuid) IS
  'Marketplace A5: the seller declines to answer. The question stays private for ever.';


/* ═══════════════════════ 6. saved searches ═══════════════════════ */
--
-- A BOOKMARK, and only a bookmark. It reserves nothing, obliges nobody and notifies no one — there
-- is deliberately no "email me when something matches", because that is a sweeper, a digest and a
-- delivery preference, and bolting it onto a table is how a feature ends up half-built. Written down
-- here so the next reader knows it was a decision rather than an omission.
--
-- `ON DELETE CASCADE` on both, matching `auction_watchers` (A3): every other foreign key in this
-- initiative is RESTRICT because it points at somebody's promise. A bookmark is not a promise.

CREATE TABLE IF NOT EXISTS public.auction_saved_searches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  label         text NOT NULL,

  -- The query, as its PARTS rather than as a URL. A stored URL would carry a locale prefix and a
  -- page number, and it would break the day the route changed; parts can be re-rendered into
  -- whatever the listing page looks like next year.
  q             text,
  category_slug text,
  sort          text NOT NULL DEFAULT 'ending',

  created_at    timestamptz NOT NULL DEFAULT now(),

  -- The same closed set `AuctionBoardService.AuctionSort` resolves. A sort is a NAME, never a column.
  CONSTRAINT auction_saved_searches_sort_chk CHECK (sort IN ('ending','new','price','price_high')),
  CONSTRAINT auction_saved_searches_label_len CHECK (btrim(label) <> '' AND length(label) <= 80),
  CONSTRAINT auction_saved_searches_q_len     CHECK (q IS NULL OR length(q) <= 120)
);

-- Saving the same search twice is not two searches. The expression mirrors what the API normalises
-- (empty → NULL), so a saved "" and a saved NULL cannot become two rows that render identically.
CREATE UNIQUE INDEX IF NOT EXISTS auction_saved_searches_one_per_query
  ON public.auction_saved_searches (user_id, coalesce(q, ''), coalesce(category_slug, ''), sort);

CREATE INDEX IF NOT EXISTS auction_saved_searches_user_idx
  ON public.auction_saved_searches (user_id, created_at DESC);

COMMENT ON TABLE public.auction_saved_searches IS
  'Marketplace A5: a member''s saved auction search, stored as PARTS. A bookmark — it notifies '
  'nobody, on purpose.';


/* ═══════════════════════ 7. the closed door is the GRANT ═══════════════════════ */
--
-- Rule 6. `pg_default_acl` grants ALL on every new table and EXECUTE on every new function to
-- anon/authenticated, so these REVOKEs are load-bearing rather than decorative — and the proof block
-- verifies all three counts (table, column, function EXECUTE) rather than trusting that they ran.

ALTER TABLE public.marketplace_reviews     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auction_questions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auction_saved_searches  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketplace_reviews    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.auction_questions      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.auction_saved_searches FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.marketplace_reviews    TO service_role;
GRANT ALL ON TABLE public.auction_questions      TO service_role;
GRANT ALL ON TABLE public.auction_saved_searches TO service_role;

REVOKE ALL ON FUNCTION public.auction_buy_now(uuid, uuid, bigint, bigint, bigint, integer)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.marketplace_review_leave(uuid, uuid, smallint, text)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.seller_review_stats(uuid)                                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_question_ask(uuid, uuid, text)                        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_question_answer(uuid, uuid, text)                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_question_dismiss(uuid, uuid)                          FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.auction_buy_now(uuid, uuid, bigint, bigint, bigint, integer)  TO service_role;
GRANT EXECUTE ON FUNCTION public.marketplace_review_leave(uuid, uuid, smallint, text)          TO service_role;
GRANT EXECUTE ON FUNCTION public.seller_review_stats(uuid)                                     TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_question_ask(uuid, uuid, text)                        TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_question_answer(uuid, uuid, text)                     TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_question_dismiss(uuid, uuid)                          TO service_role;

-- `auction_offer_next_runner_up` was replaced above; CREATE OR REPLACE keeps the existing ACL, but
-- it is restated so this file's grant posture can be read without opening A4's.
REVOKE ALL ON FUNCTION public.auction_offer_next_runner_up(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auction_offer_next_runner_up(uuid) TO service_role;


/* ═══════════════════════ 8. prove it ═══════════════════════ */
--
-- 🩸 Every INTERPOLATED value is cast `::text`. In plpgsql `text_array || 'a sentence'` binds to
-- `anyarray || anyarray` and dies with "malformed array literal" — **on the failure path only**, so
-- an assertion whose failure branch has never run is a comment. P2 shipped exactly that.
--
-- ⚠️ But the cast goes on the ARGUMENT, never on the format string: `RAISE EXCEPTION 'msg'::text` is
-- a parse error, because a RAISE format is a literal and not an expression. A4's first apply died on
-- exactly that — which is the useful half of the story, since it proves plpgsql parses every branch
-- of this block at creation time even though only the passing ones ever execute.
DO $$
DECLARE
  v_bad  text[] := ARRAY[]::text[];
  v_n    integer;
  v_txt  text;
BEGIN
  /* 1. the Buy-It-Now column and its CHECK ────────────────────────────────────────────────── */
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'auctions'
                    AND column_name = 'buy_now_price_sun') THEN
    v_bad := v_bad || 'auctions.buy_now_price_sun is missing'::text;
  END IF;

  SELECT pg_get_constraintdef(c.oid) INTO v_txt
    FROM pg_constraint c
   WHERE c.conrelid = 'public.auctions'::regclass AND c.conname = 'auctions_buy_now_sane';
  IF v_txt IS NULL THEN
    v_bad := v_bad || 'auctions_buy_now_sane is absent'::text;
  ELSIF v_txt NOT LIKE '%reserve_price_sun%' OR v_txt NOT LIKE '%start_price_sun%' THEN
    -- Rule 2 lives in this constraint. A version that only compared against the opening price would
    -- let a Buy-It-Now sit under the reserve, which makes the reserve meaningless.
    v_bad := v_bad || ('auctions_buy_now_sane does not bind BOTH floors — ' || v_txt)::text;
  END IF;

  /* 2. the six functions exist, with the signatures the API calls ──────────────────────────── */
  FOR v_txt IN
    SELECT x FROM unnest(ARRAY[
      'auction_buy_now(uuid,uuid,bigint,bigint,bigint,integer)',
      'marketplace_review_leave(uuid,uuid,smallint,text)',
      'seller_review_stats(uuid)',
      'auction_question_ask(uuid,uuid,text)',
      'auction_question_answer(uuid,uuid,text)',
      'auction_question_dismiss(uuid,uuid)'
    ]) x
  LOOP
    IF to_regprocedure('public.' || v_txt) IS NULL THEN
      v_bad := v_bad || ('function missing: ' || v_txt)::text;
    END IF;
  END LOOP;

  /* 3. 🩸 the cascade fix is REALLY in the live body ───────────────────────────────────────── */
  -- Asserted on `prosrc`, not on "the file ran". A CREATE OR REPLACE that silently kept an older
  -- body — because somebody re-applied A4 afterwards, which is exactly the kind of thing that
  -- happens on a box with no migration table — would leave the defect in place with every other
  -- check in this block still green.
  SELECT p.prosrc INTO v_txt FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'auction_offer_next_runner_up';
  IF v_txt IS NULL THEN
    v_bad := v_bad || 'auction_offer_next_runner_up is missing entirely'::text;
  ELSIF v_txt NOT LIKE '%l.status = ''lost''%' THEN
    v_bad := v_bad || 'auction_offer_next_runner_up still re-offers to a defaulter (the A5 exclusion is absent)'::text;
  END IF;

  /* 4. the three grant counts (rule 6), all of them ────────────────────────────────────────── */
  SELECT count(*) INTO v_n FROM information_schema.table_privileges
   WHERE table_schema = 'public'
     AND table_name IN ('marketplace_reviews','auction_questions','auction_saved_searches')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n <> 0 THEN v_bad := v_bad || ('browser roles hold ' || v_n || ' TABLE privileges')::text; END IF;

  SELECT count(*) INTO v_n FROM information_schema.column_privileges
   WHERE table_schema = 'public'
     AND table_name IN ('marketplace_reviews','auction_questions','auction_saved_searches')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n <> 0 THEN v_bad := v_bad || ('browser roles hold ' || v_n || ' COLUMN privileges')::text; END IF;

  -- 🩸 The one the other two miss. `pg_default_acl` grants EXECUTE on every new function to
  -- anon/authenticated, and a table REVOKE does nothing about it.
  SELECT count(*) INTO v_n
    FROM pg_proc p
    JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public'
     AND p.proname IN ('auction_buy_now','marketplace_review_leave','seller_review_stats',
                       'auction_question_ask','auction_question_answer','auction_question_dismiss',
                       'auction_offer_next_runner_up')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_n <> 0 THEN v_bad := v_bad || (v_n || ' of A5''s functions are EXECUTEable by a browser role')::text; END IF;

  /* 5. RLS on all three ────────────────────────────────────────────────────────────────────── */
  SELECT count(*) INTO v_n FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE ns.nspname = 'public'
     AND c.relname IN ('marketplace_reviews','auction_questions','auction_saved_searches')
     AND c.relrowsecurity;
  IF v_n <> 3 THEN v_bad := v_bad || ('RLS is enabled on only ' || v_n || ' of 3 new tables')::text; END IF;

  /* 6. the four notification labels this file CASTS ────────────────────────────────────────── */
  -- Cast for real, because by now step 1 has committed and a cast is the only thing that proves the
  -- label is usable rather than merely present in the catalog.
  PERFORM 'auction_bought_now'::public.notification_type,
          'auction_question'::public.notification_type,
          'auction_answered'::public.notification_type,
          'marketplace_review'::public.notification_type;

  /* 7. the review's UNIQUE — the whole "one per transaction" rule ──────────────────────────── */
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.marketplace_reviews'::regclass
       AND c.contype = 'u'
       AND pg_get_constraintdef(c.oid) LIKE '%fulfilment_id%'
  ) THEN
    v_bad := v_bad || 'marketplace_reviews has no UNIQUE on fulfilment_id — a rating could be left twice'::text;
  END IF;

  /* 8. the saved-search uniqueness expression ──────────────────────────────────────────────── */
  SELECT pg_get_indexdef(i.indexrelid) INTO v_txt
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
   WHERE c.relname = 'auction_saved_searches_one_per_query';
  IF v_txt IS NULL OR v_txt NOT LIKE '%COALESCE%' THEN
    v_bad := v_bad || 'auction_saved_searches_one_per_query is absent or does not coalesce — "" and NULL would be two rows'::text;
  END IF;

  IF array_length(v_bad, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'A5 step 2 FAILED: %', array_to_string(v_bad, ' | ')::text;
  END IF;

  RAISE NOTICE 'A5 step 2 OK: buy_now column + CHECK, 6 functions, the cascade fix is in the live body, 3 tables closed to the browser, 4 labels castable.';
END $$;
