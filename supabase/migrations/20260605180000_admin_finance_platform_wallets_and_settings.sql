-- Admin finance (Phase 1): platform wallet registry + settings.
-- See .lotto_context.md session 26. Sensitive tables: RLS on, service-role only.

-- ── platform_wallets: registry of platform-owned wallets (distinct roles) ──
create table if not exists public.platform_wallets (
  id          uuid primary key default gen_random_uuid(),
  role        text not null check (role in ('platform_fee','gas','cold_external')),
  wallet_id   uuid references public.wallets(id) on delete set null,
  address     varchar not null,
  label       text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  created_by  uuid,
  notes       text
);
-- only one ACTIVE wallet per role
create unique index if not exists platform_wallets_active_role_uidx
  on public.platform_wallets (role) where is_active;
create index if not exists platform_wallets_role_idx on public.platform_wallets (role);

alter table public.platform_wallets enable row level security;

-- ── platform_settings: key/value config (cold wallet, thresholds, rates) ──
create table if not exists public.platform_settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid
);
alter table public.platform_settings enable row level security;

-- ── backfill: the current combined wallet becomes the active GAS wallet ──
insert into public.platform_wallets (role, wallet_id, address, label, is_active, notes)
values (
  'gas',
  '8f3e5877-5e36-4ffa-ac97-c13415cab6f5',
  'TRwDYGQMwdU7kw3bDkqbM6CZbcGHKvfeD2',
  'Primary gas wallet',
  true,
  'Backfilled from PLATFORM_FEE_WALLET_* env. Funds TRX gas for lottery payouts. A separate platform_fee wallet will be generated in Phase 2.'
)
on conflict do nothing;

-- ── seed default settings ──
insert into public.platform_settings (key, value) values
  ('cold_wallet_address',   'null'::jsonb),
  ('sweep_threshold_usdt',  '20000'::jsonb),
  ('sweep_reserve_usdt',    '0'::jsonb),
  ('gas_low_threshold_trx', '50'::jsonb),
  ('trx_usd_rate',          '0.12'::jsonb),
  ('auto_sweep_enabled',    'false'::jsonb),
  ('auto_alert_enabled',    'false'::jsonb)
on conflict (key) do nothing;
