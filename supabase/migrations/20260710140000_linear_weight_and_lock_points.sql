-- Step one of the "verifiable weight" change (2026-07-10): make the draw weight LINEAR and lock the
-- points boost at PURCHASE time.
--
-- Why:
--   • The 10% anti-whale cap was an UNVERIFIABLE promise. It clips a user's share of the line, which turns
--     account-splitting (sybil) into a PROFITABLE move — and worst of all, a public verifier can't tell
--     whether ten user_ids are ten people or one. With prize = % of pool and weight = linear-in-tickets,
--     expected return per unit spent is already equal for everyone, so the cap defends nothing while
--     manufacturing a sybil incentive. We disable it (cap = 0 ⇒ purely proportional). The engine code that
--     applies the cap STAYS (draw_settings_snapshot pins cap=10 for older sealed draws, so their public
--     verification keeps reproducing byte-for-byte); only NEW draws go linear.
--   • The points boost STAYS (it's the one force that penalises splitting: fewer points per split account ⇒
--     less boost). But `points` was read LIVE from users.points at SEAL, so it was mutable up to the last
--     moment and not tied to anything a buyer could audit. We now capture the buyer's points onto the ticket
--     at purchase (finalize) so the boost input is immutable and lives in the row the receipt commits to.
--
-- Forward-only: adds a nullable column (old tickets stay NULL ⇒ seal falls back to users.points), recreates
-- the two finalize RPCs (money path) with a single extra assignment each, and flips the live cap to 0.

-- ── 1. lock the points boost at purchase ──────────────────────────────────────────────────────────────
alter table public.lottery_tickets
  add column if not exists points_at_purchase integer;

comment on column public.lottery_tickets.points_at_purchase is
  'The buyer''s loyalty points captured at purchase (finalize) time — the immutable boost input the draw '
  'uses. NULL for tickets bought before 2026-07-10; the seal query falls back to users.points for those.';

-- single-ticket finalize (unchanged except the points capture on activation)
create or replace function public.finalize_lottery_ticket(
  p_ticket_id uuid, p_wallet_id uuid, p_tx_hash text, p_amount bigint,
  p_from text, p_to text, p_note text, p_balance_before bigint, p_balance_after bigint)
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

  select l.network, l.token into v_network, v_currency
    from public.lotteries l where l.id = v_ticket.lottery_id;

  v_network := coalesce(v_network, public.active_network_dbvalue());

  insert into public.transactions (
    user_id, wallet_id, type, status, amount, fee, currency, network,
    from_address, to_address, tx_hash, lottery_id, ticket_id, note,
    metadata, balance_before, balance_after, confirmed_at
  ) values (
    v_ticket.user_id, p_wallet_id, 'ticket_purchase', 'completed', p_amount, 0,
    coalesce(v_currency, public.native_symbol_for(v_network)), v_network,
    p_from, p_to, p_tx_hash, v_ticket.lottery_id, p_ticket_id, p_note,
    jsonb_build_object('lottery_id', v_ticket.lottery_id, 'ticket_number', v_ticket.ticket_number),
    p_balance_before, p_balance_after, now()
  ) returning id into v_tx;

  update public.lottery_tickets
    set status = 'active', transaction_id = v_tx,
        points_at_purchase = coalesce((select points from public.users where id = v_ticket.user_id), 0)
    where id = p_ticket_id;
  update public.lotteries set total_collected = total_collected + p_amount, updated_at = now()
    where id = v_ticket.lottery_id;

  return v_tx;
end;
$function$;

-- multi-ticket finalize (all ids belong to one buyer, v_first.user_id — capture once for the batch)
create or replace function public.finalize_lottery_tickets(
  p_ticket_ids uuid[], p_wallet_id uuid, p_tx_hash text, p_amount_total bigint,
  p_from text, p_to text, p_note text, p_balance_before bigint, p_balance_after bigint)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_first    public.lottery_tickets%rowtype;
  v_tx       uuid;
  v_network  text;
  v_currency text;
  v_count    int;
begin
  perform 1 from public.lottery_tickets where id = any(p_ticket_ids) order by id for update;

  select * into v_first from public.lottery_tickets where id = p_ticket_ids[1];
  if not found then raise exception 'TICKET_NOT_FOUND'; end if;
  if v_first.status = 'active' and v_first.transaction_id is not null then
    return v_first.transaction_id;
  end if;

  select l.network, l.token into v_network, v_currency
    from public.lotteries l where l.id = v_first.lottery_id;

  v_network := coalesce(v_network, public.active_network_dbvalue());

  select count(*) into v_count from public.lottery_tickets where id = any(p_ticket_ids);

  insert into public.transactions (
    user_id, wallet_id, type, status, amount, fee, currency, network,
    from_address, to_address, tx_hash, lottery_id, ticket_id, note,
    metadata, balance_before, balance_after, confirmed_at
  ) values (
    v_first.user_id, p_wallet_id, 'ticket_purchase', 'completed', p_amount_total, 0,
    coalesce(v_currency, public.native_symbol_for(v_network)), v_network,
    p_from, p_to, p_tx_hash, v_first.lottery_id, v_first.id, p_note,
    jsonb_build_object(
      'lottery_id', v_first.lottery_id,
      'ticket_count', v_count,
      'ticket_numbers', (select json_agg(ticket_number order by ticket_number)
                           from public.lottery_tickets where id = any(p_ticket_ids))
    ),
    p_balance_before, p_balance_after, now()
  ) returning id into v_tx;

  update public.lottery_tickets
    set status = 'active', transaction_id = v_tx,
        points_at_purchase = coalesce((select points from public.users where id = v_first.user_id), 0)
    where id = any(p_ticket_ids);
  update public.lotteries set total_collected = total_collected + p_amount_total, updated_at = now()
    where id = v_first.lottery_id;

  return v_tx;
end;
$function$;

-- ── 2. disable the anti-whale cap on the live settings (weight goes linear for new draws) ───────────────
-- jsonb_set preserves the other knobs (boost, half-boost, countdown); only the cap flips to 0.
update public.platform_settings
   set value = jsonb_set(value, '{user_weight_cap_percent}', '0'::jsonb, true),
       updated_at = now()
 where key = 'draw_settings';
