-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace A5, step 1 of 2 — the enum labels, and ONLY the enum labels.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- The SIXTH time this initiative has needed this file (M3 `20260817180000`, M4 `20260818120000`,
-- P1 `20260819100000`, A1 `20260821100000`, A4 `20260822100000`), for the same Postgres rule every
-- time: `ALTER TYPE … ADD VALUE` is legal inside a transaction on PG12+, but **the new label cannot
-- be USED until that transaction commits**. Step 2 casts every one of these in a
-- `fulfilment_notify(...)` call that its own proof block executes, so a single file would die on
--
--     ERROR: unsafe use of new value "auction_bought_now" of enum type notification_type
--
-- ── Order ───────────────────────────────────────────────────────────────────────────────────────
--   1. this file
--   2. supabase/migrations/20260824100100_a5_ebay_parity.sql
--
-- ── 🩸 NO new tx_type, and this is the load-bearing sentence of the whole phase ─────────────────
-- A5 adds Buy-It-Now, and a Buy-It-Now moves a member's coin. It moves it through **A4's capture**:
-- `auction_buy_now()` writes a `bid_hold`, marks a bid `won` and sets `settling`, and then stops —
-- `auction_settle_due()` picks the auction up on the next ten-second tick because its ONE condition
-- is "a capture is owed while the claimant's own bid still says `won`". So the leg that moves coin
-- is `auction_capture`, minted by A1 and already in `DrawService`'s reconciler denylist.
--
-- The temptation is `auction_buy_now` as a tx_type, because the words are different. It would be a
-- SECOND label for a leg that already has one, and the cost is exact: the reconciler ownership lists
-- are keyed on `tx_type`, so a duplicate label is a transfer nobody watches. The control block below
-- asserts `auction_capture` is present — if that ever fails, step 2's premise is wrong and the
-- Buy-It-Now path would be built on a label that is not there.
--
-- ── What IS new: four ways the parity surface talks to a member ─────────────────────────────────
-- A1 gave a bidder `auction_outbid` / `auction_won` / `auction_ended` (all about the BOARD) and A4
-- gave them `auction_payment_taken` / `auction_payment_failed` / `auction_second_chance` (about their
-- MONEY). A5's four are about neither: they are the trust layer — somebody bought the item outright,
-- somebody asked a question, the seller answered it, a buyer rated a delivery.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260824100000_a5_enum_labels.sql
--
-- Idempotent (`IF NOT EXISTS`).
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ── the item was bought outright ────────────────────────────────────────────────────────────────
   Distinct from `auction_won`, which A1 sends when a CLOCK decides. A seller who set a Buy-It-Now
   price and comes back to find their auction over needs to know it ended early because somebody
   took the price, not because the fourteen days ran out. The standing bidders get `auction_outbid`,
   which is exactly what happened to them. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_bought_now';

/* ── somebody asked a question ───────────────────────────────────────────────────────────────────
   Sent to the SELLER, and it is the only notification in this file that is time-sensitive: a
   question nobody answers before the clock runs out is a sale that did not happen. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_question';

/* ── …and the seller answered it ─────────────────────────────────────────────────────────────────
   Sent to the ASKER. 🩸 It is also the moment the question becomes PUBLIC — A5's rule is that a
   question is private between asker and seller until it is answered, and the answer publishes the
   pair. So this notification is the one that tells somebody their words are now on an indexed page,
   which is a thing a person is entitled to be told. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_answered';

/* ── a delivery was rated ────────────────────────────────────────────────────────────────────────
   `marketplace_`, not `auction_`, and the prefix is the design. A review keys off a `fulfillments`
   row, and a fulfilment is opened by BOTH product lines — a product-prize lottery (P1) and an
   auction (A4) reach the identical M3 core. A label called `auction_review` would have made the
   rating an auction feature and forced the lottery half to grow a second one. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'marketplace_review';


/* ── prove it, WITHOUT using the labels ──────────────────────────────────────────────────────────
   Reads `pg_enum` rather than casting: a cast is exactly what this file exists to keep out of the
   same transaction, and it would fail on run 1 and pass on run 2 — a migration that is only ever
   green when re-run. Catalog reads are unaffected by the rule. */
DO $$
DECLARE v_missing text;
BEGIN
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['auction_bought_now','auction_question','auction_answered','marketplace_review']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'notification_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'A5 step 1: notification_type missing %', v_missing::text;
  END IF;

  -- THE CONTROL, and it is not decoration. Step 2's Buy-It-Now does not transfer anything itself —
  -- it hands the auction to A4's capture, which books `auction_capture`. If that label is absent,
  -- this file's stated premise (A5 mints no tx_type) is false and step 2 would be routing money
  -- through plumbing that does not exist.
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['auction_capture','escrow_release','escrow_compensation']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'tx_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'A5 step 1: the legs Buy-It-Now reuses are MISSING (%) — refusing to pretend A5 needs no tx_type', v_missing::text;
  END IF;

  -- And the labels the parity surface leans on: A1's board notifications (a Buy-It-Now outbids the
  -- standing bidder, who is told with `auction_outbid`) and A4's money ones (a Buy-It-Now that
  -- cannot be captured lands in `auction_payment_failed` and cascades).
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['auction_outbid','auction_won','auction_ended',
                      'auction_payment_taken','auction_payment_failed','auction_second_chance']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'notification_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'A5 step 1: A1/A4 notification labels are MISSING (%)', v_missing::text;
  END IF;

  RAISE NOTICE 'A5 step 1 OK: 4 notification labels present; auction_capture + both M3 out-legs confirmed. Now run 20260824100100.';
END $$;
