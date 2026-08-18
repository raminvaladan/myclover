-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace M4, step 1 of 2 — the enum labels, and ONLY the enum labels.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Same two-file shape as M3 (`20260817180000`), for the same Postgres rule and not out of habit:
-- `ALTER TYPE … ADD VALUE` runs inside a transaction on PG12+, but **the new label cannot be USED
-- until that transaction commits**. Step 2's proof block opens a dispute, which writes a notification
-- of type `fulfilment_disputed`, so a single file would die on
--
--     ERROR: unsafe use of new value "fulfilment_disputed" of enum type notification_type
--
-- Dropping `--single-transaction` is not the alternative: without it a failure leaves a half-applied
-- schema nobody has a name for.
--
-- ── Order ───────────────────────────────────────────────────────────────────────────────────────
--   1. this file
--   2. supabase/migrations/20260818120100_m4_disputes.sql
--
-- Safe in either order with respect to running CODE — an unused enum label changes no behaviour.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260818120000_m4_enum_labels.sql
--
-- Idempotent (`IF NOT EXISTS`).
-- ════════════════════════════════════════════════════════════════════════════════════════════════

-- Both parties are told when a dispute opens, and both are told the verdict. A verdict delivered to
-- only the winning side is how the losing side finds out from their balance instead.
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'fulfilment_disputed';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'fulfilment_dispute_ruled';

DO $$
DECLARE v_missing text[];
BEGIN
  SELECT array_agg(x) INTO v_missing
    FROM unnest(ARRAY['fulfilment_disputed','fulfilment_dispute_ruled']) x
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'notification_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'M4: notification labels missing: %', v_missing;
  END IF;
  -- 🩸 Asserted by READING pg_enum, never by casting a literal. A cast would fail on the first run and
  -- pass on the second — the migration would only ever be green when re-run.
  RAISE NOTICE 'M4 step 1 OK: both notification labels present. Now run 20260818120100_m4_disputes.sql';
END $$;
