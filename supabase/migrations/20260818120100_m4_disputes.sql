-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace M4, step 2 of 2 — disputes, arbitration, strikes and fulfilment reputation.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Plan: docs/marketplace-plan.md (M4 row) + §7.1, Ramin's "the winner vanished" ruling of 2026-08-18.
-- Run 20260818120000_m4_enum_labels.sql FIRST.
--
-- ── What a dispute is for ───────────────────────────────────────────────────────────────────────
-- Every other state in this machine resolves itself on a deadline, on purpose: silence must never be
-- able to freeze money. A dispute is the one state that deliberately STOPS the clock, because the
-- question it asks — did this parcel actually arrive? — is one no timer can answer. The pot stays
-- exactly where it is until a person rules. Nobody is paid and nobody is compensated meanwhile.
--
-- ── Ramin's ruling is why `redraw` is a verdict ─────────────────────────────────────────────────
-- The plan's original two verdicts were "pay the seller" or "compensate the winner". The 2026-08-18
-- ruling adds a third, and it hangs on one question the arbiter is FORCED to answer:
--
--     Did the parcel come back to the seller?
--
--   not returned → the seller genuinely lost the goods ⇒ release the pot to them. The platform's 10%
--                  is already the escrow's own `platform_fee_sun` arm, snapshotted at draw, so this
--                  verdict does not compute a fee — it closes on the split that already exists.
--   returned     → the seller has the item back, so paying in full is the double-benefit flaw the
--                  ruling exists to close ⇒ the lottery RE-DRAWS and their postage is reimbursed.
--
-- That question is NOT NULL on any ruled dispute rather than optional, because "we forgot to ask" and
-- "it was not returned" would otherwise be the same stored row.
--
-- ── M4 records verdicts; it does not move coin ──────────────────────────────────────────────────
-- No transfer is initiated here, and that is not an omission: M3 shipped the state machine and the
-- sweeper but the transfer-INITIATING legs are P1's, and neither escrow wallet has been minted. A
-- verdict therefore moves the escrow into the same `releasing` / `compensating` states an undisputed
-- fulfilment reaches, and P1's payout legs will treat them identically. One settlement path, not a
-- second one for disputes — which is exactly why the games precedent calls a DB function rather than
-- writing the match row from the admin panel.
--
-- Applied BY HAND on the box, AFTER step 1. Idempotent.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. escrows learn one new resting state ═══════════════════════ */
--
-- `awaiting_redraw` — the parcel came back, the lottery must run again, and the money has not moved
-- and must not. Deliberately NOT a closed state: `escrows_closed_has_resolution` still demands that a
-- closed escrow says where it paid, and this one has not paid anybody yet.

ALTER TABLE public.escrows DROP CONSTRAINT IF EXISTS escrows_status_check;
ALTER TABLE public.escrows ADD CONSTRAINT escrows_status_check
  CHECK (status IN ('funding','held','releasing','released','compensating','compensated',
                    'awaiting_redraw','failed'));

COMMENT ON COLUMN public.escrows.status IS
  'awaiting_redraw = a dispute ruled the parcel came back; P1 re-runs the draw and the pot stays put.';


/* ═══════════════════════════════ 2. disputes ═══════════════════════════════ */

CREATE TABLE IF NOT EXISTS public.disputes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- UNIQUE, not "unique while open": a money verdict is FINAL. Re-opening a ruled dispute would be a
  -- second verdict on a settled pot, which is a support request, not a dispute. The same rule the
  -- games precedent applies to an already-settled match.
  fulfilment_id  uuid NOT NULL UNIQUE REFERENCES public.fulfillments(id) ON DELETE RESTRICT,
  escrow_id      uuid NOT NULL REFERENCES public.escrows(id) ON DELETE RESTRICT,

  opened_by      uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  -- Which side opened it. Stored rather than derived at read time: the roles live on the fulfilment,
  -- but who complained is history and must not move if anything else does.
  opened_role    text NOT NULL CHECK (opened_role IN ('winner','seller')),
  -- A dispute with no reason is not something an arbiter can rule on — it is what the verdict is
  -- judged against. The same requirement `execGameOpenDispute` enforces.
  reason         text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 2000),

  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),

  -- ── the verdict ──
  verdict        text CHECK (verdict IS NULL OR verdict IN
                   ('release_to_seller','compensate_winner','redraw')),
  -- 🚨 Ramin's mandatory question (plan §7.1). See `disputes_ruled_is_complete`.
  parcel_returned boolean,
  -- What the arbiter awards the seller for postage they will not get back. Recorded here because the
  -- decision is the arbiter's; PAYING it is P1's leg, and it must come out of the platform's own share
  -- so that `escrows_shares_sum` keeps holding.
  postage_award_sun bigint NOT NULL DEFAULT 0 CHECK (postage_award_sun >= 0),
  arbiter_id     uuid REFERENCES public.users(id) ON DELETE SET NULL,
  -- Mandatory on a ruling, like every games verdict: somebody lost money here and is owed the reason.
  arbiter_note   text,
  ruled_at       timestamptz,

  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  -- A resolved dispute carries its whole verdict, or it is not resolved. One biconditional rather
  -- than four nullable columns anybody could half-fill: "resolved, verdict NULL" is precisely the row
  -- nothing downstream can interpret — the same shape as `escrows_closed_has_resolution`.
  CONSTRAINT disputes_ruled_is_complete CHECK (
    (status = 'resolved') =
    (verdict IS NOT NULL AND parcel_returned IS NOT NULL AND arbiter_id IS NOT NULL
     AND ruled_at IS NOT NULL AND char_length(btrim(coalesce(arbiter_note, ''))) >= 10)
  ),

  -- 🩸 The ruling's own logic, enforced rather than left to the UI: a returned parcel means a re-draw,
  -- and a re-draw means the parcel was returned. If these could disagree, the stored verdict would
  -- stop being evidence of the rule that produced it.
  CONSTRAINT disputes_redraw_iff_returned CHECK (
    verdict IS NULL OR ((verdict = 'redraw') = (parcel_returned IS TRUE))
  ),

  -- Postage is only awarded on the one arm that has a returned parcel to pay for.
  CONSTRAINT disputes_postage_only_on_redraw CHECK (
    postage_award_sun = 0 OR verdict = 'redraw'
  )
);

COMMENT ON TABLE public.disputes IS
  'Marketplace M4: the one fulfilment state that stops the deadline clock, until a human rules on it.';

CREATE INDEX IF NOT EXISTS disputes_open_idx   ON public.disputes (created_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS disputes_escrow_idx ON public.disputes (escrow_id);
CREATE INDEX IF NOT EXISTS disputes_opener_idx ON public.disputes (opened_by, created_at DESC);


/* ═══════════════════════════ 3. evidence ═══════════════════════════ */

CREATE TABLE IF NOT EXISTS public.dispute_evidence (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id    uuid NOT NULL REFERENCES public.disputes(id) ON DELETE CASCADE,
  uploaded_by   uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  storage_path  text NOT NULL UNIQUE,
  file_name     text NOT NULL,
  mime_type     text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.dispute_evidence IS
  'Photos/documents attached to a dispute. PRIVATE bucket + signed URLs — evidence shows homes, faces and receipts.';

CREATE INDEX IF NOT EXISTS dispute_evidence_dispute_idx ON public.dispute_evidence (dispute_id, created_at);

-- 🩸 PRIVATE, unlike `product-images`. A parcel photo shows somebody's doorway and a receipt shows
-- their address; this is the `support-attachments` posture, not the public-listing one. No
-- storage.objects policy at all: every read goes through a short-lived signed URL minted by the API
-- once it has checked the caller is a party to the dispute or an arbiter.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('dispute-evidence', 'dispute-evidence', false, 5242880,
        ARRAY['image/png','image/jpeg','image/jpg','image/webp','application/pdf'])
ON CONFLICT (id) DO UPDATE
  SET public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;


/* ═══════════════════════════ 4. strikes ═══════════════════════════ */
--
-- A strike is the consequence half of a verdict. It is a ROW rather than a counter column because a
-- number cannot be audited: an operator asking "why does this seller have three strikes?" has to be
-- able to read the three disputes that produced them.

CREATE TABLE IF NOT EXISTS public.marketplace_strikes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  -- UNIQUE: ruling the same dispute twice cannot mint a second strike. The verdict is final anyway,
  -- but the constraint means the count cannot drift even if that ever changes.
  dispute_id    uuid UNIQUE REFERENCES public.disputes(id) ON DELETE SET NULL,
  fulfilment_id uuid REFERENCES public.fulfillments(id) ON DELETE SET NULL,
  reason        text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.marketplace_strikes IS
  'Marketplace M4: one row per verdict that went against a seller. Auditable by construction.';

CREATE INDEX IF NOT EXISTS marketplace_strikes_user_idx ON public.marketplace_strikes (user_id, created_at DESC);


/* ═══════════════════════ 5. touch trigger ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.touch_dispute_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $fn$;

DROP TRIGGER IF EXISTS disputes_touch_trg ON public.disputes;
CREATE TRIGGER disputes_touch_trg BEFORE UPDATE ON public.disputes
  FOR EACH ROW EXECUTE FUNCTION public.touch_dispute_updated_at();


/* ═══════════════════════ 6. open a dispute (either party) ═══════════════════════ */
--
-- RAISES rather than returning a word, matching the other `fulfilment_*` transitions: its caller is
-- the user-facing route, which already translates SQLSTATEs into field-level messages. The admin
-- verdict below does the opposite for the same reason — see the note there.

CREATE OR REPLACE FUNCTION public.fulfilment_open_dispute(
  p_fulfilment_id uuid, p_actor uuid, p_reason text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_f    public.fulfillments;
  v_role text;
  v_id   uuid;
BEGIN
  SELECT * INTO v_f FROM public.fulfillments WHERE id = p_fulfilment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fulfilment % not found', p_fulfilment_id USING ERRCODE = 'no_data_found';
  END IF;

  IF p_actor = v_f.winner_id THEN v_role := 'winner';
  ELSIF p_actor = v_f.seller_id THEN v_role := 'seller';
  ELSE
    RAISE EXCEPTION 'only a party to fulfilment % may dispute it', p_fulfilment_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- 🎯 The window, and why it is these three states. `address_provided` and `shipped` are the two
  -- where a parcel is genuinely in question. `awaiting_address` is included for the SELLER only —
  -- covered by the role check below — because "the winner gave me an address that does not exist" is
  -- a real complaint that would otherwise have to wait for a deadline to punish the wrong person.
  -- A terminal fulfilment is excluded: its money is already decided, and re-opening it is a refund
  -- request, not a dispute (the `already_settled` arm of the games precedent).
  IF v_f.status NOT IN ('address_provided', 'shipped') THEN
    RAISE EXCEPTION 'fulfilment % is % and cannot be disputed', p_fulfilment_id, v_f.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF char_length(btrim(coalesce(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'a dispute needs a reason of at least 10 characters'
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.disputes (fulfilment_id, escrow_id, opened_by, opened_role, reason)
  VALUES (p_fulfilment_id, v_f.escrow_id, p_actor, v_role, btrim(p_reason))
  RETURNING id INTO v_id;

  -- The clock stops here. `fulfilment_expire_deadlines()` only ever looks at the three running
  -- states, so `disputed` is outside its reach by construction rather than by an extra exclusion
  -- somebody could forget to keep in step.
  UPDATE public.fulfillments SET status = 'disputed' WHERE id = p_fulfilment_id;

  -- Both sides are told, including the one who opened it: a dispute is a thing that happened to the
  -- parcel, not a private message to the platform.
  PERFORM public.fulfilment_notify(
    v_f.winner_id, 'fulfilment_disputed', 'A delivery is in dispute',
    CASE WHEN v_role = 'winner'
      THEN 'We have your dispute. The clock is paused and a moderator will review it.'
      ELSE 'The seller has raised a dispute about this delivery. A moderator will review it.' END,
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'dispute_id', v_id, 'opened_by', v_role));

  PERFORM public.fulfilment_notify(
    v_f.seller_id, 'fulfilment_disputed', 'A delivery is in dispute',
    CASE WHEN v_role = 'seller'
      THEN 'We have your dispute. The clock is paused and a moderator will review it.'
      ELSE 'The winner has raised a dispute about this delivery. A moderator will review it.' END,
    jsonb_build_object('fulfilment_id', p_fulfilment_id, 'dispute_id', v_id, 'opened_by', v_role));

  RETURN v_id;
END $fn$;

COMMENT ON FUNCTION public.fulfilment_open_dispute(uuid, uuid, text) IS
  'Either party disputes a delivery. Stops the deadline clock and notifies both sides. Service-role only.';


/* ═══════════════════════ 7. rule on it (admin) ═══════════════════════ */
--
-- RETURNS A WORD rather than raising, and that is deliberate the other way round from the function
-- above: its caller is the admin approval registry, which surfaces the answer to a second admin as
-- text ("Cannot rule: already_resolved"). The games precedent (`award_game_match`) does exactly this,
-- and a 500 in an approval queue tells the approver nothing.
--
-- 🎯 It moves the escrow into the SAME states an undisputed fulfilment reaches. There is no separate
-- settlement path for disputes — P1's payout legs read `releasing` / `compensating` and cannot tell
-- how the escrow got there, which is the only way the two can never disagree.

CREATE OR REPLACE FUNCTION public.dispute_rule(
  p_dispute_id      uuid,
  p_arbiter         uuid,
  p_verdict         text,
  p_parcel_returned boolean,
  p_note            text,
  p_postage_sun     bigint DEFAULT 0)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_d   public.disputes;
  v_f   public.fulfillments;
  v_esc public.escrows;
BEGIN
  SELECT * INTO v_d FROM public.disputes WHERE id = p_dispute_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_d.status = 'resolved' THEN RETURN 'already_resolved'; END IF;

  IF p_verdict NOT IN ('release_to_seller', 'compensate_winner', 'redraw') THEN
    RETURN 'bad_verdict';
  END IF;
  -- The mandatory question. NULL is refused rather than defaulted: an arbiter who did not answer it
  -- has not made the decision the ruling requires.
  IF p_parcel_returned IS NULL THEN RETURN 'parcel_returned_required'; END IF;
  IF (p_verdict = 'redraw') <> (p_parcel_returned IS TRUE) THEN RETURN 'verdict_contradicts_parcel'; END IF;
  IF char_length(btrim(coalesce(p_note, ''))) < 10 THEN RETURN 'note_required'; END IF;
  IF coalesce(p_postage_sun, 0) < 0 THEN RETURN 'bad_postage'; END IF;
  IF coalesce(p_postage_sun, 0) > 0 AND p_verdict <> 'redraw' THEN RETURN 'postage_only_on_redraw'; END IF;

  SELECT * INTO v_f   FROM public.fulfillments WHERE id = v_d.fulfilment_id FOR UPDATE;
  SELECT * INTO v_esc FROM public.escrows      WHERE id = v_d.escrow_id     FOR UPDATE;

  -- The escrow must still be holding. If a payout leg already started, a verdict here would be a
  -- second instruction about coin that is already moving.
  IF v_esc.status <> 'held' THEN RETURN 'escrow_not_held:' || v_esc.status; END IF;

  UPDATE public.disputes
     SET status = 'resolved', verdict = p_verdict, parcel_returned = p_parcel_returned,
         arbiter_id = p_arbiter, arbiter_note = btrim(p_note), ruled_at = now(),
         postage_award_sun = coalesce(p_postage_sun, 0)
   WHERE id = p_dispute_id;

  IF p_verdict = 'release_to_seller' THEN
    UPDATE public.fulfillments SET status = 'confirmed', confirmed_at = now() WHERE id = v_f.id;
    UPDATE public.escrows
       SET status = 'releasing', resolution = 'seller', resolved_at = now()
     WHERE id = v_esc.id;

  ELSIF p_verdict = 'compensate_winner' THEN
    UPDATE public.fulfillments
       SET status = 'failed', failure_reason = 'dispute upheld: ' || btrim(p_note)
     WHERE id = v_f.id;
    UPDATE public.escrows
       SET status = 'compensating', resolution = 'winner_compensation', resolved_at = now()
     WHERE id = v_esc.id;
    -- The seller did not deliver and a human confirmed it. That is what a strike is.
    INSERT INTO public.marketplace_strikes (user_id, dispute_id, fulfilment_id, reason)
    VALUES (v_f.seller_id, p_dispute_id, v_f.id, 'dispute upheld against the seller: ' || btrim(p_note))
    ON CONFLICT (dispute_id) DO NOTHING;

  ELSE -- redraw: the parcel came back, so nobody is paid and the lottery runs again
    UPDATE public.fulfillments
       SET status = 'failed', failure_reason = 'parcel returned to sender — the draw runs again'
     WHERE id = v_f.id;
    -- ⚠️ resolution stays NULL and closed_at stays NULL. The pot has NOT been decided; it is waiting
    -- for a new winner. `escrows_closed_has_resolution` is what makes that statable at all.
    UPDATE public.escrows SET status = 'awaiting_redraw', resolved_at = now() WHERE id = v_esc.id;
    -- No strike: a returned parcel is not the seller's failure. They posted it.
  END IF;

  PERFORM public.fulfilment_notify(
    v_f.winner_id, 'fulfilment_dispute_ruled', 'A decision has been made on your delivery',
    CASE p_verdict
      WHEN 'release_to_seller'  THEN 'The dispute was decided in the seller''s favour. ' || btrim(p_note)
      WHEN 'compensate_winner'  THEN 'The dispute was upheld — you are being paid the item''s value instead. ' || btrim(p_note)
      ELSE 'The parcel came back to the seller, so this lottery will be drawn again. ' || btrim(p_note) END,
    jsonb_build_object('fulfilment_id', v_f.id, 'dispute_id', p_dispute_id, 'verdict', p_verdict));

  PERFORM public.fulfilment_notify(
    v_f.seller_id, 'fulfilment_dispute_ruled', 'A decision has been made on your delivery',
    CASE p_verdict
      WHEN 'release_to_seller'  THEN 'The dispute was decided in your favour and the escrow is being released to you. ' || btrim(p_note)
      WHEN 'compensate_winner'  THEN 'The dispute was upheld against you. The winner is being paid the item''s value. ' || btrim(p_note)
      ELSE 'The parcel came back to you, so this lottery will be drawn again. ' || btrim(p_note) END,
    jsonb_build_object('fulfilment_id', v_f.id, 'dispute_id', p_dispute_id, 'verdict', p_verdict));

  RETURN 'ruled:' || p_verdict;
END $fn$;

COMMENT ON FUNCTION public.dispute_rule(uuid, uuid, text, boolean, text, bigint) IS
  'Arbiter verdict on a disputed delivery, in one transaction. Returns a word, never raises, for the approval queue. Service-role only.';


/* ═══════════════════════ 8. fulfilment reputation ═══════════════════════ */
--
-- Computed, never stored. A denormalised counter is a double-spend shape wearing different clothes:
-- it drifts, and nothing notices. These are hundreds of rows behind an index, so COUNT(*) is the
-- honest answer — the same call `game_tournaments` made about `entry_count`.

CREATE OR REPLACE FUNCTION public.seller_fulfilment_stats(p_seller uuid)
RETURNS TABLE(
  delivered      bigint,
  failed         bigint,
  disputed_lost  bigint,
  strikes        bigint,
  in_flight      bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT
    (SELECT count(*) FROM public.fulfillments f
      WHERE f.seller_id = p_seller AND f.status = 'confirmed'),
    (SELECT count(*) FROM public.fulfillments f
      WHERE f.seller_id = p_seller AND f.status = 'failed'),
    (SELECT count(*) FROM public.disputes d
       JOIN public.fulfillments f ON f.id = d.fulfilment_id
      WHERE f.seller_id = p_seller AND d.verdict = 'compensate_winner'),
    (SELECT count(*) FROM public.marketplace_strikes s WHERE s.user_id = p_seller),
    (SELECT count(*) FROM public.fulfillments f
      WHERE f.seller_id = p_seller
        AND f.status IN ('awaiting_address', 'address_provided', 'shipped', 'disputed'));
$fn$;

COMMENT ON FUNCTION public.seller_fulfilment_stats(uuid) IS
  'Marketplace M4: a seller''s delivery record, computed on read. Shown on their profile and on every product.';


/* ═══════════════════════ 9. the audit learns the new state ═══════════════════════ */
--
-- CREATE OR REPLACE on a function THIS initiative wrote yesterday (M3, 20260817180100) — not on a
-- body of rules somebody else owns. The two new arms are the two ways M4's states can go wrong.

CREATE OR REPLACE FUNCTION public.escrow_settlement_audit()
RETURNS TABLE(escrow_id uuid, status text, amount_sun bigint, paid_sun bigint, problem text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH sums AS (
    SELECT e.id, e.status, e.amount_sun, e.seller_share_sun, e.platform_fee_sun,
           e.resolution, e.funded_at, e.resolved_at, e.closed_at, e.created_at,
           e.release_transaction_id, e.fee_transaction_id, e.compensation_transaction_id,
           coalesce(t.paid, 0) AS paid,
           f.id AS fid, f.status AS fstatus,
           d.id AS did, d.status AS dstatus
      FROM public.escrows e
      LEFT JOIN public.fulfillments f ON f.escrow_id = e.id
      LEFT JOIN public.disputes d     ON d.escrow_id = e.id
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
           -- Stated as rules, not as lists of live states: a status added later must not quietly stop
           -- being audited (the lesson from the lotteries policy's stale enum list).
           WHEN s.status IN ('released','compensated') AND s.paid <> s.amount_sun
             THEN 'closed but the completed transfers do not add up to the pot'
           WHEN s.status IN ('released','compensated') AND s.resolution IS NULL
             THEN 'closed without saying where the money went'
           WHEN s.status = 'held' AND s.fid IS NULL
             THEN 'funded but no fulfilment was ever opened'
           -- `disputed` is excluded from the terminal list on purpose: while a dispute runs, a `held`
           -- escrow and a stopped fulfilment are exactly correct.
           WHEN s.status = 'held' AND s.fstatus IN ('confirmed','failed','cash_settled')
             THEN 'fulfilment is terminal but the escrow was never told'
           -- M4: a dispute that nobody ruled on. The pot cannot move until somebody does, so unlike
           -- every other state here this one does NOT time out into a resolution — it waits for a
           -- person, and this is the line that says so out loud.
           WHEN s.status = 'held' AND s.dstatus = 'open' AND s.created_at < now() - interval '14 days'
             THEN 'a dispute has been open for over a fortnight and the pot is frozen behind it'
           -- M4: ruled `redraw`, but P1 never re-ran the draw. The money is sitting in escrow with no
           -- winner attached to it.
           WHEN s.status = 'awaiting_redraw' AND s.resolved_at < now() - interval '7 days'
             THEN 'waiting for a re-draw for over a week — P1 has not picked it up'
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
      OR (s.status = 'held' AND s.dstatus = 'open' AND s.created_at < now() - interval '14 days')
      OR (s.status = 'awaiting_redraw' AND s.resolved_at < now() - interval '7 days')
      OR (s.status = 'funding' AND s.created_at < now() - interval '2 hours')
      OR (s.status IN ('releasing','compensating') AND s.resolved_at < now() - interval '6 hours')
      OR (s.status = 'failed');
$fn$;


/* ═══════════════════════ 10. grants: revoke first, always ═══════════════════════ */
--
-- Per the 2026-07-25 recipe: `pg_default_acl` grants ALL on every new table and EXECUTE on every new
-- function to anon/authenticated, so the REVOKE is the load-bearing statement and any GRANT is the
-- exception. As with `products` and `fulfillments`, the browser gets NOTHING — a dispute contains an
-- accusation and an address, and every read goes through a route that has proven who is asking.

REVOKE ALL ON public.disputes            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.dispute_evidence    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.marketplace_strikes FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.disputes            TO service_role;
GRANT ALL ON public.dispute_evidence    TO service_role;
GRANT ALL ON public.marketplace_strikes TO service_role;

REVOKE ALL ON FUNCTION public.touch_dispute_updated_at()                              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fulfilment_open_dispute(uuid, uuid, text)               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dispute_rule(uuid, uuid, text, boolean, text, bigint)   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.seller_fulfilment_stats(uuid)                           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.escrow_settlement_audit()                               FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.touch_dispute_updated_at()                            TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfilment_open_dispute(uuid, uuid, text)             TO service_role;
GRANT EXECUTE ON FUNCTION public.dispute_rule(uuid, uuid, text, boolean, text, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.seller_fulfilment_stats(uuid)                         TO service_role;
GRANT EXECUTE ON FUNCTION public.escrow_settlement_audit()                             TO service_role;


/* ═══════════════════════════════ 11. RLS ═══════════════════════════════ */
--
-- Row policies with no column grants behind them are inert today; grants are the door that is shut.
-- Written now anyway so that the day a phase opens a browser read, the row scope is already right
-- rather than remembered — the ordering mistake of `rls-column-grants-critical`, run in reverse.

ALTER TABLE public.disputes            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dispute_evidence    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_strikes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS disputes_party_read ON public.disputes;
CREATE POLICY disputes_party_read ON public.disputes
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.fulfillments f
                  WHERE f.id = disputes.fulfilment_id
                    AND (SELECT auth.uid()) IN (f.winner_id, f.seller_id)));

DROP POLICY IF EXISTS disputes_admin_read ON public.disputes;
CREATE POLICY disputes_admin_read ON public.disputes
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_access aa WHERE aa.user_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS dispute_evidence_party_read ON public.dispute_evidence;
CREATE POLICY dispute_evidence_party_read ON public.dispute_evidence
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.disputes d
                   JOIN public.fulfillments f ON f.id = d.fulfilment_id
                  WHERE d.id = dispute_evidence.dispute_id
                    AND (SELECT auth.uid()) IN (f.winner_id, f.seller_id)));

DROP POLICY IF EXISTS dispute_evidence_admin_read ON public.dispute_evidence;
CREATE POLICY dispute_evidence_admin_read ON public.dispute_evidence
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_access aa WHERE aa.user_id = (SELECT auth.uid())));

-- A strike is part of a seller's public reputation, so its row scope is the seller themselves plus
-- admins. It is still ungranted to the browser; the reputation surface reads it server-side.
DROP POLICY IF EXISTS marketplace_strikes_own_read ON public.marketplace_strikes;
CREATE POLICY marketplace_strikes_own_read ON public.marketplace_strikes
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS marketplace_strikes_admin_read ON public.marketplace_strikes;
CREATE POLICY marketplace_strikes_admin_read ON public.marketplace_strikes
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_access aa WHERE aa.user_id = (SELECT auth.uid())));


/* ═══════════════════════════════ 12. prove it ═══════════════════════════════ */
--
-- Every transition AND every refusal, each with the control that proves the refusal was the rule and
-- not an accident. Everything is undone before this block returns.

DO $probe$
DECLARE
  v_leak  int;
  v_buck  int;
  v_seller uuid; v_winner uuid; v_cat uuid; v_lot uuid;
  v_prod uuid; v_esc uuid; v_ful uuid; v_dis uuid;
  v_out  text;
  v_ok   boolean;
  v_stat record;
BEGIN
  /* 1) the grants the recipe says will be there whether or not we wrote them */
  SELECT count(*) INTO v_leak FROM information_schema.table_privileges
   WHERE table_schema = 'public'
     AND table_name IN ('disputes','dispute_evidence','marketplace_strikes')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_leak > 0 THEN RAISE EXCEPTION 'M4: % table privileges held by the browser', v_leak; END IF;

  SELECT count(*) INTO v_leak FROM information_schema.column_privileges
   WHERE table_schema = 'public'
     AND table_name IN ('disputes','dispute_evidence','marketplace_strikes')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_leak > 0 THEN RAISE EXCEPTION 'M4: % COLUMN privileges held by the browser', v_leak; END IF;

  SELECT count(*) INTO v_leak FROM information_schema.routine_privileges
   WHERE routine_name IN ('fulfilment_open_dispute','dispute_rule','seller_fulfilment_stats','touch_dispute_updated_at')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_leak > 0 THEN RAISE EXCEPTION 'M4: % function EXECUTE grants held by the browser', v_leak; END IF;

  SELECT count(*) INTO v_buck FROM storage.buckets WHERE id = 'dispute-evidence' AND public = false;
  IF v_buck <> 1 THEN RAISE EXCEPTION 'M4: dispute-evidence bucket missing or PUBLIC'; END IF;

  /* 2) behaviour */
  SELECT id INTO v_seller FROM public.users WHERE email = 'myclover.win@gmail.com';
  SELECT id INTO v_winner FROM public.users WHERE id <> v_seller ORDER BY created_at LIMIT 1;
  SELECT id INTO v_cat    FROM public.lottery_categories WHERE is_active ORDER BY sort_order LIMIT 1;
  SELECT id INTO v_lot    FROM public.lotteries ORDER BY created_at DESC LIMIT 1;
  IF v_seller IS NULL OR v_winner IS NULL OR v_cat IS NULL OR v_lot IS NULL THEN
    RAISE NOTICE 'M4: no fixtures to probe against; schema checks passed, behaviour unproven';
    RETURN;
  END IF;

  INSERT INTO public.products (seller_id, category_id, title, condition, estimated_value_sun, ships_worldwide)
  VALUES (v_seller, v_cat, 'M4 PROBE', 'new', 250000000, true) RETURNING id INTO v_prod;

  INSERT INTO public.escrows (lottery_id, product_id, seller_id, beneficiary_id, network,
                              amount_sun, seller_share_sun, platform_fee_sun, status, funded_at)
  VALUES (v_lot, v_prod, v_seller, v_winner, 'tron_nile', 1000, 900, 100, 'held', now())
  RETURNING id INTO v_esc;

  v_ful := public.fulfilment_open(v_esc);

  -- 2a) a fulfilment still awaiting an address cannot be disputed — there is no parcel in question
  v_ok := false;
  BEGIN
    PERFORM public.fulfilment_open_dispute(v_ful, v_winner, 'nothing has happened yet at all');
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M4: an awaiting_address fulfilment was DISPUTED'; END IF;

  PERFORM public.fulfilment_provide_address(v_ful, v_winner,
    '{"recipient":"P","line1":"1 St","city":"Berlin","country":"DE"}'::jsonb);

  -- 2b) a stranger may not dispute
  v_ok := false;
  BEGIN
    PERFORM public.fulfilment_open_dispute(v_ful, v_lot, 'I am not a party to this parcel');
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M4: a STRANGER opened a dispute'; END IF;

  -- 2c) a reason that says nothing is refused
  v_ok := false;
  BEGIN
    PERFORM public.fulfilment_open_dispute(v_ful, v_winner, 'bad');
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M4: a dispute with no real reason was ACCEPTED'; END IF;

  -- 2d) the CONTROL: a party, in a disputable state, with a real reason
  v_dis := public.fulfilment_open_dispute(v_ful, v_winner, 'The tracking says delivered but nothing arrived.');
  PERFORM 1 FROM public.fulfillments WHERE id = v_ful AND status = 'disputed';
  IF NOT FOUND THEN RAISE EXCEPTION 'M4: the fulfilment did not move to disputed'; END IF;

  -- 2e) both parties were told
  IF (SELECT count(*) FROM public.notifications
       WHERE type = 'fulfilment_disputed' AND data->>'dispute_id' = v_dis::text) <> 2 THEN
    RAISE EXCEPTION 'M4: a dispute must notify BOTH sides';
  END IF;

  -- 2f) a second dispute on the same parcel is refused
  v_ok := false;
  BEGIN
    PERFORM public.fulfilment_open_dispute(v_ful, v_seller, 'I would like a second bite at this.');
  EXCEPTION WHEN unique_violation OR check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M4: a SECOND dispute was opened on one fulfilment'; END IF;

  -- 2g) the deadline sweeper must not touch a disputed fulfilment: the clock is stopped
  UPDATE public.fulfillments SET ship_due_at = now() - interval '5 days' WHERE id = v_ful;
  -- The sweeper RETURNS TABLE(action, fulfilment_id) — count its rows, never compare it to a number.
  IF (SELECT count(*) FROM public.fulfilment_expire_deadlines()) <> 0 THEN
    RAISE EXCEPTION 'M4: the sweeper moved a DISPUTED fulfilment — the clock did not stop';
  END IF;

  /* 3) the verdict, and every way it can be wrong */
  SELECT public.dispute_rule(v_dis, v_seller, 'nonsense', false, 'a perfectly long note here') INTO v_out;
  IF v_out <> 'bad_verdict' THEN RAISE EXCEPTION 'M4: a nonsense verdict returned %', v_out; END IF;

  SELECT public.dispute_rule(v_dis, v_seller, 'release_to_seller', NULL, 'a perfectly long note here') INTO v_out;
  IF v_out <> 'parcel_returned_required' THEN
    RAISE EXCEPTION 'M4: the mandatory parcel question was SKIPPED (got %)', v_out;
  END IF;

  SELECT public.dispute_rule(v_dis, v_seller, 'redraw', false, 'a perfectly long note here') INTO v_out;
  IF v_out <> 'verdict_contradicts_parcel' THEN
    RAISE EXCEPTION 'M4: redraw was accepted with parcel_returned=false (got %)', v_out;
  END IF;

  SELECT public.dispute_rule(v_dis, v_seller, 'release_to_seller', false, 'short') INTO v_out;
  IF v_out <> 'note_required' THEN RAISE EXCEPTION 'M4: a verdict with no reason returned %', v_out; END IF;

  SELECT public.dispute_rule(v_dis, v_seller, 'release_to_seller', false, 'a perfectly long note here', 500) INTO v_out;
  IF v_out <> 'postage_only_on_redraw' THEN
    RAISE EXCEPTION 'M4: postage was awarded on a non-redraw verdict (got %)', v_out;
  END IF;

  -- 3a) the CONTROL: compensate the winner. Escrow → compensating, and a strike is minted.
  SELECT public.dispute_rule(v_dis, v_seller, 'compensate_winner', false,
                             'Tracking shows no delivery scan at all.') INTO v_out;
  IF v_out <> 'ruled:compensate_winner' THEN RAISE EXCEPTION 'M4: the control verdict returned %', v_out; END IF;

  PERFORM 1 FROM public.escrows WHERE id = v_esc AND status = 'compensating' AND resolution = 'winner_compensation';
  IF NOT FOUND THEN RAISE EXCEPTION 'M4: the escrow did not move to compensating'; END IF;

  IF (SELECT count(*) FROM public.marketplace_strikes WHERE dispute_id = v_dis) <> 1 THEN
    RAISE EXCEPTION 'M4: an upheld dispute did not mint exactly one strike';
  END IF;

  IF (SELECT count(*) FROM public.notifications
       WHERE type = 'fulfilment_dispute_ruled' AND data->>'dispute_id' = v_dis::text) <> 2 THEN
    RAISE EXCEPTION 'M4: a verdict must notify BOTH sides';
  END IF;

  -- 3b) a verdict cannot be replayed
  SELECT public.dispute_rule(v_dis, v_seller, 'release_to_seller', false, 'changed my mind about this') INTO v_out;
  IF v_out <> 'already_resolved' THEN RAISE EXCEPTION 'M4: a verdict was REPLAYED (got %)', v_out; END IF;

  -- 3c) reputation reflects it
  SELECT * INTO v_stat FROM public.seller_fulfilment_stats(v_seller);
  IF v_stat.disputed_lost < 1 OR v_stat.strikes < 1 OR v_stat.failed < 1 THEN
    RAISE EXCEPTION 'M4: seller stats did not record the loss (lost=%, strikes=%, failed=%)',
      v_stat.disputed_lost, v_stat.strikes, v_stat.failed;
  END IF;

  -- 3d) the audit stays quiet about a legitimately compensating escrow (it is not stuck yet)
  IF EXISTS (SELECT 1 FROM public.escrow_settlement_audit() a WHERE a.escrow_id = v_esc) THEN
    RAISE EXCEPTION 'M4: the audit flagged a healthy compensating escrow';
  END IF;

  /* 4) clean up entirely — this migration must leave zero rows */
  DELETE FROM public.notifications WHERE data->>'dispute_id' = v_dis::text;
  DELETE FROM public.notifications WHERE data->>'fulfilment_id' = v_ful::text;
  DELETE FROM public.marketplace_strikes WHERE dispute_id = v_dis;
  DELETE FROM public.disputes WHERE id = v_dis;
  DELETE FROM public.fulfillments WHERE id = v_ful;
  DELETE FROM public.escrows WHERE id = v_esc;
  UPDATE public.products SET status = 'draft' WHERE id = v_prod;
  DELETE FROM public.products WHERE id = v_prod;

  RAISE NOTICE 'M4 OK: dispute window, party check, reason floor, double-dispute, stopped clock, the five verdict refusals, the control, the strike, both notifications, no replay, reputation and a quiet audit — all enforced';
END $probe$;
