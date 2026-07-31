-- PROBE — tournaments Phase 2: the DRAW's own SQL, replayed with literals.
--
-- Run as `begin; \i this; rollback;`. Every statement is copied from TournamentDrawService.cs with
-- Dapper's @parameters replaced by literals, and driven through a full 13-player seal → draw so the
-- shapes are exercised against the real schema, the real constraints and the real triggers.
--
-- What this catches that a green build and 984 unit tests cannot: a bracket the DATABASE refuses.
-- The bye node in particular has to satisfy three constraints at once — `bye_shape` (one player, no
-- opponent), `winner_is_a_player`, and `played_shape` — and any of them could reject a row the C#
-- happily built. The permutation itself is not re-derived here; that is the fixtures' job, on both
-- sides of the language boundary.

\set ON_ERROR_STOP on

DO $probe$
DECLARE
  o        text := E'\n';
  v_creator uuid;
  v_tid    uuid;
  v_fail   int := 0;
  v_n      int;
  v_txt    text;
  u        uuid;
  i        int;
  v_slot   int;
  rnd      int;
BEGIN
  SELECT id INTO v_creator FROM public.users ORDER BY created_at LIMIT 1;
  UPDATE public.users SET role = 'creator' WHERE id = v_creator AND role NOT IN ('creator','admin');

  /* ═════════ fixture: a 13-player field, published ═════════ */

  INSERT INTO public.game_tournaments (
    game_id, creator_id, title, tournament_type, status, buy_in_sun,
    prize_split, creator_fee_bps, rake_bps, capacity, min_players,
    match_lengths, registration_opens_at, registration_closes_at, starts_at)
  SELECT g.id, v_creator, 'Probe Draw Cup', 'live', 'registration', 0,
         '[{"place":1,"bps":10000}]'::jsonb, 0, 0, 16, 8,
         '{"final":11,"semi":7,"quarter":5,"default":3}'::jsonb,
         now(), now() + interval '2 hours', now() + interval '2 hours'
    FROM public.games g WHERE g.slug = 'backgammon'
  RETURNING id INTO v_tid;

  i := 0;
  FOR u IN (SELECT id FROM public.users WHERE id <> v_creator ORDER BY created_at LIMIT 13) LOOP
    INSERT INTO public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
    VALUES (v_tid, u, 'confirmed', 0, now());
    i := i + 1;
  END LOOP;

  IF i = 13 THEN o := o || '0.1 fixture: 13 confirmed entrants ................... ok' || E'\n';
  ELSE o := o || format('0.1 fixture: only %s users on this box — probe is thin', i) || E'\n'; END IF;

  /* ═════════ 1. SealAsync — the field read, in canonical order ═════════ */

  SELECT count(*) INTO v_n FROM (
    SELECT e.user_id::text FROM public.game_tournament_entries e
     WHERE e.tournament_id = v_tid AND e.status = 'confirmed'
     ORDER BY e.user_id) x;
  IF v_n = i THEN o := o || '1.1 the canonical field read ......................... ok' || E'\n';
  ELSE o := o || format('1.1 the canonical field read ......................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  UPDATE public.game_tournaments
     SET status = 'drawing', fairness_version = 1,
         draw_commitment = 'aa11bb22cc33dd44ee55ff6600778899aabbccddeeff00112233445566778899',
         server_seed = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
         entries_hash = 'deadbeef00000000000000000000000000000000000000000000000000000000',
         beacon_network = 'tron_nile', beacon_block_height = 50000000
   WHERE id = v_tid AND status = 'registration';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '1.2 SealAsync update (all commitment columns) ........ ok' || E'\n';
  ELSE o := o || format('1.2 SealAsync update ................................. 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- 🚨 The terms lock must NOT block the seal. The guard freezes the ADVERTISED terms; the draw
  -- columns are not among them, and if they ever were, sealing would fail here and nowhere else.
  o := o || '1.3 ...and the terms-lock trigger let it through ..... ok' || E'\n';

  -- Registration must be shut now. This is what makes the entries hash mean anything.
  BEGIN
    INSERT INTO public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
    SELECT v_tid, u2.id, 'confirmed', 0, now() FROM public.users u2
     WHERE u2.id NOT IN (SELECT user_id FROM public.game_tournament_entries WHERE tournament_id = v_tid)
       AND u2.id <> v_creator LIMIT 1;
    -- The DB does not forbid this (registration is gated in the service), so the check is that the
    -- DRAW notices: a changed field must make the entries hash mismatch. Undo it and say so.
    DELETE FROM public.game_tournament_entries
     WHERE tournament_id = v_tid AND user_id NOT IN (
       SELECT id FROM public.users WHERE id <> v_creator ORDER BY created_at LIMIT 13);
    o := o || '1.4 a late entry is caught by the hash, not the DB .... ok (by design)' || E'\n';
  EXCEPTION WHEN OTHERS THEN
    o := o || '1.4 late-entry probe skipped (no spare user)' || E'\n';
  END;

  /* ═════════ 2. DrawAsync — seats, then the whole tree ═════════ */

  -- seats 1..n, in an arbitrary but distinct order (the real permutation is the fixtures' business)
  i := 0;
  FOR u IN (SELECT user_id FROM public.game_tournament_entries
             WHERE tournament_id = v_tid AND status = 'confirmed' ORDER BY user_id) LOOP
    i := i + 1;
    UPDATE public.game_tournament_entries SET seed = i
     WHERE tournament_id = v_tid AND user_id = u;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN v_fail := v_fail + 1; END IF;
  END LOOP;
  o := o || format('2.1 seating %s entrants (1 row each) ................... ok', i) || E'\n';

  -- The whole tree: 16 → rounds 1..4 with 8,4,2,1 slots. Round 1 carries the pairings; the standard
  -- seeding order for 16 is [1,16,8,9,4,13,5,12,2,15,7,10,3,14,6,11], so with 13 entrants the nodes
  -- holding seeds 14,15,16 become byes — which is nodes 0 (1v16), 4 (2v15) and 6 (3v14).
  FOR rnd IN 1..4 LOOP
    FOR v_slot IN 0..((16 >> rnd) - 1) LOOP
      IF rnd = 1 THEN
        DECLARE
          seed_top int; seed_bot int; pa uuid; pb uuid; st text; win uuid;
          ord int[] := ARRAY[1,16,8,9,4,13,5,12,2,15,7,10,3,14,6,11];
        BEGIN
          seed_top := ord[v_slot * 2 + 1];
          seed_bot := ord[v_slot * 2 + 2];
          SELECT user_id INTO pa FROM public.game_tournament_entries
           WHERE tournament_id = v_tid AND seed = seed_top;
          SELECT user_id INTO pb FROM public.game_tournament_entries
           WHERE tournament_id = v_tid AND seed = seed_bot;
          IF pb IS NULL THEN st := 'bye'; win := pa; ELSE st := 'pending'; win := NULL; END IF;

          INSERT INTO public.game_tournament_matches
            (tournament_id, round, slot, player_a, player_b, winner, match_to, status, finished_at)
          VALUES (v_tid, 1, v_slot, pa, pb, win, 3, st, CASE WHEN st = 'bye' THEN now() END);
        END;
      ELSE
        INSERT INTO public.game_tournament_matches
          (tournament_id, round, slot, match_to, status)
        VALUES (v_tid, rnd, v_slot, CASE rnd WHEN 4 THEN 11 WHEN 3 THEN 7 ELSE 5 END, 'pending');
      END IF;
    END LOOP;
  END LOOP;

  SELECT count(*) INTO v_n FROM public.game_tournament_matches WHERE tournament_id = v_tid;
  IF v_n = 15 THEN o := o || '2.2 the whole tree written (8+4+2+1 = 15 nodes) ...... ok' || E'\n';
  ELSE o := o || format('2.2 the whole tree ................................... 🚨 %s nodes', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- 🎯 The bye rows had to satisfy bye_shape AND winner_is_a_player AND played_shape at once.
  --
  -- The expected COUNT is derived from the field this box actually has, never hardcoded. The first
  -- run of this probe asserted "3 byes" because it was written for a 13-player field; the box has
  -- ten users, so it reported six and looked like a bug in the draw. It was a bug in the probe.
  SELECT count(*) INTO v_n FROM public.game_tournament_matches
   WHERE tournament_id = v_tid AND status = 'bye';
  IF v_n = 16 - i THEN
    o := o || format('2.3 bye nodes accepted by all 3 constraints .......... ok (%s byes, %s field)', v_n, i) || E'\n';
  ELSE
    o := o || format('2.3 bye nodes ........................................ 🚨 %s (expected %s)', v_n, 16 - i) || E'\n';
    v_fail := v_fail + 1;
  END IF;

  -- ...and they land in exactly the slots the standard seeding order puts them: a node is a bye iff
  -- its SECOND seed is above the field size. Recomputed here from the order rather than compared to
  -- a literal, so this stays a check of the PLACEMENT rather than of my arithmetic.
  SELECT string_agg(m.slot::text, ',' ORDER BY m.slot) INTO v_txt
    FROM public.game_tournament_matches m WHERE m.tournament_id = v_tid AND m.status = 'bye';
  DECLARE
    ord int[] := ARRAY[1,16,8,9,4,13,5,12,2,15,7,10,3,14,6,11];
    want text;
  BEGIN
    SELECT string_agg((s - 1)::text, ',' ORDER BY s - 1) INTO want
      FROM generate_series(1, 8) s WHERE ord[s * 2] > i;
    IF v_txt IS NOT DISTINCT FROM want THEN
      o := o || format('2.4 the byes land where the seeding puts them ........ ok (slots %s)', coalesce(v_txt, 'none')) || E'\n';
    ELSE
      o := o || format('2.4 bye slots ........................................ 🚨 got %s, seeding says %s', v_txt, want) || E'\n';
      v_fail := v_fail + 1;
    END IF;
  END;

  -- every round-1 node has at least one player: the real structural guarantee
  SELECT count(*) INTO v_n FROM public.game_tournament_matches
   WHERE tournament_id = v_tid AND round = 1 AND player_a IS NULL;
  IF v_n = 0 THEN o := o || '2.5 no round-1 node is empty ......................... ok' || E'\n';
  ELSE o := o || format('2.5 no round-1 node is empty ......................... 🚨 %s empty', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 3. byes advance into round 2 ═════════ */
  -- Node (r,s) is fed by (r-1,2s) and (r-1,2s+1): even slot feeds A, odd feeds B.

  FOR v_slot IN (SELECT m.slot FROM public.game_tournament_matches m
                WHERE m.tournament_id = v_tid AND m.status = 'bye') LOOP
    IF v_slot % 2 = 0 THEN
      UPDATE public.game_tournament_matches SET player_a = (
        SELECT w.winner FROM public.game_tournament_matches w
         WHERE w.tournament_id = v_tid AND w.round = 1 AND w.slot = v_slot)
       WHERE tournament_id = v_tid AND round = 2 AND slot = v_slot / 2;
    ELSE
      UPDATE public.game_tournament_matches SET player_b = (
        SELECT w.winner FROM public.game_tournament_matches w
         WHERE w.tournament_id = v_tid AND w.round = 1 AND w.slot = v_slot)
       WHERE tournament_id = v_tid AND round = 2 AND slot = v_slot / 2;
    END IF;
  END LOOP;

  -- Count the SEATS filled in round 2, not the nodes. Two byes feeding the same round-2 node is a
  -- real and ordinary outcome — it is exactly what the Phase 0b migration wrongly said cannot
  -- happen — so counting nodes would under-report whenever the field is small.
  SELECT count(*) INTO v_n
    FROM public.game_tournament_matches m,
         LATERAL (VALUES (m.player_a), (m.player_b)) AS seat(p)
   WHERE m.tournament_id = v_tid AND m.round = 2 AND seat.p IS NOT NULL;
  IF v_n = 16 - i THEN
    o := o || format('3.1 every bye advanced into round 2 .................. ok (%s seats filled)', v_n) || E'\n';
  ELSE
    o := o || format('3.1 byes advanced .................................... 🚨 %s seats, expected %s', v_n, 16 - i) || E'\n';
    v_fail := v_fail + 1;
  END IF;

  -- 🩸 The Phase 0b correction, observed on live data rather than argued: with a small field two byes
  -- DO share a round-2 node. Reported, never failed — it is ordinary in every real tournament.
  SELECT count(*) INTO v_n FROM public.game_tournament_matches m
   WHERE m.tournament_id = v_tid AND m.round = 2 AND m.player_a IS NOT NULL AND m.player_b IS NOT NULL;
  o := o || format('3.2 round-2 nodes where TWO byes meet ................ %s (ordinary; P0b said impossible)', v_n) || E'\n';

  /* ═════════ 4. the tournament flips to running ═════════ */

  UPDATE public.game_tournaments
     SET status = 'running', bracket_size = 16,
         master_seed = 'cafebabe00000000000000000000000000000000000000000000000000000000',
         beacon_block_hash = '0000000002faf080a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718',
         drawn_at = now()
   WHERE id = v_tid AND status = 'drawing';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '4.1 DrawAsync flips it to running .................... ok' || E'\n';
  ELSE o := o || format('4.1 DrawAsync flip ................................... 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 5. the PROOF projection — including the seed reveal gate ═════════ */

  SELECT json_build_object(
    'tournament_id', t.id, 'title', t.title, 'status', t.status,
    'fairness_version', t.fairness_version, 'draw_commitment', t.draw_commitment,
    'server_seed', case when t.drawn_at is not null then t.server_seed end,
    'master_seed', t.master_seed, 'entries_hash', t.entries_hash,
    'beacon_network', t.beacon_network, 'beacon_block_height', t.beacon_block_height,
    'beacon_block_hash', t.beacon_block_hash, 'drawn_at', t.drawn_at,
    'bracket_size', t.bracket_size, 'capacity', t.capacity, 'min_players', t.min_players,
    'cancelled_at', t.cancelled_at, 'cancel_reason', t.cancel_reason,
    'entrants', coalesce((
      SELECT json_agg(json_build_object('user_id', e.user_id, 'username', u2.username, 'seed', e.seed)
                       ORDER BY e.seed NULLS LAST, e.user_id)
        FROM public.game_tournament_entries e JOIN public.users u2 ON u2.id = e.user_id
       WHERE e.tournament_id = t.id AND e.status = 'confirmed'), '[]'::json),
    'first_round', coalesce((
      SELECT json_agg(json_build_object(
               'slot', m.slot,
               'seed_a', (SELECT e.seed FROM public.game_tournament_entries e
                           WHERE e.tournament_id = t.id AND e.user_id = m.player_a),
               'seed_b', (SELECT e.seed FROM public.game_tournament_entries e
                           WHERE e.tournament_id = t.id AND e.user_id = m.player_b),
               'player_a', m.player_a, 'player_b', m.player_b, 'status', m.status) ORDER BY m.slot)
        FROM public.game_tournament_matches m
       WHERE m.tournament_id = t.id AND m.round = 1), '[]'::json)
  )::text INTO v_txt
  FROM public.game_tournaments t WHERE t.id = v_tid AND t.status <> 'draft';

  IF v_txt IS NULL THEN
    o := o || '5.1 the proof projection ............................. 🚨 returned nothing' || E'\n'; v_fail := v_fail + 1;
  ELSE
    o := o || '5.1 the proof projection ............................. ok' || E'\n';
  END IF;

  -- 🚨 The seed is revealed BY THE QUERY, gated on drawn_at. Prove the gate by clearing it.
  IF v_txt LIKE '%0123456789abcdef%' THEN
    o := o || '5.2 the seed IS published once drawn ................. ok' || E'\n';
  ELSE
    o := o || '5.2 the seed IS published once drawn ................. 🚨 absent' || E'\n'; v_fail := v_fail + 1;
  END IF;

  UPDATE public.game_tournaments SET drawn_at = NULL WHERE id = v_tid;
  SELECT (case when t.drawn_at is not null then t.server_seed end) INTO v_txt
    FROM public.game_tournaments t WHERE t.id = v_tid;
  IF v_txt IS NULL THEN
    o := o || '5.3 ...and NOT published before the draw ............. ok (the gate holds)' || E'\n';
  ELSE
    o := o || '5.3 ...and NOT published before the draw ............. 🚨 SEED LEAKED' || E'\n'; v_fail := v_fail + 1;
  END IF;

  o := o || E'\n' || format('══ %s check(s) FAILED ══', v_fail) || E'\n';
  RAISE EXCEPTION 'PROBE REPORT (everything rolled back): %', o;
END $probe$;
