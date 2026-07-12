-- Make the platform "system" user (id 000...001) PERMANENT.
--
-- Every platform-owned money movement — platform fee, residual sweep, treasury sweep — books its
-- `transactions` row against this system user (so those movements never surface in user-facing feeds).
-- If the row is missing, the fee's DB write fails its FK (transactions_user_id_fkey) even though the
-- on-chain transfer succeeded — which is exactly what happened in the Hermes-1 clean-slate test after
-- P1 wiped `users`: the platform fee went on-chain (23.63 TRX) but left no ledger row.
--
-- This exposes ensure_system_user() and seeds the row now. Idempotent (on conflict do nothing → never
-- clobbers a real edited row). Any future clean-slate that TRUNCATEs `users` must call
--     select public.ensure_system_user();
-- immediately after the wipe to re-create it — add that line to the wipe runbook. public.users has NO FK
-- to auth.users, so this system account needs (and has) no auth row and no password: nobody can log in as
-- it, and its role='admin' is inert (admin capabilities are gated by admin_access, not by this flag).

create or replace function public.ensure_system_user()
returns void
language sql
set search_path = ''  -- pinned; the body fully-qualifies public.users (no search-path hijack)
as $$
    insert into public.users (id, email, username, role, status)
    values ('00000000-0000-0000-0000-000000000001', 'platform_fee', 'system', 'admin', 'active')
    on conflict (id) do nothing;
$$;

comment on function public.ensure_system_user() is
  'Idempotently (re)creates the platform system user 000...001 that platform fee/sweep ledger rows are booked against. Call after any clean-slate users wipe so on-chain fee booking never breaks again.';

select public.ensure_system_user();
