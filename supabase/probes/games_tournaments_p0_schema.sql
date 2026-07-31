-- PROBE — games tournaments Phase 0 schema.
--
-- Runs INSIDE `begin; \i 20260731120000_games_tournaments_p0_schema.sql; \i this; rollback;` so the
-- DDL and every assertion below are exercised against the REAL live schema and then thrown away.
--
-- Every check is stated as "this must be refused" or "this must be accepted", and the report is
-- raised as an exception at the end so the whole thing rolls back while still printing.
--
-- 🎯 The one that matters most is §6: the rebuilt game_ledger unique index. It is mutation-tested
-- against the OLD index definition, because a probe that cannot fail in the broken world is only
-- testing itself.

DO $probe$
DECLARE
  o        text := E'\n';
  v_game   uuid;
  v_u1     uuid;
  v_u2     uuid;
  v_u3     uuid;
  v_t1     uuid;
  v_t2     uuid;
  v_match  uuid;
  v_net    text;
  v_fail   int := 0;
  v_sqlerr text;
  v_hold0  bigint;
  v_hold1  bigint;
BEGIN
  SELECT id INTO v_game FROM public.games WHERE slug = 'backgammon';
  SELECT public.active_network_dbvalue() INTO v_net;
  SELECT id INTO v_u1 FROM public.users ORDER BY created_at LIMIT 1;
  SELECT id INTO v_u2 FROM public.users WHERE id <> v_u1 ORDER BY created_at LIMIT 1;
  SELECT id INTO v_u3 FROM public.users WHERE id NOT IN (v_u1, v_u2) ORDER BY created_at LIMIT 1;

  -- The baseline BEFORE anything is written. The fixture users are real accounts that may already
  -- carry live holds, so 7.4 asserts a DELTA — an absolute expectation would pass or fail on who
  -- happened to be first in the users table.
  SELECT public.game_escrow_hold_sun(v_u2, v_net) INTO v_hold0;

  o := o || format('fixtures: game=%s network=%s users=%s/%s/%s', v_game, v_net, v_u1, v_u2, v_u3) || E'\n\n';

  /* ═══════════ 1. the tournament row itself ═══════════ */

  INSERT INTO public.game_tournaments
    (game_id, creator_id, title, capacity, min_players, buy_in_sun, rake_bps, creator_fee_bps,
     prize_split, match_lengths, speed, status)
  VALUES
    (v_game, v_u1, 'probe live 16', 16, 16, 0, 500, 500,
     '[{"place":1,"bps":6000},{"place":2,"bps":3000},{"place":3,"bps":1000}]'::jsonb,
     '{"final":11,"semi":7,"default":5}'::jsonb, 'casual', 'draft')
  RETURNING id INTO v_t1;
  o := o || '1.1 ACCEPT a well-formed draft ....................... ok' || E'\n';

  -- capacity must be a power of two
  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split)
    VALUES (v_game, v_u1, 'probe 12', 12, 8, '[{"place":1,"bps":10000}]'::jsonb);
    o := o || '1.2 REFUSE capacity=12 (not a power of two) ......... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.2 REFUSE capacity=12 (not a power of two) ......... ok' || E'\n';
  END;

  -- capacity beyond the sanity bound
  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split)
    VALUES (v_game, v_u1, 'probe 2048', 2048, 8, '[{"place":1,"bps":10000}]'::jsonb);
    o := o || '1.3 REFUSE capacity=2048 (above the bound) .......... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.3 REFUSE capacity=2048 (above the bound) .......... ok' || E'\n';
  END;

  -- min_players may not exceed capacity
  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split)
    VALUES (v_game, v_u1, 'probe min>cap', 8, 16, '[{"place":1,"bps":10000}]'::jsonb);
    o := o || '1.4 REFUSE min_players > capacity ................... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.4 REFUSE min_players > capacity ................... ok' || E'\n';
  END;

  -- the reserved speed name
  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split, speed)
    VALUES (v_game, v_u1, 'probe standard', 8, 8, '[{"place":1,"bps":10000}]'::jsonb, 'standard');
    o := o || '1.5 REFUSE speed=''standard'' (reserved name) ......... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.5 REFUSE speed=''standard'' (reserved name) ......... ok' || E'\n';
  END;

  -- a live tournament may not carry a round window
  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split,
                                         tournament_type, round_window_hours)
    VALUES (v_game, v_u1, 'probe live+window', 8, 8, '[{"place":1,"bps":10000}]'::jsonb, 'live', 24);
    o := o || '1.6 REFUSE round_window_hours on a LIVE type ........ 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.6 REFUSE round_window_hours on a LIVE type ........ ok' || E'\n';
  END;

  -- ...but a scheduled one may
  INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split,
                                       tournament_type, round_window_hours)
  VALUES (v_game, v_u2, 'probe scheduled 1024', 1024, 512, '[{"place":1,"bps":10000}]'::jsonb, 'scheduled', 24)
  RETURNING id INTO v_t2;
  o := o || '1.7 ACCEPT scheduled 1024 with a 24h window ......... ok' || E'\n';

  -- a status that claims an event without its timestamp
  BEGIN
    UPDATE public.game_tournaments SET status = 'cancelled' WHERE id = v_t1;
    o := o || '1.8 REFUSE status=cancelled with no cancelled_at .... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.8 REFUSE status=cancelled with no cancelled_at .... ok' || E'\n';
  END;

  /* ═══════════ 2. the prize split must be a real split ═══════════ */

  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split)
    VALUES (v_game, v_u1, 'probe 90%', 8, 8, '[{"place":1,"bps":6000},{"place":2,"bps":3000}]'::jsonb);
    o := o || '2.1 REFUSE a split summing to 9000 bps .............. 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '2.1 REFUSE a split summing to 9000 bps .............. ok' || E'\n';
  END;

  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split)
    VALUES (v_game, v_u1, 'probe dup place', 8, 8,
            '[{"place":1,"bps":5000},{"place":1,"bps":5000}]'::jsonb);
    o := o || '2.2 REFUSE a split that repeats a place ............. 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '2.2 REFUSE a split that repeats a place ............. ok' || E'\n';
  END;

  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split)
    VALUES (v_game, v_u1, 'probe junk split', 8, 8, '[{"place":1,"pct":"most"}]'::jsonb);
    o := o || '2.3 REFUSE a split element of the wrong shape ....... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '2.3 REFUSE a split element of the wrong shape ....... ok' || E'\n';
  END;

  BEGIN
    INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split)
    VALUES (v_game, v_u1, 'probe object split', 8, 8, '{"1":10000}'::jsonb);
    o := o || '2.4 REFUSE a split that is not an array ............. 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '2.4 REFUSE a split that is not an array ............. ok' || E'\n';
  END;

  -- an empty split is fine while it is still a draft (the creator has not decided yet)
  PERFORM 1 FROM public.game_tournaments WHERE id = v_t1;
  INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players)
  VALUES (v_game, v_u1, 'probe empty draft', 8, 8);
  o := o || '2.5 ACCEPT an empty split while status=draft ........ ok' || E'\n';

  /* ═══════════ 3. the terms lock ═══════════ */

  UPDATE public.game_tournaments SET status = 'registration' WHERE id = v_t1;
  o := o || '3.1 ACCEPT draft → registration ..................... ok' || E'\n';

  BEGIN
    UPDATE public.game_tournaments SET rake_bps = 100 WHERE id = v_t1;
    o := o || '3.2 REFUSE raising the rake after registration ...... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN restrict_violation THEN
    o := o || '3.2 REFUSE raising the rake after registration ...... ok' || E'\n';
  END;

  BEGIN
    UPDATE public.game_tournaments
       SET prize_split = '[{"place":1,"bps":10000}]'::jsonb WHERE id = v_t1;
    o := o || '3.3 REFUSE rewriting the prize split ................ 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN restrict_violation THEN
    o := o || '3.3 REFUSE rewriting the prize split ................ ok' || E'\n';
  END;

  BEGIN
    UPDATE public.game_tournaments SET buy_in_sun = 5000000 WHERE id = v_t1;
    o := o || '3.4 REFUSE changing the buy-in ...................... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN restrict_violation THEN
    o := o || '3.4 REFUSE changing the buy-in ...................... ok' || E'\n';
  END;

  -- the columns the ENGINE must still be able to write
  UPDATE public.game_tournaments
     SET status = 'drawing', draw_commitment = 'deadbeef', prize_pool_sun = 1234,
         bracket_size = 16, beacon_block_height = 99, server_seed = 'secret'
   WHERE id = v_t1;
  o := o || '3.5 ACCEPT the engine writing draw/pool/bracket ..... ok' || E'\n';

  BEGIN
    UPDATE public.game_tournaments SET bracket_size = 12 WHERE id = v_t1;
    o := o || '3.6 REFUSE bracket_size=12 (not a power of two) ..... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '3.6 REFUSE bracket_size=12 (not a power of two) ..... ok' || E'\n';
  END;

  /* ═══════════ 4. entries ═══════════ */

  INSERT INTO public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun)
  VALUES (v_t1, v_u2, 'confirmed', 0);
  o := o || '4.1 ACCEPT an entry ................................. ok' || E'\n';

  BEGIN
    INSERT INTO public.game_tournament_entries (tournament_id, user_id) VALUES (v_t1, v_u2);
    o := o || '4.2 REFUSE a second entry by the same user .......... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN unique_violation THEN
    o := o || '4.2 REFUSE a second entry by the same user .......... ok' || E'\n';
  END;

  -- the same user in a DIFFERENT tournament is the whole point of the field
  INSERT INTO public.game_tournament_entries (tournament_id, user_id) VALUES (v_t2, v_u2);
  o := o || '4.3 ACCEPT that user entering another tournament .... ok' || E'\n';

  BEGIN
    UPDATE public.game_tournament_entries SET status = 'refunded'
     WHERE tournament_id = v_t1 AND user_id = v_u2;
    o := o || '4.4 REFUSE refunded with no refunded_at ............. 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '4.4 REFUSE refunded with no refunded_at ............. ok' || E'\n';
  END;

  /* ═══════════ 5. bracket nodes ═══════════ */

  INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, player_b, match_to, status)
  VALUES (v_t1, 1, 0, v_u2, v_u3, 5, 'ready');
  o := o || '5.1 ACCEPT a bracket node ........................... ok' || E'\n';

  BEGIN
    INSERT INTO public.game_tournament_matches (tournament_id, round, slot) VALUES (v_t1, 1, 0);
    o := o || '5.2 REFUSE a duplicate (tournament,round,slot) ...... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN unique_violation THEN
    o := o || '5.2 REFUSE a duplicate (tournament,round,slot) ...... ok' || E'\n';
  END;

  BEGIN
    UPDATE public.game_tournament_matches SET winner = v_u1 WHERE tournament_id = v_t1 AND round = 1 AND slot = 0;
    o := o || '5.3 REFUSE a winner who is not one of the players ... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '5.3 REFUSE a winner who is not one of the players ... ok' || E'\n';
  END;

  BEGIN
    INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, player_b)
    VALUES (v_t1, 1, 1, v_u2, v_u2);
    o := o || '5.4 REFUSE a node pairing a player with themself .... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '5.4 REFUSE a node pairing a player with themself .... ok' || E'\n';
  END;

  BEGIN
    INSERT INTO public.game_tournament_matches (tournament_id, round, slot, status, walkover_reason)
    VALUES (v_t1, 2, 0, 'ready', 'no show');
    o := o || '5.5 REFUSE a walkover_reason on a non-walkover ...... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '5.5 REFUSE a walkover_reason on a non-walkover ...... ok' || E'\n';
  END;

  -- a round-2 node with no players yet is the normal case, not an error
  INSERT INTO public.game_tournament_matches (tournament_id, round, slot, match_to)
  VALUES (v_t1, 2, 0, 7);
  o := o || '5.6 ACCEPT an empty round-2 node .................... ok' || E'\n';

  /* ═══════════ 6. the ledger — the trap this migration exists to defuse ═══════════ */

  -- a tournament entry belongs to a tournament, never to a match
  BEGIN
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network)
    VALUES (v_t1, v_u2, 'tournament_entry', 1000, v_net);
    o := o || '6.1 ACCEPT a tournament_entry ledger row ............ ok' || E'\n';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlerr = MESSAGE_TEXT;
    o := o || '6.1 ACCEPT a tournament_entry ledger row ............ 🚨 ' || v_sqlerr || E'\n'; v_fail := v_fail + 1;
  END;

  -- 🎯 THE TRAP. The same user, the same kind, a DIFFERENT tournament. Under the OLD index
  -- (match_id, kind, user_id) NULLS NOT DISTINCT this is a duplicate and a player could never
  -- enter a second tournament in their life.
  BEGIN
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network)
    VALUES (v_t2, v_u2, 'tournament_entry', 1000, v_net);
    o := o || '6.2 ACCEPT the same user entering a 2nd tournament .. ok' || E'\n';
  EXCEPTION WHEN unique_violation THEN
    o := o || '6.2 ACCEPT the same user entering a 2nd tournament .. 🚨 REFUSED (the index is still wrong)' || E'\n';
    v_fail := v_fail + 1;
  END;

  -- ...and it must still refuse a genuine duplicate within ONE tournament
  BEGIN
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network)
    VALUES (v_t1, v_u2, 'tournament_entry', 1000, v_net);
    o := o || '6.3 REFUSE a second entry row in the SAME tournament  🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN unique_violation THEN
    o := o || '6.3 REFUSE a second entry row in the SAME tournament  ok' || E'\n';
  END;

  -- rake is owed to nobody
  INSERT INTO public.game_ledger (tournament_id, kind, amount_sun, network)
  VALUES (v_t1, 'tournament_rake', 500, v_net);
  o := o || '6.4 ACCEPT tournament_rake with no user ............. ok' || E'\n';

  BEGIN
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network)
    VALUES (v_t2, v_u2, 'tournament_rake', 500, v_net);
    o := o || '6.5 REFUSE tournament_rake that names a user ........ 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '6.5 REFUSE tournament_rake that names a user ........ ok' || E'\n';
  END;

  -- ...but the creator fee IS owed to somebody
  INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network)
  VALUES (v_t1, v_u1, 'tournament_creator_fee', 500, v_net);
  o := o || '6.6 ACCEPT tournament_creator_fee naming the host ... ok' || E'\n';

  BEGIN
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network)
    VALUES (v_t1, v_u2, 'stake_lock', 1000, v_net);
    o := o || '6.7 REFUSE a MATCH kind pointing at a tournament .... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '6.7 REFUSE a MATCH kind pointing at a tournament .... ok' || E'\n';
  END;

  -- a row must have exactly one subject
  BEGIN
    INSERT INTO public.game_ledger (kind, user_id, amount_sun, network)
    VALUES ('tournament_entry', v_u2, 1000, v_net);
    o := o || '6.8 REFUSE a ledger row with no subject at all ...... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '6.8 REFUSE a ledger row with no subject at all ...... ok' || E'\n';
  END;

  -- the append-only guard must now freeze the new subject too
  BEGIN
    UPDATE public.game_ledger SET tournament_id = v_t2
     WHERE tournament_id = v_t1 AND kind = 'tournament_rake';
    o := o || '6.9 REFUSE moving a ledger row to another tourney ... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN restrict_violation THEN
    o := o || '6.9 REFUSE moving a ledger row to another tourney ... ok' || E'\n';
  END;

  /* ═══════════ 7. the EXISTING match ledger must behave exactly as before ═══════════ */

  INSERT INTO public.game_matches (game_id, status, player_a, player_b, stake_sun, network)
  VALUES (v_game, 'in_progress', v_u2, v_u3, 1000000, v_net::public.wallet_network)
  RETURNING id INTO v_match;

  INSERT INTO public.game_ledger (match_id, user_id, kind, amount_sun, network)
  VALUES (v_match, v_u2, 'stake_lock', 1000000, v_net);
  o := o || '7.1 ACCEPT a match stake_lock (unchanged path) ...... ok' || E'\n';

  BEGIN
    INSERT INTO public.game_ledger (match_id, user_id, kind, amount_sun, network)
    VALUES (v_match, v_u2, 'stake_lock', 1000000, v_net);
    o := o || '7.2 REFUSE a duplicate match stake_lock ............. 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN unique_violation THEN
    o := o || '7.2 REFUSE a duplicate match stake_lock ............. ok' || E'\n';
  END;

  INSERT INTO public.game_ledger (match_id, kind, amount_sun, network)
  VALUES (v_match, 'rake', 50000, v_net);
  o := o || '7.3 ACCEPT a match rake row (no user, unchanged) .... ok' || E'\n';

  -- 🎯 the hold question every withdrawal and ticket purchase asks. A tournament buy-in is SPENT,
  -- not held, so it must not move this number by a single sun.
  SELECT public.game_escrow_hold_sun(v_u2, v_net) INTO v_hold1;
  IF v_hold1 - v_hold0 = 1000000 THEN
    o := o || format('7.4 game_escrow_hold_sun ignores tournament rows .... ok (%s → %s, +1000000)', v_hold0, v_hold1) || E'\n';
  ELSE
    o := o || format('7.4 game_escrow_hold_sun ignores tournament rows .... 🚨 %s → %s (delta %s, expected 1000000)',
                     v_hold0, v_hold1, v_hold1 - v_hold0) || E'\n';
    v_fail := v_fail + 1;
  END IF;

  o := o || E'\n' || format('══ %s check(s) FAILED ══', v_fail) || E'\n';

  RAISE EXCEPTION 'PROBE REPORT (everything rolled back): %', o;
END $probe$;
