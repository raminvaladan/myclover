-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace A4, step 1 of 2 — the enum labels, and ONLY the enum labels.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- The fifth time this initiative has needed this file (M3 `20260817180000`, M4 `20260818120000`,
-- P1 `20260819100000`, A1 `20260821100000`), and for the same Postgres rule every time:
-- `ALTER TYPE … ADD VALUE` is legal inside a transaction on PG12+, but **the new label cannot be
-- USED until that transaction commits**. Step 2's functions cast these labels in
-- `fulfilment_notify(...)` calls that its own proof block executes, so a single file would die on
--
--     ERROR: unsafe use of new value "auction_second_chance" of enum type notification_type
--
-- ── Order ───────────────────────────────────────────────────────────────────────────────────────
--   1. this file
--   2. supabase/migrations/20260822100100_a4_auction_settlement.sql
--
-- ── 🩸 NO new tx_type, and that is the whole point of reading the catalog first ─────────────────
-- A4 moves coin three times — winner → auction escrow, escrow → seller, escrow → winner when a
-- delivery fails — and **every one of those legs already has a label**. `auction_capture` was minted
-- by A1 (`20260821100000`) together with its `DrawService` denylist entry, precisely so the writer
-- arriving in A4 would find the plumbing already claimed; `escrow_release` and `escrow_compensation`
-- are M3's and are shared with the product lottery by design (plan §2.3, one fulfilment core).
--
-- The temptation here is to mint `auction_release` / `auction_commission` because the words are
-- different. They would be a SECOND label for a leg that already has one, and the cost is exact: the
-- reconciler ownership lists are keyed on `tx_type`, so a duplicate label is a transfer nobody
-- watches. The control block below asserts all three pre-existing labels are present — if that ever
-- fails, step 2's premise is wrong and it must not run.
--
-- ── What IS new: three ways an auction's money path talks to a member ────────────────────────────
-- A1 gave a bidder `auction_outbid` / `auction_won` / `auction_ended`. All three are about the
-- BOARD. A4 is the first phase where a member's own coin actually moves, and "you won" and "your
-- money has been taken" are two different facts — the platform has already paid once for conflating
-- a broadcast with a settlement (see `GameEscrowService.ConfirmAsync`). Each gets its own label.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260822100000_a4_enum_labels.sql
--
-- Idempotent (`IF NOT EXISTS`).
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ── the winner's payment actually settled ───────────────────────────────────────────────────────
   Sent at CONFIRMATION, never at broadcast. `auction_won` (A1) is sent when the clock stops and says
   "the item is yours, we will ask the seller to ship it once payment settles" — this is the label
   that makes that sentence true, and the moment the fulfilment opens. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_payment_taken';

/* ── …or it did not ──────────────────────────────────────────────────────────────────────────────
   The winner authorised the money and the platform could not take it. They keep a strike and lose
   the item; being told so is the difference between a rule and a silent punishment. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_payment_failed';

/* ── the runner-up is offered the item ───────────────────────────────────────────────────────────
   🩸 An OFFER, not a fallback. A1 established that only the TOP bidder ever holds funds, so the
   runner-up's coin was never reserved and this notification is asking them for money they are free
   to refuse. Everything about the copy and the deadline follows from that. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_second_chance';


/* ── prove it, WITHOUT using the labels ──────────────────────────────────────────────────────────
   Reads `pg_enum` rather than casting: a cast is exactly what this file exists to keep out of the
   same transaction, and it would fail on run 1 and pass on run 2 — a migration that is only ever
   green when re-run. Catalog reads are unaffected by the rule. */
DO $$
DECLARE v_missing text;
BEGIN
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['auction_payment_taken','auction_payment_failed','auction_second_chance']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'notification_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'A4 step 1: notification_type missing %', v_missing::text;
  END IF;

  -- THE CONTROL, and it is not decoration. Step 2 captures with `auction_capture` and settles with
  -- M3's two out-legs. If any of the three is absent, this file's stated premise — that A4 mints no
  -- tx_type because every leg it needs already exists — is false, and step 2 would build a money
  -- path on a label that is not there.
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['auction_capture','escrow_release','escrow_compensation']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'tx_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'A4 step 1: the legs A4 reuses are MISSING (%) — refusing to pretend A4 needs no tx_type', v_missing::text;
  END IF;

  -- And the A1 labels this phase builds on top of, for the same reason.
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['auction_outbid','auction_won','auction_ended']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'notification_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'A4 step 1: A1 notification labels are MISSING (%)', v_missing::text;
  END IF;

  RAISE NOTICE 'A4 step 1 OK: 3 notification labels present; auction_capture + both M3 out-legs confirmed. Now run 20260822100100.';
END $$;
