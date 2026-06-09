-- MY CLOVER — Network switcher Phase 2: stamp the ACTIVE network on money rows.
--
-- Until now the on-chain RPCs hardcoded 'tron_nile'. This adds a single SQL helper,
-- public.active_network_dbvalue(), that resolves the platform's active network from the
-- same source of truth the webapp + backend read (platform_settings.current_network),
-- and rewires the two money-writing RPCs to stamp transactions.network with it.
--
-- NON-DESTRUCTIVE / ADDITIVE: the flag defaults to 'nile', so the helper returns
-- 'tron_nile' today and these functions behave EXACTLY as before. Only after an admin
-- deliberately flips to mainnet on /admin/network do new rows get stamped 'tron_mainnet'.
-- Existing testnet rows are never touched.

-- ── helper: active network → the value stored on transactions.network / wallets.network ──
create or replace function public.active_network_dbvalue()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when coalesce(
      (select value #>> '{}' from public.platform_settings where key = 'current_network'),
      'nile'
    ) = 'mainnet'
    then 'tron_mainnet'
    else 'tron_nile'
  end;
$$;

-- service_role only — keep it off the anon/authenticated API surface (and out of the
-- SECURITY DEFINER advisor findings). The finalize_* functions below run as their owner,
-- so they can call it regardless of these grants.
revoke all on function public.active_network_dbvalue() from public, anon, authenticated;
grant execute on function public.active_network_dbvalue() to service_role;

-- ── FINALIZE ticket purchase — now stamps the active network ──────────────────────────
create or replace function public.finalize_lottery_ticket(
  p_ticket_id uuid,
  p_wallet_id uuid,
  p_tx_hash text,
  p_amount bigint,
  p_from text,
  p_to text,
  p_note text,
  p_balance_before bigint,
  p_balance_after bigint
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket public.lottery_tickets%rowtype;
  v_tx     uuid;
begin
  select * into v_ticket from public.lottery_tickets where id = p_ticket_id for update;
  if not found then raise exception 'TICKET_NOT_FOUND'; end if;
  -- idempotent: a re-issued finalize returns the existing transaction
  if v_ticket.status = 'active' and v_ticket.transaction_id is not null then
    return v_ticket.transaction_id;
  end if;

  insert into public.transactions (
    user_id, wallet_id, type, status, amount, fee, currency, network,
    from_address, to_address, tx_hash, lottery_id, ticket_id, note,
    metadata, balance_before, balance_after, confirmed_at
  ) values (
    v_ticket.user_id, p_wallet_id, 'ticket_purchase', 'completed', p_amount, 0, 'USDT', public.active_network_dbvalue(),
    p_from, p_to, p_tx_hash, v_ticket.lottery_id, p_ticket_id, p_note,
    jsonb_build_object('lottery_id', v_ticket.lottery_id, 'ticket_number', v_ticket.ticket_number),
    p_balance_before, p_balance_after, now()
  ) returning id into v_tx;

  update public.lottery_tickets set status = 'active', transaction_id = v_tx where id = p_ticket_id;
  update public.lotteries set total_collected = total_collected + p_amount, updated_at = now()
    where id = v_ticket.lottery_id;

  return v_tx;
end;
$$;

-- ── FINALIZE Pro subscription payment — now stamps the active network ─────────────────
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
    p_wallet_id, p_user_id, 'withdrawal', p_amount_sun, 'completed', 'USDT', public.active_network_dbvalue(),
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

-- grants are preserved across CREATE OR REPLACE; reassert for clarity/idempotency.
revoke all on function public.finalize_lottery_ticket(uuid, uuid, text, bigint, text, text, text, bigint, bigint) from public, anon, authenticated;
grant execute on function public.finalize_lottery_ticket(uuid, uuid, text, bigint, text, text, text, bigint, bigint) to service_role;
revoke all on function public.finalize_subscription_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int) from public, anon, authenticated;
grant execute on function public.finalize_subscription_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,int) to service_role;
