-- MY CLOVER — tournament fair-play signals for admin. Tournaments Phase 7.
--
-- ══ WHAT A TOURNAMENT-SHAPED REPORT ADDS, AND WHY IT IS NOT THE MATCH ONE ══
--
-- A tournament match IS an ordinary free match, so everything Games Phase 6 built — the dispute
-- queue, the verdicts, `void_game_match` / `award_game_match`, the recovery sweep — already applies to
-- it unchanged, and none of that is rebuilt here. What a bracket adds is a shape a single match does
-- not have: **two accounts can be in the same field.**
--
-- That is the whole difference. Two people sharing an IP in a one-off free match is worth nothing —
-- there is no stake and no standing, so a housemate playing a housemate is just a game. Two accounts
-- sharing an IP inside ONE BRACKET is different in kind: one of them can dump a match to push the
-- other toward a paid place, and the money that pays for it comes out of everybody else's buy-in.
--
-- 🎯 So the signal this reports is not "these two share an IP". It is **"these two share an IP AND
-- the draw put them against each other"** — and, when it did, what happened. A pair that never met is
-- noise an admin should be able to see and dismiss; a pair that met and resolved by WALKOVER is the
-- exact shape of the fraud, because a walkover is how you concede without playing a move anybody can
-- read back in the transcript.
--
-- ⚠️ It flags, it never acts. Sharing an IP is ordinary — a family, a phone tethering two devices, a
-- university, a whole country behind one CGNAT egress. Nothing here voids a match, moves a placement
-- or touches money; a verdict is a human decision, and it goes through the adjudication queue that
-- already exists. An automatic penalty on this signal would punish flatmates far more often than it
-- would catch anybody.
--
-- 🔒 Service-role only, like every other admin RPC over `auth`. `auth.sessions` is not exposed over
-- PostgREST, and it holds an IP and a user-agent for every login on the platform — a function that
-- reads it must never be reachable by `anon` or `authenticated`. See
-- `20260605150000_admin_session_management_rpcs.sql`, whose grants this copies exactly, and the
-- standing rule that CREATE FUNCTION grants EXECUTE to PUBLIC by default.
--
-- Idempotent: `create or replace` plus unconditional grants. Safe to run twice.

create or replace function public.admin_tournament_fair_play(p_tournament uuid)
returns table (
  user_a          uuid,
  user_b          uuid,
  username_a      text,
  username_b      text,
  seed_a          integer,
  seed_b          integer,
  shared_ips      text[],
  shared_agents   integer,
  met             boolean,
  met_round       smallint,
  met_status      text,
  met_winner      uuid,
  met_match_id    uuid
)
language sql
security definer
set search_path = ''
as $$
  with field as (
    -- Confirmed entrants only. A withdrawn or refunded entry never took a seat in the bracket, so a
    -- coincidence involving one is not a signal about this tournament.
    select e.user_id, e.seed, coalesce(nullif(u.username, ''), left(e.user_id::text, 8)) as username
      from public.game_tournament_entries e
      join public.users u on u.id = e.user_id
     where e.tournament_id = p_tournament
       and e.status = 'confirmed'
  ),
  -- One row per (entrant, IP) and (entrant, user-agent). DISTINCT because a person logging in forty
  -- times from one laptop is one device, not forty signals.
  ips as (
    select distinct f.user_id, host(s.ip) as ip
      from field f
      join auth.sessions s on s.user_id = f.user_id
     where s.ip is not null
  ),
  agents as (
    select distinct f.user_id, s.user_agent
      from field f
      join auth.sessions s on s.user_id = f.user_id
     where s.user_agent is not null and s.user_agent <> ''
       -- 🩸 Server-side sessions carry a SYNTHETIC user-agent: this app is server-rendered, so its
       -- SSR refreshes look identical for every user on the platform. Counting those would report
       -- the entire field as sharing a device. `lib/admin/sessions.ts` draws the same line.
       and s.user_agent !~* '^node$|Next\.js|undici|axios|python-requests|Go-http|curl|PostgREST'
  ),
  pairs as (
    select a.user_id as user_a, b.user_id as user_b
      from field a
      join field b on b.user_id > a.user_id      -- each unordered pair exactly once
  ),
  overlap as (
    select p.user_a, p.user_b,
           coalesce((select array_agg(distinct ia.ip order by ia.ip)
                       from ips ia join ips ib on ib.ip = ia.ip
                      where ia.user_id = p.user_a and ib.user_id = p.user_b), '{}') as shared_ips,
           coalesce((select count(distinct aa.user_agent)::int
                       from agents aa join agents ab on ab.user_agent = aa.user_agent
                      where aa.user_id = p.user_a and ab.user_id = p.user_b), 0) as shared_agents
      from pairs p
  )
  select o.user_a, o.user_b,
         fa.username, fb.username,
         fa.seed, fb.seed,
         o.shared_ips,
         o.shared_agents,
         n.id is not null                       as met,
         n.round, n.status, n.winner, n.match_id
    from overlap o
    join field fa on fa.user_id = o.user_a
    join field fb on fb.user_id = o.user_b
    -- Did the draw actually put them against each other? A node names its two players in either
    -- order, so both orientations are checked.
    left join public.game_tournament_matches n
           on n.tournament_id = p_tournament
          and ((n.player_a = o.user_a and n.player_b = o.user_b)
            or (n.player_a = o.user_b and n.player_b = o.user_a))
   where cardinality(o.shared_ips) > 0 or o.shared_agents > 0
   -- The pairs that MET come first, and within those the walkovers — that is the order an admin
   -- wants to read this in, because it is the order of how much the row could actually mean.
   order by (n.id is not null) desc,
            (n.status = 'walkover') desc nulls last,
            cardinality(o.shared_ips) desc,
            fa.seed, fb.seed;
$$;

revoke execute on function public.admin_tournament_fair_play(uuid) from public, anon, authenticated;
grant  execute on function public.admin_tournament_fair_play(uuid) to service_role;

comment on function public.admin_tournament_fair_play(uuid) is
  'Tournaments Phase 7. Entrant pairs in one bracket that share a login IP or a real (non-SSR) '
  'user-agent, and whether the draw put them against each other. A FLAG for an admin to read, never '
  'an action: sharing an IP is ordinary, and a verdict goes through the adjudication queue.';
