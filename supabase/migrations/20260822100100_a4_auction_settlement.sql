-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace A4, step 2 of 2 — CAPTURE + SETTLEMENT.
-- The leg that collects the winner's payment and hands the item to the M3/M4 fulfilment core.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- ⚠️  Run `20260822100000_a4_enum_labels.sql` FIRST. This file's proof block sends notifications
--     through `fulfilment_notify`, which casts `notification_type` labels that file adds.
--
-- ── What was broken before this file ─────────────────────────────────────────────────────────────
-- A1 gave an auction a hold engine and a clock. A2 gave it a face. A3 gave it a listing. Then
-- `auction_close_due()` stamps `status = 'settling'`, names a winner, keeps their hold — and stops.
-- `AuctionService.CloseDueAsync` tells the winner "we will ask the seller to ship it once payment
-- settles". **Nothing made that sentence true.** A buyer, a seller and a reserved balance were all
-- left with no way forward, which is the entire reason `auctions_enabled` is still false.
--
-- ── The shape, and why each piece is where it is ─────────────────────────────────────────────────
--
--   auction_close_due()            A1 · status → settling, winner named, hold KEPT
--        ↓
--   auction_settle_due()           HERE · "who still owes money" — read by AuctionSettlementService
--        ↓
--   AuctionSettlementService       .NET · claim-row-first, then winner's wallet → auction escrow
--        ↓ the chain confirms
--   auction_capture_confirmed()    HERE · release the hold, book capture+commission, OPEN THE ESCROW,
--                                         auction → sold, fulfilment_open() — one transaction
--        ↓
--   M3/M4                          unchanged · address → ship → confirm → release/compensate/dispute
--
--   …and when the capture cannot be taken:
--
--   auction_capture_failed()       HERE · release the hold, strike, and OFFER THE RUNNER-UP
--        ↓
--   auction_second_chance_respond()  HERE · accept re-points the auction and re-enters the capture
--   auction_second_chance_expire()   HERE · silence cascades to the next runner-up, then `unsold`
--
-- ── 🩸 The five decisions in this file that are not obvious ──────────────────────────────────────
--
-- 1. **THE CLAIM IS ON THE AUCTION, NOT ON AN ESCROW ROW.** P1's product lottery writes its escrow
--    first and uses `escrows.fund_transaction_id` as the gate, because the coin it escrows is
--    already the platform's. An auction capture takes coin out of a MEMBER's wallet, and it can be
--    refused — by the wallet service, by the chain, or by a wallet that was drained between the last
--    bid and the clock. An escrow written before that answer is a promise about money nobody holds,
--    and — worse — it would be a promise naming a specific beneficiary, which a second-chance offer
--    then has to rewrite. So `auctions.capture_transaction_id` is the gate (the
--    `game_matches.collect_tx_id` shape, which is this platform's only other member → platform
--    collect), and **the escrow is born `held`, at confirmation, when the coin is genuinely there.**
--
-- 2. **A capture is owed while the claimant's own bid still says `won`.** That single condition is
--    what `auction_settle_due()` tests, and it is why nothing else needs a flag: a failed capture
--    marks the bid `lost` and the work disappears; an accepted second chance marks the new bidder's
--    bid `won` and it reappears. The invariant lives in the data rather than in a status nobody can
--    read off a row.
--
-- 3. **The hold is released at CONFIRMATION, never at broadcast.** Until the transfer is in a block
--    the winner's chain balance still shows the coin; releasing earlier lets them spend it twice,
--    releasing later strands money they no longer have. Exactly `GameEscrowService.ConfirmAsync`'s
--    loser-side asymmetry, and the reason A1 deliberately kept the hold at `settling`.
--
-- 4. **A second chance is an OFFER, not a fallback.** A1 established that only the TOP bidder ever
--    holds funds, so the runner-up's coin was never reserved. They can decline it, ignore it, or
--    fail to fund it. Accepting is therefore a money action of its own: it re-reads their chain
--    balance and takes a fresh hold before the auction is re-pointed at them.
--
-- 5. **The offer price is `least(their max, what the item last sold for)`.** Their authorised
--    maximum is what they told the platform they would pay; the last hammer price is what the item
--    actually made. Charging more than either would be inventing a price nobody agreed to, and the
--    `least` makes a cascade of second chances monotonically non-increasing — an item cannot get
--    more expensive as it runs out of buyers.
--
-- ── What this file deliberately does NOT do ──────────────────────────────────────────────────────
-- It does not touch `fulfilment_open`, `escrow_settlement_audit`, `fulfilment_expire_deadlines`,
-- `dispute_rule` or any other M3/M4 function. They were read off the live database on 2026-08-22 and
-- every one of them keys on `escrows.id` / `fulfillments.escrow_id` alone, with no join to
-- `lotteries` anywhere. §2.3's "one fulfilment core, two consumers" is not a plan here — it is a
-- measured property, and the correct amount of work to make it hold for an auction is none.
--
-- It also does not flip `auctions_enabled`. That is A6's, after the hardening pass.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260822100100_a4_auction_settlement.sql
--
-- Idempotent.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. escrows learn their second consumer ═══════════════════════ */

-- M3 wrote `source_kind text NOT NULL DEFAULT 'lottery' CHECK (source_kind IN ('lottery'))` and said
-- in a comment: "A4 adds 'auction' here and its own id column; stating the arm explicitly now means
-- the day it does, every query that forgot to filter breaks loudly." This is that day.

ALTER TABLE public.escrows
  ADD COLUMN IF NOT EXISTS auction_id uuid REFERENCES public.auctions(id) ON DELETE RESTRICT;

COMMENT ON COLUMN public.escrows.auction_id IS
  'Marketplace A4: the auction whose winner funded this escrow. Mutually exclusive with lottery_id — '
  'see escrows_source_arm.';

-- The kind. Widened rather than dropped, so a third consumer still has to come here and say so.
ALTER TABLE public.escrows DROP CONSTRAINT IF EXISTS escrows_source_kind_check;
ALTER TABLE public.escrows ADD CONSTRAINT escrows_source_kind_check
  CHECK (source_kind IN ('lottery','auction'));

-- 🎯 A REAL XOR, not two independent NOT NULLs. `source_kind` and the id column that backs it must
-- agree, and the other arm must be empty: an escrow carrying both a lottery and an auction is a pot
-- with two owners, and every settlement query would silently pick whichever it joined first.
ALTER TABLE public.escrows DROP CONSTRAINT IF EXISTS escrows_source_arm;
ALTER TABLE public.escrows ADD CONSTRAINT escrows_source_arm CHECK (
     (source_kind = 'lottery' AND lottery_id IS NOT NULL AND auction_id IS NULL)
  OR (source_kind = 'auction' AND auction_id IS NOT NULL AND lottery_id IS NULL)
);

-- 🩸 THE index that makes a re-entered capture idempotent rather than a second escrow over the same
-- sale. It mirrors `escrows_lottery_key` exactly, and the mirror is the point: the reconciler's
-- confirm path can be re-entered by a duplicate tick, a restart or a second API instance, and
-- without this the second entry would open a second escrow, a second fulfilment and a second payout
-- against one capture.
CREATE UNIQUE INDEX IF NOT EXISTS escrows_auction_key ON public.escrows (auction_id)
  WHERE auction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS escrows_auction_idx ON public.escrows (auction_id, created_at DESC)
  WHERE auction_id IS NOT NULL;


/* ═══════════════════════ 2. a strike must point at its evidence ═══════════════════════ */

-- Rule 11 of this initiative: **evidence is a ROW, never a counter.** M4 wrote `marketplace_strikes`
-- with a `dispute_id` and a `fulfilment_id` and said out loud why: "an operator asking 'why does this
-- seller have three strikes?' has to be able to read the three disputes that produced them."
--
-- A4 mints the first strike that has NEITHER — a bidder who authorised money the platform could not
-- then take has no dispute and no fulfilment, because nothing was ever delivered to argue about. A
-- strike with three NULL references is exactly the unauditable counter that rule forbids, so the
-- auction it came from is recorded.
ALTER TABLE public.marketplace_strikes
  ADD COLUMN IF NOT EXISTS auction_id uuid REFERENCES public.auctions(id) ON DELETE SET NULL;

-- One capture-failure strike per auction per member. A retry loop that struck somebody once a minute
-- would turn a transient wallet problem into a permanent reputation.
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_strikes_auction_key
  ON public.marketplace_strikes (auction_id, user_id) WHERE auction_id IS NOT NULL;

COMMENT ON COLUMN public.marketplace_strikes.auction_id IS
  'Marketplace A4: the auction a capture-failure strike came from. A strike with no dispute AND no '
  'fulfilment would be an unauditable counter — see rule 11.';


/* ═══════════════════════ 3. the auction learns to owe money ═══════════════════════ */

-- 🩸 The claim row's anchor. Conditionally written under the auction's own lock BEFORE anything is
-- broadcast, and read by every later attempt: after it is set, nothing sends this capture again.
-- Cleared ONLY on an answer that proves nothing moved — the wallet service refusing, or the chain
-- reporting a revert. Never on a timeout, never on an ambiguous broadcast. See
-- `AuctionSettlementService` for the three-way discipline.
ALTER TABLE public.auctions
  ADD COLUMN IF NOT EXISTS capture_transaction_id uuid REFERENCES public.transactions(id) ON DELETE SET NULL;

-- How many times the platform has tried to take money for this auction. A capture that can be
-- refused deterministically — a drained wallet, a missing wallet on the chain — would otherwise be
-- retried every ten seconds for ever, and every retry is a wallet-service round trip.
ALTER TABLE public.auctions
  ADD COLUMN IF NOT EXISTS capture_attempts integer NOT NULL DEFAULT 0;

-- The last thing that went wrong, in the operator's words rather than a code. Shown in /admin, and
-- the reason an auction sitting in `settling` can be explained without reading a log.
ALTER TABLE public.auctions
  ADD COLUMN IF NOT EXISTS capture_error text;

ALTER TABLE public.auctions DROP CONSTRAINT IF EXISTS auctions_capture_attempts_sane;
ALTER TABLE public.auctions ADD CONSTRAINT auctions_capture_attempts_sane
  CHECK (capture_attempts >= 0);

COMMENT ON COLUMN public.auctions.capture_transaction_id IS
  'Marketplace A4: the in-flight winner→escrow capture. Written BEFORE the transfer and cleared only '
  'on proof that nothing moved. This column is the double-spend gate.';


/* ═══════════════════════ 4. the second chance ═══════════════════════ */

-- A table rather than three columns on `auctions`, for rule 11's reason: a cascade can offer the
-- item to several people in turn, and "who was asked, for how much, and what did they say" is a
-- history no set of columns on the auction can hold. It is also what stops the cascade looping —
-- eligibility is "has no row here", which is a fact rather than a counter.
CREATE TABLE IF NOT EXISTS public.auction_second_chances (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auction_id   uuid NOT NULL REFERENCES public.auctions(id)     ON DELETE RESTRICT,
  -- The bid that earned the offer. RESTRICT: it is the evidence for the price.
  bid_id       uuid NOT NULL REFERENCES public.auction_bids(id) ON DELETE RESTRICT,
  user_id      uuid NOT NULL REFERENCES public.users(id)        ON DELETE RESTRICT,

  -- What they are being asked to pay: least(their authorised max, the last hammer price).
  amount_sun   bigint NOT NULL,
  network      varchar(32) NOT NULL,

  --   offered   — waiting on them
  --   accepted  — they said yes and a hold was taken; the capture path owns it now
  --   declined  — they said no
  --   expired   — they said nothing before due_at
  --   failed    — they accepted and the capture could not be taken anyway
  status       text NOT NULL DEFAULT 'offered',
  due_at       timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,

  CONSTRAINT auction_second_chances_status_chk
    CHECK (status IN ('offered','accepted','declined','expired','failed')),
  CONSTRAINT auction_second_chances_amount_pos CHECK (amount_sun > 0),
  -- A resolved offer says when. An `offered` one must not.
  CONSTRAINT auction_second_chances_responded
    CHECK ((status = 'offered') = (responded_at IS NULL))
);

-- 🎯 One offer per member per auction, EVER — not one live one. This is the cascade's terminator:
-- eligibility for an offer is "no row here", so a member who declined cannot be asked again, and a
-- loop that kept re-offering the same underbidder is impossible rather than merely unlikely.
CREATE UNIQUE INDEX IF NOT EXISTS auction_second_chances_one_per_user
  ON public.auction_second_chances (auction_id, user_id);

-- And one LIVE offer per auction. Two people holding a live claim on one physical object is the
-- shape `auctions_one_live_per_product` refuses one level up.
CREATE UNIQUE INDEX IF NOT EXISTS auction_second_chances_one_live
  ON public.auction_second_chances (auction_id) WHERE status = 'offered';

-- The expiry sweep's read.
CREATE INDEX IF NOT EXISTS auction_second_chances_due_idx
  ON public.auction_second_chances (due_at) WHERE status = 'offered';
CREATE INDEX IF NOT EXISTS auction_second_chances_user_idx
  ON public.auction_second_chances (user_id, created_at DESC);

COMMENT ON TABLE public.auction_second_chances IS
  'Marketplace A4: the item offered to an underbidder after the winner could not pay. An OFFER — '
  'only the top bidder ever held funds (A1), so this asks for money that was never reserved.';

ALTER TABLE public.auction_second_chances REPLICA IDENTITY FULL;


/* ═══════════════════════ 5. settings ═══════════════════════ */

-- Rule 3: snapshotted where it matters (`due_at` is stamped onto the offer row, so an operator
-- editing this knob cannot shorten a deadline somebody is already living under).
UPDATE public.platform_settings
   SET value = value
             || jsonb_build_object('auction_second_chance_hours',
                  coalesce(value -> 'auction_second_chance_hours', to_jsonb(48)))
             || jsonb_build_object('auction_capture_max_attempts',
                  coalesce(value -> 'auction_capture_max_attempts', to_jsonb(3)))
 WHERE key = 'marketplace_settings';


/* ═══════════════════════ 6. what still owes money ═══════════════════════ */

-- 🩸 Every OUT column carries a `res_` prefix. THIRD time this initiative states it: a `RETURNS
-- TABLE` column is IN SCOPE inside the body, so an OUT column named `auction_id`, `amount_sun`,
-- `network` or `product_id` shadows a real column on `auctions` / `auction_bids` / `escrows` and
-- Postgres refuses the statement — **at runtime only**, with "column reference … is ambiguous".
-- A1 shipped `auction_close_due` with that bug and the deploy probe found it. Every table in the
-- body is aliased as well.
CREATE OR REPLACE FUNCTION public.auction_settle_due()
RETURNS TABLE(
  res_auction_id  uuid,
  res_winner_id   uuid,
  res_amount_sun  bigint,
  res_network     text,
  res_product_id  uuid,
  res_seller_id   uuid,
  res_commission  integer,
  res_attempts    integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT a.id, a.winner_id, a.winning_bid_sun, a.network::text,
         a.product_id, a.seller_id, a.commission_percent, a.capture_attempts
    FROM public.auctions a
   WHERE a.status = 'settling'
     -- Nothing in flight. The claim column is the gate; a row that has one is the reconciler's.
     AND a.capture_transaction_id IS NULL
     AND a.winner_id IS NOT NULL
     AND a.winning_bid_sun IS NOT NULL
     -- 🎯 THE condition, and the reason no extra flag exists. A capture is owed exactly while the
     -- auction's named claimant still has a bid that says `won`. A failed capture marks it `lost`
     -- and this row vanishes; an accepted second chance marks the new bidder's `won` and it comes
     -- back. The invariant is readable off the data instead of trusted to a status field.
     AND EXISTS (SELECT 1 FROM public.auction_bids b
                  WHERE b.auction_id = a.id AND b.bidder_id = a.winner_id AND b.status = 'won')
     -- A live offer means we are waiting on a human, not on a transfer.
     AND NOT EXISTS (SELECT 1 FROM public.auction_second_chances s
                      WHERE s.auction_id = a.id AND s.status = 'offered')
   ORDER BY a.ended_at
   LIMIT 50
$$;

COMMENT ON FUNCTION public.auction_settle_due() IS
  'Marketplace A4: every auction whose winner still owes payment and has nothing in flight. Read by '
  'AuctionSettlementService once per sweeper tick.';


/* ═══════════════════════ 7. offering the item to the next underbidder ═══════════════════════ */

-- Shared by all three paths that can reach it — a failed capture, a decline, an expiry — so the
-- rule about who may be asked and for how much is stated exactly once.
--
-- ⚠️ THE CALLER MUST ALREADY HOLD THE AUCTION'S ROW LOCK. Not defensive: every caller here reaches
-- this after `SELECT … FOR UPDATE`, and taking the lock again inside would make the ordering between
-- `auctions` and `users` caller-dependent, which is the deadlock A1's `claim_auction_bid` header
-- warns about.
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
   ORDER BY b.max_sun DESC, b.created_at ASC
   LIMIT 1;

  IF FOUND THEN
    -- 🩸 `least`, and the reason is in the header: their authorised maximum is what they said they
    -- would pay, the last hammer price is what the item actually made, and neither may be exceeded.
    -- It also makes a cascade monotonically non-increasing — an item cannot get more expensive as it
    -- runs out of buyers.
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
  'Marketplace A4: offer the item to the best underbidder who has never been asked, at '
  'least(their max, the last hammer price). No eligible bidder ⇒ unsold, every hold released, the '
  'product back to draft. THE CALLER MUST ALREADY HOLD THE AUCTION ROW LOCK.';


/* ═══════════════════════ 8. the capture confirmed ═══════════════════════ */

-- The one moment in the whole marketplace where coin has provably moved out of a member's wallet.
-- Everything that must be true afterwards is written HERE, in one transaction, because the failure
-- mode of splitting it is an escrow with no fulfilment or a hold nothing releases.
CREATE OR REPLACE FUNCTION public.auction_capture_confirmed(p_auction_id uuid, p_tx_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_a        public.auctions%rowtype;
  v_escrow   uuid;
  v_fee      bigint;
  v_seller   bigint;
BEGIN
  SELECT * INTO v_a FROM public.auctions a WHERE a.id = p_auction_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'auction % not found', p_auction_id USING ERRCODE = 'no_data_found';
  END IF;

  -- Idempotent by the escrow, not by a flag. A duplicate reconcile tick, a restart mid-confirm or a
  -- second API instance all land here; `escrows_auction_key` is UNIQUE, so the first one through
  -- owns it and the rest read back what it wrote.
  SELECT e.id INTO v_escrow FROM public.escrows e WHERE e.auction_id = p_auction_id;
  IF FOUND THEN RETURN v_escrow; END IF;

  IF v_a.status <> 'settling' THEN
    RAISE EXCEPTION 'auction % is % — a capture confirms only on a settling auction', p_auction_id, v_a.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_a.winner_id IS NULL OR v_a.winning_bid_sun IS NULL THEN
    RAISE EXCEPTION 'auction % has no claimant — refusing to book a capture against nobody', p_auction_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- ── the split. Read off the AUCTION ROW, never `fee_settings` ───────────────────────────────
  -- Rule 3 of this initiative. `commission_percent` was snapshotted when the auction was created
  -- precisely so an operator editing the fee console cannot change the terms of a sale that has
  -- already happened — and this is the exact line where using the live value would do it.
  v_fee    := v_a.winning_bid_sun * v_a.commission_percent / 100;
  -- The remainder, so the two sum EXACTLY. `escrows_shares_sum` demands it, and computing both by
  -- percentage is how integer division loses a sun and the constraint fires.
  v_seller := v_a.winning_bid_sun - v_fee;

  -- ── the money rows ──────────────────────────────────────────────────────────────────────────
  -- 🩸 The hold is released HERE and nowhere earlier. Until this transfer was in a block the
  -- winner's chain balance still showed the coin; releasing at broadcast would have let them spend
  -- it twice. `GameEscrowService.ConfirmAsync` releases the loser's stake on exactly this line.
  PERFORM public.release_auction_hold(p_auction_id, NULL);

  INSERT INTO public.auction_ledger (auction_id, user_id, kind, amount_sun, network, transaction_id, note)
  VALUES (p_auction_id, v_a.winner_id, 'capture', v_a.winning_bid_sun, v_a.network, p_tx_id,
          'Winning bid captured into the auction escrow wallet');

  -- The platform's cut, booked at capture rather than at payout, because THIS is when the amount
  -- becomes a fact. It is paid out of the escrow later by M3's `escrow_release` leg.
  IF v_fee > 0 THEN
    INSERT INTO public.auction_ledger (auction_id, user_id, kind, amount_sun, network, transaction_id, note)
    VALUES (p_auction_id, NULL, 'commission', v_fee, v_a.network, p_tx_id,
            'Platform commission at ' || v_a.commission_percent || '%');
  END IF;

  -- ── the escrow, born `held` ─────────────────────────────────────────────────────────────────
  -- Not `funding`. A product lottery's escrow opens at `funding` because its transfer is still in
  -- the air; this one is only reached BECAUSE the chain confirmed. An auction escrow that spent a
  -- moment at `funding` would be a lie the audit would have to be taught to forgive.
  INSERT INTO public.escrows
    (source_kind, auction_id, product_id, seller_id, beneficiary_id, network,
     amount_sun, seller_share_sun, platform_fee_sun, status, fund_transaction_id, funded_at)
  VALUES
    ('auction', p_auction_id, v_a.product_id, v_a.seller_id, v_a.winner_id, v_a.network,
     v_a.winning_bid_sun, v_seller, v_fee, 'held', p_tx_id, now())
  RETURNING id INTO v_escrow;

  -- ── the auction is done ─────────────────────────────────────────────────────────────────────
  UPDATE public.auctions x
     SET status = 'sold', capture_error = NULL, updated_at = now()
   WHERE x.id = p_auction_id;

  -- 🩸 `archived`, and this is a real guard rather than tidiness. `auctions_one_live_per_product`
  -- only covers scheduled|live|ended|settling, so moving to `sold` FREES the product — and a seller
  -- could list the same physical object again while its fulfilment was still running, owing it to
  -- two people. The product is gone; the row should say so.
  UPDATE public.products p SET status = 'archived', updated_at = now()
   WHERE p.id = v_a.product_id;

  -- ── and the fulfilment core takes over, unchanged ───────────────────────────────────────────
  -- The entire point of §2.3. `fulfilment_open` reads `escrows` and nothing else, so from this line
  -- the auction is indistinguishable from a product lottery: address, shipping, confirmation,
  -- dispute, compensation, every deadline and every reminder.
  PERFORM public.fulfilment_open(v_escrow);

  PERFORM public.fulfilment_notify(v_a.winner_id, 'auction_payment_taken',
    'Your payment has settled',
    'We have taken your winning bid and it is held in escrow until the item reaches you. '
    || 'Tell us where to send it.',
    jsonb_build_object('auction_id', p_auction_id, 'escrow_id', v_escrow,
                       'amount_sun', v_a.winning_bid_sun));

  PERFORM public.fulfilment_notify(v_a.seller_id, 'auction_payment_taken',
    'Your item has sold and the money is in escrow',
    'The buyer has paid. As soon as they give us their address you can post it — the escrow is '
    || 'released to you once they confirm it arrived.',
    jsonb_build_object('auction_id', p_auction_id, 'escrow_id', v_escrow,
                       'amount_sun', v_seller));

  RETURN v_escrow;
END $$;

COMMENT ON FUNCTION public.auction_capture_confirmed(uuid, uuid) IS
  'Marketplace A4: the chain confirmed the winner→escrow capture. Releases the hold, books capture + '
  'commission, opens a `held` escrow and hands it to fulfilment_open(). Idempotent by escrows_auction_key.';


/* ═══════════════════════ 9. the capture failed ═══════════════════════ */

-- ⚠️ Called ONLY on proof that nothing moved: the wallet service answered and refused, or the chain
-- reported a revert. An unknown outcome — a timeout, a lost reply — must NOT come here, because
-- releasing the hold and re-offering the item while a transfer may still land is how one auction
-- takes money from two people. `AuctionSettlementService` enforces that distinction.
CREATE OR REPLACE FUNCTION public.auction_capture_failed(
  p_auction_id uuid,
  p_reason     text,
  p_strike     boolean DEFAULT true
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_a      public.auctions%rowtype;
  v_loser  uuid;
BEGIN
  SELECT * INTO v_a FROM public.auctions a WHERE a.id = p_auction_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'auction_gone'; END IF;
  IF v_a.status <> 'settling' THEN
    -- 🩸 A decision is RETURNED, never signalled by RAISE. Rule 9: a RAISE would roll back this
    -- function's own writes, and P1b paid for that with a deferral that undid the deadline extension
    -- it had just made.
    RETURN 'not_settling:' || v_a.status;
  END IF;

  v_loser := v_a.winner_id;

  -- Their coin is free again. Nothing moved, so nothing is owed — and a hold nothing releases is
  -- indistinguishable from having taken the money (`GameRecoverySweeper`'s rule).
  IF v_loser IS NOT NULL THEN
    PERFORM public.release_auction_hold(p_auction_id, v_loser);

    -- 🎯 The bid goes `lost`, and THAT is what withdraws the capture from `auction_settle_due()`.
    -- No separate flag, no status juggling: the condition the reader tests is the condition this
    -- line changes.
    UPDATE public.auction_bids b SET status = 'lost'
     WHERE b.auction_id = p_auction_id AND b.bidder_id = v_loser AND b.status = 'won';

    IF p_strike THEN
      INSERT INTO public.marketplace_strikes (user_id, auction_id, reason)
      VALUES (v_loser, p_auction_id,
              'Won an auction and the authorised payment could not be taken: ' || coalesce(p_reason, 'unknown'))
      ON CONFLICT (auction_id, user_id) WHERE auction_id IS NOT NULL DO NOTHING;
    END IF;

    PERFORM public.fulfilment_notify(v_loser, 'auction_payment_failed',
      'We could not take your payment',
      'You won this auction, but the payment you authorised could not be collected from your wallet, '
      || 'so the item has been offered to another bidder. Nothing was charged.',
      jsonb_build_object('auction_id', p_auction_id, 'reason', coalesce(p_reason, 'unknown')));
  END IF;

  -- The claim is released so a second chance can take a NEW one. The failed transaction row stays
  -- exactly where it is: it is the audit trail for an attempt that was made and refused.
  UPDATE public.auctions x
     SET capture_transaction_id = NULL,
         capture_error = left(coalesce(p_reason, 'unknown'), 500),
         updated_at = now()
   WHERE x.id = p_auction_id;

  RETURN public.auction_offer_next_runner_up(p_auction_id);
END $$;

COMMENT ON FUNCTION public.auction_capture_failed(uuid, text, boolean) IS
  'Marketplace A4: the capture provably did not happen. Releases the hold, marks the bid lost, '
  'strikes the defaulter and cascades to the next underbidder. NEVER call on an unknown outcome.';


/* ═══════════════════════ 10. answering a second chance ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.auction_second_chance_respond(
  p_auction_id     uuid,
  p_user_id        uuid,
  p_accept         boolean,
  p_chain_balance  bigint DEFAULT 0,
  p_fee_buffer     bigint DEFAULT 0,
  p_settle_seconds integer DEFAULT 180
) RETURNS TABLE(res_outcome text, res_amount_sun bigint, res_available_sun bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_a     public.auctions%rowtype;
  v_o     public.auction_second_chances%rowtype;
  v_avail bigint;
BEGIN
  SELECT * INTO v_a FROM public.auctions a WHERE a.id = p_auction_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'auction_gone'::text, 0::bigint, 0::bigint; RETURN;
  END IF;

  SELECT * INTO v_o FROM public.auction_second_chances s
   WHERE s.auction_id = p_auction_id AND s.user_id = p_user_id AND s.status = 'offered';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_offer'::text, 0::bigint, 0::bigint; RETURN;
  END IF;

  -- Expiry is checked here as well as in the sweeper. The sweeper runs on a tick; this runs when a
  -- human presses a button, and a stale page's Accept must not be able to buy an item whose offer
  -- lapsed two hours ago.
  IF v_o.due_at <= now() THEN
    UPDATE public.auction_second_chances s SET status = 'expired', responded_at = now() WHERE s.id = v_o.id;
    PERFORM public.auction_offer_next_runner_up(p_auction_id);
    RETURN QUERY SELECT 'offer_expired'::text, v_o.amount_sun, 0::bigint; RETURN;
  END IF;

  IF NOT p_accept THEN
    UPDATE public.auction_second_chances s SET status = 'declined', responded_at = now() WHERE s.id = v_o.id;
    -- The cascade continues immediately. Waiting for a sweeper here would leave the seller staring
    -- at a `settling` auction for no reason — the answer is already known.
    RETURN QUERY SELECT public.auction_offer_next_runner_up(p_auction_id), v_o.amount_sun, 0::bigint; RETURN;
  END IF;

  -- ── accepting is a MONEY action ─────────────────────────────────────────────────────────────
  -- 🩸 This member's coin was never reserved — A1 holds only the top bidder's — so the balance
  -- question is asked here for the first time, and the answer may well be no. Same lock order as
  -- `claim_auction_bid`: the auction first (above), then the user.
  PERFORM 1 FROM public.users u WHERE u.id = p_user_id FOR UPDATE;

  v_avail := public.spendable_balance_sun(p_user_id, v_a.network::text, p_chain_balance, p_settle_seconds)
           - p_fee_buffer;

  IF v_avail < v_o.amount_sun THEN
    -- Deliberately NOT a refusal of the offer. Their wallet may be funded five minutes from now and
    -- the offer stands until `due_at`; consuming it here would punish somebody for looking.
    RETURN QUERY SELECT 'insufficient'::text, v_o.amount_sun, greatest(v_avail, 0); RETURN;
  END IF;

  -- The hold. From here their coin is reserved exactly as a top bidder's was, and the capture path
  -- that follows is byte-for-byte the one the original winner went through.
  INSERT INTO public.auction_ledger (auction_id, user_id, kind, amount_sun, network, note)
  VALUES (p_auction_id, p_user_id, 'bid_hold', v_o.amount_sun, v_a.network,
          'Second-chance offer accepted');

  UPDATE public.auction_second_chances s SET status = 'accepted', responded_at = now() WHERE s.id = v_o.id;

  -- 🎯 `won` — the one line that puts this auction back in `auction_settle_due()`.
  UPDATE public.auction_bids b SET status = 'won' WHERE b.id = v_o.bid_id;

  UPDATE public.auctions x
     SET winner_id = p_user_id, winning_bid_sun = v_o.amount_sun, updated_at = now()
   WHERE x.id = p_auction_id;

  PERFORM public.fulfilment_notify(v_a.seller_id, 'auction_won',
    'Your item sold to the next bidder',
    'The original winner could not pay, and the next bidder has accepted the item. '
    || 'We are collecting their payment now.',
    jsonb_build_object('auction_id', p_auction_id, 'amount_sun', v_o.amount_sun));

  RETURN QUERY SELECT 'accepted'::text, v_o.amount_sun, greatest(v_avail, 0);
END $$;

COMMENT ON FUNCTION public.auction_second_chance_respond(uuid, uuid, boolean, bigint, bigint, integer) IS
  'Marketplace A4: an underbidder answers a second-chance offer. Accepting re-reads their balance, '
  'takes a hold and re-points the auction so the ordinary capture path collects. Declining cascades.';


/* ═══════════════════════ 11. silence ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.auction_second_chance_expire()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r   record;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT s.id, s.auction_id FROM public.auction_second_chances s
     WHERE s.status = 'offered' AND s.due_at <= now()
     ORDER BY s.due_at
     FOR UPDATE SKIP LOCKED
  LOOP
    -- The auction's lock, taken in the same order every caller here takes it.
    PERFORM 1 FROM public.auctions a WHERE a.id = r.auction_id FOR UPDATE;
    UPDATE public.auction_second_chances s SET status = 'expired', responded_at = now() WHERE s.id = r.id;
    PERFORM public.auction_offer_next_runner_up(r.auction_id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

COMMENT ON FUNCTION public.auction_second_chance_expire() IS
  'Marketplace A4: an offer nobody answered lapses and the item moves down the book. SKIP LOCKED so '
  'two API instances share the work.';


/* ═══════════════════════ 12. the closed door is the GRANT ═══════════════════════ */

-- Rule 6. `pg_default_acl` grants ALL on every new table and EXECUTE on every new function to
-- anon/authenticated, so these REVOKEs are load-bearing rather than decorative — and the proof block
-- verifies all three counts (table, column, function EXECUTE) rather than trusting that they ran.
ALTER TABLE public.auction_second_chances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auction_second_chances FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.auction_second_chances TO service_role;

REVOKE ALL ON FUNCTION public.auction_settle_due()                        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_offer_next_runner_up(uuid)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_capture_confirmed(uuid, uuid)       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_capture_failed(uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_second_chance_expire()              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_second_chance_respond(uuid, uuid, boolean, bigint, bigint, integer)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.auction_settle_due()                        TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_offer_next_runner_up(uuid)          TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_capture_confirmed(uuid, uuid)       TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_capture_failed(uuid, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_second_chance_expire()              TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_second_chance_respond(uuid, uuid, boolean, bigint, bigint, integer)
  TO service_role;


/* ═══════════════════════ 13. prove it ═══════════════════════ */

-- 🩸 Every INTERPOLATED value is cast `::text`. In plpgsql `text_array || 'a sentence'` binds to
-- `anyarray || anyarray` and dies with "malformed array literal" — **on the failure path only**, so
-- an assertion whose failure branch has never run is a comment. P2 shipped exactly that and it was
-- invisible until a deliberately-broken function was injected to watch the block fail.
--
-- ⚠️ But the cast goes on the ARGUMENT, never on the format string: `RAISE EXCEPTION 'msg'::text` is
-- a parse error, because a RAISE format is a literal and not an expression. The first apply of this
-- file died on exactly that — which is the useful half of the story, since it proves plpgsql parses
-- every branch of this block at creation time even though only the passing ones ever execute.
DO $$
DECLARE
  v_n     int;
  v_txt   text;
  v_miss  text;
BEGIN
  /* 1. the escrow arm ─────────────────────────────────────────────────────────────────────────
        Asserted on the constraint DEFINITION, because a CHECK cannot be exercised without rows and
        this migration must leave none. The deploy probe drives real rows through it. */
  SELECT pg_get_constraintdef(c.oid) INTO v_txt
    FROM pg_constraint c WHERE c.conrelid = 'public.escrows'::regclass AND c.conname = 'escrows_source_kind_check';
  IF v_txt IS NULL OR v_txt NOT LIKE '%auction%' OR v_txt NOT LIKE '%lottery%' THEN
    RAISE EXCEPTION 'A4: escrows_source_kind_check does not admit both consumers — %', coalesce(v_txt, '<absent>')::text;
  END IF;

  SELECT pg_get_constraintdef(c.oid) INTO v_txt
    FROM pg_constraint c WHERE c.conrelid = 'public.escrows'::regclass AND c.conname = 'escrows_source_arm';
  IF v_txt IS NULL THEN RAISE EXCEPTION 'A4: escrows_source_arm is missing'; END IF;
  -- BOTH arms, and both exclusions. An arm that only says "auction_id IS NOT NULL" would let one
  -- escrow carry a lottery AND an auction, which is the whole reason this is a rewrite and not an OR.
  IF v_txt NOT LIKE '%auction_id IS NOT NULL%' OR v_txt NOT LIKE '%auction_id IS NULL%'
     OR v_txt NOT LIKE '%lottery_id IS NOT NULL%' OR v_txt NOT LIKE '%lottery_id IS NULL%' THEN
    RAISE EXCEPTION 'A4: escrows_source_arm is not a real XOR — %', v_txt::text;
  END IF;

  /* 2. the idempotency anchors ────────────────────────────────────────────────────────────────
        Named explicitly. `escrows_auction_key` is what makes a re-entered capture read back one
        escrow instead of opening a second one over the same sale. */
  SELECT string_agg(x, ',') INTO v_miss
    FROM unnest(ARRAY['escrows_auction_key','auction_second_chances_one_per_user',
                      'auction_second_chances_one_live','marketplace_strikes_auction_key']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_indexes i WHERE i.schemaname = 'public' AND i.indexname = x);
  IF v_miss IS NOT NULL THEN RAISE EXCEPTION 'A4: missing unique index(es) %', v_miss::text; END IF;

  /* 3. the functions exist, with the signatures the .NET half calls ──────────────────────────── */
  SELECT string_agg(x, ',') INTO v_miss
    FROM unnest(ARRAY['auction_settle_due','auction_offer_next_runner_up','auction_capture_confirmed',
                      'auction_capture_failed','auction_second_chance_respond','auction_second_chance_expire']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                      WHERE n.nspname = 'public' AND p.proname = x);
  IF v_miss IS NOT NULL THEN RAISE EXCEPTION 'A4: missing function(s) %', v_miss::text; END IF;

  /* 4. 🩸 the RETURNS TABLE columns, read from pg_get_function_result ──────────────────────────
        NOT from information_schema.columns, which does not list a function's OUT parameters at all
        — A1's proof asked it and got 0/5 for a function that was perfectly correct. */
  v_txt := pg_get_function_result('public.auction_settle_due()'::regprocedure);
  IF v_txt NOT LIKE '%res_auction_id%' OR v_txt NOT LIKE '%res_amount_sun%' THEN
    RAISE EXCEPTION 'A4: auction_settle_due OUT columns are wrong — %', v_txt::text;
  END IF;
  -- The prefix is the assertion. An OUT column literally named `auction_id` or `amount_sun` shadows
  -- a real column inside the body and fails at RUNTIME ONLY. Three phases have paid for this.
  IF v_txt ~ '\mauction_id\M' OR v_txt ~ '\mamount_sun\M' THEN
    RAISE EXCEPTION 'A4: auction_settle_due has an UNPREFIXED OUT column — the RETURNS TABLE scope trap: %', v_txt::text;
  END IF;
  v_txt := pg_get_function_result('public.auction_second_chance_respond(uuid,uuid,boolean,bigint,bigint,integer)'::regprocedure);
  IF v_txt ~ '\mamount_sun\M' OR v_txt NOT LIKE '%res_outcome%' THEN
    RAISE EXCEPTION 'A4: auction_second_chance_respond OUT columns are wrong — %', v_txt::text;
  END IF;

  /* 5. the closed door — all THREE counts ─────────────────────────────────────────────────────── */
  SELECT count(*) INTO v_n FROM information_schema.table_privileges
   WHERE table_schema = 'public' AND table_name = 'auction_second_chances' AND grantee IN ('anon','authenticated');
  IF v_n <> 0 THEN RAISE EXCEPTION 'A4: the browser holds % table privilege(s) on auction_second_chances', v_n::text; END IF;

  SELECT count(*) INTO v_n FROM information_schema.column_privileges
   WHERE table_schema = 'public' AND table_name = 'auction_second_chances' AND grantee IN ('anon','authenticated');
  IF v_n <> 0 THEN RAISE EXCEPTION 'A4: the browser holds % COLUMN privilege(s) on auction_second_chances', v_n::text; END IF;

  SELECT count(*) INTO v_n
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public'
     AND p.proname IN ('auction_settle_due','auction_offer_next_runner_up','auction_capture_confirmed',
                       'auction_capture_failed','auction_second_chance_respond','auction_second_chance_expire')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_n <> 0 THEN RAISE EXCEPTION 'A4: the browser can EXECUTE % of the settlement functions', v_n::text; END IF;

  /* 6. the settings, with defaults that did not overwrite an operator's edit ──────────────────── */
  SELECT (value ->> 'auction_second_chance_hours') INTO v_txt
    FROM public.platform_settings WHERE key = 'marketplace_settings';
  IF v_txt IS NULL THEN RAISE EXCEPTION 'A4: auction_second_chance_hours was not seeded'; END IF;
  -- The CONTROL: seeding must not have clobbered what A1/A3 put there.
  SELECT string_agg(x, ',') INTO v_miss
    FROM unnest(ARRAY['auctions_enabled','products_enabled','auction_anti_snipe_secs','address_days']) x
   WHERE NOT EXISTS (SELECT 1 FROM public.platform_settings s
                      WHERE s.key = 'marketplace_settings' AND s.value ? x);
  IF v_miss IS NOT NULL THEN RAISE EXCEPTION 'A4: seeding DROPPED existing settings keys %', v_miss::text; END IF;

  /* 7. the switch is still OFF. A4 does not open the surface — A6 does, after the hardening pass. */
  IF coalesce(((SELECT s.value FROM public.platform_settings s WHERE s.key = 'marketplace_settings')
                ->> 'auctions_enabled')::boolean, false) THEN
    RAISE EXCEPTION 'A4: auctions_enabled is TRUE — A4 must not open the surface';
  END IF;

  /* 8. 🩸 the M3/M4 core was NOT touched, and this is the assertion that says so. If a later hand
        adds a `lotteries` join to any of these, an auction escrow starts returning no rows and the
        failure is silent — a fulfilment that never opens, an audit that never reports. */
  FOREACH v_txt IN ARRAY ARRAY['fulfilment_open(uuid)','escrow_settlement_audit()',
                               'fulfilment_expire_deadlines()'] LOOP
    IF pg_get_functiondef(('public.' || v_txt)::regprocedure) LIKE '%public.lotteries%' THEN
      RAISE EXCEPTION 'A4: % joins `lotteries` — the shared fulfilment core is no longer shared', v_txt::text;
    END IF;
  END LOOP;

  RAISE NOTICE 'A4 OK: escrows take an auction arm (real XOR), 6 settlement functions live, browser locked out (0/0/0), switch still OFF, M3/M4 core untouched.';
END $$;
