-- Multi-chain Phase 1 (4/4): stamp the settlement chain+token onto lotteries and platform_wallets.
-- Each lottery settles on exactly one (network, token); each platform wallet lives on one network.
-- Backfill is DATA-DRIVEN from the real wallet the row points at (NOT from
-- platform_settings.current_network, which is currently out of sync with the actual on-chain data).
-- All existing wallets are tron_nile, so existing rows resolve to tron_nile / USDT.

-- ── lotteries: settlement network + token ────────────────────────────────────────────────────────
alter table public.lotteries add column if not exists network varchar(32);
alter table public.lotteries add column if not exists token   varchar(10);

update public.lotteries l
   set network = w.network
  from public.wallets w
 where l.lottery_wallet_id = w.id and l.network is null;

update public.lotteries set network = 'tron_nile' where network is null;   -- drafts with no wallet yet
update public.lotteries set token   = 'USDT'      where token   is null;

alter table public.lotteries alter column network set default 'tron_nile';
alter table public.lotteries alter column token   set default 'USDT';
alter table public.lotteries alter column network set not null;
alter table public.lotteries alter column token   set not null;

alter table public.lotteries
  add constraint lotteries_network_fk foreign key (network) references public.chains(code) on update cascade;

-- ── platform_wallets: which network this treasury wallet is on ─────────────────────────────────────
alter table public.platform_wallets add column if not exists network varchar(32);

update public.platform_wallets pw
   set network = w.network
  from public.wallets w
 where pw.wallet_id = w.id and pw.network is null;

update public.platform_wallets set network = 'tron_nile' where network is null;

alter table public.platform_wallets alter column network set default 'tron_nile';
alter table public.platform_wallets alter column network set not null;

alter table public.platform_wallets
  add constraint platform_wallets_network_fk foreign key (network) references public.chains(code) on update cascade;

-- One ACTIVE wallet per (role, network) instead of per role — so each chain can have its own
-- platform_fee / gas / cold wallet once EVM & Solana rails land.
drop index if exists public.platform_wallets_active_role_uidx;
create unique index platform_wallets_active_role_network_uidx
  on public.platform_wallets (role, network) where is_active;
