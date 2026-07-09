-- Creator Access (Phase 1) — schema foundation.
--
-- New policy: a regular user CANNOT host lotteries. To host, they must first become
-- a creator via one of two paths — (1) a >50k-follower social application reviewed by
-- an admin, or (2) an invitation (free or paid-in-TRX) from an established creator.
-- Creators then host 5 lotteries/month (the free "starter" cap) and can raise that cap
-- by buying a native-TRX plan (50 / 200 / 500 / unlimited).
--
-- This migration is PURELY ADDITIVE and safe — no existing behavior changes yet. The
-- gate + quota rewrite and the teardown of the old USDT Pro system land in Phase 2.
--
-- Sensitive tables: RLS on + explicit `no_client_access` deny policy for anon/authenticated
-- (service_role and the Go wallet service bypass RLS). Everything is served via the backend
-- API, mirroring platform_settings / platform_wallets. Satisfies rls_enabled_no_policy.
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.

-- ── users: creator provenance ────────────────────────────────────────────────
alter table public.users
  add column if not exists creator_source text
  check (creator_source in ('application','invite_free','invite_paid','admin','legacy'));
comment on column public.users.creator_source is
  'How the user became a creator: application (path 1) | invite_free | invite_paid (path 2) | admin (manual grant) | legacy (grandfathered pre-policy). NULL = not a creator.';

-- ── creator_plans: tunable package catalog (admin-editable in P6) ─────────────
-- price_usd_monthly is the USD sticker; the buyer is charged the live-rate TRX
-- equivalent at purchase. monthly_lottery_cap NULL = unlimited. `starter` is the free
-- base tier every creator gets (is_purchasable=false).
create table if not exists public.creator_plans (
  id                       uuid primary key default gen_random_uuid(),
  code                     text not null unique,
  name                     text not null,
  monthly_lottery_cap      integer,
  price_usd_monthly        numeric(10,2) not null default 0,
  yearly_discount_percent  numeric(5,2) not null default 0,
  sort_order               integer not null default 0,
  is_active                boolean not null default true,
  is_purchasable           boolean not null default true,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
alter table public.creator_plans enable row level security;
create policy "no_client_access" on public.creator_plans
  for all to anon, authenticated using (false) with check (false);

-- ── creator_applications: path 1 (social-proof application + review queue) ────
create table if not exists public.creator_applications (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references public.users(id) on delete cascade,
  status            text not null default 'draft'
                      check (status in ('draft','submitted','approved','rejected','cancelled')),
  social_platform   text,
  social_handle     text,
  social_url        text,
  follower_count    integer,
  avg_participation text,
  post_url          text,
  screenshot_url    text,
  description       text,
  unique_code       text not null unique,
  code_expires_at   timestamptz not null,
  review_notes      text,
  reject_reason     text,
  reviewed_by       uuid references public.users(id) on delete set null,
  reviewed_at       timestamptz,
  submitted_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
alter table public.creator_applications enable row level security;
create policy "no_client_access" on public.creator_applications
  for all to anon, authenticated using (false) with check (false);
-- at most one open application (draft or submitted) per user
create unique index if not exists creator_applications_open_per_user_uidx
  on public.creator_applications (user_id) where status in ('draft','submitted');
create index if not exists creator_applications_status_idx
  on public.creator_applications (status, created_at desc);
create index if not exists creator_applications_user_idx
  on public.creator_applications (user_id);
create index if not exists creator_applications_reviewed_by_idx
  on public.creator_applications (reviewed_by);

-- ── creator_invitations: path 2 (free grant OR paid-in-TRX invoice) ───────────
-- Targeted by invitee email + referral_code (both must resolve to the same existing
-- user — anti-spam). Free → instant grant. Paid → invoice in the invitee's dashboard;
-- on payment the invitee becomes a creator and 100% of the price (minus the config
-- platform_fee_percent, default 0) is paid out to the inviter.
create table if not exists public.creator_invitations (
  id                    uuid primary key default gen_random_uuid(),
  inviter_id            uuid not null references public.users(id) on delete cascade,
  invitee_id            uuid references public.users(id) on delete set null,
  invitee_email         text not null,
  invitee_referral_code text not null,
  mode                  text not null check (mode in ('free','paid')),
  price_sun             bigint,
  platform_fee_percent  numeric(5,2) not null default 0,
  status                text not null default 'pending'
                          check (status in ('pending','accepted','paid','expired','cancelled')),
  tx_id                 uuid references public.transactions(id) on delete set null,
  payment_attempted_at  timestamptz,
  expires_at            timestamptz not null,
  accepted_at           timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
alter table public.creator_invitations enable row level security;
create policy "no_client_access" on public.creator_invitations
  for all to anon, authenticated using (false) with check (false);
create index if not exists creator_invitations_inviter_idx
  on public.creator_invitations (inviter_id, created_at desc);
create index if not exists creator_invitations_invitee_idx
  on public.creator_invitations (invitee_id);
create index if not exists creator_invitations_status_idx
  on public.creator_invitations (status);
create index if not exists creator_invitations_tx_idx
  on public.creator_invitations (tx_id);
-- one in-flight invite per (inviter → invitee) pair
create unique index if not exists creator_invitations_pending_pair_uidx
  on public.creator_invitations (inviter_id, invitee_id) where status = 'pending';

-- ── creator_subscriptions: active plan a creator bought (native-TRX) ──────────
-- Mirrors the proven phase-3d idempotency shape: a transient 'pending' row + a
-- payment_attempted_at marker + one-pending-per-user + one-active-per-user. The
-- atomic finalize RPC (renewal-stacking) ships in P5 alongside its worker handler.
create table if not exists public.creator_subscriptions (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references public.users(id) on delete cascade,
  plan_code            text not null references public.creator_plans(code),
  status               text not null default 'pending'
                         check (status in ('pending','active','expired','cancelled')),
  billing_period       text not null check (billing_period in ('monthly','yearly')),
  price_sun            bigint not null,
  started_at           timestamptz,
  expires_at           timestamptz,
  tx_id                uuid references public.transactions(id) on delete set null,
  payment_attempted_at timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
alter table public.creator_subscriptions enable row level security;
create policy "no_client_access" on public.creator_subscriptions
  for all to anon, authenticated using (false) with check (false);
create index if not exists creator_subscriptions_user_idx
  on public.creator_subscriptions (user_id);
create index if not exists creator_subscriptions_status_idx
  on public.creator_subscriptions (status, expires_at);
create index if not exists creator_subscriptions_plan_idx
  on public.creator_subscriptions (plan_code);
create index if not exists creator_subscriptions_tx_idx
  on public.creator_subscriptions (tx_id);
create unique index if not exists creator_subscriptions_pending_per_user_uidx
  on public.creator_subscriptions (user_id) where status = 'pending';
create unique index if not exists creator_subscriptions_active_per_user_uidx
  on public.creator_subscriptions (user_id) where status = 'active';
