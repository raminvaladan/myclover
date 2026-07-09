-- Creator Access (Phase 5) — creator PLAN purchase: atomic finalize for a native-TRX plan purchase,
-- plus an expiring-soon notification marker.
--
-- Mirrors finalize_subscription_payment (phase-3d): the worker's plan-payment handler does the
-- idempotency-marked on-chain transfer (buyer -> platform `pro` wallet, the live-rate TRX equivalent of
-- the plan's USD sticker), then calls this in ONE transaction to record the payment tx + activate the
-- creator_subscriptions row, RENEWAL-STACKING the new duration on any remaining active time and retiring
-- the prior active row so there is always exactly one active subscription. A rolled-back retry never
-- leaves a duplicate tx or a half-activated plan; a redelivery finds the row already 'active' and no-ops.
-- Unlike the paid invite (native-priced), a plan is USD-priced → the buyer pays the live-rate TRX at
-- purchase (oracle). Income routes to the platform `pro` wallet (redesign P6). service_role only.
--
-- Applied to the remote project via the Supabase MCP; tracked here for git parity. See
-- .lotto_context.md — Creator Access.

-- Expiring-soon notification marker: set once by the sweep so a creator isn't nagged every tick. A fresh
-- purchase creates a NEW row with this NULL, so a renewal naturally re-arms the reminder.
alter table public.creator_subscriptions
  add column if not exists expiring_notified_at timestamptz;

create or replace function public.finalize_creator_plan_payment(
  p_subscription_id uuid,
  p_user_id         uuid,
  p_wallet_id       uuid,
  p_tx_hash         text,
  p_amount_sun      bigint,
  p_from            text,
  p_to              text,
  p_balance_before  bigint,
  p_duration_days   int,
  p_network         text,
  p_symbol          text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status      text;
  v_plan        text;
  v_expires     timestamptz;
  v_tx_id       uuid;
  v_base        timestamptz;
  v_new_expires timestamptz;
begin
  -- lock the pending purchase row; idempotency gate (for creator_subscriptions, 'active' == paid)
  select status, plan_code, expires_at into v_status, v_plan, v_expires
    from public.creator_subscriptions where id = p_subscription_id for update;

  if not found then
    return jsonb_build_object('status', 'gone');
  end if;
  if v_status = 'active' then
    return jsonb_build_object('status', 'active', 'expires_at', v_expires);
  end if;
  if v_status <> 'pending' then
    return jsonb_build_object('status', v_status);
  end if;

  -- record the buyer's on-chain payment (one tx per finalize → a rolled-back retry can't dup it).
  -- currency = the chain's native symbol + network so notify_on_transaction renders the correct
  -- "Withdrawal Sent" amount; the app-side handler adds the richer plan-activated notify.
  insert into public.transactions (
    wallet_id, user_id, type, amount, status, currency, network,
    from_address, to_address, tx_hash, note, balance_before, balance_after, confirmed_at
  ) values (
    p_wallet_id, p_user_id, 'withdrawal', p_amount_sun, 'completed', p_symbol, p_network,
    p_from, p_to, p_tx_hash, '⭐ Creator plan — ' || v_plan,
    p_balance_before, p_balance_before - p_amount_sun, now()
  ) returning id into v_tx_id;

  -- renewal stacks on remaining active time, then retire the previous active row(s) FIRST so the
  -- one-active-per-user partial unique index never sees two active rows at once.
  select greatest(now(), coalesce(max(expires_at), now())) into v_base
    from public.creator_subscriptions
    where user_id = p_user_id and status = 'active' and id <> p_subscription_id;

  v_new_expires := v_base + make_interval(days => p_duration_days);

  update public.creator_subscriptions set status = 'cancelled', updated_at = now()
    where user_id = p_user_id and status = 'active' and id <> p_subscription_id;

  update public.creator_subscriptions
    set status = 'active', started_at = now(), expires_at = v_new_expires,
        tx_id = v_tx_id, expiring_notified_at = null, updated_at = now()
    where id = p_subscription_id;

  return jsonb_build_object('status', 'active', 'expires_at', v_new_expires, 'tx_id', v_tx_id);
end;
$$;

revoke all on function public.finalize_creator_plan_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int,text,text) from public;
revoke all on function public.finalize_creator_plan_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int,text,text) from anon;
revoke all on function public.finalize_creator_plan_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int,text,text) from authenticated;
grant execute on function public.finalize_creator_plan_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int,text,text) to service_role;
