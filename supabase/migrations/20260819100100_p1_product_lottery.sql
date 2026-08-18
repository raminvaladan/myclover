-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace P1, step 2 of 2 — the product-prize lottery, and the re-draw that finishes it.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Run AFTER 20260819100000_p1_enum_labels.sql. This file USES `product_prize`, `escrow_refund`,
-- `escrow_postage`, `lottery_redrawn` and `escrow_refunded`, so it cannot be the file that adds them.
--
-- ── What P1 is ──────────────────────────────────────────────────────────────────────────────────
-- M0–M4 built a complete machine that nothing could reach: seven tables, fourteen functions, a
-- sweeper ticking every minute over zero rows. Every one of them waits on the same missing thing —
-- something that creates the first escrow. This is that, and the four parts are:
--
--   1. a lottery may now BE a product lottery       (`lotteries.product_id`, type `product_prize`)
--   2. its draw pays nobody; the pot goes to escrow (the C# fork — no SQL here, by design)
--   3. a vanished winner forfeits and the draw RUNS AGAIN  (`lottery_redraws`, Ramin's ruling)
--   4. the tail case terminates: after 3 re-draws the ticket buyers are refunded (`escrow_refunds`)
--
-- 🩸 **This file REPLACES an arm M3 deliberately shipped wrong.** `fulfilment_expire_deadlines()`
-- resolves an expired ADDRESS deadline to `failed` + compensate-the-winner. Under the 2026-08-18
-- ruling a winner who never appeared forfeits and is compensated NOTHING — the draw runs again
-- instead. M3 left the old arm in place on purpose, because the replacement needs the re-draw only
-- this phase can build, and a half-built machine is worse than an honestly labelled one. It is
-- replaced below, in section 7.
--
-- ── Why the re-draw lives in its OWN tables ─────────────────────────────────────────────────────
-- The obvious implementation is to re-seal the lottery: new server_seed, new beacon, re-run. It is
-- the wrong one. `lottery_draw_entries` is UNIQUE on (lottery_id, ticket_id) and `lottery_winners` on
-- (lottery_id, place), so a second round would have to overwrite the first — and the first round is
-- the thing `/verify/{id}` proves. A re-draw that edits the record it is supposed to be audited
-- against is not verifiable at all.
--
-- So round 0 is immutable and every subsequent round is a `lottery_redraws` row with its OWN
-- commitment, its OWN beacon block and its OWN participants_hash over its OWN frozen line. The
-- canonical bytes are unchanged — `ProvablyFairDraw.ComputeLine` is called with a smaller entry set,
-- not a different format — so `draw-verify.ts` stays byte-identical, which [[draw-canonical-v2]]
-- requires and which this migration must not quietly break.
--
-- Applied BY HAND on the box, AFTER step 1. Idempotent.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. a lottery may now be a product lottery ═══════════════════════ */

ALTER TABLE public.lotteries
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES public.products(id) ON DELETE RESTRICT;

COMMENT ON COLUMN public.lotteries.product_id IS
  'Marketplace P1: the physical prize. NOT NULL exactly when type = product_prize. RESTRICT because a '
  'product with a lottery against it is somebody''s promise, not a row to tidy away.';

CREATE INDEX IF NOT EXISTS lotteries_product_idx ON public.lotteries (product_id)
  WHERE product_id IS NOT NULL;

-- 🎯 The shape rule, in the schema rather than in the service that writes it. A `product_prize`
-- lottery with no product is a lottery promising a prize that does not exist; a `time_based` one WITH
-- a product is a cash lottery that will strand a seller's item in escrow-less limbo. Both are
-- unrecoverable after tickets are sold, and neither is a mistake an application-layer check can be
-- trusted to catch for ever — there are three writers of this table already.
--
-- Deliberately NOT enforced on `draft`: the wizard writes the type in step 2 and the product a moment
-- later, and a constraint that forbids the intermediate state would forbid the wizard.
ALTER TABLE public.lotteries DROP CONSTRAINT IF EXISTS lotteries_product_shape;
ALTER TABLE public.lotteries ADD CONSTRAINT lotteries_product_shape CHECK (
  status = 'draft'::lottery_status
  OR (type = 'product_prize'::lottery_type) = (product_id IS NOT NULL)
);

-- A product lottery has exactly ONE winner: there is one parcel. `winners_config` percentages are
-- meaningless here (nothing is paid at draw), and a second winner would be a second person owed a
-- phone that does not exist.
ALTER TABLE public.lotteries DROP CONSTRAINT IF EXISTS lotteries_product_single_winner;
ALTER TABLE public.lotteries ADD CONSTRAINT lotteries_product_single_winner CHECK (
  status = 'draft'::lottery_status
  OR type <> 'product_prize'::lottery_type
  OR winner_count = 1
);

-- And it pays no prize pool. `valid_percents` already forces the three shares to 100, so pinning
-- winners_percent to 0 is what makes "creator 90 / platform 10" the only legal product split — and it
-- is what makes DrawService's existing formula yield a zero prize pool with no special case.
ALTER TABLE public.lotteries DROP CONSTRAINT IF EXISTS lotteries_product_no_prize_pool;
ALTER TABLE public.lotteries ADD CONSTRAINT lotteries_product_no_prize_pool CHECK (
  status = 'draft'::lottery_status
  OR type <> 'product_prize'::lottery_type
  OR winners_percent = 0
);


/* ═══════════════════════ 2. escrows learn the two states P1 adds ═══════════════════════ */
--
--   refunding / refunded — the tail of the ruling. Three re-draws found nobody (or the line ran out
--   of eligible tickets), so the pot goes back to the people who paid it in. It is a CLOSED
--   resolution like the other two: the money has been decided.

ALTER TABLE public.escrows DROP CONSTRAINT IF EXISTS escrows_status_check;
ALTER TABLE public.escrows ADD CONSTRAINT escrows_status_check
  CHECK (status IN ('funding','held','releasing','released','compensating','compensated',
                    'awaiting_redraw','refunding','refunded','failed'));

ALTER TABLE public.escrows DROP CONSTRAINT IF EXISTS escrows_resolution_check;
ALTER TABLE public.escrows ADD CONSTRAINT escrows_resolution_check
  CHECK (resolution IS NULL OR resolution IN ('seller','winner_compensation','buyer_refund'));

-- How many times this escrow's draw has already run again. Bounded by
-- `marketplace_settings.silent_winner_max_redraws`; the bound is read at the point of decision, not
-- baked in, because it is a setting Ramin can retune.
ALTER TABLE public.escrows ADD COLUMN IF NOT EXISTS redraw_count int NOT NULL DEFAULT 0;

-- M4's `redraw` verdict records a postage award and pays nothing — this is the column that carries it
-- into the pot's arithmetic. It is a THIRD share, not a discount on the seller's: the seller posted a
-- real parcel that came back, so they are owed their postage out of the pot before it is drawn for
-- again.
ALTER TABLE public.escrows ADD COLUMN IF NOT EXISTS postage_award_sun bigint NOT NULL DEFAULT 0;
ALTER TABLE public.escrows ADD COLUMN IF NOT EXISTS postage_transaction_id uuid
  REFERENCES public.transactions(id) ON DELETE SET NULL;

ALTER TABLE public.escrows DROP CONSTRAINT IF EXISTS escrows_postage_nonneg;
ALTER TABLE public.escrows ADD CONSTRAINT escrows_postage_nonneg CHECK (postage_award_sun >= 0);

-- 🎯 THE invariant, restated for three shares. It was `seller + platform = pot`; a postage award that
-- did not enter this sum would be coin leaving the escrow wallet that the audit could not see, which
-- is precisely the class of drift the constraint exists to make impossible.
ALTER TABLE public.escrows DROP CONSTRAINT IF EXISTS escrows_shares_sum;
ALTER TABLE public.escrows ADD CONSTRAINT escrows_shares_sum
  CHECK (seller_share_sun + platform_fee_sun + postage_award_sun = amount_sun);

-- A closed escrow states where it paid — now including the refund arm.
ALTER TABLE public.escrows DROP CONSTRAINT IF EXISTS escrows_closed_has_resolution;
ALTER TABLE public.escrows ADD CONSTRAINT escrows_closed_has_resolution CHECK (
  (status IN ('released','compensated','refunded')) = (resolution IS NOT NULL AND closed_at IS NOT NULL)
);

COMMENT ON COLUMN public.escrows.redraw_count IS
  'Marketplace P1: completed re-draws. At silent_winner_max_redraws the pot refunds the buyers instead.';
COMMENT ON COLUMN public.escrows.postage_award_sun IS
  'Marketplace P1: owed to the seller for a parcel that came back (M4 verdict `redraw`). Part of the pot.';


/* ═══════════════════════ 3. the re-draw record ═══════════════════════ */
--
-- One row per additional round. It carries everything a stranger needs to check that round without
-- trusting us: the commitment published before the beacon block existed, the block that was committed
-- to, the hash of the line it was drawn from, and — the part the ruling insists on — WHO was excluded
-- and why.

CREATE TABLE IF NOT EXISTS public.lottery_redraws (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lottery_id     uuid NOT NULL REFERENCES public.lotteries(id) ON DELETE RESTRICT,
  escrow_id      uuid NOT NULL REFERENCES public.escrows(id)   ON DELETE RESTRICT,
  round          int  NOT NULL CHECK (round >= 1),

  -- The winner this round removes, and the reason. Published: "we drew again, trust us" is exactly
  -- what this platform's claim forbids.
  excluded_user_id   uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  excluded_ticket_id uuid          REFERENCES public.lottery_tickets(id) ON DELETE SET NULL,
  excluded_reason    text NOT NULL,

  --   pending   — the escrow is waiting; the seal has not run (it needs a live chain head)
  --   sealed    — commitment + beacon published, countdown running
  --   drawn     — a new winner is attached to the escrow and a fulfilment is open
  --   exhausted — no eligible ticket was left to draw; the pot refunds instead
  status         text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','sealed','drawn','exhausted')),

  -- Round 0's equivalents live on `lotteries`. Every one of them is per-round: reusing the original
  -- commitment would let this round's outcome be known before it was published.
  server_seed        text,
  draw_commitment    text,
  participants_hash  text,
  beacon_network     text,
  beacon_block_height bigint,
  beacon_block_hash  text,
  master_seed        text,
  draw_settings_snapshot jsonb,
  entries_count      int NOT NULL DEFAULT 0,

  winner_user_id   uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  winner_ticket_id uuid REFERENCES public.lottery_tickets(id) ON DELETE SET NULL,

  created_at        timestamptz NOT NULL DEFAULT now(),
  sealed_at         timestamptz,
  draw_scheduled_at timestamptz,
  drawn_at          timestamptz,

  -- A sealed round has published a commitment and a block to check it against. Without both, "sealed"
  -- would be a state in which the outcome could be chosen after the fact.
  --
  -- 🩸 `exhausted` is exempt, and the deploy probe is what found that out. A round is exhausted when
  -- the line comes back EMPTY — every remaining ticket belongs to somebody who has already forfeited —
  -- and that is discovered while sealing, before there is anything to commit to. Requiring a
  -- commitment there would make the terminal state unreachable for the one case that most needs it,
  -- and `escrow_begin_refund()` would raise instead of refunding the buyers.
  CONSTRAINT lottery_redraws_sealed_is_committed CHECK (
    status IN ('pending', 'exhausted')
    OR (draw_commitment IS NOT NULL AND server_seed IS NOT NULL
        AND participants_hash IS NOT NULL AND beacon_block_height IS NOT NULL)
  ),
  -- A drawn round names its winner. A `drawn` row with no winner is a round nobody can act on.
  CONSTRAINT lottery_redraws_drawn_has_winner CHECK (
    (status = 'drawn') = (winner_user_id IS NOT NULL AND drawn_at IS NOT NULL)
  )
);

-- One row per round per lottery. A second would be two re-draws racing one escrow.
CREATE UNIQUE INDEX IF NOT EXISTS lottery_redraws_round_key
  ON public.lottery_redraws (lottery_id, round);
CREATE INDEX IF NOT EXISTS lottery_redraws_live_idx
  ON public.lottery_redraws (status, created_at) WHERE status IN ('pending','sealed');
CREATE INDEX IF NOT EXISTS lottery_redraws_escrow_idx
  ON public.lottery_redraws (escrow_id, round);

COMMENT ON TABLE public.lottery_redraws IS
  'Marketplace P1: one additional draw round after a winner forfeited. Own commitment, own beacon, own '
  'participants_hash — round 0 on `lotteries` is never rewritten, because it is what /verify proves.';

-- The frozen line for a re-draw round. Same columns as `lottery_draw_entries` and the same canonical
-- bytes; a separate table only because round 0's must stay exactly as it was.
CREATE TABLE IF NOT EXISTS public.lottery_redraw_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  redraw_id   uuid NOT NULL REFERENCES public.lottery_redraws(id) ON DELETE CASCADE,
  ticket_id   uuid NOT NULL REFERENCES public.lottery_tickets(id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  ticket_code text NOT NULL DEFAULT '',
  points      int  NOT NULL DEFAULT 0,
  weight      numeric NOT NULL,
  seq         int  NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS lottery_redraw_entries_key
  ON public.lottery_redraw_entries (redraw_id, ticket_id);
CREATE INDEX IF NOT EXISTS lottery_redraw_entries_seq_idx
  ON public.lottery_redraw_entries (redraw_id, seq);


/* ═══════════════════════ 4. the refund ledger ═══════════════════════ */
--
-- The tail case of the ruling: "until someone turns up" has no upper bound, so after
-- `silent_winner_max_redraws` the pot goes back. One row per PAYER, and payer is the operative word —
-- a gift was bought by one person for another, and refunding the recipient would hand a stranger's
-- money to somebody who never paid it. `transactions.user_id` on the ticket purchase IS the payer,
-- which is why the amount is read from there rather than recomputed from ticket_price × count.

CREATE TABLE IF NOT EXISTS public.escrow_refunds (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  escrow_id  uuid NOT NULL REFERENCES public.escrows(id) ON DELETE RESTRICT,
  user_id    uuid NOT NULL REFERENCES public.users(id)   ON DELETE RESTRICT,
  amount_sun bigint NOT NULL CHECK (amount_sun > 0),

  --   pending — owed, not yet sent (a payer with no wallet on this chain stays here)
  --   sending — a transfer is in flight; `transaction_id` is the gate that stops a second one
  --   sent    — the chain confirmed it
  --   failed  — the leg reverted; an operator decides
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  transaction_id uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  failure_reason text,

  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,

  -- One refund per payer per escrow. Two would pay somebody twice out of a pot that is exactly the
  -- sum of what everybody paid in.
  CONSTRAINT escrow_refunds_one_per_payer UNIQUE (escrow_id, user_id)
);

CREATE INDEX IF NOT EXISTS escrow_refunds_open_idx
  ON public.escrow_refunds (status, created_at) WHERE status IN ('pending','sending');
CREATE INDEX IF NOT EXISTS escrow_refunds_user_idx
  ON public.escrow_refunds (user_id, created_at DESC);

COMMENT ON TABLE public.escrow_refunds IS
  'Marketplace P1: the pot going back to the people who paid it in, after the re-draws ran out. '
  'One row per PAYER — a gift was paid for by somebody other than the ticket owner.';


/* ═══════════════════════ 5. a fulfilment per ROUND, not per escrow ═══════════════════════ */
--
-- M3 made `fulfillments.escrow_id` UNIQUE, and the reason was right: two fulfilments racing one pot is
-- a double-pay. But a re-draw needs a SECOND fulfilment against the same escrow — the first one failed
-- and a new winner now owes an address.
--
-- The invariant that actually matters is "at most one LIVE fulfilment per escrow", and that is what
-- this index says. A superseded, terminal fulfilment stays on the record next to its replacement,
-- which is also what makes the history readable: you can see that the first winner never answered.

ALTER TABLE public.fulfillments ADD COLUMN IF NOT EXISTS round int NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.fulfillments.round IS
  'Marketplace P1: 0 for the original draw, N for the Nth re-draw. Ordering, and the audit trail.';

ALTER TABLE public.fulfillments DROP CONSTRAINT IF EXISTS fulfillments_escrow_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS fulfillments_one_live_per_escrow
  ON public.fulfillments (escrow_id)
  WHERE status IN ('awaiting_address','address_provided','shipped','disputed');
CREATE INDEX IF NOT EXISTS fulfillments_escrow_idx ON public.fulfillments (escrow_id, round);


/* ═══════════════════════ 6. re-open: a fulfilment for the new winner ═══════════════════════ */
--
-- Replaces M3's version. Two changes and nothing else: it stamps the round, and it reads the
-- beneficiary at call time rather than assuming it is the one the escrow was created with — a
-- re-draw's entire purpose is that it is not.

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

  INSERT INTO public.fulfillments (escrow_id, product_id, seller_id, winner_id, address_due_at, round)
  VALUES (p_escrow_id, v_e.product_id, v_e.seller_id, v_e.beneficiary_id,
          now() + make_interval(days => v_days), v_e.redraw_count)
  RETURNING id INTO v_id;

  PERFORM public.fulfilment_notify(v_e.beneficiary_id, 'fulfilment_address_needed',
    'You won a product — tell us where to send it',
    'Add your shipping address within ' || v_days || ' days so the seller can post it.',
    jsonb_build_object('fulfilment_id', v_id, 'escrow_id', p_escrow_id, 'due_days', v_days,
                       'round', v_e.redraw_count));

  RETURN v_id;
END $$;


/* ═══════════════════════ 7. 🩸 THE ARM M3 SHIPPED WRONG, REPLACED ═══════════════════════ */
--
-- Under the ruling, a winner who never gave an address forfeits: no compensation, no ticket refund,
-- and the draw runs again without them. `fulfilment_fail()` — which M3's expiry arm called — does the
-- opposite: it sets `resolution = 'winner_compensation'` and pays them the seller's share.
--
-- This function is what replaces it. Note what it does NOT do: it does not set `resolution`, and it
-- does not close the escrow. The pot has not been decided; it is waiting for a new winner, and
-- `escrows_closed_has_resolution` is what makes that state statable at all.

CREATE OR REPLACE FUNCTION public.fulfilment_forfeit_to_redraw(
  p_fulfilment_id uuid, p_reason text)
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
  -- Only the never-appeared path. A winner who gave an address and then went quiet is a DELIVERY
  -- problem, which is M3's ship/confirm deadlines and M4's arbitration — not a forfeit.
  IF v_f.status <> 'awaiting_address' THEN
    RAISE EXCEPTION 'fulfilment % is % — only an unanswered address deadline forfeits', p_fulfilment_id, v_f.status
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.fulfillments
     SET status = 'failed', failed_at = now(), failure_reason = left(coalesce(p_reason, ''), 500)
   WHERE id = p_fulfilment_id;

  UPDATE public.escrows
     SET status = 'awaiting_redraw', resolved_at = now()
   WHERE id = v_f.escrow_id AND status = 'held';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'escrow % was not held when its winner forfeited', v_f.escrow_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Told plainly, and told to them specifically. A forfeit the platform never announced is
  -- indistinguishable, from the outside, from a platform that simply kept the prize.
  PERFORM public.fulfilment_notify(v_f.winner_id, 'fulfilment_failed',
    'You did not claim your prize in time',
    'No shipping address was given before the deadline, so the prize has been forfeited and this '
    'lottery will be drawn again without your tickets.',
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'escrow_id', v_f.escrow_id, 'forfeited', true));
  PERFORM public.fulfilment_notify(v_f.seller_id, 'fulfilment_failed',
    'Your winner did not claim in time — the draw will run again',
    'Nobody gave us an address for your item, so a new winner will be drawn. Your item is not at '
    'risk and this does not count against your record.',
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'escrow_id', v_f.escrow_id, 'forfeited', true));
END $$;


-- And the sweeper's single call, with that arm swapped. Everything else is M3's, unchanged and
-- restated in full because `CREATE OR REPLACE` has no other form.
--
-- Three rules, and the interesting one is still the third:
--   * address overdue   → FORFEIT + re-draw   ← the arm this phase replaces
--   * shipping overdue  → fail (nobody posted it) — the winner IS compensated; they did nothing wrong
--   * confirm overdue   → CONFIRM. Silence after shipping means it arrived.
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
        -- 🩸 P1: was `fulfilment_fail(... 'failed')`, which compensated the winner who vanished.
        PERFORM public.fulfilment_forfeit_to_redraw(r.id, 'winner did not provide a shipping address in time');
        v_action := 'address_forfeited';
      ELSE
        PERFORM public.fulfilment_fail(r.id, 'seller did not ship in time', 'failed');
        v_action := 'ship_expired';
      END IF;
      v_fulfilment_id := r.id;
      RETURN NEXT;
    EXCEPTION WHEN OTHERS THEN
      -- One bad row must not stop the other 199. It stays overdue and is retried next tick, and the
      -- alert checks are what make sure a permanently stuck row is seen by a person.
      v_action := 'error:' || SQLERRM;
      v_fulfilment_id := r.id;
      RETURN NEXT;
    END;
  END LOOP;
END $$;


/* ═══════════════════════ 8. the tail: refund the buyers ═══════════════════════ */
--
-- Reached two ways, and both mean the same thing — no winner is ever going to claim this prize:
--   * the cap was hit (three rounds, nobody)
--   * a round's line was EMPTY (everybody eligible has already been excluded)
--
-- 🩸 One row per PAYER, and payer is the operative word. `transactions.user_id` on a ticket purchase
-- IS the payer; crediting `lottery_tickets.user_id` would refund a gift to the person who RECEIVED it
-- rather than the person whose money it was. And the amount comes from that transaction rather than
-- from ticket_price × count, because a lottery's price is a term and terms are read from what was
-- actually paid, never recomputed.
--
-- ⚠️ Pro-rata against what is LEFT, not against what was paid in. If a dispute already awarded the
-- seller their wasted postage (§9), the pot is genuinely smaller than the sum of the tickets, and
-- refunding everybody in full would promise more coin than the escrow wallet holds. Buyers bear the
-- postage of a returned parcel — it is a real cost of the lottery they entered — and the alternative
-- is a refund ledger the wallet cannot honour, which is the one failure this whole design forbids.
-- With no postage award (the ordinary case) the multiplier is exactly 1 and everybody is made whole.

CREATE OR REPLACE FUNCTION public.escrow_begin_refund(p_escrow_id uuid, p_reason text)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_e         public.escrows;
  v_available bigint;
  v_paid_in   bigint;
  v_n         int := 0;
BEGIN
  SELECT * INTO v_e FROM public.escrows WHERE id = p_escrow_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'escrow % not found', p_escrow_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_e.status NOT IN ('awaiting_redraw','refunding') THEN
    RAISE EXCEPTION 'escrow % is % — a refund starts only from awaiting_redraw', p_escrow_id, v_e.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- What the pot can actually pay out: everything except a postage award already promised elsewhere.
  v_available := v_e.amount_sun - v_e.postage_award_sun;

  -- DISTINCT on the TRANSACTION, not on the ticket: one purchase can cover several tickets, and
  -- joining ticket-by-ticket would count the same payment once per ticket bought with it.
  --
  -- A CTE rather than a temp table on purpose: this function runs `SET search_path = ''`, and creating
  -- a temp table needs `pg_temp` on the path — putting it back would undo the hardening that stops a
  -- SECURITY DEFINER function resolving an attacker's same-named object.
  SELECT coalesce(sum(x.paid), 0) INTO v_paid_in FROM (
    SELECT sum(tr.amount)::bigint AS paid
      FROM (
        SELECT DISTINCT lt.transaction_id
          FROM public.lottery_tickets lt
         WHERE lt.lottery_id = v_e.lottery_id
           AND lt.status = 'active'
           AND lt.transaction_id IS NOT NULL
      ) d
      JOIN public.transactions tr ON tr.id = d.transaction_id
     WHERE tr.type = 'ticket_purchase' AND tr.status = 'completed' AND tr.user_id IS NOT NULL
     GROUP BY tr.user_id
  ) x;

  IF v_paid_in <= 0 THEN
    RAISE EXCEPTION 'escrow %: no completed ticket purchases to refund — the pot has no origin', p_escrow_id
      USING ERRCODE = 'check_violation';
  END IF;

  WITH basis AS (
    SELECT tr.user_id AS payer, sum(tr.amount)::bigint AS paid
      FROM (
        SELECT DISTINCT lt.transaction_id
          FROM public.lottery_tickets lt
         WHERE lt.lottery_id = v_e.lottery_id
           AND lt.status = 'active'
           AND lt.transaction_id IS NOT NULL
      ) d
      JOIN public.transactions tr ON tr.id = d.transaction_id
     WHERE tr.type = 'ticket_purchase' AND tr.status = 'completed' AND tr.user_id IS NOT NULL
     GROUP BY tr.user_id
  )
  INSERT INTO public.escrow_refunds (escrow_id, user_id, amount_sun)
  SELECT p_escrow_id, b.payer, (b.paid::numeric * v_available / v_paid_in)::bigint
    FROM basis b
   WHERE (b.paid::numeric * v_available / v_paid_in)::bigint > 0
  ON CONFLICT (escrow_id, user_id) DO NOTHING;

  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE public.escrows
     SET status = 'refunding', resolution = 'buyer_refund', resolved_at = now(),
         failure_reason = left(coalesce(p_reason, ''), 500)
   WHERE id = p_escrow_id AND status <> 'refunding';

  -- Every open round is closed out: there is nothing left to draw for.
  UPDATE public.lottery_redraws SET status = 'exhausted'
   WHERE escrow_id = p_escrow_id AND status IN ('pending','sealed');

  PERFORM public.fulfilment_notify(v_e.seller_id, 'escrow_refunded',
    'Your lottery could not find a winner',
    'Nobody claimed the prize after the re-draws allowed, so the ticket buyers are being refunded. '
    'Your item was never posted and stays with you.',
    jsonb_build_object('escrow_id', p_escrow_id, 'reason', p_reason, 'payers', v_n));

  RETURN v_n;
END $$;


/* ═══════════════════════ 9. opening a re-draw round ═══════════════════════ */
--
-- The ONE entry point into the re-draw, and it is deliberately the same one for both ways an escrow
-- can arrive at `awaiting_redraw`:
--
--   * the winner never appeared            (§7, automatic on the deadline)
--   * a dispute ruled the parcel came back (M4's `dispute_rule`, a human's verdict)
--
-- Ramin's ruling made them the same outcome, so they get the same code. Whoever is the beneficiary at
-- the moment the escrow enters `awaiting_redraw` is the one excluded — correct for round 1, and still
-- correct for rounds 2 and 3, because each round has moved the beneficiary on.
--
-- Returns the new round's id, or NULL when there is nothing to draw for — in which case it has
-- ALREADY moved the escrow to `refunding`. A caller that treats NULL as "nothing more to do here" is
-- therefore still correct: the pot is never left waiting on a decision this function declined to make.

CREATE OR REPLACE FUNCTION public.escrow_open_redraw(p_escrow_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_e       public.escrows;
  v_max     int := public.marketplace_settings_int('silent_winner_max_redraws', 3);
  v_round   int;
  v_id      uuid;
  v_ticket  uuid;
  v_reason  text;
  v_postage bigint;
BEGIN
  SELECT * INTO v_e FROM public.escrows WHERE id = p_escrow_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'escrow % not found', p_escrow_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_e.status <> 'awaiting_redraw' THEN
    RAISE EXCEPTION 'escrow % is % — a re-draw opens only on an escrow awaiting one', p_escrow_id, v_e.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- Already open for this escrow → hand back the live one rather than minting a second. The sweeper
  -- is at-least-once by construction, so this is the ordinary path on a re-tick, not an error.
  SELECT id INTO v_id FROM public.lottery_redraws
   WHERE escrow_id = p_escrow_id AND status IN ('pending','sealed')
   ORDER BY round DESC LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  -- 🩸 M4 RECORDS A POSTAGE AWARD AND PAYS NOTHING. This is where it enters the pot's arithmetic, and
  -- it has to happen before anything else touches the shares. It is taken from the SELLER's share, not
  -- added to the pot: the seller is being reimbursed now for postage they will otherwise be paid again
  -- inside their share when a later round delivers. Capped at the share, because a postage award
  -- larger than the seller's own cut would be paid out of the buyers' money.
  SELECT coalesce(max(d.postage_award_sun), 0) INTO v_postage
    FROM public.disputes d
   WHERE d.escrow_id = p_escrow_id AND d.verdict = 'redraw';
  v_postage := least(coalesce(v_postage, 0), v_e.seller_share_sun);
  IF v_postage > v_e.postage_award_sun THEN
    UPDATE public.escrows
       SET postage_award_sun = v_postage,
           seller_share_sun  = seller_share_sun - (v_postage - postage_award_sun)
     WHERE id = p_escrow_id;
    SELECT * INTO v_e FROM public.escrows WHERE id = p_escrow_id;
  END IF;

  v_round := v_e.redraw_count + 1;

  -- 🎯 The bound, and the reason it is one: every extra cycle is another `address_days` of blameless
  -- ticket-buyers waiting on somebody who is not coming.
  IF v_round > v_max THEN
    PERFORM public.escrow_begin_refund(p_escrow_id,
      'the draw ran again ' || v_max || ' times and no winner ever claimed the prize');
    RETURN NULL;
  END IF;

  -- Why this beneficiary is being removed — read from the fulfilment that just ended, so the published
  -- record says what actually happened rather than what this function assumes happened.
  SELECT coalesce(nullif(btrim(f.failure_reason), ''), 'the winner did not claim the prize')
    INTO v_reason
    FROM public.fulfillments f
   WHERE f.escrow_id = p_escrow_id
   ORDER BY f.round DESC, f.created_at DESC
   LIMIT 1;

  -- The ticket that won the round being undone. Round 0's winner is in `lottery_winners`; a later
  -- round's is on the round itself.
  SELECT coalesce(
           (SELECT rr.winner_ticket_id FROM public.lottery_redraws rr
             WHERE rr.escrow_id = p_escrow_id AND rr.status = 'drawn'
               AND rr.winner_user_id = v_e.beneficiary_id
             ORDER BY rr.round DESC LIMIT 1),
           (SELECT lw.ticket_id FROM public.lottery_winners lw
             WHERE lw.lottery_id = v_e.lottery_id AND lw.user_id = v_e.beneficiary_id
             LIMIT 1))
    INTO v_ticket;

  INSERT INTO public.lottery_redraws (
    lottery_id, escrow_id, round, excluded_user_id, excluded_ticket_id, excluded_reason, status)
  VALUES (v_e.lottery_id, p_escrow_id, v_round, v_e.beneficiary_id, v_ticket,
          left(coalesce(v_reason, 'the winner did not claim the prize'), 500), 'pending')
  RETURNING id INTO v_id;

  RETURN v_id;
END $$;


/* ═══════════════════════ 10. a round has drawn — attach its winner ═══════════════════════ */
--
-- Called by the engine once the beacon has resolved and a ticket has been sampled. Everything that
-- makes the new winner real happens here, in one transaction: the round closes, the escrow's
-- BENEFICIARY changes, and a fresh fulfilment starts its clock. Doing any of those separately would
-- leave a window in which an escrowed pot belongs to nobody.

CREATE OR REPLACE FUNCTION public.escrow_apply_redraw(
  p_redraw_id uuid, p_winner_user uuid, p_winner_ticket uuid, p_master_seed text, p_beacon_hash text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_r   public.lottery_redraws;
  v_e   public.escrows;
  v_fid uuid;
BEGIN
  SELECT * INTO v_r FROM public.lottery_redraws WHERE id = p_redraw_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'redraw % not found', p_redraw_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_r.status <> 'sealed' THEN
    RAISE EXCEPTION 'redraw % is % — only a sealed round can be drawn', p_redraw_id, v_r.status
      USING ERRCODE = 'check_violation';
  END IF;
  -- The excluded winner cannot be the new one. The line is built without them, so this can only fire
  -- if the line was built wrong — which is exactly when an assertion earns its keep.
  IF p_winner_user = v_r.excluded_user_id THEN
    RAISE EXCEPTION 'redraw % drew the excluded winner %', p_redraw_id, p_winner_user
      USING ERRCODE = 'check_violation';
  END IF;
  -- And neither can anybody excluded by an EARLIER round. Round 2 must exclude round 1's forfeiter as
  -- well as its own, and this is the assertion that says so rather than trusting the caller's query.
  IF EXISTS (SELECT 1 FROM public.lottery_redraws rr
              WHERE rr.escrow_id = v_r.escrow_id AND rr.excluded_user_id = p_winner_user) THEN
    RAISE EXCEPTION 'redraw % drew %, who forfeited an earlier round', p_redraw_id, p_winner_user
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_e FROM public.escrows WHERE id = v_r.escrow_id FOR UPDATE;
  IF v_e.status <> 'awaiting_redraw' THEN
    RAISE EXCEPTION 'escrow % is % — a re-draw result lands only on an escrow awaiting one', v_e.id, v_e.status
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.lottery_redraws
     SET status = 'drawn', winner_user_id = p_winner_user, winner_ticket_id = p_winner_ticket,
         master_seed = p_master_seed, beacon_block_hash = coalesce(p_beacon_hash, beacon_block_hash),
         drawn_at = now()
   WHERE id = p_redraw_id;

  -- The pot does not move and must not: the same coin now belongs to a different person.
  UPDATE public.escrows
     SET beneficiary_id = p_winner_user,
         status         = 'held',
         redraw_count   = v_r.round,
         resolved_at    = NULL
   WHERE id = v_e.id;

  v_fid := public.fulfilment_open(v_e.id);

  -- The ruling's publication clause, in the one place both parties will actually look. (The permanent,
  -- checkable publication is the round's own commitment + beacon + participants_hash above.)
  PERFORM public.fulfilment_notify(v_r.excluded_user_id, 'lottery_redrawn',
    'The lottery you won has been drawn again',
    'The prize was not claimed in time, so a new winner has been drawn without your tickets.',
    jsonb_build_object('lottery_id', v_r.lottery_id, 'round', v_r.round, 'excluded', true));
  PERFORM public.fulfilment_notify(v_e.seller_id, 'lottery_redrawn',
    'A new winner has been drawn for your item',
    'Round ' || v_r.round || ' has drawn a new winner, who now has time to give a shipping address.',
    jsonb_build_object('lottery_id', v_r.lottery_id, 'round', v_r.round, 'fulfilment_id', v_fid));

  RETURN v_fid;
END $$;


/* ═══════════════════════ 10b. a round with nobody left to draw ═══════════════════════ */
--
-- The line came back empty: every remaining ticket belongs to somebody who has already forfeited. The
-- cap was not reached, but there is nothing to reach it with, and the outcome is the same one.

CREATE OR REPLACE FUNCTION public.escrow_redraw_exhausted(p_redraw_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_r public.lottery_redraws;
BEGIN
  SELECT * INTO v_r FROM public.lottery_redraws WHERE id = p_redraw_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'redraw % not found', p_redraw_id USING ERRCODE = 'no_data_found'; END IF;
  IF v_r.status NOT IN ('pending','sealed') THEN
    RAISE EXCEPTION 'redraw % is % — only an open round can run out of entries', p_redraw_id, v_r.status
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.lottery_redraws SET status = 'exhausted' WHERE id = p_redraw_id;
  RETURN public.escrow_begin_refund(v_r.escrow_id,
    'no eligible ticket was left to draw — every remaining holder had already forfeited');
END $$;
/* ═══════════════════════ 11. the audit, extended ═══════════════════════ */
--
-- Restated in full — `CREATE OR REPLACE` has no other form — with three arms added and every existing
-- one preserved verbatim. The three are the ways P1's states can go wrong, and each of them is a way
-- money could sit still without anybody noticing.

CREATE OR REPLACE FUNCTION public.escrow_settlement_audit()
RETURNS TABLE(escrow_id uuid, status text, amount_sun bigint, paid_sun bigint, problem text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH sums AS (
    SELECT e.id, e.status, e.amount_sun, e.seller_share_sun, e.platform_fee_sun, e.postage_award_sun,
           e.resolution, e.funded_at, e.resolved_at, e.closed_at, e.created_at,
           e.release_transaction_id, e.fee_transaction_id, e.compensation_transaction_id,
           coalesce(t.paid, 0) AS paid,
           f.id AS fid, f.status AS fstatus,
           d.id AS did, d.status AS dstatus,
           coalesce(r.owed, 0) AS refund_owed
      FROM public.escrows e
      LEFT JOIN LATERAL (
        -- P1: the LIVE fulfilment, not "the" fulfilment. A re-drawn escrow has several, and all but
        -- one are terminal by design — joining them all would report every re-draw as a fault.
        SELECT ff.id, ff.status FROM public.fulfillments ff
         WHERE ff.escrow_id = e.id ORDER BY ff.round DESC, ff.created_at DESC LIMIT 1
      ) f ON true
      LEFT JOIN public.disputes d ON d.escrow_id = e.id
      LEFT JOIN LATERAL (
        SELECT sum(tr.amount)::bigint AS paid
          FROM public.transactions tr
         WHERE tr.id IN (e.release_transaction_id, e.fee_transaction_id,
                         e.compensation_transaction_id, e.postage_transaction_id)
           AND tr.status = 'completed'
      ) t ON true
      LEFT JOIN LATERAL (
        SELECT count(*) AS owed FROM public.escrow_refunds er
         WHERE er.escrow_id = e.id AND er.status <> 'sent'
      ) r ON true
  )
  -- ⚠️ Qualified with the CTE alias throughout. A `RETURNS TABLE` column name is in scope inside the
  -- body, and `status` / `amount_sun` are both an OUT name and a real column here — exactly the
  -- ambiguity that only shows up at runtime.
  SELECT s.id, s.status, s.amount_sun, s.paid,
         CASE
           -- Stated as rules, not as lists of live states: a status added later must not quietly stop
           -- being audited (the lesson from the lotteries policy's stale enum list).
           WHEN s.status IN ('released','compensated') AND s.paid <> s.amount_sun
             THEN 'closed but the completed transfers do not add up to the pot'
           WHEN s.status IN ('released','compensated','refunded') AND s.resolution IS NULL
             THEN 'closed without saying where the money went'
           -- P1: a refunded escrow is closed by its LEDGER, not by two or three legs — so the rule is
           -- "nobody is still owed", which is the same claim in the shape this arm can make it.
           WHEN s.status = 'refunded' AND s.refund_owed > 0
             THEN 'closed as refunded while a buyer is still owed their money back'
           WHEN s.status = 'held' AND s.fid IS NULL
             THEN 'funded but no fulfilment was ever opened'
           -- `disputed` is excluded from the terminal list on purpose: while a dispute runs, a `held`
           -- escrow and a stopped fulfilment are exactly correct.
           WHEN s.status = 'held' AND s.fstatus IN ('confirmed','failed','cash_settled')
             THEN 'fulfilment is terminal but the escrow was never told'
           WHEN s.status = 'held' AND s.dstatus = 'open' AND s.created_at < now() - interval '14 days'
             THEN 'a dispute has been open for over a fortnight and the pot is frozen behind it'
           -- P1 owns this one now: the sweeper opens a round within a minute, so a week means the
           -- engine is not running, not that it is being patient.
           WHEN s.status = 'awaiting_redraw' AND s.resolved_at < now() - interval '2 hours'
             THEN 'waiting for a re-draw for over two hours — the re-draw engine has not picked it up'
           WHEN s.status = 'funding' AND s.created_at < now() - interval '2 hours'
             THEN 'stuck funding for over two hours'
           WHEN s.status IN ('releasing','compensating') AND s.resolved_at < now() - interval '6 hours'
             THEN 'stuck mid-payout for over six hours'
           -- P1: a refund with legs that never went out is the same failure as a stuck payout, and it
           -- is worse in kind — it is many people's money, not one person's.
           WHEN s.status = 'refunding' AND s.resolved_at < now() - interval '6 hours'
             THEN 'stuck mid-refund for over six hours'
           WHEN s.status = 'failed'
             THEN 'a leg failed and needs an operator'
         END AS problem
    FROM sums s
   WHERE (s.status IN ('released','compensated') AND s.paid <> s.amount_sun)
      OR (s.status IN ('released','compensated','refunded') AND s.resolution IS NULL)
      OR (s.status = 'refunded' AND s.refund_owed > 0)
      OR (s.status = 'held' AND (s.fid IS NULL OR s.fstatus IN ('confirmed','failed','cash_settled')))
      OR (s.status = 'held' AND s.dstatus = 'open' AND s.created_at < now() - interval '14 days')
      OR (s.status = 'awaiting_redraw' AND s.resolved_at < now() - interval '2 hours')
      OR (s.status = 'funding' AND s.created_at < now() - interval '2 hours')
      OR (s.status IN ('releasing','compensating') AND s.resolved_at < now() - interval '6 hours')
      OR (s.status = 'refunding' AND s.resolved_at < now() - interval '6 hours')
      OR (s.status = 'failed');
$fn$;


/* ═══════════════════════ 12. alerts: one more thing that can stall ═══════════════════════ */
--
-- Restated in full for the same reason. One new check: a re-draw round that seals and never draws.
-- The other four are M3's, verbatim.

CREATE OR REPLACE FUNCTION public.marketplace_run_alert_checks()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_raised  int := 0;
  v_bad     int;
  v_soon    int;
  v_overdue int;
  v_stuck   int;
  v_redraw  int;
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

  -- 4) disputes waiting. A dispute is the one state with no timer, so nothing else will move these.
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

  -- 5) P1: a round that sealed and never revealed. Its countdown is minutes, so an hour past the
  --    scheduled moment means the engine is not turning — and a pot with no beneficiary is the exact
  --    shape of "a hold nothing releases".
  SELECT count(*) INTO v_redraw
    FROM public.lottery_redraws
   WHERE (status = 'sealed'  AND draw_scheduled_at < now() - interval '1 hour')
      OR (status = 'pending' AND created_at        < now() - interval '1 hour');
  IF v_redraw > 0 THEN
    PERFORM public.raise_admin_alert('crit', 'escrow',
      v_redraw || ' re-draw round' || CASE WHEN v_redraw = 1 THEN '' ELSE 's' END || ' stalled',
      'A re-draw has been waiting over an hour to seal or reveal. Until it does, an escrowed pot has no winner attached to it.',
      jsonb_build_object('count', v_redraw), 'lottery_redraw_stalled', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('lottery_redraw_stalled');
  END IF;

  RETURN v_raised;
END $fn$;


/* ═══════════════════════ 13. grants: revoke first, always ═══════════════════════ */
--
-- Per the 2026-07-25 recipe: `pg_default_acl` grants ALL on every new TABLE and EXECUTE on every new
-- FUNCTION to anon/authenticated, so the REVOKE is the load-bearing statement and any GRANT is the
-- exception. As with every other marketplace table, the browser gets NOTHING: a refund row names a
-- payer and an amount, and a re-draw names somebody who lost a prize. Both are read through routes
-- that have proven who is asking.

REVOKE ALL ON public.lottery_redraws         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.lottery_redraw_entries  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.escrow_refunds          FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.lottery_redraws          TO service_role;
GRANT ALL ON public.lottery_redraw_entries   TO service_role;
GRANT ALL ON public.escrow_refunds           TO service_role;

REVOKE ALL ON FUNCTION public.fulfilment_forfeit_to_redraw(uuid, text)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.escrow_open_redraw(uuid)                          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.escrow_apply_redraw(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.escrow_begin_refund(uuid, text)                   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.escrow_redraw_exhausted(uuid)                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fulfilment_open(uuid)                             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fulfilment_expire_deadlines()                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.escrow_settlement_audit()                         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.marketplace_run_alert_checks()                    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fulfilment_forfeit_to_redraw(uuid, text)          TO service_role;
GRANT EXECUTE ON FUNCTION public.escrow_open_redraw(uuid)                          TO service_role;
GRANT EXECUTE ON FUNCTION public.escrow_apply_redraw(uuid, uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.escrow_begin_refund(uuid, text)                   TO service_role;
GRANT EXECUTE ON FUNCTION public.escrow_redraw_exhausted(uuid)                     TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfilment_open(uuid)                             TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfilment_expire_deadlines()                     TO service_role;
GRANT EXECUTE ON FUNCTION public.escrow_settlement_audit()                         TO service_role;
GRANT EXECUTE ON FUNCTION public.marketplace_run_alert_checks()                    TO service_role;

ALTER TABLE public.lottery_redraws        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lottery_redraw_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.escrow_refunds         ENABLE ROW LEVEL SECURITY;

-- No policies. RLS with no policy denies everything to everyone who is not service_role or the owner,
-- which is the intended answer for all three: nothing in the browser reads these directly.


/* ═══════════════════════ 14. prove it ═══════════════════════ */
--
-- 🔬 Mutation-tested, not merely exercised: every assertion below is written so that it would FAIL if
-- the thing it checks were absent. An audit that finds nothing is indistinguishable from a healthy
-- one unless you have watched it complain.

DO $$
DECLARE
  v_cnt   int;
  v_ok    boolean;
BEGIN
  -- (a) the enum arrived in step 1 and the type is usable HERE (a different transaction).
  PERFORM 'product_prize'::public.lottery_type;
  PERFORM 'escrow_refund'::public.tx_type;
  PERFORM 'escrow_postage'::public.tx_type;
  PERFORM 'lottery_redrawn'::public.notification_type;
  PERFORM 'escrow_refunded'::public.notification_type;

  -- (b) the tables exist with the columns the engine will write.
  SELECT count(*) INTO v_cnt FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'lottery_redraws'
     AND column_name IN ('round','excluded_user_id','draw_commitment','participants_hash',
                         'beacon_block_height','master_seed','winner_user_id','status');
  IF v_cnt <> 8 THEN RAISE EXCEPTION 'P1: lottery_redraws is missing columns (found % of 8)', v_cnt; END IF;

  SELECT count(*) INTO v_cnt FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'escrows'
     AND column_name IN ('redraw_count','postage_award_sun','postage_transaction_id');
  IF v_cnt <> 3 THEN RAISE EXCEPTION 'P1: escrows is missing P1 columns (found % of 3)', v_cnt; END IF;

  -- (c) the pot's invariant now counts THREE shares. Asserted against the constraint's own text
  --     rather than by an insert: `escrows` has NOT NULL FKs to products and users and this database
  --     holds zero products, so no row can legally be built to bounce off it — and a test that dies
  --     on a not-null violation proves nothing about the sum. The mutation test that matters is the
  --     one the deploy probe runs against a real escrow.
  SELECT pg_get_constraintdef(oid) LIKE '%postage_award_sun%' INTO v_ok
    FROM pg_constraint
   WHERE conrelid = 'public.escrows'::regclass AND conname = 'escrows_shares_sum';
  IF NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'P1: escrows_shares_sum still ignores the postage award — coin could leave unaccounted';
  END IF;
  SELECT pg_get_constraintdef(oid) LIKE '%refunded%' INTO v_ok
    FROM pg_constraint
   WHERE conrelid = 'public.escrows'::regclass AND conname = 'escrows_closed_has_resolution';
  IF NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'P1: a refunded escrow is not required to say where the money went';
  END IF;

  -- (d) the old address-expiry arm is GONE. Read out of the LIVE function body rather than trusted
  --     from this file: the whole point of §7 is that M3's arm was deployed and wrong, so "the file
  --     says the right thing" is exactly the evidence that was already misleading.
  SELECT prosrc LIKE '%fulfilment_forfeit_to_redraw%' INTO v_ok
    FROM pg_proc WHERE proname = 'fulfilment_expire_deadlines';
  IF NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'P1: fulfilment_expire_deadlines() never calls the forfeit arm — the vanished winner is still compensated';
  END IF;
  -- `fulfilment_fail` is still correct for the SHIP arm, so its presence is fine. What must be gone is
  -- the pairing of it with the ADDRESS reason, which is the exact text of the wrong behaviour.
  SELECT prosrc LIKE '%fulfilment_fail(r.id, ''winner did not provide%' INTO v_ok
    FROM pg_proc WHERE proname = 'fulfilment_expire_deadlines';
  IF coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'P1: the compensate-the-vanished-winner arm is still in fulfilment_expire_deadlines()';
  END IF;

  -- (e) one LIVE fulfilment per escrow, several terminal ones allowed.
  SELECT count(*) INTO v_cnt FROM pg_indexes
   WHERE tablename = 'fulfillments' AND indexname = 'fulfillments_one_live_per_escrow';
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'P1: the one-live-fulfilment-per-escrow index is missing'; END IF;
  SELECT count(*) INTO v_cnt FROM pg_constraint
   WHERE conrelid = 'public.fulfillments'::regclass AND conname = 'fulfillments_escrow_id_key';
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'P1: the old UNIQUE(escrow_id) is still there — a re-draw cannot open'; END IF;

  -- (f) the browser holds nothing on any of the three new tables — table, column and function EXECUTE,
  --     because pg_default_acl grants all three on creation and each is a separate door.
  SELECT count(*) INTO v_cnt FROM information_schema.role_table_grants
   WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')
     AND table_name IN ('lottery_redraws','lottery_redraw_entries','escrow_refunds');
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'P1: the browser holds % table grant(s) on a P1 table', v_cnt; END IF;

  SELECT count(*) INTO v_cnt FROM information_schema.column_privileges
   WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')
     AND table_name IN ('lottery_redraws','lottery_redraw_entries','escrow_refunds');
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'P1: the browser holds % column grant(s) on a P1 table', v_cnt; END IF;

  SELECT count(*) INTO v_cnt FROM pg_proc p
   WHERE p.proname IN ('escrow_open_redraw','escrow_apply_redraw','escrow_begin_refund',
                       'escrow_redraw_exhausted','fulfilment_forfeit_to_redraw')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_cnt <> 0 THEN RAISE EXCEPTION 'P1: the browser can EXECUTE % P1 money function(s)', v_cnt; END IF;

  -- (g) the shape rules bite on a non-draft lottery.
  SELECT count(*) INTO v_cnt FROM pg_constraint
   WHERE conrelid = 'public.lotteries'::regclass
     AND conname IN ('lotteries_product_shape','lotteries_product_single_winner','lotteries_product_no_prize_pool');
  IF v_cnt <> 3 THEN RAISE EXCEPTION 'P1: a lottery shape constraint is missing (found % of 3)', v_cnt; END IF;

  -- (h) the audit still runs and the alert checks still return a number.
  PERFORM count(*) FROM public.escrow_settlement_audit();
  PERFORM public.marketplace_run_alert_checks();

  RAISE NOTICE 'P1 step 2 OK: product lotteries, re-draws and refunds are live. Escrows: %, redraws: %, refunds: %.',
    (SELECT count(*) FROM public.escrows),
    (SELECT count(*) FROM public.lottery_redraws),
    (SELECT count(*) FROM public.escrow_refunds);
END $$;
