-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace P1b — "never burn a winner the platform failed to reach".
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- The one clause of Ramin's 2026-08-18 ruling that P1 shipped without: **day 1/3/6 reminders, and a
-- forfeit that is PROVABLY preceded by them.**
--
-- P1 made a silent winner forfeit their prize and re-run the draw. That is right — but only if we
-- actually tried to reach them first. Without this file the platform could take somebody's prize away
-- for not answering a message it never sent, and `fulfillments.reminded_at` existed since M3 with
-- nothing ever writing to it, which is worse than not having the column: it looks like the feature is
-- there.
--
-- ── The three decisions, and why ────────────────────────────────────────────────────────────────
--
-- 1. **A reminder is a ROW, not a counter.** `reminded_at` is a single timestamp and cannot answer
--    "which reminders were sent" — and *provably* is the whole requirement here. Same reasoning that
--    made an M4 strike a row: a number can be incremented by anything, a row is a record of an event.
--    `reminded_at` is kept in step as a convenience for the UI, but it is not the evidence.
--
-- 2. 🩸 **A MISSING REMINDER DEFERS THE FORFEIT — IT DOES NOT PROCEED WITHOUT ONE.** This is the
--    load-bearing line. If the schedule says a reminder was due and no row proves it was sent, then
--    the platform failed, not the winner, and taking their prize would be exactly the thing the ruling
--    forbids. So `fulfilment_forfeit_to_redraw()` refuses and pushes `address_due_at` out instead.
--
--    It is self-healing rather than a stall: the next sweeper tick sends the missing reminder, the
--    extended deadline gives the winner a real chance to act on it, and when that deadline passes the
--    reminders now exist and the forfeit proceeds normally. So the escrow always moves — a hold that
--    nothing releases is indistinguishable from taking the money, and this design never creates one.
--    A deferral also raises an alert, because needing one at all means the reminder step is broken.
--
-- 3. **A reminder that falls outside the window is never "due".** An admin can shorten `address_days`;
--    with a 3-day window the day-6 reminder never comes due and the guard must not demand it. The
--    schedule is therefore intersected with the actual deadline rather than assumed to be 7 days.
--
-- Sellers get the same reminders on the shipping deadline (same table, `stage = 'ship'`) because the
-- mechanism is identical and a seller who forgets also loses their sale. Their arm is NOT guarded:
-- an unshipped parcel compensates the winner, and delaying that would punish the innocent party.
--
-- Applied BY HAND on the box. Idempotent. No enum labels needed — M3's `fulfilment_deadline_soon`
-- is exactly this notification, and has been waiting for a sender since 2026-08-17.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. the evidence ═══════════════════════ */

CREATE TABLE IF NOT EXISTS public.fulfilment_reminders (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fulfilment_id  uuid NOT NULL REFERENCES public.fulfillments(id) ON DELETE CASCADE,

  -- Which clock this reminder was about. The address one is the one the forfeit guard reads.
  stage          text NOT NULL CHECK (stage IN ('address','ship')),
  -- Days after the stage started. 1, 3 and 6 — the ruling's own numbers.
  day_offset     int  NOT NULL CHECK (day_offset > 0),

  recipient_id   uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  sent_at        timestamptz NOT NULL DEFAULT now(),

  -- One row per reminder. The UNIQUE is what makes the sender idempotent under an at-least-once
  -- sweeper: the second attempt conflicts and writes nothing rather than sending a duplicate.
  CONSTRAINT fulfilment_reminders_once UNIQUE (fulfilment_id, stage, day_offset)
);

CREATE INDEX IF NOT EXISTS fulfilment_reminders_fulfilment_idx
  ON public.fulfilment_reminders (fulfilment_id, stage, day_offset);

COMMENT ON TABLE public.fulfilment_reminders IS
  'Marketplace P1b: proof that we tried to reach somebody before a deadline cost them something. '
  'A forfeit reads this table and refuses if the reminders it promised are not here.';


/* ═══════════════════════ 2. what was due, and what was sent ═══════════════════════ */
--
-- ONE definition of the schedule, read by both the sender and the guard. Two copies would drift, and
-- the drift would show up as either a silent double-send or a forfeit that demands a reminder nobody
-- was ever going to send.

CREATE OR REPLACE FUNCTION public.fulfilment_reminders_due(p_fulfilment_id uuid, p_stage text)
RETURNS TABLE(v_day_offset int, v_due_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.offs, s.started + make_interval(days => d.offs)
    FROM public.fulfillments f
    CROSS JOIN LATERAL (
      SELECT CASE WHEN p_stage = 'address' THEN f.created_at ELSE f.address_provided_at END AS started,
             CASE WHEN p_stage = 'address' THEN f.address_due_at ELSE f.ship_due_at END      AS deadline
    ) s
    CROSS JOIN unnest(ARRAY[1, 3, 6]) AS d(offs)
   WHERE f.id = p_fulfilment_id
     AND s.started  IS NOT NULL
     AND s.deadline IS NOT NULL
     -- Inside the window, and already reached. An offset that lands after the deadline never comes
     -- due at all — otherwise shortening `address_days` would make every forfeit undeferrable.
     AND s.started + make_interval(days => d.offs) < s.deadline
     AND s.started + make_interval(days => d.offs) <= now()
   ORDER BY d.offs;
$$;

COMMENT ON FUNCTION public.fulfilment_reminders_due(uuid, text) IS
  'The reminders that SHOULD have gone out by now for one fulfilment stage. The sender and the '
  'forfeit guard both read this, so they can never disagree about what was promised.';


/* ═══════════════════════ 3. the sender ═══════════════════════ */
--
-- The sweeper's single call, shaped exactly like `fulfilment_expire_deadlines()`: it returns what it
-- did so the caller logs a number rather than assuming one, and one bad row cannot stop the rest.

CREATE OR REPLACE FUNCTION public.fulfilment_send_reminders()
RETURNS TABLE(v_fulfilment_id uuid, v_stage text, v_day_offset int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r    record;
  d    record;
  v_to uuid;
  v_days_left int;
BEGIN
  -- ⚠️ `v_`-prefixed OUT names and a record loop variable: a RETURNS TABLE column is in scope inside
  --    the body, and an inner column called `stage` would be ambiguous at RUNTIME, not at create time.
  FOR r IN
    SELECT f.id, f.status, f.winner_id, f.seller_id, f.address_due_at, f.ship_due_at
      FROM public.fulfillments f
      JOIN public.escrows e ON e.id = f.escrow_id
     WHERE f.status IN ('awaiting_address','address_provided')
       AND e.status = 'held'
     ORDER BY f.created_at
     LIMIT 200
  LOOP
    BEGIN
      -- The winner owes an address; the seller owes a parcel. Whoever owes the next thing is who
      -- gets reminded — reminding the other party about a deadline they cannot act on is noise.
      IF r.status = 'awaiting_address' THEN
        v_to := r.winner_id;
      ELSE
        v_to := r.seller_id;
      END IF;

      FOR d IN
        SELECT q.v_day_offset AS offs FROM public.fulfilment_reminders_due(
                 r.id, CASE WHEN r.status = 'awaiting_address' THEN 'address' ELSE 'ship' END) q
      LOOP
        -- Claim the reminder BEFORE sending it. If the insert conflicts, another tick already sent
        -- this one and we send nothing — the same claim-row-first shape the money path uses, for the
        -- same reason: a gate written after the side effect cannot guard the side effect.
        BEGIN
          INSERT INTO public.fulfilment_reminders (fulfilment_id, stage, day_offset, recipient_id)
          VALUES (r.id,
                  CASE WHEN r.status = 'awaiting_address' THEN 'address' ELSE 'ship' END,
                  d.offs, v_to);
        EXCEPTION WHEN unique_violation THEN
          CONTINUE;
        END;

        v_days_left := GREATEST(0, EXTRACT(day FROM
          (CASE WHEN r.status = 'awaiting_address' THEN r.address_due_at ELSE r.ship_due_at END) - now())::int);

        IF r.status = 'awaiting_address' THEN
          PERFORM public.fulfilment_notify(v_to, 'fulfilment_deadline_soon',
            'Your prize is waiting — we still need your address',
            'You have ' || v_days_left || ' day(s) left to give a shipping address. If the deadline '
            'passes, the prize is forfeited and the lottery is drawn again without your tickets.',
            jsonb_build_object('fulfilment_id', r.id, 'stage', 'address',
                               'day_offset', d.offs, 'days_left', v_days_left));
        ELSE
          PERFORM public.fulfilment_notify(v_to, 'fulfilment_deadline_soon',
            'You have a parcel to post',
            'You have ' || v_days_left || ' day(s) left to ship this item and add its tracking '
            'number. If the deadline passes, the winner is compensated from escrow instead.',
            jsonb_build_object('fulfilment_id', r.id, 'stage', 'ship',
                               'day_offset', d.offs, 'days_left', v_days_left));
        END IF;

        UPDATE public.fulfillments SET reminded_at = now() WHERE id = r.id;

        v_fulfilment_id := r.id;
        v_stage         := CASE WHEN r.status = 'awaiting_address' THEN 'address' ELSE 'ship' END;
        v_day_offset    := d.offs;
        RETURN NEXT;
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      -- One bad row must not stop the other 199, and a reminder that failed is retried next tick
      -- because its claim row was rolled back with it.
      v_fulfilment_id := r.id;
      v_stage         := 'error:' || SQLERRM;
      v_day_offset    := 0;
      RETURN NEXT;
    END;
  END LOOP;
END $$;


/* ═══════════════════════ 4. 🩸 THE GUARD ═══════════════════════ */
--
-- Replaces P1's version. Everything is the same except the block at the top, and that block is the
-- entire point of this migration: **a forfeit now has to prove the winner was warned.**
--
-- Refusing outright would strand the escrow, so it defers instead — `address_due_at` moves out by the
-- remaining reminder window plus a day, the next tick sends what was missing, and the winner gets a
-- genuine second chance. When that deadline arrives the reminders exist and this function proceeds.

-- 🩸 RETURNS text, NOT void — and it is not a style choice, it is the bug this file's own proof block
-- caught on the first run. The deferral used to signal itself by RAISE, and **a RAISE rolls back
-- everything the function did before it**: the extended deadline and the alert both vanished with it,
-- so a deferral silently did nothing at all and the same row deferred again every minute, for ever.
-- A decision has to be RETURNED, because only a return lets the writes that carry it survive.
DROP FUNCTION IF EXISTS public.fulfilment_forfeit_to_redraw(uuid, text);
CREATE FUNCTION public.fulfilment_forfeit_to_redraw(
  p_fulfilment_id uuid, p_reason text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_f       public.fulfillments;
  v_missing int;
  v_days    int := public.marketplace_settings_int('address_days', 7);
BEGIN
  SELECT * INTO v_f FROM public.fulfillments WHERE id = p_fulfilment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fulfilment % not found', p_fulfilment_id USING ERRCODE = 'no_data_found'; END IF;
  -- Only the never-appeared path. A winner who gave an address and then went quiet is a DELIVERY
  -- problem, which is M3's ship/confirm deadlines and M4's arbitration — not a forfeit.
  IF v_f.status <> 'awaiting_address' THEN
    RAISE EXCEPTION 'fulfilment % is % — only an unanswered address deadline forfeits', p_fulfilment_id, v_f.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- ── the promise, checked ──────────────────────────────────────────────────────────────────────
  SELECT count(*) INTO v_missing
    FROM public.fulfilment_reminders_due(p_fulfilment_id, 'address') q
   WHERE NOT EXISTS (
     SELECT 1 FROM public.fulfilment_reminders fr
      WHERE fr.fulfilment_id = p_fulfilment_id AND fr.stage = 'address'
        AND fr.day_offset = q.v_day_offset);

  IF v_missing > 0 THEN
    -- We did not do what we said we would, so this is our failure and not theirs. Push the deadline
    -- out far enough that the reminders the next tick sends are worth acting on.
    UPDATE public.fulfillments
       SET address_due_at = now() + make_interval(days => GREATEST(v_days, 2))
     WHERE id = p_fulfilment_id;

    PERFORM public.raise_admin_alert('crit', 'shipping',
      'A forfeit was deferred — the winner was never reminded',
      'Fulfilment ' || p_fulfilment_id || ' reached its address deadline with ' || v_missing ||
      ' reminder(s) unsent, so the prize was NOT forfeited and the deadline was extended. The '
      'reminder sweeper is not running, or it cannot write. Nobody loses a prize for a message this '
      'platform failed to send.',
      jsonb_build_object('fulfilment_id', p_fulfilment_id, 'missing_reminders', v_missing),
      'forfeit_deferred_' || p_fulfilment_id::text, 'scheduler');

    RETURN 'deferred';
  END IF;

  -- The promise was kept. If a previous tick deferred this one, close its alert — an alert that
  -- cannot clear itself trains an operator to ignore the board, which is how the next real one gets
  -- missed. Every other check in `marketplace_run_alert_checks()` resolves the same way.
  PERFORM public.resolve_admin_alert('forfeit_deferred_' || p_fulfilment_id::text);

  -- ── from here down, unchanged from P1 ─────────────────────────────────────────────────────────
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

  RETURN 'forfeited';
END $$;


/* ═══════════════════════ 5. the sweeper's expiry, told about deferral ═══════════════════════ */
--
-- Restated in full (CREATE OR REPLACE has no other form). Only the address arm's error handling
-- changes: a deferral is a DECISION, not a fault, so it is reported as its own action rather than
-- being swallowed by the generic `error:` catch and read as a broken row.

CREATE OR REPLACE FUNCTION public.fulfilment_expire_deadlines()
RETURNS TABLE(v_action text, v_fulfilment_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
  v_outcome text;
BEGIN
  FOR r IN
    SELECT f.id, f.status, f.address_due_at, f.ship_due_at, f.confirm_due_at
      FROM public.fulfillments f
      JOIN public.escrows e ON e.id = f.escrow_id
     WHERE f.status IN ('awaiting_address','address_provided','shipped')
       AND e.status = 'held'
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
        -- 🩸 P1b: this can now legitimately REFUSE, when the reminders it promised were never sent.
        -- Its answer is READ, not inferred from whether it threw. A deferral extends the deadline
        -- and raises an alert, and both of those writes have to survive — which they only do because
        -- the decision comes back as a value instead of as an exception.
        SELECT public.fulfilment_forfeit_to_redraw(
                 r.id, 'winner did not provide a shipping address in time') INTO v_outcome;
        v_action := CASE WHEN v_outcome = 'deferred' THEN 'forfeit_deferred' ELSE 'address_forfeited' END;
      ELSE
        PERFORM public.fulfilment_fail(r.id, 'seller did not ship in time', 'failed');
        v_action := 'ship_expired';
      END IF;
      v_fulfilment_id := r.id;
      RETURN NEXT;
    EXCEPTION WHEN OTHERS THEN
      v_action := 'error:' || SQLERRM;
      v_fulfilment_id := r.id;
      RETURN NEXT;
    END;
  END LOOP;
END $$;


/* ═══════════════════════ 6. grants ═══════════════════════ */

REVOKE ALL ON public.fulfilment_reminders FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.fulfilment_reminders TO service_role;
ALTER TABLE public.fulfilment_reminders ENABLE ROW LEVEL SECURITY;
-- No policy: RLS with none denies everything below service_role, which is the intended answer. The
-- winner sees their reminders as NOTIFICATIONS; this table is the audit trail, not the inbox.

REVOKE ALL ON FUNCTION public.fulfilment_reminders_due(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fulfilment_send_reminders()          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fulfilment_forfeit_to_redraw(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fulfilment_expire_deadlines()        FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fulfilment_reminders_due(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfilment_send_reminders()          TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfilment_forfeit_to_redraw(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfilment_expire_deadlines()        TO service_role;


/* ═══════════════════════ 7. prove it ═══════════════════════ */
--
-- 🔬 The assertion that matters is (c): it builds a fulfilment that is PAST its deadline with no
-- reminders sent, and proves the forfeit REFUSES. Without this block, "the guard is there" would rest
-- on reading the function body — and the whole reason this migration exists is that `reminded_at` sat
-- in the schema since M3 looking exactly like a feature that was there.

DO $probe$
DECLARE
  v_seller uuid; v_winner uuid; v_cat uuid; v_wal uuid;
  v_pid uuid; v_lid uuid; v_eid uuid; v_fid uuid; v_tx uuid;
  v_n int; v_due int; v_status text; v_before timestamptz; v_after timestamptz;
BEGIN
  SELECT id INTO v_seller FROM public.users ORDER BY created_at LIMIT 1;
  SELECT id INTO v_winner FROM public.users WHERE id <> v_seller ORDER BY created_at LIMIT 1;
  SELECT id INTO v_cat FROM public.lottery_categories LIMIT 1;
  SELECT id INTO v_wal FROM public.wallets LIMIT 1;
  IF v_winner IS NULL OR v_wal IS NULL THEN
    RAISE NOTICE 'P1b: no users/wallets to probe with — schema installed, behaviour UNPROVEN';
    RETURN;
  END IF;

  INSERT INTO public.products (seller_id, category_id, title, condition, estimated_value_sun,
                               ships_worldwide, ships_to, cash_alternative, status)
  VALUES (v_seller, v_cat, 'P1b PROBE', 'new', 100000000, true, '{}', false, 'listed')
  RETURNING id INTO v_pid;

  INSERT INTO public.lotteries (creator_id, title, type, status, ticket_price, winner_count,
                               winners_config, platform_fee_percent, creator_fee_percent, winners_percent,
                               referral_boost_percent, network, token, total_collected, product_id,
                               draft_step, ends_at)
  VALUES (v_seller, 'P1b PROBE', 'product_prize'::public.lottery_type, 'completed'::public.lottery_status,
          10000000, 1, '[{"place":1,"percent":100}]'::jsonb, 10, 90, 0, 10,
          'tron_mainnet', 'TRX', 30000000, v_pid, 2, now())
  RETURNING id INTO v_lid;

  INSERT INTO public.escrows (source_kind, lottery_id, product_id, seller_id, beneficiary_id, network,
                              amount_sun, seller_share_sun, platform_fee_sun, status, funded_at)
  VALUES ('lottery', v_lid, v_pid, v_seller, v_winner, 'tron_mainnet',
          29500000, 26550000, 2950000, 'held', now())
  RETURNING id INTO v_eid;

  v_fid := public.fulfilment_open(v_eid);

  -- (a) a brand-new fulfilment owes nothing yet
  SELECT count(*) INTO v_due FROM public.fulfilment_reminders_due(v_fid, 'address');
  IF v_due <> 0 THEN RAISE EXCEPTION 'P1b (a) FAIL: % reminders due on a fulfilment opened seconds ago', v_due; END IF;

  -- (b) age it to day 4 — reminders 1 and 3 are now due, 6 is not
  UPDATE public.fulfillments SET created_at = now() - interval '4 days' WHERE id = v_fid;
  SELECT count(*) INTO v_due FROM public.fulfilment_reminders_due(v_fid, 'address');
  IF v_due <> 2 THEN RAISE EXCEPTION 'P1b (b) FAIL: % reminders due at day 4 — expected 2', v_due; END IF;

  -- (c) 🩸 THE ONE THAT MATTERS: past the deadline, nothing sent ⇒ the forfeit must REFUSE
  UPDATE public.fulfillments SET address_due_at = now() - interval '1 hour' WHERE id = v_fid;
  SELECT address_due_at INTO v_before FROM public.fulfillments WHERE id = v_fid;
  IF public.fulfilment_forfeit_to_redraw(v_fid, 'probe') <> 'deferred' THEN
    RAISE EXCEPTION 'P1b (c) FAIL: a winner was forfeited having NEVER been reminded';
  END IF;
  SELECT status, address_due_at INTO v_status, v_after FROM public.fulfillments WHERE id = v_fid;
  IF v_status <> 'awaiting_address' THEN RAISE EXCEPTION 'P1b (c) FAIL: fulfilment moved to %', v_status; END IF;
  IF v_after <= v_before THEN RAISE EXCEPTION 'P1b (c) FAIL: the deadline was not extended'; END IF;
  RAISE NOTICE 'P1b (c) PASS: an unreminded winner is NOT forfeited, and the deadline was extended';

  -- (d) the sender actually sends, and is idempotent
  UPDATE public.fulfillments SET created_at = now() - interval '4 days',
                                 address_due_at = now() + interval '3 days' WHERE id = v_fid;
  PERFORM public.fulfilment_send_reminders();
  SELECT count(*) INTO v_n FROM public.fulfilment_reminders WHERE fulfilment_id = v_fid AND stage = 'address';
  IF v_n <> 2 THEN RAISE EXCEPTION 'P1b (d) FAIL: sender wrote % rows — expected 2', v_n; END IF;
  PERFORM public.fulfilment_send_reminders();
  SELECT count(*) INTO v_n FROM public.fulfilment_reminders WHERE fulfilment_id = v_fid AND stage = 'address';
  IF v_n <> 2 THEN RAISE EXCEPTION 'P1b (d) FAIL: a second pass sent duplicates (% rows)', v_n; END IF;
  RAISE NOTICE 'P1b (d) PASS: 2 reminders sent, and a re-tick sends no duplicates';

  -- (e) with the promise kept, the forfeit proceeds
  UPDATE public.fulfillments SET address_due_at = now() - interval '1 hour' WHERE id = v_fid;
  IF public.fulfilment_forfeit_to_redraw(v_fid, 'probe: reminded, then silent') <> 'forfeited' THEN
    RAISE EXCEPTION 'P1b (e) FAIL: a reminded winner was still deferred';
  END IF;
  SELECT status INTO v_status FROM public.escrows WHERE id = v_eid;
  IF v_status <> 'awaiting_redraw' THEN
    RAISE EXCEPTION 'P1b (e) FAIL: a reminded winner was not forfeited — escrow is %', v_status;
  END IF;
  RAISE NOTICE 'P1b (e) PASS: once the reminders exist, the forfeit proceeds';

  -- clean up entirely: this migration leaves zero rows behind
  DELETE FROM public.admin_alerts WHERE dedup_key = 'forfeit_deferred_' || v_fid::text;
  DELETE FROM public.notifications WHERE (data->>'fulfilment_id') = v_fid::text;
  DELETE FROM public.fulfilment_reminders WHERE fulfilment_id = v_fid;
  DELETE FROM public.fulfillments WHERE id = v_fid;
  DELETE FROM public.escrows WHERE id = v_eid;
  DELETE FROM public.lotteries WHERE id = v_lid;
  UPDATE public.products SET status = 'draft' WHERE id = v_pid;
  DELETE FROM public.products WHERE id = v_pid;

  SELECT count(*) INTO v_n FROM public.fulfillments;
  RAISE NOTICE 'P1b OK: reminders live, the forfeit is now provably preceded by them. fulfillments left: %', v_n;
END $probe$;
