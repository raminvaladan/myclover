#!/usr/bin/env bash
# PROBE — tournaments Phase 1: the capacity RACE, with two real connections.
#
# Why this exists as a shell script and not as another DO block: a single connection cannot test
# serialisation. A sequential probe of TournamentService.RegisterAsync passes IDENTICALLY with the
# `FOR UPDATE` deleted, because it tests arithmetic rather than locking. The platform already paid
# for this lesson on claim_game_stakes, where the lock-free twin let two matches lock 100 TRX out of
# a 150 TRX balance.
#
# The shape:
#   setup    — a COMMITTED capacity-4 tournament with 3 seats taken (two sessions cannot see each
#              other's uncommitted rows, so the fixture has to be real)
#   session A — BEGIN; lock the tournament; count; take the last seat; sleep; ROLLBACK
#   session B — 2s later, lock_timeout 4s: BEGIN; lock the same tournament; ...; ROLLBACK
#
#   LOCKED     ⇒ B dies with "canceling statement due to lock timeout" — the seat is serialised.
#   NOT LOCKED ⇒ B sails through, BOTH insert, and a 4-seat bracket ends up with 5 players.
#
# Run with --mutant to delete the lock and watch it fail. If it cannot fail in the broken world, it
# is only testing itself.
#
# Usage:  ./games_tournaments_p1_capacity_race.sh [--mutant]
# Needs:  ssh access to the box (the DB is self-hosted; see docs).

set -uo pipefail

SSH="ssh -i $HOME/.ssh/clover_server root@54.37.99.20"
PSQL="docker exec -i supabase-db psql -U postgres -d postgres -q"

MUTANT=0
[[ "${1:-}" == "--mutant" ]] && MUTANT=1

# The one line under test. The mutant drops it and nothing else changes.
LOCK="for update"
[[ $MUTANT -eq 1 ]] && LOCK=""

echo "══ capacity race $([[ $MUTANT -eq 1 ]] && echo '(MUTANT: no FOR UPDATE)' || echo '(real: FOR UPDATE)') ══"

# ─────────────────────────── setup (committed) ───────────────────────────
$SSH "$PSQL" <<'SQL'
do $$
declare v_creator uuid; v_tid uuid; u uuid;
begin
  select id into v_creator from public.users order by created_at limit 1;

  insert into public.game_tournaments (
    game_id, creator_id, title, tournament_type, status, buy_in_sun,
    prize_split, creator_fee_bps, rake_bps, capacity, min_players,
    match_lengths, registration_opens_at, registration_closes_at, starts_at)
  select g.id, v_creator, '__race_probe__', 'live', 'registration', 0,
         '[{"place":1,"bps":10000}]'::jsonb, 0, 0, 4, 4,
         '{"default":1}'::jsonb, now(), now() + interval '2 hours', now() + interval '2 hours'
    from public.games g where g.slug = 'backgammon'
  returning id into v_tid;

  -- three seats taken, one left
  for u in (select id from public.users where id <> v_creator order by created_at limit 3) loop
    insert into public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
    values (v_tid, u, 'confirmed', 0, now());
  end loop;

  raise notice 'fixture % ready: capacity 4, 3 taken', v_tid;
end $$;
SQL

# The two contenders — distinct users, so a refusal can only come from the LOCK and never from the
# (tournament, user) unique index.
read -r RACER_A RACER_B <<<"$($SSH "$PSQL -t -A -F' ' -c \"
  select string_agg(id::text, ' ') from (
    select u.id from public.users u
     where u.id not in (select e.user_id from public.game_tournament_entries e
                         join public.game_tournaments t on t.id = e.tournament_id
                        where t.title = '__race_probe__')
       and u.id <> (select creator_id from public.game_tournaments where title = '__race_probe__')
     order by u.created_at limit 2) x;\"")"

echo "racers: A=$RACER_A  B=$RACER_B"

# ─────────────────────────── session A (holds the lock) ───────────────────────────
$SSH "$PSQL" <<SQL > /tmp/race_a.log 2>&1 &
begin;
select t.id, t.capacity,
       (select count(*) from public.game_tournament_entries e
         where e.tournament_id = t.id and e.status in ('confirming','confirmed')) as taken
  from public.game_tournaments t where t.title = '__race_probe__' $LOCK;
insert into public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
select t.id, '$RACER_A'::uuid, 'confirmed', 0, now() from public.game_tournaments t
 where t.title = '__race_probe__'
   and (select count(*) from public.game_tournament_entries e
         where e.tournament_id = t.id and e.status in ('confirming','confirmed')) < t.capacity;
select 'A inserted ' || (select count(*) from public.game_tournament_entries e
   join public.game_tournaments t on t.id = e.tournament_id
  where t.title = '__race_probe__' and e.user_id = '$RACER_A'::uuid) as a_rows;
select pg_sleep(9);
rollback;
SQL
A_PID=$!

sleep 2

# ─────────────────────────── session B (wants the same seat) ───────────────────────────
$SSH "$PSQL" <<SQL > /tmp/race_b.log 2>&1
set lock_timeout = '4s';
begin;
select t.id, t.capacity,
       (select count(*) from public.game_tournament_entries e
         where e.tournament_id = t.id and e.status in ('confirming','confirmed')) as taken
  from public.game_tournaments t where t.title = '__race_probe__' $LOCK;
insert into public.game_tournament_entries (tournament_id, user_id, status, buy_in_sun, confirmed_at)
select t.id, '$RACER_B'::uuid, 'confirmed', 0, now() from public.game_tournaments t
 where t.title = '__race_probe__'
   and (select count(*) from public.game_tournament_entries e
         where e.tournament_id = t.id and e.status in ('confirming','confirmed')) < t.capacity;
select 'B took a seat too — OVERBOOKED' as verdict;
rollback;
SQL

echo "── session B ──"; cat /tmp/race_b.log
wait $A_PID 2>/dev/null
echo "── session A ──"; cat /tmp/race_a.log

# ─────────────────────────── verdict + cleanup ───────────────────────────
if grep -qi "lock timeout" /tmp/race_b.log; then
  echo "✅ SERIALISED — B blocked on the row lock. The last seat cannot be sold twice."
elif grep -qi "OVERBOOKED" /tmp/race_b.log; then
  echo "🚨 NOT SERIALISED — B took the same last seat. This is the bug, reproduced."
else
  echo "❓ inconclusive — read the logs above."
fi

$SSH "$PSQL" <<'SQL'
-- entries first: the FK to game_tournaments is ON DELETE RESTRICT.
delete from public.game_tournament_entries e using public.game_tournaments t
 where t.id = e.tournament_id and t.title = '__race_probe__';
delete from public.game_tournaments where title = '__race_probe__';
select 'left behind: ' || count(*) from public.game_tournaments where title = '__race_probe__';
SQL
