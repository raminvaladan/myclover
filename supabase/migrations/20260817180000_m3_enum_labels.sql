-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace M3, step 1 of 2 — the enum labels, and ONLY the enum labels.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- 🩸 THIS FILE EXISTS BECAUSE OF ONE POSTGRES RULE, AND IT COST AN APPLY TO FIND IT.
--
-- `ALTER TYPE … ADD VALUE` is legal inside a transaction block on PG12+, so it *looks* like the whole
-- of M3 can ship as one `--single-transaction` file. It cannot: the new label **cannot be USED until
-- that transaction commits**. Step 2's proof block opens a fulfilment, which writes a notification of
-- type `fulfilment_address_needed`, and Postgres refuses it with
--
--     ERROR: unsafe use of new value "fulfilment_address_needed" of enum type notification_type
--
-- Dropping `--single-transaction` would "fix" it and is not an option — without it a failure leaves a
-- half-applied schema nobody has a name for. Splitting is the fix, and it is the same two-step shape
-- the 18+ age gate needed for the same class of reason: **run this file, then step 2.**
--
-- 🎯 A subtler reason not to paper over it: had the proof merely *cast a literal* rather than
-- inserting, the failure would have appeared on the FIRST run and vanished on the second (the label
-- being committed by then) — a migration that only passes when re-run, which is the worst possible
-- kind of green.
--
-- ── Order ───────────────────────────────────────────────────────────────────────────────────────
--   1. this file
--   2. supabase/migrations/20260817180100_m3_escrow_fulfilment.sql
--
-- Safe in either order with respect to running CODE: nothing writes these labels until P1, and an
-- unused enum label changes no behaviour at all.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260817180000_m3_enum_labels.sql
--
-- Idempotent.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ── money labels ────────────────────────────────────────────────────────────────────────────────
   🩸 A new tx_type belongs in DrawService's reconciler exclusion list in the SAME commit that starts
   writing it. Tournaments Phase 4 minted two and did not, and an entry stayed `confirming` for ever
   with 10 TRX sitting in a wallet and nothing recording that it was owed. Done in this commit;
   `ReconcilerOwnershipTests` fails if one is missing. */
ALTER TYPE public.tx_type ADD VALUE IF NOT EXISTS 'escrow_fund';         -- lottery wallet → escrow wallet
ALTER TYPE public.tx_type ADD VALUE IF NOT EXISTS 'escrow_release';      -- escrow wallet → seller
ALTER TYPE public.tx_type ADD VALUE IF NOT EXISTS 'escrow_compensation'; -- escrow wallet → winner, delivery failed

/* ── the transitions, told to the people they happen to ───────────────────────────────────────── */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'fulfilment_address_needed';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'fulfilment_address_provided';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'fulfilment_shipped';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'fulfilment_confirmed';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'fulfilment_deadline_soon';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'fulfilment_failed';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'escrow_released';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'escrow_compensated';


/* ── prove it, WITHOUT using the labels ─────────────────────────────────────────────────────────
   Reads `pg_enum` rather than casting: a cast is exactly the thing this file exists to keep out of
   the same transaction. Catalog reads are unaffected by the rule. */
DO $$
DECLARE v_missing text;
BEGIN
  SELECT string_agg(w, ',') INTO v_missing FROM (
    SELECT w FROM unnest(ARRAY['escrow_fund','escrow_release','escrow_compensation']) w
     WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                        WHERE t.typname = 'tx_type' AND e.enumlabel = w)) s;
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'M3 step 1: tx_type missing %', v_missing; END IF;

  SELECT string_agg(w, ',') INTO v_missing FROM (
    SELECT w FROM unnest(ARRAY['fulfilment_address_needed','fulfilment_address_provided','fulfilment_shipped',
                               'fulfilment_confirmed','fulfilment_deadline_soon','fulfilment_failed',
                               'escrow_released','escrow_compensated']) w
     WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                        WHERE t.typname = 'notification_type' AND e.enumlabel = w)) s;
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'M3 step 1: notification_type missing %', v_missing; END IF;

  RAISE NOTICE 'M3 step 1 OK: 3 tx_type + 8 notification_type labels present. Now run 20260817180100.';
END $$;
