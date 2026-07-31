-- PROBE — tournaments Phase 4: the money. Exact arithmetic, against the real functions.
--
-- Run as `begin; \i this; rollback;` (it rolls itself back by raising at the end).
--
-- This is the probe for the decision Phase 3 handed down and Phase 4 had to honour: **placements TIE**.
-- Everyone knocked out in the same round finishes level, so both semifinal losers are 3rd and NOBODY is
-- ever 4th. A payout that looked up "the player whose placement = 4" would pay nobody and silently
-- strand a slice of the prize pool in the game wallet, where the treasury sweep would eventually carry
-- it off as revenue. Every number below is written out by hand so the assertions cannot agree with a
-- wrong implementation by re-deriving it the same wrong way.
--
-- The fixture is chosen to make the arithmetic interesting rather than round:
--   7 players × 1_000_003 sun = 7_000_021 sun collected, split top_4 (40/25/20/15), no rake, no fee.
--   Placements from a 7-player field in an 8 bracket are 1, 2, 3, 3, 5, 5, 5.
--     place 1 → 7_000_021 × 4000 / 10000 = 2_800_008
--     place 2 →                    2500  = 1_750_005
--     place 3 →                    2000  = 1_400_004   ┐ pooled: 2_450_007
--     place 4 →                    1500  = 1_050_003   ┘ ÷ 2   = 1_225_003 each  (2 sun lost to floors)
--     awarded before dust = 2_800_008 + 1_750_005 + 2_450_006 = 7_000_019
--     dust = 2, to the CHAMPION  ⇒ 2_800_010
--   Total out = 2_800_010 + 1_750_005 + 1_225_003 + 1_225_003 = 7_000_021 = total in. Exactly.

\set ON_ERROR_STOP on

DO $probe$
DECLARE
  o         text := E'\n';
  v_fail    int  := 0;
  v_creator uuid;
  v_game    uuid;
  v_t1      uuid;   -- the paid, finished tournament
  v_t2      uuid;   -- a cancelled one, for the refund path
  v_players uuid[];
  u         uuid;
  i         int := 0;
  v_n       int;
  v_sun     bigint;
  v_sun2    bigint;
  v_txt     text;
  BUY       constant bigint := 1000003;
BEGIN
  SELECT id INTO v_game FROM public.games WHERE slug = 'backgammon';
  SELECT id INTO v_creator FROM public.users ORDER BY created_at LIMIT 1;

  SELECT array_agg(id ORDER BY created_at) INTO v_players
    FROM (SELECT id, created_at FROM public.users WHERE id <> v_creator ORDER BY created_at LIMIT 7) x;
  IF array_length(v_players, 1) IS DISTINCT FROM 7 THEN
    RAISE EXCEPTION 'PROBE NEEDS 7 non-creator users; found %', coalesce(array_length(v_players,1), 0);
  END IF;

  /* ═════════ 0. fixture: a finished 7-player paid tournament ═════════ */

  INSERT INTO public.game_tournaments (
    game_id, creator_id, title, tournament_type, status, buy_in_sun,
    prize_split, creator_fee_bps, rake_bps, capacity, min_players, bracket_size,
    match_lengths, registration_opens_at, registration_closes_at, starts_at,
    prize_pool_sun, drawn_at, finished_at)
  VALUES (v_game, v_creator, 'ZZ P4 PROBE — paid', 'live', 'finished', BUY,
          '[{"place":1,"bps":4000},{"place":2,"bps":2500},{"place":3,"bps":2000},{"place":4,"bps":1500}]'::jsonb,
          0, 0, 8, 4, 8,
          '{"default":1}'::jsonb, now() - interval '3 hours', now() - interval '2 hours', now() - interval '2 hours',
          BUY * 7, now() - interval '90 minutes', now() - interval '5 minutes')
  RETURNING id INTO v_t1;

  -- Placements 1, 2, 3, 3, 5, 5, 5 — the bands a 7-player field in an 8 bracket actually produces.
  FOREACH u IN ARRAY v_players LOOP
    i := i + 1;
    INSERT INTO public.game_tournament_entries
      (tournament_id, user_id, status, buy_in_sun, confirmed_at, seed, placement, eliminated_in_round)
    VALUES (v_t1, u, 'confirmed', BUY, now(), i,
            CASE i WHEN 1 THEN 1 WHEN 2 THEN 2 WHEN 3 THEN 3 WHEN 4 THEN 3 ELSE 5 END,
            CASE i WHEN 1 THEN NULL WHEN 2 THEN 3 WHEN 3 THEN 2 WHEN 4 THEN 2 ELSE 1 END);

    -- The buy-in as the reconciler books it: on FINALITY, one row per player.
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network, note)
    VALUES (v_t1, u, 'tournament_entry', BUY, 'tron_nile', 'Buy-in confirmed on-chain');
  END LOOP;

  o := o || '0.1 fixture: 7 paid entries, placements 1,2,3,3,5,5,5 ... ok' || E'\n';

  /* ═════════ 1. the guards, before any money moves ═════════ */

  -- A tournament that is not finished has no placements to pay against.
  UPDATE public.game_tournaments SET status = 'running', finished_at = NULL WHERE id = v_t1;
  SELECT outcome INTO v_txt FROM public.settle_game_tournament(v_t1);
  IF v_txt = 'not_finished' THEN o := o || '1.1 an unfinished tournament is refused ............ ok' || E'\n';
  ELSE o := o || format('1.1 an unfinished tournament ........................ 🚨 %s', v_txt) || E'\n'; v_fail := v_fail + 1; END IF;

  SELECT count(*) INTO v_n FROM public.game_ledger
   WHERE tournament_id = v_t1 AND kind <> 'tournament_entry';
  IF v_n = 0 THEN o := o || '1.2 ...and it booked nothing on the way out ........ ok' || E'\n';
  ELSE o := o || format('1.2 a refused settle still wrote %s row(s) .......... 🚨', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  UPDATE public.game_tournaments SET status = 'finished', finished_at = now() - interval '5 minutes' WHERE id = v_t1;

  /* ═════════ 2. settlement — every number written out by hand ═════════ */

  SELECT outcome, pool_sun, prizes_sun, paid_players
    INTO v_txt, v_sun, v_sun2, v_n
    FROM public.settle_game_tournament(v_t1);

  IF v_txt = 'settled' AND v_sun = 7000021 THEN
    o := o || '2.1 settled, pool = 7_000_021 sun .................. ok' || E'\n';
  ELSE
    o := o || format('2.1 settle ........................................... 🚨 %s / pool %s', v_txt, v_sun) || E'\n'; v_fail := v_fail + 1;
  END IF;

  IF v_n = 4 THEN o := o || '2.2 four players are paid (nobody at place 5) ...... ok' || E'\n';
  ELSE o := o || format('2.2 paid players ..................................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- 🎯 The champion: their slice PLUS all the rounding dust. 2_800_008 + 2.
  SELECT l.amount_sun INTO v_sun FROM public.game_ledger l
   WHERE l.tournament_id = v_t1 AND l.kind = 'tournament_prize' AND l.user_id = v_players[1];
  IF v_sun = 2800010 THEN o := o || '2.3 champion gets 2_800_010 (slice + the dust) ..... ok' || E'\n';
  ELSE o := o || format('2.3 champion ......................................... 🚨 %s', v_sun) || E'\n'; v_fail := v_fail + 1; END IF;

  SELECT l.amount_sun INTO v_sun FROM public.game_ledger l
   WHERE l.tournament_id = v_t1 AND l.kind = 'tournament_prize' AND l.user_id = v_players[2];
  IF v_sun = 1750005 THEN o := o || '2.4 runner-up gets 1_750_005 ....................... ok' || E'\n';
  ELSE o := o || format('2.4 runner-up ........................................ 🚨 %s', v_sun) || E'\n'; v_fail := v_fail + 1; END IF;

  /* 🚨 THE ONE THIS PROBE EXISTS FOR: the two players tied at 3rd split the 3rd AND 4th slices. */

  SELECT l.amount_sun INTO v_sun  FROM public.game_ledger l
   WHERE l.tournament_id = v_t1 AND l.kind = 'tournament_prize' AND l.user_id = v_players[3];
  SELECT l.amount_sun INTO v_sun2 FROM public.game_ledger l
   WHERE l.tournament_id = v_t1 AND l.kind = 'tournament_prize' AND l.user_id = v_players[4];

  IF v_sun = 1225003 AND v_sun2 = 1225003 THEN
    o := o || '2.5 both 3rd-placers get 1_225_003 — POOLED ........ ok' || E'\n';
  ELSE
    o := o || format('2.5 the tied pair ............................... 🚨 %s / %s', v_sun, v_sun2) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- ...and their combined share IS slices 3 + 4, which is the whole point: place 4 belongs to nobody,
  -- so its money has to reach the band that covers it or it is stranded.
  IF v_sun + v_sun2 = 2450006 THEN
    o := o || '2.6 ...and together they hold slices 3 AND 4 ....... ok' || E'\n';
  ELSE
    o := o || format('2.6 slices 3+4 ....................................... 🚨 %s', v_sun + v_sun2) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- The players knocked out in round 1 finished 5th; top_4 does not reach them.
  SELECT count(*) INTO v_n FROM public.game_ledger l
    JOIN public.game_tournament_entries e ON e.tournament_id = l.tournament_id AND e.user_id = l.user_id
   WHERE l.tournament_id = v_t1 AND l.kind = 'tournament_prize' AND e.placement = 5;
  IF v_n = 0 THEN o := o || '2.7 nobody outside the paid places is paid ......... ok' || E'\n';
  ELSE o := o || format('2.7 %s unpaid-place row(s) ........................... 🚨', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 3. the invariant: nothing is created and nothing is stranded ═════════ */

  SELECT coalesce(sum(amount_sun) FILTER (WHERE kind = 'tournament_entry'), 0),
         coalesce(sum(amount_sun) FILTER (WHERE kind IN
           ('tournament_prize','tournament_creator_fee','tournament_rake','tournament_refund')), 0)
    INTO v_sun, v_sun2
    FROM public.game_ledger WHERE tournament_id = v_t1;

  IF v_sun = v_sun2 AND v_sun = 7000021 THEN
    o := o || '3.1 Σ in = Σ out = 7_000_021, to the sun ........... ok' || E'\n';
  ELSE
    o := o || format('3.1 the invariant .............................. 🚨 in %s out %s', v_sun, v_sun2) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- prize_sun on the entry is DERIVED from the ledger row, so the two cannot disagree.
  SELECT count(*) INTO v_n
    FROM public.game_tournament_entries e
    JOIN public.game_ledger l ON l.tournament_id = e.tournament_id AND l.user_id = e.user_id
                             AND l.kind = 'tournament_prize'
   WHERE e.tournament_id = v_t1 AND e.prize_sun <> l.amount_sun;
  IF v_n = 0 THEN o := o || '3.2 entries.prize_sun matches the ledger ........... ok' || E'\n';
  ELSE o := o || format('3.2 %s entr(y/ies) disagree with the ledger .......... 🚨', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- Idempotent by evidence: a second call must book nothing.
  SELECT outcome INTO v_txt FROM public.settle_game_tournament(v_t1);
  SELECT count(*) INTO v_n FROM public.game_ledger WHERE tournament_id = v_t1;
  IF v_txt = 'already_settled' AND v_n = 7 + 4 THEN
    o := o || '3.3 a second settle is a no-op ..................... ok' || E'\n';
  ELSE
    o := o || format('3.3 second settle ............................. 🚨 %s, %s rows', v_txt, v_n) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- The audit agrees: a healthy tournament is absent from it.
  SELECT count(*) INTO v_n FROM public.game_tournament_audit() WHERE tournament_id = v_t1;
  IF v_n = 0 THEN o := o || '3.4 the audit is clean on a settled tournament ..... ok' || E'\n';
  ELSE o := o || '3.4 the audit flagged a healthy tournament .......... 🚨' || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 4. 🔬 MUTATION — the audit must be able to go RED ═════════ */
  -- An audit that cannot fire is not an audit. Book a prize nobody collected for, and it must appear.

  INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network, note)
  VALUES (v_t1, v_players[5], 'tournament_refund', 999, 'tron_nile', 'PROBE — deliberately unbalanced');

  SELECT count(*) INTO v_n FROM public.game_tournament_audit() WHERE tournament_id = v_t1;
  IF v_n = 1 THEN o := o || '4.1 MUTATION: an unbalanced tournament IS caught ... ok' || E'\n';
  ELSE o := o || '4.1 MUTATION: the audit stayed silent .............. 🚨' || E'\n'; v_fail := v_fail + 1; END IF;

  DELETE FROM public.game_ledger
   WHERE tournament_id = v_t1 AND kind = 'tournament_refund' AND amount_sun = 999;

  SELECT count(*) INTO v_n FROM public.game_tournament_audit() WHERE tournament_id = v_t1;
  IF v_n = 0 THEN o := o || '4.2 CONTROL: ...and clean again once removed ....... ok' || E'\n';
  ELSE o := o || '4.2 CONTROL: still flagged after removal ........... 🚨' || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 5. 🩸 THE DEBT: the sweep gate can now see a tournament ═════════ */
  -- game_wallet_accounting().owed_to_winners_sun is the ONLY number gating the treasury sweep of the
  -- game wallet. Before Phase 4 it was computed from game_matches alone, so every prize booked above
  -- would have been invisible to it and swept away as revenue. Measured, not assumed.

  SELECT owed_to_winners_sun INTO v_sun
    FROM public.game_wallet_accounting('backgammon', 'tron_nile');

  IF v_sun >= 7000021 THEN
    o := o || format('5.1 the sweep gate reserves the prizes (%s) .. ok', v_sun) || E'\n';
  ELSE
    o := o || format('5.1 the sweep gate sees only %s ................ 🚨 PRIZES ARE SWEEPABLE', v_sun) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- CONTROL: a prize whose transfer has provably COMPLETED is no longer owed. Without this, 5.1 would
  -- pass just as well on a gate that reserved the whole ledger forever and never let a sweep happen.
  -- transactions.wallet_id is NOT NULL — the real payout path supplies the recipient's wallet, so the
  -- probe must too or it is exercising a shape the code never builds.
  INSERT INTO public.transactions (user_id, wallet_id, type, status, amount, currency, network, note, confirmed_at)
  SELECT v_players[1], w.id, 'tournament_prize'::tx_type, 'completed'::tx_status, 2800010, 'TRX', 'tron_nile',
         'PROBE', now()
    FROM public.wallets w WHERE w.user_id = v_players[1] LIMIT 1
  RETURNING id INTO v_t2;   -- reusing v_t2 as a scratch uuid; overwritten below
  UPDATE public.game_ledger SET transaction_id = v_t2
   WHERE tournament_id = v_t1 AND kind = 'tournament_prize' AND user_id = v_players[1];

  SELECT owed_to_winners_sun INTO v_sun2
    FROM public.game_wallet_accounting('backgammon', 'tron_nile');

  IF v_sun2 = v_sun - 2800010 THEN
    o := o || '5.2 CONTROL: a PAID prize stops being owed ......... ok' || E'\n';
  ELSE
    o := o || format('5.2 CONTROL: owed went %s → %s ................. 🚨', v_sun, v_sun2) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- ...and the rake it earned is reported, from the tournament side too.
  SELECT rake_earned_sun INTO v_sun FROM public.game_wallet_accounting('backgammon', 'tron_nile');
  o := o || format('5.3 rake reported (matches + tournaments): %s', v_sun) || E'\n';

  /* ═════════ 6. rake + host fee, on a second tournament ═════════ */
  -- 60 TRX collected, 5% rake and 10% host fee: 3 + 6 TRX off the top, 51 TRX played for.

  INSERT INTO public.game_tournaments (
    game_id, creator_id, title, tournament_type, status, buy_in_sun,
    prize_split, creator_fee_bps, rake_bps, capacity, min_players, bracket_size,
    match_lengths, registration_opens_at, registration_closes_at, starts_at, prize_pool_sun, finished_at)
  VALUES (v_game, v_creator, 'ZZ P4 PROBE — fees', 'live', 'finished', 10000000,
          '[{"place":1,"bps":10000}]'::jsonb, 1000, 500, 8, 4, 8,
          '{"default":1}'::jsonb, now() - interval '3 hours', now() - interval '2 hours',
          now() - interval '2 hours', 60000000, now())
  RETURNING id INTO v_t2;

  FOR i IN 1..6 LOOP
    INSERT INTO public.game_tournament_entries
      (tournament_id, user_id, status, buy_in_sun, confirmed_at, seed, placement)
    VALUES (v_t2, v_players[i], 'confirmed', 10000000, now(), i, CASE i WHEN 1 THEN 1 WHEN 2 THEN 2 ELSE 3 END);
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network, note)
    VALUES (v_t2, v_players[i], 'tournament_entry', 10000000, 'tron_nile', 'Buy-in confirmed on-chain');
  END LOOP;

  PERFORM public.settle_game_tournament(v_t2);

  SELECT coalesce(sum(amount_sun) FILTER (WHERE kind = 'tournament_rake'), 0),
         coalesce(sum(amount_sun) FILTER (WHERE kind = 'tournament_creator_fee'), 0)
    INTO v_sun, v_sun2
    FROM public.game_ledger WHERE tournament_id = v_t2;

  IF v_sun = 3000000 AND v_sun2 = 6000000 THEN
    o := o || '6.1 rake 3 TRX and host fee 6 TRX, off the top ..... ok' || E'\n';
  ELSE
    o := o || format('6.1 rake/fee ................................ 🚨 %s / %s', v_sun, v_sun2) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- winner_takes_all with placement 1 held by one player: the whole 51 TRX, dust included.
  SELECT l.amount_sun INTO v_sun FROM public.game_ledger l
   WHERE l.tournament_id = v_t2 AND l.kind = 'tournament_prize' AND l.user_id = v_players[1];
  IF v_sun = 51000000 THEN o := o || '6.2 the champion takes the remaining 51 TRX ........ ok' || E'\n';
  ELSE o := o || format('6.2 champion ......................................... 🚨 %s', v_sun) || E'\n'; v_fail := v_fail + 1; END IF;

  -- The host fee is owed to the CREATOR, and the rake to nobody — game_ledger_rake_has_no_user.
  SELECT count(*) INTO v_n FROM public.game_ledger
   WHERE tournament_id = v_t2 AND kind = 'tournament_creator_fee' AND user_id = v_creator;
  IF v_n = 1 THEN o := o || '6.3 the host fee is booked to the host ............. ok' || E'\n';
  ELSE o := o || '6.3 the host fee is not the host''s ................. 🚨' || E'\n'; v_fail := v_fail + 1; END IF;

  SELECT coalesce(sum(amount_sun) FILTER (WHERE kind = 'tournament_entry'), 0),
         coalesce(sum(amount_sun) FILTER (WHERE kind IN
           ('tournament_prize','tournament_creator_fee','tournament_rake','tournament_refund')), 0)
    INTO v_sun, v_sun2 FROM public.game_ledger WHERE tournament_id = v_t2;
  IF v_sun = v_sun2 THEN o := o || '6.4 and it still balances with fees taken .......... ok' || E'\n';
  ELSE o := o || format('6.4 balance ................................... 🚨 %s vs %s', v_sun, v_sun2) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 7. the refund path ═════════ */

  UPDATE public.game_tournaments SET status = 'cancelled', cancelled_at = now(), finished_at = NULL,
         cancel_reason = 'PROBE' WHERE id = v_t2;
  -- The engine's own move: the field is released BEFORE the tournament flips, so a failure between the
  -- two can never leave a cancelled tournament with entrants who believe they are still in.
  UPDATE public.game_tournament_entries SET status = 'refunded', refunded_at = now()
   WHERE tournament_id = v_t2;

  SELECT refunded_sun, refunded_players INTO v_sun, v_n
    FROM public.refund_game_tournament(v_t2, 'PROBE cancel');

  IF v_sun = 60000000 AND v_n = 6 THEN
    o := o || '7.1 all six buy-ins are booked back, in full ....... ok' || E'\n';
  ELSE
    o := o || format('7.1 refunds ................................... 🚨 %s sun / %s players', v_sun, v_n) || E'\n'; v_fail := v_fail + 1;
  END IF;

  SELECT refunded_players INTO v_n FROM public.refund_game_tournament(v_t2, 'PROBE cancel');
  IF v_n = 0 THEN o := o || '7.2 ...and running it again books nothing .......... ok' || E'\n';
  ELSE o := o || format('7.2 a second refund booked %s more ................... 🚨', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  o := o || E'\n' || format('══ %s check(s) FAILED ══', v_fail) || E'\n';
  RAISE EXCEPTION 'PROBE REPORT (everything rolled back): %', o;
END $probe$;
