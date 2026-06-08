-- Phase 3d — Pro subscription purchase via the async on-chain queue.
--
-- Mirrors the Phase 3c ticket flow: the request reserves a `pending` subscription row and
-- enqueues a `subscription_payment` job; the worker does the gas top-up + USDT transfer +
-- finalize OFF the request path. This removes the last user-facing in-request setTimeout
-- sleep (the gas-settle wait in purchasePro) and frees the request worker under load.
--
-- Safety (R1/R2): no money moves without a matching record, and a buyer is never charged
-- twice — even on a double-click or an at-least-once queue redelivery.

-- 1) Allow a transient 'pending' state for a reserved-but-unpaid purchase.
alter table public.subscriptions drop constraint if exists subscriptions_status_check;
alter table public.subscriptions add constraint subscriptions_status_check
  check (status = any (array['pending'::text, 'active'::text, 'expired'::text, 'cancelled'::text]));

-- 2) Idempotency marker — set right BEFORE the worker attempts the USDT transfer. On a retry
-- a 'pending' row with this set means the transfer may have gone through, so the worker must
-- NOT re-pay (→ reconcile), matching the Phase 1/3b/3c "attempt marker" rule.
alter table public.subscriptions
  add column if not exists payment_attempted_at timestamptz;

-- 3) Concurrency gate: at most one in-flight (pending) purchase per user. A double-click or
-- concurrent POST now fails cleanly on insert instead of charging twice — the old
-- synchronous purchasePro had no such guard.
create unique index if not exists uniq_subscription_pending_per_user
  on public.subscriptions (user_id) where status = 'pending';

-- 4) Atomic finalize — records the payment tx and activates the subscription in ONE
-- transaction, so a rolled-back retry never leaves a duplicate tx or a half-activated plan.
-- A renewal stacks the new days on any remaining active time, then supersedes the previous
-- active row (so there is always exactly one active subscription, and polling the pending
-- id reflects success). service_role only — the NestJS worker calls it via PostgREST RPC.
create or replace function public.finalize_subscription_payment(
  p_subscription_id uuid,
  p_user_id uuid,
  p_wallet_id uuid,
  p_tx_hash text,
  p_amount_sun bigint,
  p_from text,
  p_to text,
  p_balance_before bigint,
  p_duration_days int
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_expires timestamptz;
  v_tx_id uuid;
  v_base timestamptz;
  v_new_expires timestamptz;
begin
  -- lock the pending payment row; idempotency gate
  select status, expires_at into v_status, v_expires
    from public.subscriptions where id = p_subscription_id for update;

  if not found then
    return jsonb_build_object('status', 'gone');
  end if;
  if v_status = 'active' then
    return jsonb_build_object('status', 'active', 'expires_at', v_expires);
  end if;
  if v_status <> 'pending' then
    return jsonb_build_object('status', v_status);
  end if;

  -- record the on-chain payment (one tx per finalize; the whole fn is one tx → a retry that
  -- rolls back can never leave a duplicate/dangling tx row)
  insert into public.transactions (
    wallet_id, user_id, type, amount, status, currency, network,
    from_address, to_address, tx_hash, note, balance_before, balance_after, confirmed_at
  ) values (
    p_wallet_id, p_user_id, 'withdrawal', p_amount_sun, 'completed', 'USDT', 'tron_nile',
    p_from, p_to, p_tx_hash, '⭐ Pro Subscription — 30 days',
    p_balance_before, p_balance_before - p_amount_sun, now()
  ) returning id into v_tx_id;

  -- renewal stacks on remaining active time, then retire the previous active row(s)
  select greatest(now(), coalesce(max(expires_at), now())) into v_base
    from public.subscriptions
    where user_id = p_user_id and status = 'active' and id <> p_subscription_id;

  v_new_expires := v_base + make_interval(days => p_duration_days);

  update public.subscriptions set status = 'cancelled'
    where user_id = p_user_id and status = 'active' and id <> p_subscription_id;

  update public.subscriptions
    set status = 'active', started_at = now(), expires_at = v_new_expires, tx_id = v_tx_id
    where id = p_subscription_id;

  return jsonb_build_object('status', 'active', 'expires_at', v_new_expires, 'tx_id', v_tx_id);
end;
$$;

revoke all on function public.finalize_subscription_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int) from public;
revoke all on function public.finalize_subscription_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int) from anon;
revoke all on function public.finalize_subscription_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int) from authenticated;
grant execute on function public.finalize_subscription_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int) to service_role;
