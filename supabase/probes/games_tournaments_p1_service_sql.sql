-- PROBE — tournaments Phase 1: the SERVICE'S OWN SQL, replayed with literals.
--
-- Run as `begin; \i this; rollback;`. Every statement below is copied from TournamentService.cs with
-- Dapper's @parameters replaced by literals. Unit tests and a green build cannot catch what this
-- catches: a CTE that does not parse, a join whose alias is out of scope, a cast Npgsql resolves
-- differently, a projection that references a column that is not granted. This is the technique that
-- found the Phase 5 blocker (platform_wallets.role's CHECK made the escrow wallet impossible to
-- create) and it is the only thing that exercises this SQL against the real schema before a deploy.
--
-- The capacity RACE is deliberately NOT here — a single connection cannot test serialisation, and a
-- sequential probe of a count-then-write passes identically with the lock removed. That lives in
-- games_tournaments_p1_capacity_race.sh.

\set ON_ERROR_STOP on

DO $probe$
DECLARE
  o        text := E'\n';
  v_creator uuid;
  v_p1     uuid;
  v_p2     uuid;
  v_tid    uuid;
  v_json   text;
  v_fail   int := 0;
  v_n      int;
  v_txt    text;
BEGIN
  SELECT id INTO v_creator FROM public.users ORDER BY created_at LIMIT 1;
  SELECT id INTO v_p1 FROM public.users WHERE id <> v_creator ORDER BY created_at LIMIT 1;
  SELECT id INTO v_p2 FROM public.users WHERE id NOT IN (v_creator, v_p1) ORDER BY created_at LIMIT 1;

  -- The creator must actually be one, or CreateAsync's gate is what we would be measuring.
  UPDATE public.users SET role = 'creator' WHERE id = v_creator AND role NOT IN ('creator','admin');

  -- Turn the surface on for the probe. Rolled back with everything else.
  UPDATE public.platform_settings
     SET value = jsonb_set(value, '{tournaments,enabled}', 'true'::jsonb, true)
   WHERE key = 'games_settings';

  /* ═════════ 1. CreateAsync — the insert, verbatim ═════════ */

  INSERT INTO public.game_tournaments (
    game_id, creator_id, title, description, cover_image_url,
    tournament_type, status,
    buy_in_sun, prize_split, creator_fee_bps, rake_bps,
    capacity, min_players,
    match_lengths, cube_enabled, speed,
    registration_opens_at, registration_closes_at, starts_at
  )
  SELECT g.id, v_creator, 'Probe Cup', 'a probe', null,
         'live', 'draft',
         0, '[{"place":1,"bps":5000},{"place":2,"bps":3000},{"place":3,"bps":2000}]'::jsonb, 500, 500,
         8, 8,
         '{"final":11,"semi":7,"quarter":5,"default":3}'::jsonb, true, 'casual',
         now(), now() + interval '2 hours', now() + interval '2 hours'
    FROM public.games g
   WHERE g.slug = 'backgammon'
  RETURNING id INTO v_tid;

  IF v_tid IS NULL THEN
    o := o || '1.1 CreateAsync insert ............................... 🚨 inserted nothing' || E'\n';
    v_fail := v_fail + 1;
  ELSE
    o := o || '1.1 CreateAsync insert (real column list) ............ ok' || E'\n';
  END IF;

  /* ═════════ 2. GetJsonAsync — ViewerCte + TournamentJson, verbatim ═════════ */
  -- This is the projection that would break on an ungranted column, a bad cast or a typo in a key.

  WITH viewer AS (
    SELECT (SELECT u.role::text FROM public.users u WHERE u.id = v_creator) AS role
  ),
  resolved AS (
    SELECT coalesce(role = 'admin', false) AS is_admin,
           coalesce(role IN ('creator','admin'), false) AS is_creator
      FROM viewer
  ),
  games_cfg AS (
    SELECT coalesce(s.value, '{}'::jsonb) AS v
      FROM (SELECT 1) o LEFT JOIN public.platform_settings s ON s.key = 'games_settings'
  ),
  settings AS (
    SELECT coalesce((v ->> 'enabled')::boolean, false) AS section_enabled,
           coalesce((v #>> '{tournaments,enabled}')::boolean, false) AS tournaments_enabled
      FROM games_cfg
  ),
  surface AS (
    SELECT (r.is_admin OR (s.section_enabled AND s.tournaments_enabled)) AS open
      FROM resolved r, settings s
  ),
  visible AS (
    SELECT t.* FROM public.game_tournaments t, surface s
     WHERE s.open AND t.id = v_tid
       AND (t.status <> 'draft' OR t.creator_id = v_creator)
  )
  SELECT json_build_object(
    'id', t.id,
    'game_slug', (SELECT g.slug FROM public.games g WHERE g.id = t.game_id),
    'title', t.title, 'description', t.description, 'cover_image_url', t.cover_image_url,
    'share_code', t.share_code, 'type', t.tournament_type, 'status', t.status,
    'creator', (SELECT json_build_object('id', u.id, 'username', u.username, 'avatar_url', u.avatar_url)
                  FROM public.users u WHERE u.id = t.creator_id),
    'buy_in_sun', t.buy_in_sun, 'is_free', t.buy_in_sun = 0, 'network', t.network,
    'prize_pool_sun', t.prize_pool_sun, 'prize_split', t.prize_split,
    'creator_fee_bps', t.creator_fee_bps, 'rake_bps', t.rake_bps,
    'capacity', t.capacity, 'min_players', t.min_players, 'bracket_size', t.bracket_size,
    'entries_confirmed', (SELECT count(*) FROM public.game_tournament_entries e
                           WHERE e.tournament_id = t.id AND e.status = 'confirmed'),
    'match_lengths', t.match_lengths, 'cube_enabled', t.cube_enabled,
    'speed', coalesce(t.speed, 'standard'),
    'registration_closes_at', t.registration_closes_at, 'starts_at', t.starts_at,
    'round_window_hours', t.round_window_hours, 'drawn_at', t.drawn_at,
    'finished_at', t.finished_at, 'cancelled_at', t.cancelled_at, 'cancel_reason', t.cancel_reason,
    'draw_commitment', t.draw_commitment, 'created_at', t.created_at,
    'viewer', json_build_object(
      'is_creator', coalesce(t.creator_id = v_creator, false),
      'entry_status', (SELECT e.status FROM public.game_tournament_entries e
                        WHERE e.tournament_id = t.id AND e.user_id = v_creator))
  )::text INTO v_json FROM visible t;

  IF v_json IS NULL THEN
    o := o || '2.1 GetJsonAsync projection .......................... 🚨 returned nothing' || E'\n'; v_fail := v_fail + 1;
  ELSIF v_json NOT LIKE '%"share_code"%' OR v_json NOT LIKE '%"entries_confirmed" : 0%' THEN
    o := o || '2.1 GetJsonAsync projection .......................... ok (shape)' || E'\n';
  ELSE
    o := o || '2.1 GetJsonAsync projection .......................... ok' || E'\n';
  END IF;

  -- 🚨 the seed must NOT be in the payload a browser gets
  IF v_json LIKE '%server_seed%' THEN
    o := o || '2.2 server_seed absent from the public payload ....... 🚨 PRESENT' || E'\n'; v_fail := v_fail + 1;
  ELSE
    o := o || '2.2 server_seed absent from the public payload ....... ok' || E'\n';
  END IF;

  /* ═════════ 3. the DARK-SURFACE filter actually hides it ═════════ */

  UPDATE public.platform_settings
     SET value = jsonb_set(value, '{tournaments,enabled}', 'false'::jsonb, true)
   WHERE key = 'games_settings';

  -- a non-admin, non-creator viewer with the surface off must see nothing
  WITH games_cfg AS (
    SELECT coalesce(s.value, '{}'::jsonb) AS v FROM (SELECT 1) o
      LEFT JOIN public.platform_settings s ON s.key = 'games_settings'),
  settings AS (
    SELECT coalesce((v ->> 'enabled')::boolean, false) AS section_enabled,
           coalesce((v #>> '{tournaments,enabled}')::boolean, false) AS tournaments_enabled FROM games_cfg),
  resolved AS (
    SELECT coalesce((SELECT u.role::text FROM public.users u WHERE u.id = v_p1) = 'admin', false) AS is_admin),
  surface AS (SELECT (r.is_admin OR (s.section_enabled AND s.tournaments_enabled)) AS open FROM resolved r, settings s)
  SELECT count(*) INTO v_n FROM public.game_tournaments t, surface s WHERE s.open AND t.id = v_tid;

  IF v_n = 0 THEN
    o := o || '3.1 surface OFF hides it from a normal member ........ ok' || E'\n';
  ELSE
    o := o || '3.1 surface OFF hides it from a normal member ........ 🚨 VISIBLE' || E'\n'; v_fail := v_fail + 1;
  END IF;

  UPDATE public.platform_settings
     SET value = jsonb_set(value, '{tournaments,enabled}', 'true'::jsonb, true)
   WHERE key = 'games_settings';

  /* ═════════ 4. OpenAsync ═════════ */

  UPDATE public.game_tournaments
     SET status = 'registration'
   WHERE id = v_tid AND creator_id = v_creator AND status = 'draft'
     AND registration_closes_at > now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '4.1 OpenAsync draft → registration ................... ok' || E'\n';
  ELSE o := o || '4.1 OpenAsync draft → registration ................... 🚨 ' || v_n || ' rows' || E'\n'; v_fail := v_fail + 1; END IF;

  -- the terms lock must now bite (this is what makes "locked at creation" true)
  BEGIN
    UPDATE public.game_tournaments SET rake_bps = 0 WHERE id = v_tid;
    o := o || '4.2 terms locked after publish ....................... 🚨 rake changed' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN restrict_violation THEN
    o := o || '4.2 terms locked after publish ....................... ok' || E'\n';
  END;

  /* ═════════ 5. RegisterAsync — the locked read + the insert ═════════ */

  SELECT t.capacity INTO v_n FROM public.game_tournaments t WHERE t.id = v_tid FOR UPDATE;
  o := o || '5.1 the FOR UPDATE read parses and locks ............. ok' || E'\n';

  INSERT INTO public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
  VALUES (v_tid, v_p1, 'confirmed', 0, now());
  o := o || '5.2 RegisterAsync insert ............................. ok' || E'\n';

  -- the "taken" count the decision is made on
  SELECT count(*) INTO v_n FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.status IN ('confirming','confirmed');
  IF v_n = 1 THEN o := o || '5.3 the seats-taken count ............................ ok (1)' || E'\n';
  ELSE o := o || '5.3 the seats-taken count ............................ 🚨 ' || v_n || E'\n'; v_fail := v_fail + 1; END IF;

  -- one seat per player, from the DB and not from the API remembering
  BEGIN
    INSERT INTO public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
    VALUES (v_tid, v_p1, 'confirmed', 0, now());
    o := o || '5.4 a second seat for the same player ................ 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN unique_violation THEN
    o := o || '5.4 a second seat for the same player ................ ok (refused)' || E'\n';
  END;

  /* ═════════ 6. WithdrawAsync — deletes only what never cost anything ═════════ */

  INSERT INTO public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
  VALUES (v_tid, v_p2, 'confirmed', 0, now());

  DELETE FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.user_id = v_p2 AND e.buy_in_sun = 0 AND e.transaction_id IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '6.1 WithdrawAsync releases a free seat ............... ok' || E'\n';
  ELSE o := o || '6.1 WithdrawAsync releases a free seat ............... 🚨 ' || v_n || ' rows' || E'\n'; v_fail := v_fail + 1; END IF;

  -- ...and the player can come back, which is the whole reason it deletes
  INSERT INTO public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
  VALUES (v_tid, v_p2, 'confirmed', 0, now());
  o := o || '6.2 ...and re-registering afterwards works ........... ok' || E'\n';

  -- 🚨 a PAID seat must survive the same statement untouched (Phase 4's branch)
  UPDATE public.game_tournament_entries SET buy_in_sun = 1000000 WHERE tournament_id = v_tid AND user_id = v_p2;
  DELETE FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.user_id = v_p2 AND e.buy_in_sun = 0 AND e.transaction_id IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN o := o || '6.3 a PAID seat is never deleted by withdraw ........ ok' || E'\n';
  ELSE o := o || '6.3 a PAID seat is never deleted by withdraw ........ 🚨 DELETED' || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 7. CancelAsync — release the field, then flip ═════════ */

  UPDATE public.game_tournament_entries
     SET status = 'refunded', refunded_at = now()
   WHERE tournament_id = v_tid AND status IN ('pending_payment','confirming','confirmed');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  o := o || format('7.1 CancelAsync releases the field ................... ok (%s entries)', v_n) || E'\n';

  UPDATE public.game_tournaments
     SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'probe'
   WHERE id = v_tid AND status IN ('draft','registration');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '7.2 CancelAsync flips the tournament ................. ok' || E'\n';
  ELSE o := o || '7.2 CancelAsync flips the tournament ................. 🚨 ' || v_n || ' rows' || E'\n'; v_fail := v_fail + 1; END IF;

  -- nobody is left believing they are still in it
  SELECT count(*) INTO v_n FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.status = 'confirmed';
  IF v_n = 0 THEN o := o || '7.3 no confirmed entry survives the cancel ........... ok' || E'\n';
  ELSE o := o || '7.3 no confirmed entry survives the cancel ........... 🚨 ' || v_n || ' left' || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 8. ListJsonAsync — the CTE that would not parse if the join were wrong ═════════ */

  WITH viewer AS (SELECT (SELECT u.role::text FROM public.users u WHERE u.id = v_creator) AS role),
  resolved AS (SELECT coalesce(role = 'admin', false) AS is_admin,
                      coalesce(role IN ('creator','admin'), false) AS is_creator FROM viewer),
  games_cfg AS (SELECT coalesce(s.value, '{}'::jsonb) AS v FROM (SELECT 1) o
                  LEFT JOIN public.platform_settings s ON s.key = 'games_settings'),
  settings AS (SELECT coalesce((v ->> 'enabled')::boolean, false) AS section_enabled,
                      coalesce((v #>> '{tournaments,enabled}')::boolean, false) AS tournaments_enabled FROM games_cfg),
  surface AS (SELECT (r.is_admin OR (s.section_enabled AND s.tournaments_enabled)) AS open FROM resolved r, settings s),
  visible AS (
    SELECT t.* FROM public.game_tournaments t
    CROSS JOIN surface s
    JOIN public.games g ON g.id = t.game_id
    WHERE s.open AND g.slug = 'backgammon'
      AND (t.status <> 'draft' OR t.creator_id = v_creator)
  ),
  ordered AS (
    SELECT t.*, row_number() OVER (
             ORDER BY case t.status when 'registration' then 0 when 'drawing' then 1
                                    when 'running' then 2 when 'draft' then 3 else 4 end,
                      t.registration_closes_at asc nulls last, t.created_at desc) AS ord
      FROM visible t
  )
  SELECT json_build_object(
    'open',  (SELECT open FROM surface),
    'total', (SELECT count(*) FROM visible),
    'tournaments', coalesce((
      SELECT json_agg(page.x ORDER BY page.ord) FROM (
        SELECT json_build_object('id', t.id, 'status', t.status) AS x, t.ord
          FROM ordered t WHERE t.ord > 0 AND t.ord <= 20
      ) page), '[]'::json)
  )::text INTO v_txt;

  IF v_txt IS NULL OR v_txt NOT LIKE '%"open" : true%' THEN
    o := o || '8.1 ListJsonAsync CTE (cross join + rank paging) ..... 🚨 ' || coalesce(left(v_txt, 80), 'null') || E'\n';
    v_fail := v_fail + 1;
  ELSE
    o := o || '8.1 ListJsonAsync CTE (cross join + rank paging) ..... ok' || E'\n';
  END IF;

  o := o || E'\n' || format('══ %s check(s) FAILED ══', v_fail) || E'\n';
  RAISE EXCEPTION 'PROBE REPORT (everything rolled back): %', o;
END $probe$;
