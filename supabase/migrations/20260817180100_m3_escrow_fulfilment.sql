-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace M3 — escrow + fulfilment: the machine that makes "the creator ships it" enforceable.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Plan: docs/marketplace-plan.md §1 (the three trust problems), §2.3 (one fulfilment core, two
-- consumers), §2.5 (wallet topology). Hand-off: docs/marketplace-handoff.md.
--
-- ── The one idea, because every column below follows from it ─────────────────────────────────────
--
-- Participants' money must end up as EITHER the product in the winner's hands OR coin in the
-- winner's wallet. It must never be possible for it to end up with a creator who did not ship.
--
-- So a product draw does not pay anyone. The pot moves into a dedicated escrow wallet and an
-- `escrows` row records who is owed what; a `fulfillments` row then runs the delivery, on deadlines,
-- and whichever way that ends is what decides where the escrow pays. Silence is never a state that
-- keeps money: every deadline has an expiry that moves the machine forward, because the codebase's
-- own rule is that a hold nothing releases is indistinguishable from taking the money
-- (`GameRecoverySweeper.cs`).
--
-- ── What this migration deliberately does NOT do ────────────────────────────────────────────────
--
--   * It does not move coin. Every on-chain leg is the sweeper's job (claim-row-first), and the
--     FUNDING leg belongs to P1, which is where a product lottery first exists to be drawn.
--   * It does not create the two escrow platform wallets. A wallet is a KEY, minted by the Go
--     service through the admin panel — not a row a migration can honestly invent. What this does
--     is make the roles legal and name them; `platform_wallets.role` already admits `%_wallet` by
--     regex, which is why they are `lottery_escrow_wallet` / `auction_escrow_wallet` and not the
--     plan's bare `lottery_escrow` (using the schema's own extension point beats widening a CHECK,
--     and it matches `backgammon_wallet`).
--   * It does not touch `admin_run_alert_checks()`. That function is 5 KB of somebody else's rules
--     and a CREATE OR REPLACE on a body you did not last write is a silent revert waiting to
--     happen. The marketplace's checks are their own function, called alongside it.
--   * No auction arm yet. `escrows.source_kind` is where A4 adds one; today the CHECK admits only
--     'lottery' because that is the only source that can exist.
--
-- Nothing reads these tables when this applies. There is no product lottery, so there is no escrow.
--
-- ── 🩸 STEP 2 OF 2. `20260817180000_m3_enum_labels.sql` MUST BE APPLIED AND COMMITTED FIRST. ──────
-- `ALTER TYPE … ADD VALUE` is legal inside a transaction on PG12+, but the new label **cannot be
-- USED until that transaction commits** — and the proof block below opens a fulfilment, which writes
-- a `fulfilment_address_needed` notification. Shipping M3 as one file fails with
-- "unsafe use of new value … of enum type notification_type". That is why the labels are their own
-- file; read its header for why dropping `--single-transaction` is not the alternative.
--
-- Applied BY HAND on the box, IN THIS ORDER:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260817180000_m3_enum_labels.sql
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260817180100_m3_escrow_fulfilment.sql
--
-- Idempotent.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. escrows ═══════════════════════ */

CREATE TABLE IF NOT EXISTS public.escrows (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- One core, two consumers (§2.3). A4 adds 'auction' here and its own id column; stating the arm
  -- explicitly now means the day it does, every query that forgot to filter breaks loudly.
  source_kind        text NOT NULL DEFAULT 'lottery' CHECK (source_kind IN ('lottery')),
  lottery_id         uuid REFERENCES public.lotteries(id) ON DELETE RESTRICT,

  product_id         uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  -- The creator who owes the product, and the ticket OWNER who won it. Owner, never payer: a gift is
  -- bought by one person for another and only `lottery_tickets.user_id` can win.
  seller_id          uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  beneficiary_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,

  network            text NOT NULL,

  -- The pot, and the split SNAPSHOTTED at draw. Read from the lottery's own columns, never from
  -- `fee_settings` — a fee change must never reach money somebody has already paid in (F1's rule).
  amount_sun         bigint NOT NULL CHECK (amount_sun > 0),
  seller_share_sun   bigint NOT NULL CHECK (seller_share_sun >= 0),
  platform_fee_sun   bigint NOT NULL CHECK (platform_fee_sun >= 0),

  --   funding      — the lottery→escrow transfer is in flight
  --   held         — the coin is in the escrow wallet and the fulfilment is running
  --   releasing    — delivery confirmed; paying the seller + the platform fee
  --   released     — closed, seller paid
  --   compensating — delivery failed; paying the winner the seller's share instead
  --   compensated  — closed, winner compensated
  --   failed       — a leg could not be completed and needs an operator
  status             text NOT NULL DEFAULT 'funding'
                       CHECK (status IN ('funding','held','releasing','released','compensating','compensated','failed')),
  -- Null until the fulfilment decides. This is the ONE field that says where the money went.
  resolution         text CHECK (resolution IS NULL OR resolution IN ('seller','winner_compensation')),

  fund_transaction_id         uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  release_transaction_id      uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  fee_transaction_id          uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  compensation_transaction_id uuid REFERENCES public.transactions(id) ON DELETE SET NULL,

  failure_reason     text,

  created_at         timestamptz NOT NULL DEFAULT now(),
  funded_at          timestamptz,
  resolved_at        timestamptz,
  closed_at          timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT now(),

  -- 🎯 THE invariant, asserted by the schema and not by whoever writes the row: the two shares are
  -- the pot. If these can drift, the escrow wallet's balance stops meaning anything and the audit
  -- below has nothing to compare against.
  CONSTRAINT escrows_shares_sum CHECK (seller_share_sun + platform_fee_sun = amount_sun),

  -- The source arm must actually be present. A NULL lottery_id on a 'lottery' escrow is an escrow
  -- with no way back to what funded it.
  CONSTRAINT escrows_source_arm CHECK (
    (source_kind = 'lottery' AND lottery_id IS NOT NULL)
  ),

  -- A closed escrow states where it paid. Enforced rather than trusted, because "released with no
  -- resolution" is exactly the row an audit cannot interpret.
  CONSTRAINT escrows_closed_has_resolution CHECK (
    (status IN ('released','compensated')) = (resolution IS NOT NULL AND closed_at IS NOT NULL)
  )
);

COMMENT ON TABLE public.escrows IS
  'Marketplace M3: the pot of a product-prize lottery (later, an auction), held until delivery resolves it.';
COMMENT ON COLUMN public.escrows.beneficiary_id IS
  'The ticket OWNER who won — never the payer. Gifts exist and only lottery_tickets.user_id can win.';

-- One escrow per lottery. A second would mean the same pot escrowed twice.
CREATE UNIQUE INDEX IF NOT EXISTS escrows_lottery_key ON public.escrows (lottery_id)
  WHERE lottery_id IS NOT NULL;
-- The sweeper's read: everything not yet closed.
CREATE INDEX IF NOT EXISTS escrows_open_idx ON public.escrows (status, created_at)
  WHERE status NOT IN ('released','compensated');
CREATE INDEX IF NOT EXISTS escrows_seller_idx      ON public.escrows (seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS escrows_beneficiary_idx ON public.escrows (beneficiary_id, created_at DESC);


/* ═══════════════════════ 2. fulfillments ═══════════════════════ */

CREATE TABLE IF NOT EXISTS public.fulfillments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- UNIQUE: one delivery per escrow. Two fulfilments racing one pot is a double-pay.
  escrow_id      uuid NOT NULL UNIQUE REFERENCES public.escrows(id) ON DELETE RESTRICT,

  product_id     uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  seller_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  winner_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,

  --   awaiting_address → address_provided → shipped → confirmed
  --                                                 ↘ disputed  (M4 arbitrates)
  --                    ↘ failed        (nobody shipped / delivery impossible)
  --                    ↘ cash_settled  (the winner took the cash alternative)
  status         text NOT NULL DEFAULT 'awaiting_address'
                   CHECK (status IN ('awaiting_address','address_provided','shipped',
                                     'confirmed','disputed','failed','cash_settled')),

  -- Entered per fulfilment, deliberately NOT an address book: the platform stores the one address it
  -- needs for the one parcel, and nothing accumulates.
  -- ⚠️ "the seller sees the address only from address_provided onward" is a PROJECTION rule enforced
  --    by the API, NOT an RLS rule. RLS scopes ROWS, never COLUMNS — a row policy cannot hide one
  --    column, and believing otherwise is how this codebase once made every privileged column on
  --    `lotteries` writable. The browser holds no grant here at all; see the grants section.
  address        jsonb,

  tracking_carrier text,
  tracking_number  text,

  -- Deadlines. Every one of them has an expiry that MOVES the machine; none of them can be waited
  -- out into a state where money simply stays put.
  address_due_at timestamptz,
  ship_due_at    timestamptz,
  confirm_due_at timestamptz,
  -- So a reminder is sent once rather than on every sweeper tick.
  reminded_at    timestamptz,

  address_provided_at timestamptz,
  shipped_at          timestamptz,
  confirmed_at        timestamptz,
  disputed_at         timestamptz,
  failed_at           timestamptz,
  cash_settled_at     timestamptz,

  cash_offered_at  timestamptz,
  failure_reason   text,

  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  -- A shipped parcel has a tracking number. Shipping with nothing to track is indistinguishable from
  -- claiming to have shipped, which is the whole thing the deadline is supposed to test.
  CONSTRAINT fulfillments_shipped_has_tracking CHECK (
    status <> 'shipped' OR (coalesce(btrim(tracking_number), '') <> '' AND shipped_at IS NOT NULL)
  ),
  -- Likewise: past awaiting_address there IS an address, except on the two paths that never needed
  -- one (nobody ever gave it, or the winner took cash instead).
  CONSTRAINT fulfillments_progress_has_address CHECK (
    status NOT IN ('address_provided','shipped','confirmed','disputed')
    OR (address IS NOT NULL AND address_provided_at IS NOT NULL)
  )
);

COMMENT ON TABLE public.fulfillments IS
  'Marketplace M3: the delivery of one escrowed product, on deadlines. Silence always resolves.';

CREATE INDEX IF NOT EXISTS fulfillments_winner_idx ON public.fulfillments (winner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS fulfillments_seller_idx ON public.fulfillments (seller_id, created_at DESC);
-- The sweeper's read: live rows only, oldest deadline first.
CREATE INDEX IF NOT EXISTS fulfillments_live_idx ON public.fulfillments (status)
  WHERE status IN ('awaiting_address','address_provided','shipped');


/* ═══════════════════════ 3. settings: the deadlines, and the one open call ═══════════════════════ */

-- Merged into the M2 key rather than a second one: an operator looking for "the marketplace's
-- settings" should find them in one place. jsonb_build_object || so a re-run cannot clobber
-- products_enabled or a value an operator has since changed.
UPDATE public.platform_settings
   SET value = jsonb_build_object(
                 'address_days',  7,   -- winner has this long to give an address (§7 #4)
                 'ship_days',     7,   -- seller has this long to ship after receiving it
                 'confirm_days', 30,   -- winner has this long to confirm; silence auto-confirms
                 -- ❓ §7 decision #6 is RAMIN'S OPEN CALL: the winner never gives an address at all.
                 -- 'seller' pays the seller's share to the seller (the plan's proposal — they were
                 -- ready to ship); 'platform' sends it to the platform fee wallet instead. Seeded to
                 -- the plan's proposal, and it is a SETTING precisely so his answer costs one UPDATE
                 -- rather than a migration. Nothing reads it until P1 exists to create an escrow.
                 'silent_winner_resolution', 'seller'
               ) || value
 WHERE key = 'marketplace_settings';


/* ═══════════════════════ 4. helpers ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.marketplace_settings_int(p_key text, p_default int)
RETURNS int
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT (value ->> p_key)::int FROM public.platform_settings WHERE key = 'marketplace_settings'
  ), p_default);
$$;

CREATE OR REPLACE FUNCTION public.touch_fulfilment_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS escrows_touch_trg ON public.escrows;
CREATE TRIGGER escrows_touch_trg BEFORE UPDATE ON public.escrows
  FOR EACH ROW EXECUTE FUNCTION public.touch_fulfilment_updated_at();

DROP TRIGGER IF EXISTS fulfillments_touch_trg ON public.fulfillments;
CREATE TRIGGER fulfillments_touch_trg BEFORE UPDATE ON public.fulfillments
  FOR EACH ROW EXECUTE FUNCTION public.touch_fulfilment_updated_at();

-- Notifications are written by the transition functions themselves, so a transition and the telling
-- of it cannot come apart. `notifications` is append-only from here's point of view.
CREATE OR REPLACE FUNCTION public.fulfilment_notify(
  p_user uuid, p_type text, p_title text, p_body text, p_data jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (p_user, p_type::public.notification_type, p_title, p_body, p_data);
END $$;


/* ═══════════════════════ 5. the state machine ═══════════════════════ */
--
-- One function per transition, each its own transaction, each asserting what it believed before it
-- writes. The shape is `claim_game_stakes`': lock the row, test the precondition ON THE LOCKED ROW,
-- write conditionally, and make the function RAISE rather than return a soft failure — a transition
-- that quietly does nothing is the bug that took nine days to find in the lotteries policy.
--
-- Every one of them takes the ACTING user and checks it. The API proves the session; these prove the
-- session is the right party for this transition, so a correct session on the wrong fulfilment
-- cannot advance it.

-- ── open: called by P1 at draw, after the escrow row exists ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fulfilment_open(p_escrow_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_e  public.escrows;
  v_id uuid;
  v_days int := public.marketplace_settings_int('address_days', 7);
BEGIN
  SELECT * INTO v_e FROM public.escrows WHERE id = p_escrow_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'escrow % not found', p_escrow_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_e.status <> 'held' THEN
    RAISE EXCEPTION 'escrow % is % — a fulfilment opens only on a funded (held) escrow', p_escrow_id, v_e.status
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.fulfillments (escrow_id, product_id, seller_id, winner_id, address_due_at)
  VALUES (p_escrow_id, v_e.product_id, v_e.seller_id, v_e.beneficiary_id,
          now() + make_interval(days => v_days))
  RETURNING id INTO v_id;

  PERFORM public.fulfilment_notify(v_e.beneficiary_id, 'fulfilment_address_needed',
    'You won a product — tell us where to send it',
    'Add your shipping address within ' || v_days || ' days so the seller can post it.',
    jsonb_build_object('fulfilment_id', v_id, 'escrow_id', p_escrow_id, 'due_days', v_days));

  RETURN v_id;
END $$;

-- ── the winner gives an address ──────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fulfilment_provide_address(
  p_fulfilment_id uuid, p_actor uuid, p_address jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_f public.fulfillments;
  v_days int := public.marketplace_settings_int('ship_days', 7);
BEGIN
  SELECT * INTO v_f FROM public.fulfillments WHERE id = p_fulfilment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fulfilment % not found', p_fulfilment_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_f.winner_id <> p_actor THEN
    RAISE EXCEPTION 'only the winner may give the address' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_f.status <> 'awaiting_address' THEN
    RAISE EXCEPTION 'fulfilment % is %, not awaiting_address', p_fulfilment_id, v_f.status
      USING ERRCODE = 'check_violation';
  END IF;
  -- The shape is checked here rather than only in the form: this function is the one door, and a
  -- parcel cannot be posted to a blank line.
  IF coalesce(btrim(p_address ->> 'line1'), '') = ''
     OR coalesce(btrim(p_address ->> 'city'), '') = ''
     OR coalesce(btrim(p_address ->> 'country'), '') !~ '^[A-Z]{2}$'
     OR coalesce(btrim(p_address ->> 'recipient'), '') = '' THEN
    RAISE EXCEPTION 'address needs recipient, line1, city and a 2-letter country'
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.fulfillments
     SET status = 'address_provided',
         address = p_address,
         address_provided_at = now(),
         ship_due_at = now() + make_interval(days => v_days),
         reminded_at = NULL           -- a new deadline gets its own reminder
   WHERE id = p_fulfilment_id;

  PERFORM public.fulfilment_notify(v_f.seller_id, 'fulfilment_address_provided',
    'Your winner sent their address',
    'Post the item and add its tracking number within ' || v_days || ' days.',
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'due_days', v_days));
END $$;

-- ── the seller posts it ──────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fulfilment_mark_shipped(
  p_fulfilment_id uuid, p_actor uuid, p_carrier text, p_tracking text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_f public.fulfillments;
  v_days int := public.marketplace_settings_int('confirm_days', 30);
BEGIN
  SELECT * INTO v_f FROM public.fulfillments WHERE id = p_fulfilment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fulfilment % not found', p_fulfilment_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_f.seller_id <> p_actor THEN
    RAISE EXCEPTION 'only the seller may mark it shipped' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_f.status <> 'address_provided' THEN
    RAISE EXCEPTION 'fulfilment % is %, not address_provided', p_fulfilment_id, v_f.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF coalesce(btrim(p_tracking), '') = '' THEN
    RAISE EXCEPTION 'a tracking number is required to mark it shipped' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.fulfillments
     SET status = 'shipped',
         tracking_carrier = nullif(btrim(p_carrier), ''),
         tracking_number = btrim(p_tracking),
         shipped_at = now(),
         confirm_due_at = now() + make_interval(days => v_days),
         reminded_at = NULL
   WHERE id = p_fulfilment_id;

  PERFORM public.fulfilment_notify(v_f.winner_id, 'fulfilment_shipped',
    'Your prize is on its way',
    'Confirm it arrived, or open a dispute, within ' || v_days || ' days. Silence confirms it.',
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'carrier', p_carrier,
                       'tracking', btrim(p_tracking), 'due_days', v_days));
END $$;

-- ── the winner confirms (or the clock does it for them) ──────────────────────────────────────────
--
-- `p_actor IS NULL` means the sweeper is confirming on a deadline. That is the same code path on
-- purpose: the recovery story and the happy path being one function is the only way the recovery
-- story is ever actually tested (GameSettlementSweeper's argument, applied to a transition).
CREATE OR REPLACE FUNCTION public.fulfilment_confirm_receipt(
  p_fulfilment_id uuid, p_actor uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_f public.fulfillments;
BEGIN
  SELECT * INTO v_f FROM public.fulfillments WHERE id = p_fulfilment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fulfilment % not found', p_fulfilment_id USING ERRCODE = 'no_data_found'; END IF;
  IF p_actor IS NOT NULL AND v_f.winner_id <> p_actor THEN
    RAISE EXCEPTION 'only the winner may confirm receipt' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_f.status <> 'shipped' THEN
    RAISE EXCEPTION 'fulfilment % is %, not shipped', p_fulfilment_id, v_f.status
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.fulfillments
     SET status = 'confirmed', confirmed_at = now()
   WHERE id = p_fulfilment_id;

  -- The escrow is told to pay the seller. It does not pay HERE: money leaves in the sweeper, one
  -- confirmed on-chain leg at a time, so a failed transfer is retried rather than lost.
  UPDATE public.escrows
     SET status = 'releasing', resolution = 'seller', resolved_at = now()
   WHERE id = v_f.escrow_id AND status = 'held';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'escrow % was not held when its fulfilment confirmed', v_f.escrow_id
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM public.fulfilment_notify(v_f.seller_id, 'fulfilment_confirmed',
    'Delivery confirmed — your payout is on the way',
    'The winner confirmed receipt. Your share is being released from escrow.',
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'escrow_id', v_f.escrow_id,
                       'auto', p_actor IS NULL));
END $$;

-- ── delivery failed: the winner is compensated in coin instead ───────────────────────────────────
--
-- One function for every way it can fail — nobody shipped, the winner chose cash, delivery proved
-- impossible, an M4 dispute went against the seller — because the MONEY is identical in all of them
-- and a second function would be a second chance to get the money wrong.
CREATE OR REPLACE FUNCTION public.fulfilment_fail(
  p_fulfilment_id uuid, p_reason text, p_terminal_status text DEFAULT 'failed')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_f public.fulfillments;
BEGIN
  IF p_terminal_status NOT IN ('failed','cash_settled') THEN
    RAISE EXCEPTION 'terminal status must be failed or cash_settled, got %', p_terminal_status
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_f FROM public.fulfillments WHERE id = p_fulfilment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fulfilment % not found', p_fulfilment_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_f.status IN ('confirmed','failed','cash_settled') THEN
    RAISE EXCEPTION 'fulfilment % is already terminal (%)', p_fulfilment_id, v_f.status
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.fulfillments
     SET status = p_terminal_status,
         failure_reason = left(coalesce(p_reason, ''), 500),
         failed_at      = CASE WHEN p_terminal_status = 'failed'       THEN now() ELSE failed_at END,
         cash_settled_at= CASE WHEN p_terminal_status = 'cash_settled' THEN now() ELSE cash_settled_at END
   WHERE id = p_fulfilment_id;

  UPDATE public.escrows
     SET status = 'compensating', resolution = 'winner_compensation', resolved_at = now(),
         failure_reason = left(coalesce(p_reason, ''), 500)
   WHERE id = v_f.escrow_id AND status = 'held';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'escrow % was not held when its fulfilment failed', v_f.escrow_id
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM public.fulfilment_notify(v_f.winner_id, 'fulfilment_failed',
    'Your prize could not be delivered — you are being paid instead',
    'The item was not delivered, so its value is being paid to you from escrow.',
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'escrow_id', v_f.escrow_id, 'reason', p_reason));
  PERFORM public.fulfilment_notify(v_f.seller_id, 'fulfilment_failed',
    'A delivery of yours failed',
    'The winner is being compensated from escrow and this counts against your fulfilment record.',
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'escrow_id', v_f.escrow_id, 'reason', p_reason));
END $$;

-- ── the winner takes the cash alternative ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fulfilment_choose_cash(p_fulfilment_id uuid, p_actor uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_f public.fulfillments;
  v_allowed boolean;
BEGIN
  SELECT * INTO v_f FROM public.fulfillments WHERE id = p_fulfilment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fulfilment % not found', p_fulfilment_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_f.winner_id <> p_actor THEN
    RAISE EXCEPTION 'only the winner may take the cash alternative' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The seller declared this at creation. Offering it when they did not would rewrite their terms
  -- after the fact.
  SELECT cash_alternative INTO v_allowed FROM public.products WHERE id = v_f.product_id;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'this product does not offer a cash alternative' USING ERRCODE = 'check_violation';
  END IF;
  -- Only before it is in the post. Once it ships, "I want cash instead" is a dispute, not a choice.
  IF v_f.status NOT IN ('awaiting_address','address_provided') THEN
    RAISE EXCEPTION 'the cash alternative is only available before shipping (fulfilment is %)', v_f.status
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM public.fulfilment_fail(p_fulfilment_id, 'winner chose the cash alternative', 'cash_settled');
END $$;

-- ── the deadlines, enforced ──────────────────────────────────────────────────────────────────────
--
-- The sweeper's single call. Returns what it did so the caller can log a number rather than assume.
-- Three rules, and the interesting one is the third:
--   * address overdue   → fail (the winner never said where; §7 #6 decides who gets the seller share)
--   * shipping overdue  → fail (nobody posted it) — the non-delivery path of Problem 1
--   * confirm overdue   → CONFIRM. Silence after shipping means it arrived; the seller has done
--                         everything asked of them and must not be held hostage by a silent winner.
CREATE OR REPLACE FUNCTION public.fulfilment_expire_deadlines()
RETURNS TABLE(v_action text, v_fulfilment_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
BEGIN
  -- ⚠️ A RETURNS TABLE column is in scope INSIDE the body, so the OUT names carry a `v_` prefix and
  --    the loop variable is a record — an inner column named `fulfilment_id` would be ambiguous at
  --    runtime, not at create time.
  FOR r IN
    SELECT f.id, f.status, f.address_due_at, f.ship_due_at, f.confirm_due_at
      FROM public.fulfillments f
      JOIN public.escrows e ON e.id = f.escrow_id
     WHERE f.status IN ('awaiting_address','address_provided','shipped')
       AND e.status = 'held'          -- never touch a fulfilment whose escrow is mid-payout
       AND (   (f.status = 'awaiting_address'  AND f.address_due_at  IS NOT NULL AND f.address_due_at  < now())
            OR (f.status = 'address_provided'  AND f.ship_due_at     IS NOT NULL AND f.ship_due_at     < now())
            OR (f.status = 'shipped'           AND f.confirm_due_at  IS NOT NULL AND f.confirm_due_at  < now()))
     ORDER BY f.created_at
     LIMIT 200
  LOOP
    BEGIN
      IF r.status = 'shipped' THEN
        PERFORM public.fulfilment_confirm_receipt(r.id, NULL);
        v_action := 'auto_confirmed';
      ELSIF r.status = 'awaiting_address' THEN
        PERFORM public.fulfilment_fail(r.id, 'winner did not provide a shipping address in time', 'failed');
        v_action := 'address_expired';
      ELSE
        PERFORM public.fulfilment_fail(r.id, 'seller did not ship in time', 'failed');
        v_action := 'ship_expired';
      END IF;
      v_fulfilment_id := r.id;
      RETURN NEXT;
    EXCEPTION WHEN OTHERS THEN
      -- One bad row must not stop the other 199. It stays overdue and is retried next tick, and the
      -- alert checks below are what make sure a permanently stuck row is seen by a person.
      v_action := 'error:' || SQLERRM;
      v_fulfilment_id := r.id;
      RETURN NEXT;
    END;
  END LOOP;
END $$;


/* ═══════════════════════ 6. the audit — what nothing else would notice ═══════════════════════ */
--
-- Every invariant here is asserted at WRITE time by a constraint or a transition function, so this
-- can only ever find rows that did NOT go through them. That is precisely the class of problem no
-- other check would see. Same argument as `game_settlement_audit()`, and the same shape.
CREATE OR REPLACE FUNCTION public.escrow_settlement_audit()
RETURNS TABLE(escrow_id uuid, status text, amount_sun bigint, paid_sun bigint, problem text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH sums AS (
    SELECT e.id, e.status, e.amount_sun, e.seller_share_sun, e.platform_fee_sun,
           e.resolution, e.funded_at, e.resolved_at, e.closed_at, e.created_at,
           e.release_transaction_id, e.fee_transaction_id, e.compensation_transaction_id,
           coalesce(t.paid, 0) AS paid,
           f.id AS fid, f.status AS fstatus
      FROM public.escrows e
      LEFT JOIN public.fulfillments f ON f.escrow_id = e.id
      LEFT JOIN LATERAL (
        SELECT sum(tr.amount)::bigint AS paid
          FROM public.transactions tr
         WHERE tr.id IN (e.release_transaction_id, e.fee_transaction_id, e.compensation_transaction_id)
           AND tr.status = 'completed'
      ) t ON true
  )
  -- ⚠️ Qualified with the CTE alias throughout. A `RETURNS TABLE` column name is in scope inside the
  -- body, and `status` / `amount_sun` are both an OUT name and a real column here — exactly the
  -- ambiguity that only shows up at runtime.
  SELECT s.id, s.status, s.amount_sun, s.paid,
         CASE
           -- Stated as rules, not as lists of live states: a status added later must not quietly
           -- stop being audited (the lesson from the lotteries policy's stale enum list).
           WHEN s.status IN ('released','compensated') AND s.paid <> s.amount_sun
             THEN 'closed but the completed transfers do not add up to the pot'
           WHEN s.status IN ('released','compensated') AND s.resolution IS NULL
             THEN 'closed without saying where the money went'
           WHEN s.status = 'held' AND s.fid IS NULL
             THEN 'funded but no fulfilment was ever opened'
           WHEN s.status = 'held' AND s.fstatus IN ('confirmed','failed','cash_settled')
             THEN 'fulfilment is terminal but the escrow was never told'
           WHEN s.status = 'funding' AND s.created_at < now() - interval '2 hours'
             THEN 'stuck funding for over two hours'
           WHEN s.status IN ('releasing','compensating') AND s.resolved_at < now() - interval '6 hours'
             THEN 'stuck mid-payout for over six hours'
           WHEN s.status = 'failed'
             THEN 'a leg failed and needs an operator'
         END AS problem
    FROM sums s
   WHERE (s.status IN ('released','compensated') AND (s.paid <> s.amount_sun OR s.resolution IS NULL))
      OR (s.status = 'held' AND (s.fid IS NULL OR s.fstatus IN ('confirmed','failed','cash_settled')))
      OR (s.status = 'funding' AND s.created_at < now() - interval '2 hours')
      OR (s.status IN ('releasing','compensating') AND s.resolved_at < now() - interval '6 hours')
      OR (s.status = 'failed');
$$;


/* ═══════════════════════ 7. alerts ═══════════════════════ */
--
-- Its OWN function, called alongside `admin_run_alert_checks()` rather than merged into it. That
-- function is 5 KB of rules this phase did not write, and a CREATE OR REPLACE on a body you did not
-- last write is a silent revert waiting to happen — it has already happened once on this database.
CREATE OR REPLACE FUNCTION public.marketplace_run_alert_checks()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_raised  int := 0;
  v_bad     int;
  v_soon    int;
  v_overdue int;
  v_stuck   int;
BEGIN
  -- 1) the audit found something. This is the loudest one: it means a row bypassed the machine.
  SELECT count(*) INTO v_bad FROM public.escrow_settlement_audit();
  IF v_bad > 0 THEN
    PERFORM public.raise_admin_alert('crit', 'escrow',
      v_bad || ' escrow' || CASE WHEN v_bad = 1 THEN '' ELSE 's' END || ' failing the settlement audit',
      'An escrow does not add up, is stuck, or its fulfilment is terminal while the escrow is not. Run escrow_settlement_audit().',
      jsonb_build_object('count', v_bad), 'escrow_audit', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('escrow_audit');
  END IF;

  -- 2) a deadline breach the sweeper has not cleared. The sweeper runs every minute, so anything
  --    still overdue after an hour is a row it cannot process — the exact thing to look at.
  SELECT count(*) INTO v_overdue
    FROM public.fulfillments f JOIN public.escrows e ON e.id = f.escrow_id
   WHERE e.status = 'held'
     AND (   (f.status = 'awaiting_address' AND f.address_due_at < now() - interval '1 hour')
          OR (f.status = 'address_provided' AND f.ship_due_at    < now() - interval '1 hour')
          OR (f.status = 'shipped'          AND f.confirm_due_at < now() - interval '1 hour'));
  IF v_overdue > 0 THEN
    PERFORM public.raise_admin_alert('crit', 'shipping',
      v_overdue || ' fulfilment deadline' || CASE WHEN v_overdue = 1 THEN '' ELSE 's' END || ' past due and not swept',
      'The escrow sweeper should have resolved these within a minute. It is stopped, or these rows keep raising.',
      jsonb_build_object('count', v_overdue), 'fulfilment_overdue', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('fulfilment_overdue');
  END IF;

  -- 3) warn BEFORE it expires, per §1 Problem 2 (warn at T-24h). This one is information, not a
  --    fault: it is the window in which a person can still nudge a seller.
  SELECT count(*) INTO v_soon
    FROM public.fulfillments f JOIN public.escrows e ON e.id = f.escrow_id
   WHERE e.status = 'held'
     AND (   (f.status = 'awaiting_address' AND f.address_due_at BETWEEN now() AND now() + interval '24 hours')
          OR (f.status = 'address_provided' AND f.ship_due_at    BETWEEN now() AND now() + interval '24 hours')
          OR (f.status = 'shipped'          AND f.confirm_due_at BETWEEN now() AND now() + interval '24 hours'));
  IF v_soon > 0 THEN
    PERFORM public.raise_admin_alert('warn', 'shipping',
      v_soon || ' fulfilment deadline' || CASE WHEN v_soon = 1 THEN '' ELSE 's' END || ' inside 24 hours',
      'These resolve automatically when they expire; this is the window to intervene first.',
      jsonb_build_object('count', v_soon), 'fulfilment_due_soon', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('fulfilment_due_soon');
  END IF;

  -- 4) disputes waiting. M4 arbitrates them; until it exists, this is how anybody knows.
  SELECT count(*) INTO v_stuck FROM public.fulfillments WHERE status = 'disputed';
  IF v_stuck > 0 THEN
    PERFORM public.raise_admin_alert('warn', 'shipping',
      v_stuck || ' disputed fulfilment' || CASE WHEN v_stuck = 1 THEN '' ELSE 's' END || ' awaiting arbitration',
      'A dispute freezes the deadline clock, so these do not resolve on their own.',
      jsonb_build_object('count', v_stuck), 'fulfilment_disputed', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('fulfilment_disputed');
  END IF;

  RETURN v_raised;
END $$;


/* ═══════════════════════ 8. grants: revoke first, always ═══════════════════════ */

REVOKE ALL ON public.escrows      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.fulfillments FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.escrows      TO service_role;
GRANT ALL ON public.fulfillments TO service_role;

-- No browser grant, exactly as M2. And here it is load-bearing rather than tidy: `fulfillments`
-- holds a postal address. The rule "the seller sees it only from address_provided onward" is a
-- COLUMN rule, and RLS cannot express a column rule — so the door stays shut and the API projects.

DO $$
DECLARE r record;
BEGIN
  -- Every function this file defines, revoked in one place so a name added later cannot be missed.
  FOR r IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('marketplace_settings_int','touch_fulfilment_updated_at','fulfilment_notify',
                         'fulfilment_open','fulfilment_provide_address','fulfilment_mark_shipped',
                         'fulfilment_confirm_receipt','fulfilment_fail','fulfilment_choose_cash',
                         'fulfilment_expire_deadlines','escrow_settlement_audit',
                         'marketplace_run_alert_checks')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $$;


/* ═══════════════════════ 9. RLS ═══════════════════════ */
--
-- Inert today (no grants behind it) and written anyway, so the day a phase opens a browser read the
-- row scope is already right instead of being remembered.
ALTER TABLE public.escrows      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS escrows_party_read ON public.escrows;
CREATE POLICY escrows_party_read ON public.escrows
  FOR SELECT TO authenticated
  USING (seller_id = (SELECT auth.uid()) OR beneficiary_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS escrows_admin_read ON public.escrows;
CREATE POLICY escrows_admin_read ON public.escrows
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_access aa WHERE aa.user_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS fulfillments_party_read ON public.fulfillments;
CREATE POLICY fulfillments_party_read ON public.fulfillments
  FOR SELECT TO authenticated
  USING (winner_id = (SELECT auth.uid()) OR seller_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS fulfillments_admin_read ON public.fulfillments;
CREATE POLICY fulfillments_admin_read ON public.fulfillments
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_access aa WHERE aa.user_id = (SELECT auth.uid())));




/* ═══════════════════════ 10. prove it ═══════════════════════ */
--
-- Drives the machine rather than admiring it: every happy transition, every refusal, and a CONTROL
-- beside each refusal — because three rejections only prove that writes fail, and it is the accepted
-- legal case that proves the bound is not too tight.
--
-- ⚠️ Every refusal is its own inner `BEGIN … EXCEPTION … END`. A caught exception in PL/pgSQL rolls
--    back to the start of the block that caught it, so a single outer handler would silently undo
--    every write the probe had already made and the later stages would test nothing.
--
-- All fixtures are created and removed inside this block, tracked by id rather than matched by
-- title afterwards. The migration must leave zero rows behind.

DO $$
DECLARE
  v_missing text;
  v_seller  uuid; v_winner uuid; v_cat uuid;
  v_lot_a   uuid; v_lot_b uuid;
  v_prod    uuid; v_prod_nocash uuid;
  v_esc     uuid; v_ful uuid;
  v_esc2    uuid; v_ful2 uuid;
  v_ok      boolean;
  v_status  text; v_res text;
  v_n       int;
  v_notes   uuid[] := '{}';
BEGIN
  /* ── 1. enum labels ──────────────────────────────────────────────────────────────────────────
     Checked in `pg_enum`, NOT by casting a literal: a label added by THIS transaction cannot be
     used until it commits, so a cast would fail on the first run and pass on the second — which is
     the worst possible kind of green. */
  SELECT string_agg(w, ',') INTO v_missing FROM (
    SELECT w FROM unnest(ARRAY['escrow_fund','escrow_release','escrow_compensation']) w
     WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                        WHERE t.typname = 'tx_type' AND e.enumlabel = w)) s;
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'M3: tx_type missing %', v_missing; END IF;

  SELECT string_agg(w, ',') INTO v_missing FROM (
    SELECT w FROM unnest(ARRAY['fulfilment_address_needed','fulfilment_address_provided','fulfilment_shipped',
                               'fulfilment_confirmed','fulfilment_deadline_soon','fulfilment_failed',
                               'escrow_released','escrow_compensated']) w
     WHERE NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                        WHERE t.typname = 'notification_type' AND e.enumlabel = w)) s;
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'M3: notification_type missing %', v_missing; END IF;

  /* ── 2. grants: all THREE of the recipe's counts must be zero ────────────────────────────────
     `pg_default_acl` on this stack grants ALL on new tables AND EXECUTE on new functions to
     anon/authenticated, so a migration that only writes GRANTs leaves all three non-zero. */
  SELECT count(*) INTO v_n FROM information_schema.table_privileges
   WHERE table_schema = 'public' AND table_name IN ('escrows','fulfillments')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n > 0 THEN RAISE EXCEPTION 'M3: % table privileges still held by clients', v_n; END IF;

  SELECT count(*) INTO v_n FROM information_schema.column_privileges
   WHERE table_schema = 'public' AND table_name IN ('escrows','fulfillments')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n > 0 THEN RAISE EXCEPTION 'M3: % column privileges still held by clients', v_n; END IF;

  SELECT count(*) INTO v_n FROM information_schema.routine_privileges
   WHERE routine_schema = 'public'
     AND (routine_name LIKE 'fulfilment%' OR routine_name LIKE 'escrow_settlement%'
          OR routine_name LIKE 'marketplace_%')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n > 0 THEN RAISE EXCEPTION 'M3: % function EXECUTE grants still held by clients', v_n; END IF;

  /* ── 3. the settings merged, and did not clobber M2's key ────────────────────────────────── */
  IF public.marketplace_settings_int('address_days', -1) <> 7
     OR public.marketplace_settings_int('ship_days', -1) <> 7
     OR public.marketplace_settings_int('confirm_days', -1) <> 30 THEN
    RAISE EXCEPTION 'M3: deadline settings did not land';
  END IF;
  PERFORM 1 FROM public.platform_settings
   WHERE key = 'marketplace_settings'
     AND value ? 'products_enabled' AND value ? 'silent_winner_resolution';
  IF NOT FOUND THEN RAISE EXCEPTION 'M3: the settings merge dropped a key'; END IF;

  /* ── 4. fixtures ─────────────────────────────────────────────────────────────────────────────
     Two DISTINCT lotteries, because `escrows_lottery_key` allows one escrow per lottery — the
     failure arm needs its own. */
  SELECT id INTO v_seller FROM public.users WHERE email = 'myclover.win@gmail.com' LIMIT 1;
  SELECT id INTO v_winner FROM public.users WHERE id <> v_seller ORDER BY created_at LIMIT 1;
  SELECT id INTO v_cat    FROM public.lottery_categories WHERE is_active ORDER BY sort_order LIMIT 1;
  SELECT id INTO v_lot_a  FROM public.lotteries ORDER BY created_at DESC LIMIT 1;
  SELECT id INTO v_lot_b  FROM public.lotteries WHERE id <> v_lot_a ORDER BY created_at DESC LIMIT 1;

  IF v_seller IS NULL OR v_winner IS NULL OR v_cat IS NULL OR v_lot_a IS NULL THEN
    RAISE NOTICE 'M3: no fixtures available — schema, grants and settings proven; behaviour UNPROVEN';
    RETURN;
  END IF;

  INSERT INTO public.products (seller_id, category_id, title, condition, estimated_value_sun,
                               ships_worldwide, cash_alternative)
  VALUES (v_seller, v_cat, 'M3 probe product', 'new', 250000000, true, true)
  RETURNING id INTO v_prod;
  INSERT INTO public.products (seller_id, category_id, title, condition, estimated_value_sun,
                               ships_worldwide, cash_alternative)
  VALUES (v_seller, v_cat, 'M3 probe no-cash', 'new', 250000000, true, false)
  RETURNING id INTO v_prod_nocash;

  /* ── 5. the shares invariant, then its control ──────────────────────────────────────────────── */
  v_ok := false;
  BEGIN
    INSERT INTO public.escrows (lottery_id, product_id, seller_id, beneficiary_id, network,
                                amount_sun, seller_share_sun, platform_fee_sun, status)
    VALUES (v_lot_a, v_prod, v_seller, v_winner, 'tron_nile', 1000, 900, 50, 'held');
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: shares that do not sum to the pot were ACCEPTED'; END IF;

  /* ── 6. a 'lottery' escrow with no lottery_id has no way back to its pot ─────────────────────── */
  v_ok := false;
  BEGIN
    INSERT INTO public.escrows (product_id, seller_id, beneficiary_id, network,
                                amount_sun, seller_share_sun, platform_fee_sun, status)
    VALUES (v_prod, v_seller, v_winner, 'tron_nile', 1000, 900, 100, 'held');
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: an escrow with a NULL source arm was ACCEPTED'; END IF;

  /* ── 7. the control: the same row, correct ─────────────────────────────────────────────────── */
  INSERT INTO public.escrows (lottery_id, product_id, seller_id, beneficiary_id, network,
                              amount_sun, seller_share_sun, platform_fee_sun, status, funded_at)
  VALUES (v_lot_a, v_prod, v_seller, v_winner, 'tron_nile', 1000, 900, 100, 'held', now())
  RETURNING id INTO v_esc;
  IF v_esc IS NULL THEN RAISE EXCEPTION 'M3: the CONTROL escrow was refused'; END IF;

  /* ── 8. a fulfilment opens only on a funded escrow ─────────────────────────────────────────── */
  v_ok := false;
  BEGIN
    UPDATE public.escrows SET status = 'funding' WHERE id = v_esc;
    PERFORM public.fulfilment_open(v_esc);
  EXCEPTION WHEN check_violation THEN v_ok := true;   -- rolls the UPDATE back too, which is fine
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: a fulfilment opened on an UNFUNDED escrow'; END IF;

  SELECT status INTO v_status FROM public.escrows WHERE id = v_esc;
  IF v_status <> 'held' THEN RAISE EXCEPTION 'M3: the refused open left the escrow at %', v_status; END IF;

  v_ful := public.fulfilment_open(v_esc);
  SELECT status INTO v_status FROM public.fulfillments WHERE id = v_ful;
  IF v_status <> 'awaiting_address' THEN RAISE EXCEPTION 'M3: a fresh fulfilment is %', v_status; END IF;
  PERFORM 1 FROM public.fulfillments WHERE id = v_ful AND address_due_at IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'M3: the address deadline was not armed'; END IF;

  SELECT count(*) INTO v_n FROM public.notifications
   WHERE user_id = v_winner AND type = 'fulfilment_address_needed'::public.notification_type
     AND (data ->> 'fulfilment_id')::uuid = v_ful;
  IF v_n <> 1 THEN RAISE EXCEPTION 'M3: opening a fulfilment sent % notifications, expected 1', v_n; END IF;

  /* ── 9. only the winner gives the address, and it must be postable ─────────────────────────── */
  v_ok := false;
  BEGIN
    PERFORM public.fulfilment_provide_address(v_ful, v_seller,
      '{"recipient":"X","line1":"1 St","city":"Y","country":"DE"}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: the SELLER set the shipping address'; END IF;

  v_ok := false;
  BEGIN
    PERFORM public.fulfilment_provide_address(v_ful, v_winner,
      '{"recipient":"X","city":"Y","country":"DE"}'::jsonb);
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: an address with no line1 was ACCEPTED'; END IF;

  v_ok := false;
  BEGIN
    PERFORM public.fulfilment_provide_address(v_ful, v_winner,
      '{"recipient":"X","line1":"1 St","city":"Y","country":"Germany"}'::jsonb);
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: a non-ISO country was ACCEPTED'; END IF;

  -- the control
  PERFORM public.fulfilment_provide_address(v_ful, v_winner,
    '{"recipient":"X","line1":"1 St","city":"Y","country":"DE"}'::jsonb);
  PERFORM 1 FROM public.fulfillments
   WHERE id = v_ful AND status = 'address_provided' AND ship_due_at IS NOT NULL
     AND address_provided_at IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'M3: a valid address did not advance the state'; END IF;

  /* ── 10. shipping: the seller only, and never without something to track ───────────────────── */
  v_ok := false;
  BEGIN PERFORM public.fulfilment_mark_shipped(v_ful, v_winner, 'DHL', '1Z999');
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: the WINNER marked it shipped'; END IF;

  v_ok := false;
  BEGIN PERFORM public.fulfilment_mark_shipped(v_ful, v_seller, 'DHL', '   ');
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: shipped with a BLANK tracking number'; END IF;

  PERFORM public.fulfilment_mark_shipped(v_ful, v_seller, 'DHL', ' 1Z999 ');
  PERFORM 1 FROM public.fulfillments
   WHERE id = v_ful AND status = 'shipped' AND tracking_number = '1Z999'
     AND confirm_due_at IS NOT NULL AND shipped_at IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'M3: shipping did not trim / advance / arm correctly'; END IF;

  /* ── 11. confirmation moves the ESCROW, and cannot be replayed ─────────────────────────────── */
  v_ok := false;
  BEGIN PERFORM public.fulfilment_confirm_receipt(v_ful, v_seller);
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: the SELLER confirmed their own delivery'; END IF;

  PERFORM public.fulfilment_confirm_receipt(v_ful, v_winner);
  SELECT status, resolution INTO v_status, v_res FROM public.escrows WHERE id = v_esc;
  IF v_status <> 'releasing' OR v_res <> 'seller' THEN
    RAISE EXCEPTION 'M3: confirmation left the escrow at %/%', v_status, v_res;
  END IF;

  v_ok := false;
  BEGIN PERFORM public.fulfilment_confirm_receipt(v_ful, v_winner);
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M3: a confirmed fulfilment was confirmed AGAIN'; END IF;

  /* ── 12. the failure arm, on its own lottery ───────────────────────────────────────────────── */
  IF v_lot_b IS NULL THEN
    RAISE NOTICE 'M3: only one lottery exists — the failure arm is UNPROVEN';
  ELSE
    INSERT INTO public.escrows (lottery_id, product_id, seller_id, beneficiary_id, network,
                                amount_sun, seller_share_sun, platform_fee_sun, status, funded_at)
    VALUES (v_lot_b, v_prod_nocash, v_seller, v_winner, 'tron_nile', 500, 450, 50, 'held', now())
    RETURNING id INTO v_esc2;
    v_ful2 := public.fulfilment_open(v_esc2);

    -- cash was NOT offered on this product, so taking it must be refused
    v_ok := false;
    BEGIN PERFORM public.fulfilment_choose_cash(v_ful2, v_winner);
    EXCEPTION WHEN check_violation THEN v_ok := true;
    END;
    IF NOT v_ok THEN RAISE EXCEPTION 'M3: cash taken on a product that does NOT offer it'; END IF;

    -- and only the winner may take it
    UPDATE public.products SET cash_alternative = true WHERE id = v_prod_nocash;
    v_ok := false;
    BEGIN PERFORM public.fulfilment_choose_cash(v_ful2, v_seller);
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
    END;
    IF NOT v_ok THEN RAISE EXCEPTION 'M3: the SELLER took the cash alternative'; END IF;

    -- the control
    PERFORM public.fulfilment_choose_cash(v_ful2, v_winner);
    SELECT status INTO v_status FROM public.fulfillments WHERE id = v_ful2;
    IF v_status <> 'cash_settled' THEN RAISE EXCEPTION 'M3: cash choice left the fulfilment at %', v_status; END IF;
    SELECT status, resolution INTO v_status, v_res FROM public.escrows WHERE id = v_esc2;
    IF v_status <> 'compensating' OR v_res <> 'winner_compensation' THEN
      RAISE EXCEPTION 'M3: cash settlement left the escrow at %/%', v_status, v_res;
    END IF;

    -- 🩸 BOTH parties are told. A failed delivery that only tells the winner leaves the seller
    -- wondering why their payout never came.
    SELECT count(*) INTO v_n FROM public.notifications
     WHERE type = 'fulfilment_failed'::public.notification_type
       AND (data ->> 'fulfilment_id')::uuid = v_ful2;
    IF v_n <> 2 THEN RAISE EXCEPTION 'M3: a failed delivery sent % notifications, expected 2 (both parties)', v_n; END IF;

    -- a terminal fulfilment cannot fail twice
    v_ok := false;
    BEGIN PERFORM public.fulfilment_fail(v_ful2, 'again', 'failed');
    EXCEPTION WHEN check_violation THEN v_ok := true;
    END;
    IF NOT v_ok THEN RAISE EXCEPTION 'M3: a terminal fulfilment failed a SECOND time'; END IF;
  END IF;

  /* ── 13. the deadline sweep: nothing is overdue yet, so it must move nothing ───────────────── */
  SELECT count(*) INTO v_n FROM public.fulfilment_expire_deadlines();
  IF v_n <> 0 THEN RAISE EXCEPTION 'M3: the deadline sweep moved % rows when nothing was overdue', v_n; END IF;

  /* ── 14. and the control for THAT: back-date a deadline and it must move exactly one ────────── */
  IF v_lot_b IS NOT NULL THEN
    -- reopen the second escrow as a fresh awaiting_address whose clock has already run out
    UPDATE public.escrows
       SET status = 'held', resolution = NULL, resolved_at = NULL, failure_reason = NULL
     WHERE id = v_esc2;
    UPDATE public.fulfillments
       SET status = 'awaiting_address', cash_settled_at = NULL, failure_reason = NULL,
           address_due_at = now() - interval '1 day'
     WHERE id = v_ful2;

    SELECT count(*) INTO v_n FROM public.fulfilment_expire_deadlines();
    IF v_n <> 1 THEN RAISE EXCEPTION 'M3: an overdue address deadline swept % rows, expected 1', v_n; END IF;
    SELECT status INTO v_status FROM public.fulfillments WHERE id = v_ful2;
    IF v_status <> 'failed' THEN RAISE EXCEPTION 'M3: an expired address deadline left the row at %', v_status; END IF;
    SELECT status INTO v_status FROM public.escrows WHERE id = v_esc2;
    IF v_status <> 'compensating' THEN RAISE EXCEPTION 'M3: an expired deadline left the escrow at %', v_status; END IF;

    -- 🎯 auto-confirm is the OTHER direction, and it is the one that protects the seller: silence
    -- after shipping must PAY them, not punish them.
    UPDATE public.escrows SET status = 'held', resolution = NULL, resolved_at = NULL WHERE id = v_esc;
    UPDATE public.fulfillments
       SET status = 'shipped', confirmed_at = NULL, confirm_due_at = now() - interval '1 day'
     WHERE id = v_ful;
    SELECT count(*) INTO v_n FROM public.fulfilment_expire_deadlines();
    IF v_n <> 1 THEN RAISE EXCEPTION 'M3: an overdue confirm deadline swept % rows, expected 1', v_n; END IF;
    SELECT status, resolution INTO v_status, v_res FROM public.escrows WHERE id = v_esc;
    IF v_status <> 'releasing' OR v_res <> 'seller' THEN
      RAISE EXCEPTION 'M3: silence after shipping resolved to %/% instead of releasing/seller', v_status, v_res;
    END IF;
  END IF;

  /* ── 15. the audit and the alert checks must both run ───────────────────────────────────────── */
  SELECT count(*) INTO v_n FROM public.escrow_settlement_audit();
  RAISE NOTICE 'M3: audit reports % problem row(s) mid-probe (mid-payout escrows are expected)', v_n;
  PERFORM public.marketplace_run_alert_checks();

  /* ── 16. cleanup, by id ────────────────────────────────────────────────────────────────────── */
  DELETE FROM public.notifications
   WHERE data ? 'fulfilment_id'
     AND (data ->> 'fulfilment_id')::uuid IN (v_ful, coalesce(v_ful2, v_ful));
  DELETE FROM public.fulfillments WHERE id IN (v_ful, coalesce(v_ful2, v_ful));
  DELETE FROM public.escrows      WHERE id IN (v_esc, coalesce(v_esc2, v_esc));
  DELETE FROM public.products     WHERE id IN (v_prod, v_prod_nocash);

  -- The alerts the probe just raised describe rows that no longer exist. Re-running the checks on a
  -- clean table is what resolves them; leaving a crit alert behind would be this migration lying to
  -- an operator about production.
  PERFORM public.marketplace_run_alert_checks();

  RAISE NOTICE 'M3 OK: every transition, every refusal and every control passed';
END $$;

DO $$
DECLARE v_e int; v_f int; v_p int; v_a int;
BEGIN
  SELECT count(*) INTO v_e FROM public.escrows;
  SELECT count(*) INTO v_f FROM public.fulfillments;
  SELECT count(*) INTO v_p FROM public.products;
  SELECT count(*) INTO v_a FROM public.admin_alerts
   WHERE dedup_key IN ('escrow_audit','fulfilment_overdue','fulfilment_due_soon','fulfilment_disputed')
     AND status <> 'resolved';   -- `status` is what resolve_admin_alert() actually sets
  IF v_e <> 0 OR v_f <> 0 OR v_p <> 0 THEN
    RAISE EXCEPTION 'M3: probe left rows behind — escrows=% fulfillments=% products=%', v_e, v_f, v_p;
  END IF;
  IF v_a <> 0 THEN
    RAISE EXCEPTION 'M3: probe left % unresolved marketplace alert(s) behind', v_a;
  END IF;
  RAISE NOTICE 'M3 clean: 0 escrows, 0 fulfillments, 0 products, 0 open marketplace alerts';
END $$;
