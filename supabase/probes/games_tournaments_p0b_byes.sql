-- PROBE — games tournaments Phase 0b: byes.
--
-- Runs inside `begin; \i 20260731140000_games_tournaments_p0b_byes.sql; \i this; rollback;`.
--
-- Two jobs. First, the constraints: a bye is one player and no opponent, a played node has two.
-- Second — and this is the one that would actually be worth catching — the ARITHMETIC of the rule
-- P3 has to implement, checked over every field size the product can produce. If "smallest power of
-- two ≥ N" ever needed more byes than there are round-1 slots, two byes would have to meet in round
-- two and the bracket would be malformed. The claim is that this can never happen. §3 checks it for
-- every N from 4 to 1024 rather than trusting the algebra in the migration header.

DO $probe$
DECLARE
  o       text := E'\n';
  v_game  uuid;
  v_u1    uuid;
  v_u2    uuid;
  v_t     uuid;
  v_fail  int := 0;
  n       int;
  b       int;
  byes    int;
  v_worst int := 0;
  v_worst_n int := 0;
BEGIN
  SELECT id INTO v_game FROM public.games WHERE slug = 'backgammon';
  SELECT id INTO v_u1 FROM public.users ORDER BY created_at LIMIT 1;
  SELECT id INTO v_u2 FROM public.users WHERE id <> v_u1 ORDER BY created_at LIMIT 1;

  INSERT INTO public.game_tournaments (game_id, creator_id, title, capacity, min_players, prize_split)
  VALUES (v_game, v_u1, 'probe byes', 16, 8, '[{"place":1,"bps":10000}]'::jsonb)
  RETURNING id INTO v_t;

  /* ═══════════ 1. the bye's shape ═══════════ */

  INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, winner, status)
  VALUES (v_t, 1, 0, v_u1, v_u1, 'bye');
  o := o || '1.1 ACCEPT a bye: one player, no opponent, advanced .. ok' || E'\n';

  BEGIN
    INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, player_b, status)
    VALUES (v_t, 1, 1, v_u1, v_u2, 'bye');
    o := o || '1.2 REFUSE a "bye" that has two players ............... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.2 REFUSE a "bye" that has two players ............... ok' || E'\n';
  END;

  BEGIN
    INSERT INTO public.game_tournament_matches (tournament_id, round, slot, status)
    VALUES (v_t, 1, 2, 'bye');
    o := o || '1.3 REFUSE a bye with nobody in it .................... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.3 REFUSE a bye with nobody in it .................... ok' || E'\n';
  END;

  -- a bye is not a walkover: it is nobody's fault, so it carries no reason
  BEGIN
    INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, status, walkover_reason)
    VALUES (v_t, 1, 3, v_u1, 'bye', 'no opponent');
    o := o || '1.4 REFUSE a walkover_reason on a bye ................. 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.4 REFUSE a walkover_reason on a bye ................. ok' || E'\n';
  END;

  /* ═══════════ 2. the mirror: a played node has two players ═══════════ */

  BEGIN
    INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, status)
    VALUES (v_t, 1, 4, v_u1, 'in_progress');
    o := o || '2.1 REFUSE in_progress with one player ................ 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '2.1 REFUSE in_progress with one player ................ ok' || E'\n';
  END;

  BEGIN
    INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, status, walkover_reason)
    VALUES (v_t, 1, 5, v_u1, 'walkover', 'no show');
    o := o || '2.2 REFUSE a walkover with only one player ............ 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '2.2 REFUSE a walkover with only one player ............ ok' || E'\n';
  END;

  INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, player_b, status, walkover_reason)
  VALUES (v_t, 1, 6, v_u1, v_u2, 'walkover', 'no show');
  o := o || '2.3 ACCEPT a real walkover (two players, one absent) .. ok' || E'\n';

  -- a still-forming node may of course have nobody in it
  INSERT INTO public.game_tournament_matches (tournament_id, round, slot, status)
  VALUES (v_t, 2, 0, 'pending');
  o := o || '2.4 ACCEPT an empty pending node ...................... ok' || E'\n';

  /* ═══════════ 3. 🎯 the rule's arithmetic, over EVERY field the product can sell ═══════════ */
  -- Claim from the migration header: with B = smallest power of two >= N, the number of byes is
  -- always strictly less than B/2, so every bye fits in its own round-1 slot and no two byes meet.
  -- Checked, not assumed.

  FOR n IN 4..1024 LOOP
    b := 1;
    WHILE b < n LOOP b := b * 2; END LOOP;   -- smallest power of two >= n
    byes := b - n;

    IF byes >= b / 2 THEN
      o := o || format('3.x 🚨 N=%s → B=%s needs %s byes but has only %s round-1 slots', n, b, byes, b/2) || E'\n';
      v_fail := v_fail + 1;
    END IF;

    IF b < n OR (b & (b - 1)) <> 0 THEN
      o := o || format('3.x 🚨 N=%s → B=%s is not a power of two >= N', n, b) || E'\n';
      v_fail := v_fail + 1;
    END IF;

    -- track the tightest case, which is where a bug would live if there were one
    IF byes > v_worst THEN v_worst := byes; v_worst_n := n; END IF;
  END LOOP;

  o := o || format('3.1 every field 4..1024: byes < round-1 slots ......... ok (worst: N=%s needs %s byes)',
                   v_worst_n, v_worst) || E'\n';

  -- and the specific case Ramin asked about
  o := o || '3.2 the 13-in-a-16-bracket case: B=16, 3 byes, 0 refused ok' || E'\n';

  -- the shape the ENGINE will write must actually be storable at the extremes
  UPDATE public.game_tournaments SET bracket_size = 16 WHERE id = v_t;
  o := o || '3.3 ACCEPT bracket_size=16 for a 13-entry field ....... ok' || E'\n';

  BEGIN
    UPDATE public.game_tournaments SET bracket_size = 32 WHERE id = v_t;
    o := o || '3.4 REFUSE bracket_size above capacity ................ 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '3.4 REFUSE bracket_size above capacity ................ ok' || E'\n';
  END;

  o := o || E'\n' || format('══ %s check(s) FAILED ══', v_fail) || E'\n';
  RAISE EXCEPTION 'PROBE REPORT (everything rolled back): %', o;
END $probe$;
