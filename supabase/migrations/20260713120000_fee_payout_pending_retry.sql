-- Fee payouts get the SAME pending+retry safety net as prize payouts.
--
-- Before this, a platform/creator fee that failed its on-chain transfer during the draw was only logged
-- (DrawService caught → LogError), so a transient wallet-service/TronGrid hiccup STRANDED the whole fee in
-- the lottery wallet with no record and no way to drain it (the Hermes-1 incident: 24.53 TRX stuck because
-- the creator fee's /transfer/trx returned "missing txID" on a rapid 4th transfer). Prizes never had this
-- problem — a failed prize is recorded as a pending `prize_claims` row and retried. This table gives fees
-- the mirror-image treatment: on failure the draw records a pending `fee_claims` row + an admin alert, and
-- DrawService.RetryPendingFeePayoutsAsync (driven by the LotteryDrawScheduler tick + the admin
-- retry-payouts button) drains it once the wallet service / a wallet is available again. The lottery wallet
-- keeps the money meanwhile (the residual sweep already excludes it, being a real owed amount), so a
-- completed lottery ends at ~0 balance instead of holding a whole fee.
--
-- Mirrors public.prize_claims: server-writes-only, one row per (lottery, fee_type), status machine
-- pending → claiming → paid. Written by the .NET backend over its service_role connection (which bypasses
-- RLS); RLS is enabled with service_role-scoped policies (identical to prize_claims) so no anon/authenticated
-- client can ever read or write it — fees are platform-internal, never user-facing.

create table if not exists public.fee_claims (
    id                uuid primary key default gen_random_uuid(),
    lottery_id        uuid not null references public.lotteries(id) on delete cascade,
    fee_type          text not null check (fee_type in ('platform_fee', 'creator_fee')),
    -- system user (000...001) for platform_fee, the creator for creator_fee. The actual paying wallet is
    -- re-resolved at retry time (the ACTIVE platform_fee treasury wallet / the creator's current wallet on
    -- the lottery's network), so a wallet rotation between draw and retry can't misdirect the funds.
    recipient_user_id uuid not null references public.users(id),
    amount            bigint not null check (amount >= 0),  -- GROSS fee, native smallest-units (pre fee-reserve)
    network           text not null,
    token             text not null,
    status            text not null default 'pending' check (status in ('pending', 'claiming', 'paid')),
    tx_hash           text,
    attempts          integer not null default 0,
    last_error        text,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now(),
    unique (lottery_id, fee_type)
);

-- The scheduler drains by "any lottery with a pending fee" — keep that probe index-only.
create index if not exists idx_fee_claims_pending on public.fee_claims (lottery_id) where status = 'pending';

alter table public.fee_claims enable row level security;

-- service_role only (mirrors prize_claims_insert_service / prize_claims_update_service). No policy for
-- anon/authenticated ⇒ PostgREST denies them entirely. The backend's direct service_role connection is
-- unaffected (BYPASSRLS), the same way it already reads/writes prize_claims.
create policy fee_claims_select_service on public.fee_claims for select to service_role using (true);
create policy fee_claims_insert_service on public.fee_claims for insert to service_role with check (true);
create policy fee_claims_update_service on public.fee_claims for update to service_role using (true) with check (true);

comment on table public.fee_claims is
  'Pending/retry ledger for platform & creator FEE payouts that failed their on-chain transfer during a draw. Mirrors prize_claims. Drained by DrawService.RetryPendingFeePayoutsAsync (scheduler + admin). Server-only (service_role).';
