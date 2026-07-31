-- PROBE — tournaments Phase 6: the SCHEDULED type's schema and the engine SQL that reads it.
--
-- Run as `begin; \i this; rollback;` (it rolls itself back by raising at the end). Every statement is
-- copied from the Phase 6 migration and from TournamentEngineService / TournamentScheduleService with
-- Dapper's @parameters replaced by literals.
--
-- What this catches that a green build and 1061 unit tests cannot:
--   * the settings the migration actually seeded, against the blob the API actually reads
--   * 🩸 THE PHASE'S WHOLE POINT: that opening a SCHEDULED round puts the appointment at the round
--     DEADLINE and not at `now()`. Get that wrong and every board in a 1024 field is dealt at once,
--     each one holding two players' one seat for up to 48 hours. The arithmetic is in one `update`,
--     which is exactly the kind of statement a unit test never runs.
--   * the proposal's shape CHECK, mutation-tested with a control
--   * that the reschedule statements move BOTH the appointment and the forfeit moment — an accepted
--     time that moved only `scheduled_at` would deal a board hours before its window closed
--   * the DB CHECK that a live tournament can never carry a round window
--
-- Every constraint check is mutation-tested (the illegal row is attempted and must be refused) and
-- carries a CONTROL — the legal row that must be accepted. Rejections alone only prove inserts fail.

\set ON_ERROR_STOP on

DO $probe$
DECLARE
  o         text := E'\n';
  v_fail    int  := 0;
  v_creator uuid;
  v_game    uuid;
  v_tid     uuid;
  v_lid     uuid;
  v_node    uuid;
  v_players uuid[];
  v_n       int;
  v_ok      boolean;
  v_cfg     jsonb;
  v_sched   timestamptz;
  v_win     timestamptz;
  v_open    timestamptz;
BEGIN
  SELECT id INTO v_game FROM public.games WHERE slug = 'backgammon';
  SELECT id INTO v_creator FROM public.users ORDER BY created_at LIMIT 1;
  UPDATE public.users SET role = 'creator' WHERE id = v_creator AND role NOT IN ('creator','admin');

  SELECT array_agg(id ORDER BY created_at) INTO v_players
    FROM (SELECT id, created_at FROM public.users WHERE id <> v_creator ORDER BY created_at LIMIT 2) x;

  IF coalesce(array_length(v_players, 1), 0) < 2 THEN
    RAISE EXCEPTION 'PROBE NEEDS 2 non-creator users on this box; found %', coalesce(array_length(v_players,1), 0);
  END IF;

  /* ═════════════════ 1. the operator knobs the migration seeded ═════════════════ */

  SELECT value INTO v_cfg FROM public.platform_settings WHERE key = 'games_settings';

  IF jsonb_typeof(v_cfg #> '{tournaments,round_window_hours}') = 'array' THEN
    o := o || '✓  1 round_window_hours is an array' || E'\n';
  ELSE
    o := o || '✗  1 round_window_hours missing or not an array' || E'\n'; v_fail := v_fail + 1;
  END IF;

  IF (v_cfg #> '{tournaments,round_window_hours}') = '[12, 24, 48]'::jsonb THEN
    o := o || '✓  2 the seeded windows are 12/24/48' || E'\n';
  ELSE
    o := o || format('✗  2 windows are %s', v_cfg #> '{tournaments,round_window_hours}') || E'\n'; v_fail := v_fail + 1;
  END IF;

  IF (v_cfg #>> '{tournaments,scheduled_capacities}')::jsonb @> '[1024]'::jsonb THEN
    o := o || '✓  3 scheduled_capacities reaches 1024' || E'\n';
  ELSE
    o := o || '✗  3 scheduled_capacities does not reach 1024' || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- 🎯 The fork is the point: the LIVE list must NOT have grown. If this fails, somebody merged the
  -- two lists and this platform is now offering 512-player one-sitting tournaments.
  IF NOT ((v_cfg #> '{tournaments,capacities}') @> '[128]'::jsonb) THEN
    o := o || '✓  4 the LIVE capacity list did not grow (still no 128)' || E'\n';
  ELSE
    o := o || '✗  4 the live capacities now include 128 — the two lists have been merged' || E'\n'; v_fail := v_fail + 1;
  END IF;

  v_n := (v_cfg #>> '{tournaments,reminder_lead_minutes}')::int;
  IF v_n = 60 THEN
    o := o || '✓  5 reminder_lead_minutes = 60' || E'\n';
  ELSE
    o := o || format('✗  5 reminder_lead_minutes = %s', v_n) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- The lead has to fit inside the SHORTEST window, or a reminder is due before its round opened.
  IF v_n * 60 < (SELECT min(x::int) FROM jsonb_array_elements_text(v_cfg #> '{tournaments,round_window_hours}') x) * 3600 THEN
    o := o || '✓  6 the reminder lead fits inside the shortest window' || E'\n';
  ELSE
    o := o || '✗  6 the reminder lead does NOT fit inside the shortest window' || E'\n'; v_fail := v_fail + 1;
  END IF;

  /* ═════════════════ 2. a scheduled tournament exists and a live one may not carry a window ══════ */

  INSERT INTO public.game_tournaments
    (game_id, creator_id, title, tournament_type, status, buy_in_sun, prize_split,
     creator_fee_bps, rake_bps, capacity, min_players, round_window_hours,
     match_lengths, cube_enabled, registration_opens_at, registration_closes_at, starts_at,
     bracket_size, drawn_at)
  VALUES
    (v_game, v_creator, 'P6 probe (scheduled)', 'scheduled', 'running', 0,
     '[{"place":1,"bps":10000}]'::jsonb, 0, 500, 8, 4, 24,
     '{"default":3,"quarter":5,"semi":7,"final":7}'::jsonb, true, now(), now(), now(), 2, now())
  RETURNING id INTO v_tid;
  o := o || '✓  7 a scheduled tournament with a 24h window inserts' || E'\n';

  -- MUTATION: the same row as LIVE, still carrying a window. `game_tournaments_window_is_scheduled`
  -- must refuse it — a live tournament plays in one sitting and a deadline it never enforces would be
  -- a term advertised to a field that is not subject to it.
  BEGIN
    INSERT INTO public.game_tournaments
      (game_id, creator_id, title, tournament_type, status, buy_in_sun, prize_split,
       creator_fee_bps, rake_bps, capacity, min_players, round_window_hours,
       match_lengths, cube_enabled, registration_opens_at, registration_closes_at, starts_at)
    VALUES
      (v_game, v_creator, 'P6 probe (illegal live window)', 'live', 'draft', 0,
       '[{"place":1,"bps":10000}]'::jsonb, 0, 500, 8, 4, 24,
       '{"default":3}'::jsonb, true, now(), now(), now());
    o := o || '✗  8 a LIVE tournament was allowed a round window' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '✓  8 a live tournament may not carry a round window' || E'\n';
  END;

  -- CONTROL: the same live row WITHOUT the window is accepted. Without this, check 8 would pass even
  -- if the table refused every insert.
  INSERT INTO public.game_tournaments
    (game_id, creator_id, title, tournament_type, status, buy_in_sun, prize_split,
     creator_fee_bps, rake_bps, capacity, min_players,
     match_lengths, cube_enabled, registration_opens_at, registration_closes_at, starts_at)
  VALUES
    (v_game, v_creator, 'P6 probe (live control)', 'live', 'draft', 0,
     '[{"place":1,"bps":10000}]'::jsonb, 0, 500, 8, 4,
     '{"default":3}'::jsonb, true, now(), now(), now())
  RETURNING id INTO v_lid;
  o := o || '✓  9 CONTROL — a live tournament with no window inserts' || E'\n';

  /* ═════════════════ 3. the node, and the proposal's shape ═════════════════ */

  INSERT INTO public.game_tournament_matches
    (tournament_id, round, slot, player_a, player_b, match_to, status)
  VALUES (v_tid, 1, 0, v_players[1], v_players[2], 3, 'pending')
  RETURNING id INTO v_node;
  o := o || '✓ 10 a pending pairing inserts' || E'\n';

  -- MUTATION: half a proposal. A time with nobody behind it would let "somebody proposed something"
  -- be true with nobody to accept it.
  BEGIN
    UPDATE public.game_tournament_matches SET proposed_start_at = now() + interval '1 hour'
     WHERE id = v_node;
    o := o || '✗ 11 a proposal with no proposer was allowed' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '✓ 11 a proposed time with no proposer is refused' || E'\n';
  END;

  BEGIN
    UPDATE public.game_tournament_matches SET proposed_by = v_players[1] WHERE id = v_node;
    o := o || '✗ 12 a proposer with no time was allowed' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '✓ 12 a proposer with no proposed time is refused' || E'\n';
  END;

  -- CONTROL: both together are accepted.
  UPDATE public.game_tournament_matches
     SET proposed_start_at = now() + interval '1 hour', proposed_by = v_players[1]
   WHERE id = v_node;
  o := o || '✓ 13 CONTROL — a complete proposal is accepted' || E'\n';

  -- …and clearing both together is accepted too (the decline path).
  UPDATE public.game_tournament_matches
     SET proposed_start_at = NULL, proposed_by = NULL WHERE id = v_node;
  o := o || '✓ 14 CONTROL — clearing both together is accepted' || E'\n';

  /* ═════════════════ 4. 🩸 OpenRoundAsync — the arithmetic the phase hangs on ═════════════════ */
  --
  -- Copied from TournamentEngineService.OpenRoundAsync with @delay = round_window_hours * 3600 and
  -- @window = presence_window_seconds. If the appointment lands at `now()` instead of at the deadline,
  -- every board in the round is dealt at once and holds two seats until it is played.

  v_open := clock_timestamp();

  UPDATE public.game_tournament_matches
     SET scheduled_at   = now() + make_interval(secs => 24 * 3600),
         window_ends_at = now() + make_interval(secs => 24 * 3600 + 300)
   WHERE tournament_id = v_tid AND round = 1
     AND status IN ('pending','ready')
     AND scheduled_at IS NULL;

  SELECT scheduled_at, window_ends_at INTO v_sched, v_win
    FROM public.game_tournament_matches WHERE id = v_node;

  IF v_sched > v_open + interval '23 hours' THEN
    o := o || '✓ 15 the appointment is at the DEADLINE, not at round-open' || E'\n';
  ELSE
    o := o || format('✗ 15 the appointment is only %s after opening — every board would be dealt at once',
                     v_sched - v_open) || E'\n'; v_fail := v_fail + 1;
  END IF;

  IF v_win - v_sched BETWEEN interval '299 seconds' AND interval '301 seconds' THEN
    o := o || '✓ 16 the forfeit window is the presence window after the appointment' || E'\n';
  ELSE
    o := o || format('✗ 16 window_ends_at − scheduled_at = %s (expected ~300s)', v_win - v_sched)
              || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- Idempotent: the statement is guarded by `scheduled_at is null`, so a second tick must move nothing.
  UPDATE public.game_tournament_matches
     SET scheduled_at   = now() + make_interval(secs => 24 * 3600),
         window_ends_at = now() + make_interval(secs => 24 * 3600 + 300)
   WHERE tournament_id = v_tid AND round = 1
     AND status IN ('pending','ready')
     AND scheduled_at IS NULL;

  SELECT count(*) INTO v_n FROM public.game_tournament_matches
   WHERE id = v_node AND scheduled_at = v_sched;
  IF v_n = 1 THEN
    o := o || '✓ 17 opening the round twice does not move the appointment' || E'\n';
  ELSE
    o := o || '✗ 17 a second open moved the appointment' || E'\n'; v_fail := v_fail + 1;
  END IF;

  /* ═════════════════ 5. SeatAsync and WalkOversAsync must ignore it until it is due ═══════════ */

  -- Copied from SeatAsync's WHERE. A pairing 24 hours out must NOT be seatable — this is the
  -- statement that decides whether a scheduled tournament holds seats for a day.
  SELECT count(*) INTO v_n
    FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid
     AND n.status = 'pending' AND n.match_id IS NULL
     AND n.player_a IS NOT NULL AND n.player_b IS NOT NULL
     AND n.scheduled_at IS NOT NULL AND n.scheduled_at <= now()
     AND (n.window_ends_at IS NULL OR n.window_ends_at > now());
  IF v_n = 0 THEN
    o := o || '✓ 18 a pairing due tomorrow is not seatable today' || E'\n';
  ELSE
    o := o || '✗ 18 a pairing due tomorrow was seatable NOW — it would hold two seats for 24h' || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- Copied from WalkOversAsync's WHERE. Nothing may be walked over either.
  SELECT count(*) INTO v_n
    FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid
     AND n.status IN ('pending','ready')
     AND n.player_a IS NOT NULL AND n.player_b IS NOT NULL
     AND n.window_ends_at IS NOT NULL AND n.window_ends_at <= now();
  IF v_n = 0 THEN
    o := o || '✓ 19 nothing is walked over before its window' || E'\n';
  ELSE
    o := o || '✗ 19 a pairing was walked over before its window closed' || E'\n'; v_fail := v_fail + 1;
  END IF;

  /* ═════════════════ 6. RemindAsync — once, and only inside the lead ═════════════════ */

  -- Copied from RemindAsync. 24 hours out with a 60-minute lead: nobody is due a reminder yet.
  UPDATE public.game_tournament_matches n
     SET reminder_sent_at = now()
   WHERE n.tournament_id = v_tid AND n.status = 'pending'
     AND n.reminder_sent_at IS NULL
     AND n.player_a IS NOT NULL AND n.player_b IS NOT NULL
     AND n.scheduled_at IS NOT NULL
     AND n.scheduled_at > now()
     AND n.scheduled_at <= now() + make_interval(secs => 3600.0);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    o := o || '✓ 20 no reminder 24 hours out' || E'\n';
  ELSE
    o := o || '✗ 20 reminded a pairing that is a day away' || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- Bring the appointment inside the lead and run the SAME statement: now it fires, exactly once.
  UPDATE public.game_tournament_matches
     SET scheduled_at = now() + interval '30 minutes', window_ends_at = now() + interval '35 minutes'
   WHERE id = v_node;

  UPDATE public.game_tournament_matches n
     SET reminder_sent_at = now()
   WHERE n.tournament_id = v_tid AND n.status = 'pending'
     AND n.reminder_sent_at IS NULL
     AND n.player_a IS NOT NULL AND n.player_b IS NOT NULL
     AND n.scheduled_at IS NOT NULL
     AND n.scheduled_at > now()
     AND n.scheduled_at <= now() + make_interval(secs => 3600.0);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    o := o || '✓ 21 CONTROL — a pairing inside the lead IS reminded' || E'\n';
  ELSE
    o := o || format('✗ 21 expected 1 reminder inside the lead, got %s', v_n) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- 🩸 The stamp is what stops a 10-second tick resending this 360 times an hour.
  UPDATE public.game_tournament_matches n
     SET reminder_sent_at = now()
   WHERE n.tournament_id = v_tid AND n.status = 'pending'
     AND n.reminder_sent_at IS NULL
     AND n.scheduled_at IS NOT NULL
     AND n.scheduled_at > now()
     AND n.scheduled_at <= now() + make_interval(secs => 3600.0);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    o := o || '✓ 22 the reminder is sent ONCE — a second tick sends nothing' || E'\n';
  ELSE
    o := o || '✗ 22 the reminder would repeat every tick' || E'\n'; v_fail := v_fail + 1;
  END IF;

  /* ═════════════════ 6b. 🩸 the trap this probe originally MISSED ═════════════════ */
  --
  -- Caught by a live run, not by this file's first version. `make_interval` is declared
  --   make_interval(years int, months int, weeks int, days int, hours int, mins int,
  --                 secs double precision)
  -- so every field is an INT except `secs`. Dapper sends a C# double as `double precision`, so
  -- `make_interval(mins => @lead)` with a double parameter resolves to a signature that does not
  -- exist and throws 42883 at runtime — killing the whole sweep step for every scheduled tournament
  -- on every tick, including the reminder that makes an automatic appointment fair.
  --
  -- 🔬 And here is why the probe walked past it: a probe replays statements with LITERALS, and
  -- `make_interval(mins => 60)` is perfectly legal because 60 is an integer literal. The bug lives in
  -- the seam between the SQL and the PARAMETER'S CLR TYPE — the same seam that hid the unaliased
  -- `min_players` in Phase 3. So this check replays it with the parameter's real type instead.

  BEGIN
    PERFORM now() + make_interval(mins => 60::double precision);
    o := o || '✗ 22b make_interval(mins => double) resolved — this Postgres would not have caught it' || E'\n';
    v_fail := v_fail + 1;
  EXCEPTION WHEN undefined_function THEN
    o := o || '✓ 22b make_interval(mins => <double>) is REFUSED — the trap is real, and `secs` is the fix' || E'\n';
  END;

  -- CONTROL: the form the code now uses really does work with a double.
  PERFORM now() + make_interval(secs => 3600.0::double precision);
  o := o || '✓ 22c CONTROL — make_interval(secs => <double>) resolves' || E'\n';

  /* ═════════════════ 7. AcceptAsync moves BOTH the appointment and the forfeit ═══════════════ */

  UPDATE public.game_tournament_matches
     SET scheduled_at = now() + interval '24 hours', window_ends_at = now() + interval '24 hours 5 minutes',
         proposed_start_at = now() + interval '2 hours', proposed_by = v_players[1],
         reminder_sent_at = now()
   WHERE id = v_node;

  -- Copied from TournamentScheduleService.AcceptAsync.
  UPDATE public.game_tournament_matches
     SET scheduled_at      = proposed_start_at,
         window_ends_at    = proposed_start_at + make_interval(secs => 300),
         proposed_start_at = NULL,
         proposed_by       = NULL,
         reminder_sent_at  = NULL
   WHERE id = v_node AND status = 'pending';

  SELECT scheduled_at, window_ends_at INTO v_sched, v_win
    FROM public.game_tournament_matches WHERE id = v_node;

  IF v_sched < now() + interval '3 hours' THEN
    o := o || '✓ 23 accepting moved the appointment forward' || E'\n';
  ELSE
    o := o || '✗ 23 the appointment did not move' || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- 🩸 The one that would silently rot: moving the appointment WITHOUT the window leaves a board
  -- dealt at 2h and not forfeitable until 24h — 22 hours of two held seats.
  IF v_win - v_sched BETWEEN interval '299 seconds' AND interval '301 seconds' THEN
    o := o || '✓ 24 the forfeit moment moved WITH it' || E'\n';
  ELSE
    o := o || format('✗ 24 window_ends_at − scheduled_at = %s after accepting', v_win - v_sched)
              || E'\n'; v_fail := v_fail + 1;
  END IF;

  SELECT proposed_start_at IS NULL AND proposed_by IS NULL AND reminder_sent_at IS NULL
    INTO v_ok FROM public.game_tournament_matches WHERE id = v_node;
  IF v_ok THEN
    o := o || '✓ 25 the proposal is cleared and the reminder re-armed' || E'\n';
  ELSE
    o := o || '✗ 25 the proposal or the reminder stamp survived acceptance' || E'\n'; v_fail := v_fail + 1;
  END IF;

  /* ═════════════════ 8. the read the pages run ═════════════════ */

  SELECT count(*) INTO v_n
    FROM public.game_tournaments t
   WHERE t.id = v_tid AND t.tournament_type = 'scheduled' AND t.round_window_hours = 24;
  IF v_n = 1 THEN
    o := o || '✓ 26 the tournament reads back as scheduled with its window' || E'\n';
  ELSE
    o := o || '✗ 26 the tournament did not read back' || E'\n'; v_fail := v_fail + 1;
  END IF;

  /* ═════════════════ verdict ═════════════════ */

  o := o || E'\n' || CASE WHEN v_fail = 0
       THEN '🟢 P6 SCHEDULED PROBE: 28/28 checks passed'
       ELSE format('🔴 P6 SCHEDULED PROBE: %s check(s) FAILED', v_fail) END || E'\n';

  RAISE EXCEPTION E'%', o;   -- rolls the whole probe back, and prints
END $probe$;
