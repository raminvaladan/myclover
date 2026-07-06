-- Native-coin-only Phase 1: make notify_on_transaction() currency-agnostic.
-- BEFORE: `IF NEW.currency != 'USDT' THEN RETURN NEW;` silently DROPPED every non-USDT transaction, and
-- every body/amount was hardcoded to ' USDT' / value/1e6. Under native-coin-only that would mean NO
-- deposit/withdrawal/ticket/prize/refund notification for any TRX/ETH/BNB/POL/SOL settlement.
-- AFTER: label with the tx's own currency (NEW.currency) and scale by the chain's native_decimals
-- (from public.chains), so TRX/SOL/ETH etc. each display correctly. Backward-compatible for USDT/tron_nile
-- (currency='USDT', native_decimals=6 → identical output to before).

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

  -- Per-tx currency + per-chain decimals (native-coin-only).
  v_symbol := coalesce(NEW.currency, 'USDT');
  select native_decimals into v_decimals from public.chains where code = NEW.network;
  v_decimals := coalesce(v_decimals, 6);
  v_amount := round(NEW.amount::numeric / power(10, v_decimals), 6);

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
        v_type  := 'lottery_won'::notification_type;
        v_title := '🏆 Prize Received!';
        v_body  := v_amount::text || ' ' || v_symbol || ' prize has been sent to your wallet.';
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

  -- de-dup by (user, tx_hash, type)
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
      'amount_usdt', v_amount,   -- kept for backward-compat with existing notification-data readers
      'tx_hash', coalesce(NEW.tx_hash, ''),
      'transaction_id', NEW.id::text
    )
  );

  return NEW;
end;
$function$;
