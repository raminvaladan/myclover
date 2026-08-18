-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace A1, step 1 of 2 — the enum labels, and ONLY the enum labels.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- The fourth time this initiative has needed this file (M3 `20260817180000`, M4 `20260818120000`,
-- P1 `20260819100000`), and for the same Postgres rule every time: `ALTER TYPE … ADD VALUE` is legal
-- inside a transaction on PG12+, but **the new label cannot be USED until that transaction commits**.
-- Step 2's proof block casts `'auction_capture'`, so a single file would die on
--
--     ERROR: unsafe use of new value "auction_capture" of enum type tx_type
--
-- ── Order ───────────────────────────────────────────────────────────────────────────────────────
--   1. this file
--   2. supabase/migrations/20260821100100_a1_hold_engine.sql
--
-- ── 🩸 Only ONE new tx_type, and that is deliberate ─────────────────────────────────────────────
-- The plan's §2.2 lists three for the auction path — `auction_capture`, `escrow_release`,
-- `escrow_compensation` — but the last two were minted by M3 and are already in both reconcilers'
-- ownership lists. Adding them again would be a no-op at best; believing the plan over the live
-- catalog is how a phase invents a second label for a leg that already has one. Read `pg_enum`
-- before adding anything here.
--
-- An auction settles through the SAME fulfilment core as a product lottery (plan §2.3), so its
-- out-legs ARE M3's: the seller is paid with `escrow_release`, a failed delivery compensates with
-- `escrow_compensation`. Only the money coming IN is new, because an auction captures from the
-- WINNER's wallet where a lottery escrows a pot the platform already holds.
--
-- ── The rule this file exists to honour ─────────────────────────────────────────────────────────
-- 🩸 **A new tx_type enters `DrawService`'s exclusion list in the SAME commit that mints it.**
-- Nothing writes `auction_capture` yet — A4 does — but the label and the denylist entry ship
-- together, because the failure this rule prevents is a leg that moves coin while the lottery
-- reconciler still thinks it owns it. `ReconcilerOwnershipTests` fails if the pair comes apart.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260821100000_a1_enum_labels.sql
--
-- Idempotent (`IF NOT EXISTS`).
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ── the one leg an auction has that a lottery does not ──────────────────────────────────────────
   `auction_capture` — the winning bidder's wallet → the auction escrow wallet
   (`TX4ewcMnoJG26Y5v8uQvDrjgTTNSuLZRzT`, minted on mainnet by P1). This is the ONLY point in the
   whole marketplace where coin moves OUT of a member's wallet on the platform's initiative, which is
   why the hold engine below it is written the way it is: the money is proven present and reserved
   long before anything is signed. */
ALTER TYPE public.tx_type ADD VALUE IF NOT EXISTS 'auction_capture';


/* ── how a bidder learns what happened ───────────────────────────────────────────────────────────
   Outbid is the one that matters: a bidder whose hold has just been released has money back and a
   decision to make, and finding that out by refreshing a page is how an auction loses its underbidder. */
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_outbid';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_won';
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'auction_ended';


/* ── prove it, WITHOUT using the labels ─────────────────────────────────────────────────────────
   Reads `pg_enum` rather than casting: a cast is exactly what this file exists to keep out of the
   same transaction, and it would fail on run 1 and pass on run 2 — a migration that is only ever
   green when re-run. Catalog reads are unaffected by the rule. */
DO $$
DECLARE v_missing text;
BEGIN
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['auction_capture']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'tx_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'A1 step 1: tx_type missing %', v_missing; END IF;

  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['auction_outbid','auction_won','auction_ended']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'notification_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'A1 step 1: notification_type missing %', v_missing; END IF;

  -- The CONTROL. M3's out-legs must ALREADY be here — if they are not, this file's premise (that an
  -- auction reuses them) is wrong and step 2 would build on a leg that does not exist.
  SELECT string_agg(x, ',') INTO v_missing
    FROM unnest(ARRAY['escrow_release','escrow_compensation','escrow_fund']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                      WHERE t.typname = 'tx_type' AND e.enumlabel = x);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'A1 step 1: M3 out-legs are MISSING (%) — an auction cannot reuse legs that do not exist', v_missing;
  END IF;

  RAISE NOTICE 'A1 step 1 OK: auction_capture + 3 notification labels present, M3 out-legs confirmed. Now run 20260821100100.';
END $$;
