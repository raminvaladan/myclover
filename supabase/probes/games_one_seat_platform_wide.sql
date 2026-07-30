-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- games — one seat per PLAYER, platform-wide (Ramin, 2026-07-30).
--
-- The rule used to be "one match at a time, PER GAME". It is now one across the whole platform, so a
-- player who is losing a staked match cannot sit down anywhere else — every table is a claim on the
-- same wallet.
--
-- This replays the two queries `GameMatchService` actually runs, with literals, against a second game
-- that exists only inside this transaction. **It ROLLS ITSELF BACK** — nothing here survives.
--
-- 🔬 Each assertion is paired with the OLD per-game form as a CONTROL. That pairing is the whole point:
-- a probe where both forms agree would prove the change was a no-op, and a probe with no control would
-- pass just as happily against code that never changed.
--
-- Run:  ssh … "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1" < this
-- ═════════════════════════════════════════════════════════════════════════════════════════════════

do $$
declare
  v_bg        uuid;
  v_other     uuid;
  v_uid       uuid;
  v_opponent  uuid;
  v_running   uuid;
  v_challenge uuid;
  v_new       integer;
  v_old       integer;
  v_cancelled integer;
begin
  select id into v_bg from public.games where slug = 'backgammon';
  select id into v_uid       from public.users where username = 'raminvaladan1986';
  select id into v_opponent  from public.users where username = 'iransharing';
  if v_bg is null or v_uid is null or v_opponent is null then
    raise exception 'probe setup: backgammon / the two accounts must exist';
  end if;

  -- A SECOND game, which the registry does not have yet. Without it "platform-wide" cannot be
  -- distinguished from "per game" at all, which is why the probe makes one rather than waiting for the
  -- day a real second game ships and the hole is live.
  insert into public.games (slug, name_i18n, status, sort_order)
  values ('probe_second_game', '{"en":"Probe Game"}'::jsonb, 'live', 999)
  returning id into v_other;

  -- The player is SEATED at the other game's table, and has a challenge waiting on backgammon.
  insert into public.game_matches (game_id, player_a, player_b, status, stake_sun)
  values (v_other, v_uid, v_opponent, 'in_progress', 0) returning id into v_running;

  insert into public.game_matches (game_id, player_a, status, stake_sun, visibility)
  values (v_bg, v_uid, 'open_challenge', 0, 'link') returning id into v_challenge;

  /* ───────────── 1. FindRunningMatchAsync: does it see a seat at ANOTHER game? ───────────── */

  -- NEW: no game filter. This is the query the service now runs.
  select count(*) into v_new
    from public.game_matches m join public.games g on g.id = m.game_id
   where m.status in ('matched','staking','in_progress')
     and (m.player_a = v_uid or m.player_b = v_uid);

  -- OLD (control): the same query scoped to the game the player is trying to enter.
  select count(*) into v_old
    from public.game_matches m
   where m.game_id = v_bg and m.status in ('matched','staking','in_progress')
     and (m.player_a = v_uid or m.player_b = v_uid);

  if v_new < 1 then raise exception 'FAIL: the platform-wide guard does not see the other game''s table'; end if;
  if v_old <> 0 then raise exception 'FAIL: the control is not a control — the old form saw it too (%)', v_old; end if;
  raise notice 'ok  guard: platform-wide sees % seat(s); the old per-game form saw % (that gap IS the fix)', v_new, v_old;

  /* ───────────── 2. WithdrawOpenChallengesAsync: does it reach across games? ───────────── */
  --
  -- This is the half that is easy to miss. RequireNotInAGame only guards the player who is ACTING;
  -- nothing guards the OWNER of a challenge when a stranger takes it. So a challenge left open on one
  -- game would seat this player a second time the moment somebody accepted it.

  -- OLD (control) first, so the row is still there for the new form to act on: scoped to the game the
  -- kept match belongs to, it does not touch a challenge sitting on a different one.
  select count(*) into v_old from public.game_matches
   where game_id = v_other and status = 'open_challenge' and player_a = v_uid and id <> v_running;
  if v_old <> 0 then raise exception 'FAIL: the control found rows it should not have'; end if;

  -- NEW: no game filter — the service's current statement, verbatim.
  update public.game_matches set status = 'cancelled'
   where status = 'open_challenge' and player_a = v_uid and id <> v_running;
  get diagnostics v_cancelled = row_count;

  if v_cancelled < 1 then
    raise exception 'FAIL: the platform-wide withdrawal left a challenge open on another game';
  end if;
  if (select status from public.game_matches where id = v_challenge) <> 'cancelled' then
    raise exception 'FAIL: the backgammon challenge is still open';
  end if;
  raise notice 'ok  withdrawal: cancelled % challenge(s) across games; the old per-game form would have cancelled 0', v_cancelled;

  raise notice 'ALL CHECKS PASSED — rolling back';
  raise exception 'probe complete, rolling back (this exception is the rollback, not a failure)';
end $$;
