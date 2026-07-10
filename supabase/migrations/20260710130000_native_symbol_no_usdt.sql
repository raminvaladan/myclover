-- Native-coin-only cleanup — stop 'USDT' from being the DB's idea of "the currency".
--
-- The pivot moved settlement to each chain's native coin (TRX on TRON), and the app already writes
-- currency='TRX' on new rows. But FIVE places in the database still hardcoded 'USDT' as the fallback,
-- so any insert that didn't pass a currency explicitly silently produced a USDT row — and the
-- notification trigger then told the user "200.000000 USDT has been added to your wallet."
--
--   1. transactions.currency  DEFAULT 'USDT'                     ← the landmine: a bare insert = USDT
--   2. notify_on_transaction()      coalesce(NEW.currency,'USDT')
--   3. finalize_lottery_ticket()    coalesce(v_currency,'USDT')
--   4. finalize_lottery_tickets()   coalesce(v_currency,'USDT')
--   5. finalize_subscription_payment()  hardcoded 'USDT'         ← INTENTIONALLY LEFT ALONE, see below
--
-- The fix is one network-aware resolver, native_symbol_for(network), used everywhere a symbol was
-- guessed. On TRON it returns 'TRX'; when EVM/Solana are activated it returns ETH/BNB/POL/SOL with no
-- further migration. The column default is dropped and replaced by a BEFORE INSERT trigger, so an
-- insert path that forgets `currency` gets the right coin instead of a wrong one — that is the
-- property we actually want on mainnet launch day.
--
-- NOT touched: finalize_subscription_payment(). The parked Pro flow really does move TRC-20 USDT
-- (SubscriptionPaymentHandler → /transfer/usdt), so 'USDT' there is CORRECT, not a leftover. It is
-- unreachable today (proPaymentEnabled=false). Re-enabling Pro requires a USDT→native rewrite of the
-- handler; relabelling the row to TRX now would make that parked path record a coin it never sent.
--
-- Backfill: the existing USDT rows are development/testnet data (Ramin, 2026-07-10: "دیتای فعلی رو
-- موقع لانچ بالا نمیاریم"). Relabelled, amounts untouched — TRX and TRC-20 USDT are both 6-decimal,
-- so `amount` (base units) and every derived display stay numerically identical.
--
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.

/* ── 1. the resolver ──────────────────────────────────────────────────── */

create or replace function public.native_symbol_for(p_network text)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    (select c.native_symbol from public.chains c
      where c.code = coalesce(p_network, public.active_network_dbvalue())),
    'TRX' -- last-resort: the platform's home chain
  );
$$;

comment on function public.native_symbol_for(text) is
  'Native coin symbol for a network code (TRX/ETH/BNB/POL/SOL). Falls back to the active network, then TRX. Use this anywhere a currency must be guessed — never hardcode a token symbol.';

revoke execute on function public.native_symbol_for(text) from anon;

/* ── 2. the column default (the actual landmine) ──────────────────────── */

alter table public.transactions alter column currency drop default;

-- Any insert that omits currency now gets the network's native coin instead of USDT.
create or replace function public.transactions_fill_currency()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if NEW.currency is null or NEW.currency = '' then
    NEW.currency := public.native_symbol_for(NEW.network);
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_transactions_fill_currency on public.transactions;
create trigger trg_transactions_fill_currency
  before insert on public.transactions
  for each row execute function public.transactions_fill_currency();

/* ── 3. the notification trigger ──────────────────────────────────────── */
-- Same body as before except: v_symbol resolves from the chain, and the payload no longer carries a
-- lying `amount_usdt` key (nothing reads it — verified across webapp/, apps/mobile/, backend*/).

create or replace function public.notify_on_transaction()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare
  v_title    text;
  v_body     text;
  v_type     notification_type;
  v_symbol   text;
  v_decimals int;
  v_amount   numeric;
begin
  if NEW.status != 'completed' then return NEW; end if;
  if NEW.type in ('network_fee', 'creator_fee', 'platform_fee') then return NEW; end if;
  if NEW.user_id is null then return NEW; end if;

  v_symbol := coalesce(NEW.currency, public.native_symbol_for(NEW.network));
  select native_decimals into v_decimals from public.chains where code = NEW.network;
  v_decimals := coalesce(v_decimals, 6);
  v_amount := round(NEW.amount::numeric / power(10::numeric, v_decimals), 6);

  case NEW.type
    when 'deposit' then
      v_type  := 'deposit'::notification_type;
      v_title := '💰 Deposit Received';
      v_body  := v_amount::text || ' ' || v_symbol || ' has been added to your wallet.';

    when 'withdrawal' then
      v_type  := 'withdrawal'::notification_type;
      v_title := '↑ Withdrawal Sent';
      v_body  := v_amount::text || ' ' || v_symbol || ' has been sent from your wallet.';

    when 'ticket_purchase' then
      v_type  := 'ticket_purchased'::notification_type;
      v_title := '🎫 Ticket Purchased';
      v_body  := coalesce(NEW.note, 'You purchased a lottery ticket for ' || v_amount::text || ' ' || v_symbol || '.');

    when 'prize' then
      if NEW.lottery_id is not null then
        -- A lottery prize is announced by the app (DrawService.NotifyLotteryWonAsync) with a richer,
        -- place-aware "🏆 You Won!" message that also states the net amount + the network fee. Skip here
        -- to avoid a double-notify. (A prize row with no lottery_id is a plain wallet credit → deposit.)
        return NEW;
      else
        v_type  := 'deposit'::notification_type;
        v_title := '💰 Deposit Received';
        v_body  := v_amount::text || ' ' || v_symbol || ' has been added to your wallet.';
      end if;

    when 'refund' then
      v_type  := 'lottery_refunded'::notification_type;
      v_title := '↩️ Refund Received';
      v_body  := v_amount::text || ' ' || v_symbol || ' has been refunded to your wallet.';

    else
      return NEW;
  end case;

  if NEW.tx_hash is not null and NEW.tx_hash != '' then
    if exists (
      select 1 from public.notifications
      where user_id = NEW.user_id
        and (data->>'tx_hash') = NEW.tx_hash
        and type = v_type
    ) then
      return NEW;
    end if;
  end if;

  insert into public.notifications (user_id, type, title, body, data)
  values (
    NEW.user_id, v_type, v_title, v_body,
    jsonb_build_object(
      'amount', v_amount,
      'symbol', v_symbol,
      'tx_hash', coalesce(NEW.tx_hash, ''),
      'transaction_id', NEW.id::text
    )
  );

  return NEW;
end;
$function$;

/* ── 4. the two ticket finalizers ─────────────────────────────────────── */
-- Only the currency expression changes: coalesce(v_currency,'USDT') → resolve from the lottery's network.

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

  update public.lottery_tickets set status = 'active', transaction_id = v_tx where id = p_ticket_id;
  update public.lotteries set total_collected = total_collected + p_amount, updated_at = now()
    where id = v_ticket.lottery_id;

  return v_tx;
end;
$function$;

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

  update public.lottery_tickets set status = 'active', transaction_id = v_tx
    where id = any(p_ticket_ids);
  update public.lotteries set total_collected = total_collected + p_amount_total, updated_at = now()
    where id = v_first.lottery_id;

  return v_tx;
end;
$function$;

/* ── 5. backfill the dev/testnet rows ─────────────────────────────────── */
-- Label-only. Amounts are base units and both coins are 6-decimal on TRON, so nothing shifts.
-- Guarded by the literal so re-running is a no-op.

update public.transactions
   set currency = public.native_symbol_for(network)
 where currency = 'USDT';

update public.notifications
   set title = replace(title, 'USDT', 'TRX'),
       body  = replace(body,  'USDT', 'TRX')
 where title like '%USDT%' or body like '%USDT%';

update public.notifications
   set data = jsonb_set(data, '{symbol}', '"TRX"')
 where data->>'symbol' = 'USDT';

-- `amount_usdt` is dead weight (nothing in webapp/, apps/mobile/ or either backend reads it — the
-- similarly named hits are the `subscriptions.price_usdt` COLUMN and the sweep API's response body).
-- Rename rather than drop, so no row silently loses its amount.
update public.notifications
   set data = jsonb_set(data - 'amount_usdt', '{amount}', data->'amount_usdt')
 where data ? 'amount_usdt' and not (data ? 'amount');

update public.notifications
   set data = data - 'amount_usdt'
 where data ? 'amount_usdt';
