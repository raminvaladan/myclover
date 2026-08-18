-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace P1, step 1 of 2 — the enum labels, and ONLY the enum labels.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- The third time this initiative has needed this file (M3 `20260817180000`, M4 `20260818120000`), and
-- for the same Postgres rule every time: `ALTER TYPE … ADD VALUE` is legal inside a transaction on
-- PG12+, but **the new label cannot be USED until that transaction commits**. Step 2 writes rows that
-- cast `'product_prize'` and `'lottery_redrawn'`, so a single file would die on
--
--     ERROR: unsafe use of new value "product_prize" of enum type lottery_type
--
-- Dropping `--single-transaction` is not the alternative: without it a failure leaves a half-applied
-- schema nobody has a name for.
--
-- ── Order ───────────────────────────────────────────────────────────────────────────────────────
--   1. this file
--   2. supabase/migrations/20260819100100_p1_product_lottery.sql
--
-- Safe in either order with respect to running CODE — an unused enum label changes no behaviour, and
-- nothing writes these until the API that knows about them is deployed.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260819100000_p1_enum_labels.sql
--
-- Idempotent (`IF NOT EXISTS`).
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ── the third lottery type ──────────────────────────────────────────────────────────────────────
   A product-prize lottery sells tickets exactly like a time-based one and draws exactly like one. The
   only thing that differs is what happens AFTER the winner is known: nobody is paid, the pot moves
   into escrow, and a parcel has to arrive. That is why this is a `type` and not a whole second
   entity — the draw engine, the verifier and the ticket path are all reused byte-for-byte. */
ALTER TYPE public.lottery_type ADD VALUE IF NOT EXISTS 'product_prize';


/* ── the money legs P1 initiates ─────────────────────────────────────────────────────────────────
   🩸 A new tx_type belongs in a reconciler's ownership list in the SAME commit that starts writing it.
   M3 minted `escrow_fund` / `escrow_release` / `escrow_compensation` and put them in
   `MarketplaceEscrowService.InFlightSql` + `DrawService`'s exclusion clause. These two join them
   there, and `ReconcilerOwnershipTests` fails if one is missing.

   `escrow_refund`  — the tail case of Ramin's re-draw ruling. After the third re-draw finds nobody,
                      the ticket buyers get their money back, one leg per BUYER (the payer, not the
                      ticket owner — a gift was paid for by somebody else and refunding the recipient
                      would move a stranger's money to them).
   `escrow_postage` — a dispute ruled `redraw` because the parcel came back. The seller posted a real
                      parcel and got it returned; M4 records `postage_award_sun` and pays nothing.
                      This is the leg that pays it. */
ALTER TYPE public.tx_type ADD VALUE IF NOT EXISTS 'escrow_refund';
ALTER TYPE public.tx_type ADD VALUE IF NOT EXISTS 'escrow_postage';


/* ── the re-draw, told to the people it happens to ───────────────────────────────────────────────
   The ruling's load-bearing clause is that a re-draw must PUBLISH the excluded winner. A notification
   is not that publication (the /verify page is), but it is how the three affected parties — the
   forfeiting winner, the new winner, and the creator — learn that the draw ran again at all. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'lottery_redrawn';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'escrow_refunded';


/* ── prove it, WITHOUT using the labels ─────────────────────────────────────────────────────────
   Reads `pg_enum` rather than casting: a cast is exactly the thing this file exists to keep out of
   the same transaction, and it would fail on the first run and pass on the second — a migration that
   is only ever green when re-run. Catalog reads are unaffected by the rule. */
DO $$
DECLARE v_missing text;
BEGIN
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['product_prize']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'lottery_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'P1 step 1: lottery_type missing %', v_missing; END IF;

  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['escrow_refund','escrow_postage']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'tx_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'P1 step 1: tx_type missing %', v_missing; END IF;

  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['lottery_redrawn','escrow_refunded']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'notification_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'P1 step 1: notification_type missing %', v_missing; END IF;

  RAISE NOTICE 'P1 step 1 OK: 1 lottery_type + 2 tx_type + 2 notification_type labels present. Now run 20260819100100.';
END $$;
