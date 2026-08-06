-- The founding-creator channel directory, and the weekly roundup the bot publishes from it.
--
-- Two jobs, one table. The first is bookkeeping the admin cannot do in their head: the founding-creator
-- offer is capped at five per country, and by the twentieth application nobody remembers whether Turkey
-- is at three or at five. The second is the post itself — the channel announced that approved founders
-- get listed publicly, and this is the list.
--
-- The directory is ADMIN DATA, not user data: the browser never reads it. Everything the public ever
-- sees is the composed Telegram post, so this table is closed to the browser roles entirely rather than
-- column-granted. See the grants block for why that is not the same as "no policy".
--
-- Replayable: CREATE IF NOT EXISTS + ON CONFLICT DO NOTHING throughout.

-- ── 1) the directory ────────────────────────────────────────────────────────────
create table if not exists public.social_channels (
  id            uuid primary key default gen_random_uuid(),
  -- The public t.me link. This is what gets published, so it is the one field with no null.
  url           text        not null,
  -- Display name for the post. Kept as its own column rather than scraped from the URL: a channel's
  -- handle and its actual name are different strings, and the post should carry the readable one.
  title         text        not null,
  -- ISO 3166-1 alpha-2, matching users.country and webapp/lib/countries.ts. The five-per-country cap
  -- is counted on this, so it is NOT NULL and constrained — a row with a typo'd country silently
  -- stops counting toward the cap it was meant to enforce.
  country_code  text        not null,
  -- Internal only. Never published — a place for "verified 12k members, ERR 22%" so the next admin
  -- reviewing this country's quota can see what the last one checked.
  note          text,
  -- Off, not deleted: a founder who goes quiet should drop out of the post without losing their slot
  -- in the country count until an admin decides otherwise.
  is_active     boolean     not null default true,
  -- Ordering within a country. Lower first; ties fall back to created_at.
  sort_order    int         not null default 0,
  added_by      uuid        references public.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  constraint social_channels_country_ck check (country_code ~ '^[A-Z]{2}$'),
  constraint social_channels_url_ck     check (url ~* '^https?://(t\.me|telegram\.me)/')
);

-- One row per channel. Case-insensitive, because t.me/MyChannel and t.me/mychannel are the same
-- channel and listing it twice in the post reads as carelessness.
create unique index if not exists social_channels_url_uidx
  on public.social_channels (lower(url));

-- The cap query — "how many active in this country?" — runs on every admin page load.
create index if not exists social_channels_country_idx
  on public.social_channels (country_code) where is_active;

comment on table public.social_channels is
  'Approved founding-creator channels: the source of the weekly Telegram roundup and of the per-country cap count.';

-- ── 2) the schedule ─────────────────────────────────────────────────────────────
-- Ships DISABLED. The roundup goes to a channel with thousands of real subscribers, and an automation
-- that starts posting the moment a migration lands is one nobody chose to run. The admin turns it on
-- after adding channels and reading the preview.
insert into public.platform_settings (key, value)
values ('social_directory',
        '{"enabled": false, "interval_days": 7, "last_posted_at": null}'::jsonb)
on conflict (key) do nothing;

-- ── 3) grants ───────────────────────────────────────────────────────────────────
-- REVOKE first and unconditionally. A new table in `public` on this stack is never born empty-handed:
-- ALTER DEFAULT PRIVILEGES grants ALL on new tables to anon/authenticated/service_role, so the grant
-- exists whether or not this migration writes one. Assume it is there and take it away.
revoke all on public.social_channels from public, anon, authenticated;
grant  all on public.social_channels to service_role;

-- Deliberately NO grant to `authenticated`, not even column-scoped SELECT. Every other admin table
-- gets a read grant because some page renders it; this one has no browser reader at all — the admin
-- panel reads it server-side with the service-role client, and the public sees only the composed post.
-- Granting a read "just in case" would publish which channels are pending against which country quota.

alter table public.social_channels enable row level security;
-- No policy, on purpose: RLS with zero policies denies every non-service role outright, which is the
-- intended posture. service_role bypasses RLS, so the admin layer is unaffected.
