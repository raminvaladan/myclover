-- Groups the bot administers, and the switch that lets it tidy their service messages.
--
-- Telegram has no setting for this. "Someone joined the group" is a service message the client writes
-- into the history, and the only way to be rid of it is for an admin to delete it — so a bot with delete
-- rights does it the moment it appears. That requires the bot to RECEIVE updates, which until now it
-- never did.
--
-- The receiving is done by long polling from the worker, NOT by a webhook. The distinction is the whole
-- security argument: a webhook is a public inbound endpoint that anyone can POST to and that must
-- authenticate every caller, while polling is the worker making the same kind of outbound request it
-- already makes. Nothing new listens. The platform's "Telegram cannot reach in" property survives.
--
-- Replayable: CREATE IF NOT EXISTS + ON CONFLICT DO NOTHING.

-- ── 1) the groups ───────────────────────────────────────────────────────────────
create table if not exists public.telegram_groups (
  -- Telegram's own chat id, negative and beyond int range for a supergroup — bigint, not int.
  chat_id       bigint      primary key,
  title         text,
  -- "administrator", "member", "left", "kicked" — refreshed whenever Telegram tells us it changed, so
  -- the panel can say "the bot was removed from this group" instead of silently doing nothing.
  bot_status    text,
  -- OFF by default. Deleting other people's messages is not something a group should start doing
  -- because a bot was added to it; an admin turns it on per group.
  cleanup_joins boolean     not null default false,
  discovered_at timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.telegram_groups is
  'Telegram groups the bot has been added to, and whether it should delete their join/leave service messages.';

-- ── 2) where the poller keeps its place in the update stream ────────────────────
-- The offset MUST survive a worker restart. Without it a restart either replays updates already handled
-- (harmless here, but it would re-delete nothing and log noise) or, worse, silently skips the window.
insert into public.platform_settings (key, value)
values ('telegram_updates', '{"enabled": false, "offset": 0}'::jsonb)
on conflict (key) do nothing;

-- ── 3) grants ───────────────────────────────────────────────────────────────────
-- Same posture as social_channels: admin data with no browser reader at all. REVOKE first regardless of
-- what this migration granted — ALTER DEFAULT PRIVILEGES on this stack hands new tables to anon and
-- authenticated whether or not anyone asked.
revoke all on public.telegram_groups from public, anon, authenticated;
grant  all on public.telegram_groups to service_role;

alter table public.telegram_groups enable row level security;
-- No policy: RLS with zero policies denies every non-service role. service_role bypasses it.
