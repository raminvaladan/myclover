-- Phase 1 (Live Glass Draw) — provably-fair draw foundation.
-- ADDITIVE + idempotent. The LIVE draw path is unchanged until Phase 2 wires the seal/reveal
-- lifecycle onto these columns/tables; this migration only prepares the schema + config.

-- (1) Seal + public-randomness-beacon fields on the lottery. Set at seal, revealed at draw:
--   draw_commitment   = SHA256(server_seed)  — published BEFORE the beacon block exists (a commitment)
--   server_seed       = the revealed secret   — NULL until the draw completes; NEVER exposed early
--   master_seed       = SHA256(server_seed | block_hash | participants_hash) — drives every pick
--   participants_hash = SHA256 of the frozen, canonical entry list — commits who is in + their points
--   beacon_*          = the future chain block whose hash seeds the draw (unpredictable at seal time)
--   draw_scheduled_at = when the live draw fires (seal time + countdown)
alter table public.lotteries
  add column if not exists sealed_at            timestamptz,
  add column if not exists draw_scheduled_at    timestamptz,
  add column if not exists draw_commitment      text,
  add column if not exists server_seed          text,
  add column if not exists master_seed          text,
  add column if not exists participants_hash    text,
  add column if not exists beacon_network       text,
  add column if not exists beacon_block_height  bigint,
  add column if not exists beacon_block_hash    text;

-- (2) The frozen weighted "line": one row per active ticket at seal time, with the resolved weight
-- (base + capped points boost + per-user cap). Lets the draw AND the public verifier reproduce the
-- exact intervals. `seq` is the canonical order (by ticket_code) the intervals are laid out in.
create table if not exists public.lottery_draw_entries (
  id           uuid primary key default gen_random_uuid(),
  lottery_id   uuid not null references public.lotteries(id) on delete cascade,
  ticket_id    uuid not null references public.lottery_tickets(id) on delete cascade,
  user_id      uuid not null,
  ticket_code  text,
  points       integer not null default 0,
  weight       numeric not null,
  seq          integer not null,
  created_at   timestamptz not null default now(),
  unique (lottery_id, ticket_id)
);
create index if not exists idx_draw_entries_lottery on public.lottery_draw_entries(lottery_id, seq);

-- (3) The deterministic per-place transcript: the winning number Rk, the total weight it was drawn
-- against, the digit width for the reveal, and who won. Reproducible from server_seed + block hash +
-- the frozen entries; this is the stored result the admin audit + the public verifier read.
create table if not exists public.lottery_draw_transcript (
  id                 uuid primary key default gen_random_uuid(),
  lottery_id         uuid not null references public.lotteries(id) on delete cascade,
  place              integer not null,
  winning_number     numeric not null,
  total_weight       numeric not null,
  digit_width        integer not null,
  winner_user_id     uuid not null,
  winner_ticket_id   uuid not null,
  winner_ticket_code text,
  winner_weight      numeric not null,
  created_at         timestamptz not null default now(),
  unique (lottery_id, place)
);

-- (4) The realtime show event log (the paced reveal). Written by the Phase 3 broadcaster; kept so
-- late joiners + replays render the EXACT same show. Append-only, ordered by seq.
create table if not exists public.lottery_draw_events (
  id          uuid primary key default gen_random_uuid(),
  lottery_id  uuid not null references public.lotteries(id) on delete cascade,
  seq         integer not null,
  type        text not null,
  payload     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  unique (lottery_id, seq)
);
create index if not exists idx_draw_events_lottery on public.lottery_draw_events(lottery_id, seq);

-- RLS: the transcript + the show event log are PUBLIC by design (provably fair → anyone may read the
-- result and replay the show). The backend writes them via the service role (which bypasses RLS).
-- The raw entry line stays service-role-only for now (it carries per-ticket owner + points); a curated
-- public verifier endpoint is added in Phase 5.
alter table public.lottery_draw_entries    enable row level security;
alter table public.lottery_draw_transcript enable row level security;
alter table public.lottery_draw_events     enable row level security;

drop policy if exists "draw_transcript public read" on public.lottery_draw_transcript;
create policy "draw_transcript public read" on public.lottery_draw_transcript for select using (true);

drop policy if exists "draw_events public read" on public.lottery_draw_events;
create policy "draw_events public read" on public.lottery_draw_events for select using (true);

-- (5) Tunable knobs — one jsonb blob (mirrors the comment_moderation pattern), admin-editable in
-- Phase 6 so the config can be changed later without a redeploy.
--   points_boost_max        — max points multiplier for a single ticket's weight (2 = up to 2×)
--   points_half_boost       — points at which HALF the boost is reached (saturating curve)
--   user_weight_cap_percent — no single user may exceed this share of the line (anti-whale)
--   countdown_seconds       — the pre-draw live countdown after a lottery seals
insert into public.platform_settings (key, value)
values ('draw_settings', jsonb_build_object(
    'points_boost_max',        2,
    'points_half_boost',       200,
    'user_weight_cap_percent', 10,
    'countdown_seconds',       300
))
on conflict (key) do nothing;
