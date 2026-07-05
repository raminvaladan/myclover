-- Multi-chain Phase 1 (3/4): convert wallets.network from the TRON-only enum to varchar.
-- The wallet_network enum (tron_mainnet|tron_nile) cannot represent EVM/Solana networks.
-- We switch the column to varchar(32) and enforce integrity via a FK to the new chains registry
-- instead of the enum. The wallet_network enum TYPE is intentionally left in place (now unused) to
-- avoid touching any dependent signatures; it can be dropped in a later cleanup.
--
-- Verified beforehand: no view, function, rule, or RLS policy depends on wallets.network's enum type,
-- so the type change is safe. The wallets_user_network_unique partial index is rebuilt automatically.

alter table public.wallets alter column network drop default;
alter table public.wallets alter column network type varchar(32) using network::text;
alter table public.wallets alter column network set default 'tron_nile';

alter table public.wallets
  add constraint wallets_network_fk foreign key (network) references public.chains(code) on update cascade;
