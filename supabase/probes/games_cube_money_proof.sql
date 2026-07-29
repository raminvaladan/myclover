-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- MATCH PLAY PHASE 8 — THE LIVE MONEY PROOF, on the production self-hosted database.
--
-- The claim under test is the one the whole initiative rests on:
--
--     THE CUBE MULTIPLIES POINTS. IT NEVER MULTIPLIES MONEY.
--
-- Method: play TWO staked matches through the real escrow functions on the real schema — identical
-- stakes, identical rake, identical winner. One is an ordinary 1-point game. The other is a 5-point
-- match doubled to a cube of 8 and won with a gammon, i.e. a 16-point game. If the cube touched the
-- money anywhere, the two ledgers would differ. They must be byte-for-byte identical.
--
-- ROLLED BACK at the end: nothing here survives. It runs against production because that is the only
-- schema whose answer is worth anything — see the plan's Trap 9. A probe run from a developer machine
-- reaches the rollback-only Supabase CLOUD project, not this database.
--
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     "docker exec -i supabase-db psql -U postgres -d postgres -q" < supabase/probes/games_cube_money_proof.sql
--
-- ── It was mutation-tested, 2026-07-29, and this is what that means ───────────────────────────
-- Staking the cubed match at 2x — a money-multiplying cube, the thing this initiative refused —
-- made it fail with `THE CUBE MOVED THE MONEY … 190000000 vs 380000000`. A probe that still passes
-- after you break the thing it checks proves nothing, so re-mutate it if you change it.
--
-- Result on 2026-07-29: both matches booked stake 100 TRX each, rake 10 TRX, payout 190 TRX, and
-- four identical ledger rows. game_settlement_audit() returned nothing for either.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
\set ON_ERROR_STOP on
BEGIN;

DO $probe$
DECLARE
  v_game     uuid;
  v_a        uuid;
  v_b        uuid;
  v_plain    uuid;
  v_cubed    uuid;
  v_stake    bigint := 100000000;      -- 100 TRX
  v_plain_l  jsonb;
  v_cubed_l  jsonb;
  v_plain_m  jsonb;
  v_cubed_m  jsonb;
  v_claim_plain text;
  v_claim_cubed text;
BEGIN
  SELECT id INTO v_game FROM public.games WHERE slug = 'backgammon';
  SELECT id INTO v_a FROM public.users ORDER BY created_at LIMIT 1;
  SELECT id INTO v_b FROM public.users WHERE id <> v_a ORDER BY created_at LIMIT 1;
  IF v_game IS NULL OR v_a IS NULL OR v_b IS NULL THEN
    RAISE EXCEPTION 'PROBE SETUP FAILED — game or players missing';
  END IF;

  -- Balances are ARGUMENTS to claim_game_stakes (the API reads them from the wallet service), so the
  -- probe supplies them directly rather than touching anybody's real wallet.

  /* ── match 1: one game, no cube. What this platform has always played. ── */
  INSERT INTO public.game_matches (game_id, player_a, player_b, status, stake_sun, network,
                                   settings, match_to, score_a, score_b, game_index)
  VALUES (v_game, v_a, v_b, 'matched', v_stake, 'tron_mainnet',
          '{"v":3,"perMoveMs":20000,"reserveMs":120000,"graceTriggerMs":15000,"graceFloorMs":30000,"rakeBps":500,"speed":"standard","cube":false}'::jsonb,
          1, 0, 0, 0)
  RETURNING id INTO v_plain;

  /* ── match 2: a 5-point match, cube at 8, won by a gammon: 2 x 8 = 16 points. ── */
  INSERT INTO public.game_matches (game_id, player_a, player_b, status, stake_sun, network,
                                   settings, match_to, score_a, score_b, game_index,
                                   cube_value, cube_owner, crawford_done)
  VALUES (v_game, v_a, v_b, 'matched', v_stake, 'tron_mainnet',
          '{"v":3,"perMoveMs":20000,"reserveMs":120000,"graceTriggerMs":15000,"graceFloorMs":30000,"rakeBps":500,"speed":"standard","cube":true}'::jsonb,
          5, 0, 0, 0,
          8, 'a', true)
  RETURNING id INTO v_cubed;

  SELECT outcome INTO v_claim_plain
    FROM public.claim_game_stakes(v_plain, v_stake, v_stake * 4, v_stake * 4, 0, 0, 180);
  SELECT outcome INTO v_claim_cubed
    FROM public.claim_game_stakes(v_cubed, v_stake, v_stake * 4, v_stake * 4, 0, 0, 180);
  RAISE NOTICE '  claim: no-cube=% cube-8=%', v_claim_plain, v_claim_cubed;
  IF v_claim_plain <> 'ok' OR v_claim_cubed <> 'ok' THEN
    RAISE EXCEPTION 'PROBE BROKEN — the stakes were not held (% / %), so nothing downstream is being tested',
      v_claim_plain, v_claim_cubed;
  END IF;

  -- The cubed match's game is worth SIXTEEN times the other one's. Written the way the server writes
  -- it, so the row that settles is the row a real doubled match would produce.
  UPDATE public.game_matches SET score_a = 16, game_index = 1 WHERE id = v_cubed;
  UPDATE public.game_matches SET score_a = 1,  game_index = 1 WHERE id = v_plain;

  PERFORM public.settle_game_match(v_plain, v_a);
  PERFORM public.settle_game_match(v_cubed, v_a);

  /* ── the comparison ── */
  SELECT jsonb_agg(x ORDER BY x->>'kind', x->>'user_id') INTO v_plain_l
    FROM (SELECT jsonb_build_object('kind', kind, 'user_id', user_id, 'amount_sun', amount_sun,
                                    'released', (released_at IS NOT NULL)) AS x
            FROM public.game_ledger WHERE match_id = v_plain) s;

  SELECT jsonb_agg(x ORDER BY x->>'kind', x->>'user_id') INTO v_cubed_l
    FROM (SELECT jsonb_build_object('kind', kind, 'user_id', user_id, 'amount_sun', amount_sun,
                                    'released', (released_at IS NOT NULL)) AS x
            FROM public.game_ledger WHERE match_id = v_cubed) s;

  SELECT jsonb_build_object('stake', stake_sun, 'rake', rake_sun, 'payout', payout_sun,
                            'settled', (settled_at IS NOT NULL))
    INTO v_plain_m FROM public.game_matches WHERE id = v_plain;
  SELECT jsonb_build_object('stake', stake_sun, 'rake', rake_sun, 'payout', payout_sun,
                            'settled', (settled_at IS NOT NULL))
    INTO v_cubed_m FROM public.game_matches WHERE id = v_cubed;

  RAISE NOTICE '  1-point, cube 1,  score 1  → money %', v_plain_m;
  RAISE NOTICE '  5-point, cube 8,  score 16 → money %', v_cubed_m;
  RAISE NOTICE '  ledger (no cube) %', v_plain_l;
  RAISE NOTICE '  ledger (cube 8)  %', v_cubed_l;

  IF v_plain_m IS NULL OR v_plain_l IS NULL THEN
    RAISE EXCEPTION 'PROBE BROKEN — the control match produced no money rows at all, so nothing was compared';
  END IF;
  IF (v_plain_m->>'settled')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'PROBE BROKEN — the control match did not settle, so this proves nothing';
  END IF;

  IF v_plain_m <> v_cubed_m THEN
    RAISE EXCEPTION 'THE CUBE MOVED THE MONEY — % vs %', v_plain_m, v_cubed_m;
  END IF;
  IF v_plain_l <> v_cubed_l THEN
    RAISE EXCEPTION 'THE CUBE MOVED THE LEDGER — % vs %', v_plain_l, v_cubed_l;
  END IF;

  RAISE NOTICE '✅ PROVED: a game worth 16 points at a cube of 8 books EXACTLY the money a 1-point game books.';

  -- And the audit function the plan names, over the two matches just settled.
  IF EXISTS (SELECT 1 FROM public.game_settlement_audit() a WHERE a.match_id IN (v_plain, v_cubed)) THEN
    RAISE EXCEPTION 'game_settlement_audit() flagged one of the probe matches';
  END IF;
  RAISE NOTICE '✅ game_settlement_audit() returns nothing for either match.';
END
$probe$;

ROLLBACK;
