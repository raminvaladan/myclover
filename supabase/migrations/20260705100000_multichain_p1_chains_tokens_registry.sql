-- Multi-chain Phase 1 (1/4): chain + token registries.
-- Foundation for supporting TRON + EVM (BSC/Base/Arbitrum/Polygon) + Solana with USDT/USDC.
-- Only NON-SECRET public metadata lives here; RPC endpoints + API keys stay in the Go
-- wallet-service config.yaml. The ACTIVE network selection stays in platform_settings.current_network.
-- TRON is seeded now; EVM/Solana chains + their tokens are inserted in their own later phases.

create table if not exists public.chains (
  code            text primary key,                                              -- e.g. 'tron_nile','tron_mainnet','bsc_mainnet'
  family          text    not null check (family in ('tron','evm','solana')),
  display_name    text    not null,
  is_testnet      boolean not null default false,
  chain_id        integer,                                                        -- EVM numeric chain id; NULL for tron/solana
  native_symbol   text    not null,                                              -- gas token: TRX / BNB / ETH / POL / SOL
  native_decimals integer not null,
  address_format  text    not null check (address_format in ('tron','evm','solana')),
  confirmations   integer not null default 1,                                     -- blocks to wait before a deposit is final
  explorer_base   text,
  is_active       boolean not null default false,                                -- chain code recognized/available to the platform
  sort_order      integer not null default 100,
  created_at      timestamptz not null default now()
);

comment on table public.chains is 'Registry of supported blockchain networks (multi-chain). Non-secret metadata only; RPC/keys live in the wallet-service config. Active network selection stays in platform_settings.current_network.';

create table if not exists public.tokens (
  chain_code       text    not null references public.chains(code) on update cascade,
  symbol           text    not null,                                             -- USDT / USDC / native gas symbol
  contract_address text,                                                         -- NULL when is_native
  decimals         integer not null,                                             -- 6 (USDT/USDC/TRX) or 18 (BSC-USDT, EVM native) etc.
  is_native        boolean not null default false,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  primary key (chain_code, symbol)
);

comment on table public.tokens is 'Per-(chain,token) registry (stablecoins + native gas). contract_address is NULL when is_native. decimals is authoritative per chain (e.g. USDT is 6 on TRON but 18 on BSC).';

-- Seed TRON (both networks available; the active one is chosen by platform_settings.current_network).
insert into public.chains (code, family, display_name, is_testnet, chain_id, native_symbol, native_decimals, address_format, confirmations, explorer_base, is_active, sort_order)
values
  ('tron_nile',    'tron', 'TRON Nile (Testnet)', true,  null, 'TRX', 6, 'tron', 19, 'https://nile.tronscan.org', true, 10),
  ('tron_mainnet', 'tron', 'TRON',                false, null, 'TRX', 6, 'tron', 19, 'https://tronscan.org',      true, 11)
on conflict (code) do nothing;

insert into public.tokens (chain_code, symbol, contract_address, decimals, is_native, is_active)
values
  ('tron_nile',    'USDT', 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 6, false, true),
  ('tron_mainnet', 'USDT', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 6, false, true),
  ('tron_nile',    'TRX',  null,                                 6, true,  true),
  ('tron_mainnet', 'TRX',  null,                                 6, true,  true)
on conflict (chain_code, symbol) do nothing;

-- RLS: registries are public read (chain names, decimals, public contract addresses); writes via service_role only.
alter table public.chains enable row level security;
alter table public.tokens enable row level security;

drop policy if exists chains_public_read on public.chains;
create policy chains_public_read on public.chains for select using (true);

drop policy if exists tokens_public_read on public.tokens;
create policy tokens_public_read on public.tokens for select using (true);

grant select on public.chains to anon, authenticated;
grant select on public.tokens to anon, authenticated;
