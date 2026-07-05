-- Multi-chain Phase 1 (2/4): widen address / tx_hash / network columns to fit non-TRON chains.
-- TRON: address 34 (T…, base58), tx_hash 64 (hex).
-- EVM:  address 42 (0x + 40 hex), tx_hash 66 (0x + 64 hex).
-- Solana: address 44 (base58), tx signature 88 (base58).
-- Widening a varchar never truncates existing rows; TRON data is unaffected. No behavior change.
--
-- The admin-only view public.transaction_summary (security_invoker=true, granted to service_role)
-- reads transactions.from_address/to_address/tx_hash/network, so Postgres blocks the ALTER TYPE.
-- We drop it, widen the columns, then recreate it byte-identically (same select, same
-- security_invoker, same grants). Its /1000000.0 (6-decimal) math is unchanged — revisited per-token
-- in a later phase when non-6-decimal tokens (e.g. BSC-USDT@18) go live.

drop view if exists public.transaction_summary;

alter table public.transactions
  alter column from_address type varchar(64),
  alter column to_address   type varchar(64),
  alter column tx_hash      type varchar(128),
  alter column network      type varchar(32);

alter table public.wallets
  alter column deposit_address type varchar(64);

alter table public.withdrawal_requests
  alter column to_address type varchar(64),
  alter column tx_hash    type varchar(128);

-- Note: lottery_winners.tx_hash and prize_claims.tx_hash are already varchar(128);
-- refund_claims.tx_hash is text. No change needed for those.

create view public.transaction_summary with (security_invoker = true) as
 SELECT u.username,
    u.email,
    t.type,
    t.status,
    t.currency,
    t.amount::numeric / 1000000.0 AS amount_usdt,
    t.fee::numeric / 1000000.0 AS fee_usdt,
    t.fee_trx::numeric / 1000000.0 AS fee_trx,
    t.from_address,
    t.to_address,
    t.tx_hash,
    t.network,
    t.note,
    t.balance_before::numeric / 1000000.0 AS balance_before_usdt,
    t.balance_after::numeric / 1000000.0 AS balance_after_usdt,
    t.created_at,
    t.confirmed_at,
    l.title AS lottery_title
   FROM transactions t
     JOIN users u ON u.id = t.user_id
     LEFT JOIN lotteries l ON l.id = t.lottery_id
  ORDER BY t.created_at DESC;

grant all on public.transaction_summary to service_role;
