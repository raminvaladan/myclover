-- Native-coin-only Phase 1: make finalize_lottery_ticket() stamp the ticket-purchase transaction with
-- the LOTTERY's own network + settlement symbol, instead of hardcoding currency='USDT' and
-- network=active_network_dbvalue().
--
--  • currency  ← lotteries.token  (the native symbol going forward; 'USDT' for historical rows)
--  • network   ← lotteries.network (fixes a latent per-network bug: a ticket on lottery X must be
--                stamped with X's network, not the platform's globally-active network)
--
-- Forward-only create-or-replace (never edits the original migration). Backward-compatible: a historical
-- USDT/tron_nile lottery still stamps currency='USDT', network='tron_nile'. The amount scaling is owned by
-- the caller (.NET) per the chain's native_decimals — this RPC only records the value it is given.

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
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ticket   public.lottery_tickets%rowtype;
  v_tx       uuid;
  v_network  text;
  v_currency text;
begin
  select * into v_ticket from public.lottery_tickets where id = p_ticket_id for update;
  if not found then raise exception 'TICKET_NOT_FOUND'; end if;
  if v_ticket.status = 'active' and v_ticket.transaction_id is not null then
    return v_ticket.transaction_id;
  end if;

  -- Resolve the settlement symbol + network from the lottery itself (native-coin-only).
  select l.network, l.token into v_network, v_currency
    from public.lotteries l where l.id = v_ticket.lottery_id;

  insert into public.transactions (
    user_id, wallet_id, type, status, amount, fee, currency, network,
    from_address, to_address, tx_hash, lottery_id, ticket_id, note,
    metadata, balance_before, balance_after, confirmed_at
  ) values (
    v_ticket.user_id, p_wallet_id, 'ticket_purchase', 'completed', p_amount, 0,
    coalesce(v_currency, 'USDT'), coalesce(v_network, public.active_network_dbvalue()),
    p_from, p_to, p_tx_hash, v_ticket.lottery_id, p_ticket_id, p_note,
    jsonb_build_object('lottery_id', v_ticket.lottery_id, 'ticket_number', v_ticket.ticket_number),
    p_balance_before, p_balance_after, now()
  ) returning id into v_tx;

  update public.lottery_tickets set status = 'active', transaction_id = v_tx where id = p_ticket_id;
  update public.lotteries set total_collected = total_collected + p_amount, updated_at = now()
    where id = v_ticket.lottery_id;

  return v_tx;
end;
$function$;
