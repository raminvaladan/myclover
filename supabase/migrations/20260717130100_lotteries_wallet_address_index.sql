-- Phase 3 — finding #24, the half that lives in the database.
--
-- /api/lottery-wallet is unauthenticated and took ANY string as an address, using it as a cache key
-- and as the key to ~2 upstream calls onto the key-holding signer. The route now refuses to do any of
-- that until it has confirmed the address really is a lottery's wallet:
--
--     select id from lotteries where lottery_wallet_address = $1 limit 1
--
-- That guard runs before the expensive work, on an endpoint a stranger can call — which makes it a hot
-- path by construction. `lotteries` is indexed on lottery_wallet_ID, not on the ADDRESS, so without
-- this index the guard would be a sequential scan per request: a cheaper DoS than the one it closes,
-- and one that lands on the database instead of the web tier. A guard on an unindexed column is not a
-- guard, it is a new target.
--
-- Partial: rows with no wallet yet (drafts) can never match a lookup for a real address, so they only
-- cost index size.
create index if not exists idx_lotteries_wallet_address
  on public.lotteries (lottery_wallet_address)
  where lottery_wallet_address is not null;
