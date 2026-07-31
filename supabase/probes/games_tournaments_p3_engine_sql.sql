-- PROBE — tournaments Phase 3: the ENGINE's own SQL, replayed with literals, over a whole event.
--
-- Run as `begin; \i this; rollback;` (it rolls itself back by raising at the end). Every statement
-- below is copied from TournamentEngineService.cs with Dapper's @parameters replaced by literals, and
-- driven through a complete 6-player tournament: draw → round 1 (two byes, two boards) → semifinals →
-- final → champion, including a walkover and a board that ends with no result.
--
-- What this catches that a green build and the unit tests cannot:
--   * a transition the DATABASE refuses. Four new CHECKs land on the same rows the engine writes, and
--     any of them could reject a state the C# happily built — a walkover still pointing at its board,
--     a `ready` node with no board, a terminal node with no winner.
--   * the two SQL traps this initiative has already paid for: a comma binding looser than JOIN, and a
--     LIMIT over a set with no ORDER BY of its own.
--   * placement arithmetic against a REAL bracket with byes in it, where "one worse than the number
--     still alive" and "bracket_size / 2^round + 1" have to be the same number.
--
-- Every constraint check is mutation-tested — the illegal row is attempted and must be refused — and
-- carries a CONTROL, the legal row that must be accepted. Three rejections alone would only prove
-- that inserts fail.

\set ON_ERROR_STOP on

DO $probe$
DECLARE
  o          text := E'\n';
  v_fail     int  := 0;
  v_creator  uuid;
  v_tid      uuid;
  v_n        int;
  v_txt      text;
  v_mid      uuid;
  v_mid2     uuid;
  v_game     uuid;
  v_winner   uuid;
  v_seed     int[];
  v_players  uuid[];
  u          uuid;
  i          int := 0;
  v_ok       boolean;
BEGIN
  SELECT id INTO v_game FROM public.games WHERE slug = 'backgammon';
  SELECT id INTO v_creator FROM public.users ORDER BY created_at LIMIT 1;
  UPDATE public.users SET role = 'creator' WHERE id = v_creator AND role NOT IN ('creator','admin');

  SELECT array_agg(id ORDER BY created_at) INTO v_players
    FROM (SELECT id, created_at FROM public.users WHERE id <> v_creator ORDER BY created_at LIMIT 6) x;

  IF array_length(v_players, 1) IS DISTINCT FROM 6 THEN
    RAISE EXCEPTION 'PROBE NEEDS 6 non-creator users on this box; found %', coalesce(array_length(v_players,1), 0);
  END IF;

  /* ═════════ 0. fixture: a DRAWN 6-player tournament in an 8 bracket ═════════
   *
   * Seeding order for 8 is [1,8,4,5,2,7,3,6], so a 6-player field gives:
   *   slot 0 = seeds 1,8 → BYE      slot 1 = seeds 4,5 → a match
   *   slot 2 = seeds 2,7 → BYE      slot 3 = seeds 3,6 → a match
   * Two byes, two boards — which is exactly the shape that exercises both the walkover path and the
   * "a bye has no loser" placement rule in one event.                                              */

  INSERT INTO public.game_tournaments (
    game_id, creator_id, title, tournament_type, status, buy_in_sun,
    prize_split, creator_fee_bps, rake_bps, capacity, min_players, bracket_size,
    match_lengths, cube_enabled, registration_opens_at, registration_closes_at, starts_at,
    fairness_version, draw_commitment, server_seed, master_seed, entries_hash,
    beacon_network, beacon_block_height, beacon_block_hash, drawn_at)
  VALUES (v_game, v_creator, 'Probe Engine Cup', 'live', 'running', 0,
          '[{"place":1,"bps":10000}]'::jsonb, 0, 0, 8, 4, 8,
          '{"final":7,"semi":5,"default":3}'::jsonb, false,
          now() - interval '3 hours', now() - interval '1 hour', now() - interval '1 hour',
          1, 'aa11bb22cc33dd44ee55ff6600778899aabbccddeeff00112233445566778899',
          '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
          'facefacefacefacefacefacefacefacefacefacefacefacefacefacefaceface',
          'deadbeef00000000000000000000000000000000000000000000000000000000',
          'tron_nile', 50000000, 'beef00000000000000000000000000000000000000000000000000000000cafe',
          now() - interval '50 minutes')
  RETURNING id INTO v_tid;

  FOREACH u IN ARRAY v_players LOOP
    i := i + 1;
    INSERT INTO public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at, seed)
    VALUES (v_tid, u, 'confirmed', 0, now(), i);
  END LOOP;

  -- Round 1, exactly as TournamentDrawService writes it (byes already terminal and stamped).
  INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, player_b, winner, match_to, status, finished_at)
  VALUES (v_tid, 1, 0, v_players[1], NULL,          v_players[1], 3, 'bye',     now()),
         (v_tid, 1, 1, v_players[4], v_players[5],  NULL,         3, 'pending', NULL),
         (v_tid, 1, 2, v_players[2], NULL,          v_players[2], 3, 'bye',     now()),
         (v_tid, 1, 3, v_players[3], v_players[6],  NULL,         3, 'pending', NULL);

  -- Rounds 2 and 3, with the byes already fed forward by the draw (slot 0 → r2 s0 player_a,
  -- slot 2 → r2 s1 player_a — TournamentDraw.FeedFrom, even slot into player_a).
  INSERT INTO public.game_tournament_matches (tournament_id, round, slot, player_a, player_b, match_to, status)
  VALUES (v_tid, 2, 0, v_players[1], NULL, 5, 'pending'),
         (v_tid, 2, 1, v_players[2], NULL, 5, 'pending'),
         (v_tid, 3, 0, NULL,         NULL, 7, 'pending');

  o := o || '0.1 fixture: 6 entrants, 8 bracket, 7 nodes, 2 byes ... ok' || E'\n';

  /* ═════════ 1. the new CHECK constraints — each mutated, each with its control ═════════ */

  -- 1.1 a terminal node MUST carry a winner.
  BEGIN
    UPDATE public.game_tournament_matches
       SET status = 'finished', winner = NULL, finished_at = now()
     WHERE tournament_id = v_tid AND round = 1 AND slot = 1;
    o := o || '1.1 terminal node with no winner .................... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.1 terminal node with no winner .................... refused ok' || E'\n';
  END;

  -- 1.2 ...and it must be stamped. Winner present, finished_at absent.
  BEGIN
    UPDATE public.game_tournament_matches
       SET status = 'finished', winner = player_a, finished_at = NULL
     WHERE tournament_id = v_tid AND round = 1 AND slot = 1;
    o := o || '1.2 terminal node with no finished_at ............... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.2 terminal node with no finished_at ............... refused ok' || E'\n';
  END;

  -- 1.3 CONTROL — the legal shape of both must be accepted, or 1.1/1.2 prove only that updates fail.
  UPDATE public.game_tournament_matches
     SET status = 'finished', winner = player_a, finished_at = now()
   WHERE tournament_id = v_tid AND round = 1 AND slot = 1;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '1.3 CONTROL: winner + stamp together ................ accepted ok' || E'\n';
  ELSE o := o || '1.3 CONTROL: winner + stamp together ................ 🚨 REFUSED' || E'\n'; v_fail := v_fail + 1; END IF;

  -- Put it back; the walk below plays this node properly.
  UPDATE public.game_tournament_matches
     SET status = 'pending', winner = NULL, finished_at = NULL
   WHERE tournament_id = v_tid AND round = 1 AND slot = 1;

  -- 1.4 a `ready` node must point at a board.
  BEGIN
    UPDATE public.game_tournament_matches SET status = 'ready', match_id = NULL
     WHERE tournament_id = v_tid AND round = 1 AND slot = 1;
    o := o || '1.4 ready node with no match_id ..................... 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '1.4 ready node with no match_id ..................... refused ok' || E'\n';
  END;

  /* ═════════ 2. OpenRoundAsync — one statement, whole round, once ═════════ */

  -- "The lowest round holding a node that is not terminal", derived and never stored.
  SELECT min(n.round) INTO v_n FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.status NOT IN ('finished','walkover','bye');
  IF v_n = 1 THEN o := o || '2.1 the live round is derived as 1 .................. ok' || E'\n';
  ELSE o := o || format('2.1 the live round ................................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  UPDATE public.game_tournament_matches
     SET scheduled_at   = now() + make_interval(secs => 0),
         window_ends_at = now() + make_interval(secs => 0 + 300)
   WHERE tournament_id = v_tid AND round = 1
     AND status IN ('pending','ready') AND scheduled_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 2 THEN o := o || '2.2 OpenRoundAsync stamps only the 2 live nodes ..... ok' || E'\n';
  ELSE o := o || format('2.2 OpenRoundAsync ................................... 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- Idempotence is `scheduled_at IS NULL`, not a flag anybody has to remember to clear.
  UPDATE public.game_tournament_matches
     SET scheduled_at = now(), window_ends_at = now() + make_interval(secs => 300)
   WHERE tournament_id = v_tid AND round = 1
     AND status IN ('pending','ready') AND scheduled_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN o := o || '2.3 ...and re-running it moves nothing .............. ok' || E'\n';
  ELSE o := o || format('2.3 re-run moved %s row(s) .......................... 🚨', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 3. SeatAsync — the candidate query, then the conditional claim ═════════ */

  SELECT count(*) INTO v_n FROM (
    SELECT n.id, n.round, n.slot, n.match_to, n.player_a, n.player_b
      FROM public.game_tournament_matches n
     WHERE n.tournament_id = v_tid
       AND n.status = 'pending'
       AND n.match_id IS NULL
       AND n.player_a IS NOT NULL AND n.player_b IS NOT NULL
       AND n.scheduled_at IS NOT NULL AND n.scheduled_at <= now()
       AND (n.window_ends_at IS NULL OR n.window_ends_at > now())
     ORDER BY n.round, n.slot) x;
  IF v_n = 2 THEN o := o || '3.1 two pairings are due a board .................... ok' || E'\n';
  ELSE o := o || format('3.1 pairings due a board ............................. 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- 🚨 A future round must NOT be seatable: its nodes have one player and no window. If this ever
  -- returned 3 the engine would try to deal a semifinal before the quarterfinals were played.
  SELECT count(*) INTO v_n FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.round > 1
     AND n.status = 'pending' AND n.player_a IS NOT NULL AND n.player_b IS NOT NULL
     AND n.scheduled_at IS NOT NULL;
  IF v_n = 0 THEN o := o || '3.2 ...and no later round is due one yet ............ ok' || E'\n';
  ELSE o := o || format('3.2 a later round was seatable ....................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- The board GameMatchService.SeatTournamentPairingAsync creates: free, pre-matched, `link`.
  INSERT INTO public.game_matches (game_id, player_a, player_b, stake_sun, status, settings, visibility, match_to)
  VALUES (v_game, v_players[4], v_players[5], 0, 'matched', '{}'::jsonb, 'link', 3)
  RETURNING id INTO v_mid;

  UPDATE public.game_tournament_matches SET status = 'ready', match_id = v_mid
   WHERE tournament_id = v_tid AND round = 1 AND slot = 1 AND status = 'pending' AND match_id IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '3.3 the claim update seats slot 1 ................... ok' || E'\n';
  ELSE o := o || format('3.3 the claim update ................................. 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- Mutation: the SAME claim run twice must move nothing. That guard is what makes a duplicated
  -- board detectable and releasable instead of silently holding two players' seats.
  UPDATE public.game_tournament_matches SET status = 'ready', match_id = v_mid
   WHERE tournament_id = v_tid AND round = 1 AND slot = 1 AND status = 'pending' AND match_id IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN o := o || '3.4 ...and a second claim moves nothing ............. ok' || E'\n';
  ELSE o := o || '3.4 a second claim seated it again ................... 🚨' || E'\n'; v_fail := v_fail + 1; END IF;

  -- Seat the other pairing too — it is the one that will walk over.
  INSERT INTO public.game_matches (game_id, player_a, player_b, stake_sun, status, settings, visibility, match_to)
  VALUES (v_game, v_players[3], v_players[6], 0, 'matched', '{}'::jsonb, 'link', 3)
  RETURNING id INTO v_mid2;
  UPDATE public.game_tournament_matches SET status = 'ready', match_id = v_mid2
   WHERE tournament_id = v_tid AND round = 1 AND slot = 3 AND status = 'pending' AND match_id IS NULL;

  /* ═════════ 4. ReflectBoardsAsync — started, won, and ended with no result ═════════ */

  UPDATE public.game_matches SET status = 'in_progress', started_at = now() WHERE id = v_mid;

  UPDATE public.game_tournament_matches n
     SET status = 'in_progress', started_at = coalesce(n.started_at, m.started_at, now())
    FROM public.game_matches m
   WHERE m.id = n.match_id AND n.tournament_id = v_tid
     AND n.status = 'ready' AND m.status = 'in_progress';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '4.1 a dealt board moves its node to in_progress ..... ok' || E'\n';
  ELSE o := o || format('4.1 in_progress reflection ........................... 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- The board ends with no result (the recovery sweeper voided it). Nobody advances: the node goes
  -- back to `pending` with a fresh window and the pairing is dealt again.
  UPDATE public.game_matches SET status = 'voided' WHERE id = v_mid;
  UPDATE public.game_tournament_matches n
     SET status = 'pending', match_id = NULL, started_at = NULL,
         scheduled_at = now(), window_ends_at = now() + make_interval(secs => 300)
    FROM public.game_matches m
   WHERE m.id = n.match_id AND n.tournament_id = v_tid
     AND n.status IN ('ready','in_progress') AND m.status IN ('voided','cancelled');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '4.2 a board with no result re-opens its node ........ ok' || E'\n';
  ELSE o := o || format('4.2 no-result reflection ............................. 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- Deal it again and play it properly this time.
  INSERT INTO public.game_matches (game_id, player_a, player_b, stake_sun, status, settings, visibility, match_to,
                                   winner, result_kind, started_at, finished_at, score_a, score_b)
  VALUES (v_game, v_players[4], v_players[5], 0, 'finished', '{}'::jsonb, 'link', 3,
          v_players[4], 'normal', now() - interval '10 minutes', now(), 3, 1)
  RETURNING id INTO v_mid;
  UPDATE public.game_tournament_matches SET status = 'ready', match_id = v_mid
   WHERE tournament_id = v_tid AND round = 1 AND slot = 1 AND status = 'pending' AND match_id IS NULL;

  UPDATE public.game_tournament_matches n
     SET status = 'finished', winner = m.winner,
         started_at = coalesce(n.started_at, m.started_at),
         finished_at = coalesce(m.finished_at, now())
    FROM public.game_matches m
   WHERE m.id = n.match_id AND n.tournament_id = v_tid
     AND n.status IN ('ready','in_progress')
     AND m.status = 'finished' AND m.winner IS NOT NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '4.3 a won board carries its winner up ............... ok' || E'\n';
  ELSE o := o || format('4.3 finished reflection .............................. 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 5. WalkOversAsync — the expiry query, and the write ═════════ */

  -- Slot 3 never gets played. Expire its window the way time would.
  UPDATE public.game_tournament_matches
     SET window_ends_at = now() - interval '1 minute'
   WHERE tournament_id = v_tid AND round = 1 AND slot = 3;

  SELECT count(*) INTO v_n FROM (
    SELECT n.id, n.status, n.match_id, n.player_a, n.player_b,
           (SELECT e.seed FROM public.game_tournament_entries e
             WHERE e.tournament_id = n.tournament_id AND e.user_id = n.player_a) AS seed_a,
           (SELECT e.seed FROM public.game_tournament_entries e
             WHERE e.tournament_id = n.tournament_id AND e.user_id = n.player_b) AS seed_b
      FROM public.game_tournament_matches n
     WHERE n.tournament_id = v_tid
       AND n.status IN ('pending','ready')
       AND n.player_a IS NOT NULL AND n.player_b IS NOT NULL
       AND n.window_ends_at IS NOT NULL AND n.window_ends_at <= now()
     ORDER BY n.round, n.slot) x;
  IF v_n = 1 THEN o := o || '5.1 exactly one pairing is past its window .......... ok' || E'\n';
  ELSE o := o || format('5.1 expired pairings ................................. 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- The seeds the tie-break reads must both be present, or "the better seed advances" is a coin flip
  -- dressed up as a rule.
  SELECT count(*) INTO v_n FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.round = 1 AND n.slot = 3
     AND (SELECT e.seed FROM public.game_tournament_entries e
           WHERE e.tournament_id = v_tid AND e.user_id = n.player_a) IS NOT NULL
     AND (SELECT e.seed FROM public.game_tournament_entries e
           WHERE e.tournament_id = v_tid AND e.user_id = n.player_b) IS NOT NULL;
  IF v_n = 1 THEN o := o || '5.2 both sides carry a draw seed for the tie-break ... ok' || E'\n';
  ELSE o := o || '5.2 a side has no seed ............................... 🚨' || E'\n'; v_fail := v_fail + 1; END IF;

  -- 🚨 The board is released FIRST. An uncancelled row keeps holding both players' seats under the
  -- platform-wide one-seat rule, and the walked-over winner could not then be paired in round 2.
  UPDATE public.game_matches SET status = 'cancelled' WHERE id = v_mid2 AND status = 'matched';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '5.3 the unplayed board is released .................. ok' || E'\n';
  ELSE o := o || '5.3 the unplayed board was not released .............. 🚨' || E'\n'; v_fail := v_fail + 1; END IF;

  -- Mutation: writing the walkover while STILL pointing at the board must be refused. That is the
  -- constraint that makes "a walkover points at no game" true rather than merely intended.
  BEGIN
    UPDATE public.game_tournament_matches
       SET status = 'walkover', winner = player_a, walkover_reason = 'probe', finished_at = now()
     WHERE tournament_id = v_tid AND round = 1 AND slot = 3;
    o := o || '5.4 walkover still pointing at its board ............ 🚨 ACCEPTED' || E'\n'; v_fail := v_fail + 1;
  EXCEPTION WHEN check_violation THEN
    o := o || '5.4 walkover still pointing at its board ............ refused ok' || E'\n';
  END;

  -- CONTROL: the engine's actual statement — pointer cleared in the SAME write — must be accepted.
  UPDATE public.game_tournament_matches
     SET status = 'walkover', winner = player_a,
         walkover_reason = 'Their opponent did not take their seat inside the window.',
         match_id = NULL, finished_at = now()
   WHERE tournament_id = v_tid AND round = 1 AND slot = 3 AND status = 'ready';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '5.5 CONTROL: walkover clearing the pointer .......... accepted ok' || E'\n';
  ELSE o := o || '5.5 CONTROL: walkover clearing the pointer .......... 🚨 REFUSED' || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 6. FeedForwardAsync + placements ═════════ */

  SELECT min(n.round) INTO v_n FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.status NOT IN ('finished','walkover','bye');
  IF v_n = 2 THEN o := o || '6.1 round 1 is complete; the live round is now 2 .... ok' || E'\n';
  ELSE o := o || format('6.1 the live round ................................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- The short-circuit: how many seats of round 2 are still empty. Two, one per node.
  SELECT count(*) INTO v_n FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.round = 2 AND (n.player_a IS NULL OR n.player_b IS NULL);
  IF v_n = 2 THEN o := o || '6.2 two round-2 seats are waiting on round 1 ........ ok' || E'\n';
  ELSE o := o || format('6.2 empty round-2 seats .............................. 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- FeedFrom(1, 1) = (2, 0, player_b);  FeedFrom(1, 3) = (2, 1, player_b). Byes at slots 0 and 2 were
  -- fed into player_a at draw time, which is why both remaining seats are the B side.
  UPDATE public.game_tournament_matches SET player_b =
    (SELECT n.winner FROM public.game_tournament_matches n WHERE n.tournament_id = v_tid AND n.round = 1 AND n.slot = 1)
   WHERE tournament_id = v_tid AND round = 2 AND slot = 0 AND player_b IS NULL;
  UPDATE public.game_tournament_matches SET player_b =
    (SELECT n.winner FROM public.game_tournament_matches n WHERE n.tournament_id = v_tid AND n.round = 1 AND n.slot = 3)
   WHERE tournament_id = v_tid AND round = 2 AND slot = 1 AND player_b IS NULL;

  SELECT count(*) INTO v_n FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.round = 2 AND n.player_a IS NOT NULL AND n.player_b IS NOT NULL;
  IF v_n = 2 THEN o := o || '6.3 both semifinals are now full pairings ........... ok' || E'\n';
  ELSE o := o || format('6.3 full semifinal pairings .......................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- 🚨 And the distinct-players constraint held: an 8 bracket with 6 players is precisely where a
  -- topology slip would feed one person into both seats of a node.
  SELECT count(*) INTO v_n FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.round = 2 AND n.player_a = n.player_b;
  IF v_n = 0 THEN o := o || '6.4 ...and nobody was fed into both seats ........... ok' || E'\n';
  ELSE o := o || '6.4 somebody plays themselves ........................ 🚨' || E'\n'; v_fail := v_fail + 1; END IF;

  -- Placements for round 1: bracket 8 / 2^1 + 1 = 5. Two people lost round 1 (the bye nodes have no
  -- loser), and with 6 players that band IS 5th–6th, which is the arithmetic being asserted.
  UPDATE public.game_tournament_entries e
     SET placement = 5, eliminated_in_round = 1
    FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND e.tournament_id = v_tid
     AND n.round = 1 AND n.status IN ('finished','walkover') AND n.winner IS NOT NULL
     AND e.user_id = CASE WHEN n.player_a = n.winner THEN n.player_b ELSE n.player_a END
     AND e.placement IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 2 THEN o := o || '6.5 round 1 eliminated exactly 2, both placed 5th ... ok' || E'\n';
  ELSE o := o || format('6.5 round-1 placements ............................... 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- Mutation: re-running it must move nothing. A placement that can be rewritten is one a later bug
  -- can rewrite WRONG, months after anybody remembers this code.
  UPDATE public.game_tournament_entries e
     SET placement = 99, eliminated_in_round = 1
    FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND e.tournament_id = v_tid
     AND n.round = 1 AND n.status IN ('finished','walkover') AND n.winner IS NOT NULL
     AND e.user_id = CASE WHEN n.player_a = n.winner THEN n.player_b ELSE n.player_a END
     AND e.placement IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN o := o || '6.6 ...and a second pass rewrites nothing ........... ok' || E'\n';
  ELSE o := o || format('6.6 placements were rewritten ........................ 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 7. play it out — semifinals, final, champion ═════════ */

  -- Both semifinals are won by their player_a (the two bye players, seeds 1 and 2).
  UPDATE public.game_tournament_matches
     SET status = 'finished', winner = player_a, finished_at = now(),
         scheduled_at = now(), window_ends_at = now() + make_interval(secs => 300)
   WHERE tournament_id = v_tid AND round = 2;

  UPDATE public.game_tournament_entries e
     SET placement = 3, eliminated_in_round = 2
    FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND e.tournament_id = v_tid
     AND n.round = 2 AND n.status IN ('finished','walkover') AND n.winner IS NOT NULL
     AND e.user_id = CASE WHEN n.player_a = n.winner THEN n.player_b ELSE n.player_a END
     AND e.placement IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 2 THEN o := o || '7.1 both semifinal losers are =3rd (a BAND) ......... ok' || E'\n';
  ELSE o := o || format('7.1 semifinal placements ............................. 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- FeedFrom(2, 0) = (3, 0, player_a);  FeedFrom(2, 1) = (3, 0, player_b).
  UPDATE public.game_tournament_matches SET player_a =
    (SELECT n.winner FROM public.game_tournament_matches n WHERE n.tournament_id = v_tid AND n.round = 2 AND n.slot = 0)
   WHERE tournament_id = v_tid AND round = 3 AND slot = 0 AND player_a IS NULL;
  UPDATE public.game_tournament_matches SET player_b =
    (SELECT n.winner FROM public.game_tournament_matches n WHERE n.tournament_id = v_tid AND n.round = 2 AND n.slot = 1)
   WHERE tournament_id = v_tid AND round = 3 AND slot = 0 AND player_b IS NULL;

  UPDATE public.game_tournament_matches
     SET status = 'finished', winner = player_a, finished_at = now()
   WHERE tournament_id = v_tid AND round = 3 AND slot = 0;

  UPDATE public.game_tournament_entries e
     SET placement = 2, eliminated_in_round = 3
    FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND e.tournament_id = v_tid
     AND n.round = 3 AND n.status IN ('finished','walkover') AND n.winner IS NOT NULL
     AND e.user_id = CASE WHEN n.player_a = n.winner THEN n.player_b ELSE n.player_a END
     AND e.placement IS NULL;

  SELECT min(n.round) INTO v_n FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.status NOT IN ('finished','walkover','bye');
  IF v_n IS NULL THEN o := o || '7.2 no node is left non-terminal .................... ok' || E'\n';
  ELSE o := o || format('7.2 a node is still live ............................. 🚨 round %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  SELECT n.winner INTO v_winner FROM public.game_tournament_matches n
   WHERE n.tournament_id = v_tid AND n.round = 3 AND n.slot = 0;
  UPDATE public.game_tournament_entries SET placement = 1
   WHERE tournament_id = v_tid AND user_id = v_winner AND placement IS NULL;

  UPDATE public.game_tournaments SET status = 'finished', finished_at = now()
   WHERE id = v_tid AND status = 'running';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN o := o || '7.3 the tournament flips to finished + stamped ...... ok' || E'\n';
  ELSE o := o || format('7.3 finishing the tournament ......................... 🚨 %s rows', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- Every one of the six is placed, and the shape is 1,2,3,3,5,5 — the champion, the runner-up, a
  -- TIED third, and a TIED fifth. That tie is the thing Phase 4 has to pool a prize slice across.
  SELECT string_agg(e.placement::text, ',' ORDER BY e.placement, e.user_id) INTO v_txt
    FROM public.game_tournament_entries e WHERE e.tournament_id = v_tid;
  IF v_txt = '1,2,3,3,5,5' THEN
    o := o || '7.4 placements are 1,2,3,3,5,5 (ties are the point) . ok' || E'\n';
  ELSE
    o := o || format('7.4 placements ....................................... 🚨 %s', v_txt) || E'\n'; v_fail := v_fail + 1;
  END IF;

  SELECT count(*) INTO v_n FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.placement IS NULL;
  IF v_n = 0 THEN o := o || '7.5 nobody finished without a placement ............. ok' || E'\n';
  ELSE o := o || format('7.5 %s entrant(s) unplaced ........................... 🚨', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 8. the read projections ═════════ */

  -- The bracket, exactly as TournamentService.GetBracketJsonAsync builds it. The LEFT join is the
  -- part worth exercising: most nodes have no board at all, and an inner join would silently drop
  -- every bye, every walkover and every unplayed pairing from the tree.
  SELECT json_build_object(
    'tournament_id', v_tid,
    'bracket_size',  (SELECT t.bracket_size FROM public.game_tournaments t WHERE t.id = v_tid),
    'rounds', coalesce((
      SELECT json_agg(json_build_object('round', r.round, 'nodes', r.slots) ORDER BY r.round)
        FROM (
          SELECT n.round,
                 json_agg(json_build_object(
                   'slot', n.slot, 'status', n.status, 'match_id', n.match_id, 'match_to', n.match_to,
                   'walkover_reason', n.walkover_reason, 'scheduled_at', n.scheduled_at,
                   'window_ends_at', n.window_ends_at, 'started_at', n.started_at,
                   'finished_at', n.finished_at, 'winner', n.winner,
                   'player_a', (SELECT json_build_object('id', u.id, 'username', u.username, 'avatar_url', u.avatar_url)
                                  FROM public.users u WHERE u.id = n.player_a),
                   'player_b', (SELECT json_build_object('id', u.id, 'username', u.username, 'avatar_url', u.avatar_url)
                                  FROM public.users u WHERE u.id = n.player_b),
                   'score_a', m.score_a, 'score_b', m.score_b) ORDER BY n.slot) AS slots
            FROM public.game_tournament_matches n
            LEFT JOIN public.game_matches m ON m.id = n.match_id
           WHERE n.tournament_id = v_tid
           GROUP BY n.round) r
    ), '[]'::json)
  )::text INTO v_txt;

  SELECT count(*) INTO v_n FROM json_array_elements((v_txt::json) -> 'rounds');
  IF v_n = 3 THEN o := o || '8.1 the bracket projection returns all 3 rounds ..... ok' || E'\n';
  ELSE o := o || format('8.1 the bracket projection ........................... 🚨 %s round(s)', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  SELECT count(*) INTO v_n FROM json_array_elements(
    (SELECT (e.value -> 'nodes') FROM json_array_elements((v_txt::json) -> 'rounds') e
      WHERE (e.value ->> 'round') = '1'));
  IF v_n = 4 THEN o := o || '8.2 ...with all 4 round-1 nodes, boards or not ...... ok' || E'\n';
  ELSE o := o || format('8.2 round-1 nodes .................................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  -- The finished board's live score has to reach the tree, or the bracket page shows 0–0 over a match
  -- somebody won 3–1.
  IF v_txt LIKE '%"score_a" : 3%' OR v_txt LIKE '%"score_a":3%' THEN
    o := o || '8.3 the played board''s score reaches the bracket .... ok' || E'\n';
  ELSE
    o := o || '8.3 the played board''s score is missing ............. 🚨' || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- viewer.next_match, for a player who is finished: no live node, so JSON null. Asked of the
  -- champion, whose every node is terminal.
  SELECT (SELECT json_build_object('round', n.round, 'slot', n.slot)
            FROM public.game_tournament_matches n
           WHERE n.tournament_id = v_tid
             AND n.status IN ('pending','ready','in_progress')
             AND (n.player_a = v_winner OR n.player_b = v_winner)
           ORDER BY n.round, n.slot
           LIMIT 1)::text INTO v_txt;
  IF v_txt IS NULL THEN o := o || '8.4 next_match is null once every node is done ..... ok' || E'\n';
  ELSE o := o || format('8.4 next_match ....................................... 🚨 %s', v_txt) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 9. the settings the engine reads ═════════ */

  SELECT (value #>> '{tournaments,presence_window_seconds}')::int,
         (value #>> '{tournaments,round_break_seconds}') IS NOT NULL
    INTO v_n, v_ok
    FROM public.platform_settings WHERE key = 'games_settings';
  IF v_n IS NOT NULL AND v_n BETWEEN 30 AND 3600 AND v_ok THEN
    o := o || format('9.1 both window knobs are configured (%ss) ......... ok', v_n) || E'\n';
  ELSE
    o := o || format('9.1 the window knobs ................................. 🚨 %s / %s', v_n, v_ok) || E'\n'; v_fail := v_fail + 1;
  END IF;

  o := o || E'\n' || format('══ %s check(s) FAILED ══', v_fail) || E'\n';
  RAISE EXCEPTION 'PROBE REPORT (everything rolled back): %', o;
END $probe$;
