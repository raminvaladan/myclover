-- Phase 3 (conventional-lottery redesign) — consolidate the prize double-notify.
--
-- A lottery prize used to notify the winner TWICE: (1) the app-side DrawService.NotifyLotteryWonAsync
-- ("🏆 You Won!", place-aware) and (2) this trigger's generic "🏆 Prize Received!" fired on the prize
-- transaction insert. The trigger's tx_hash dedup never caught the app-side one (it carries no tx_hash),
-- so both landed. In Phase 3 the app-side notification is the canonical one — it now also states the net
-- amount received + the network fee — so the trigger must NOT emit a lottery prize notification.
--
-- Change: in the `prize` branch, when the transaction belongs to a lottery (lottery_id is not null),
-- return early (the app announces it). A `prize`-typed row with NO lottery_id is a plain wallet credit and
-- still surfaces as a "💰 Deposit Received", exactly as before. Every other branch is byte-identical to
-- 20260707100100. Safe to apply before the .NET restart: it only removes a duplicate notification.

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

  v_symbol := coalesce(NEW.currency, 'USDT');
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
      'amount_usdt', v_amount,
      'tx_hash', coalesce(NEW.tx_hash, ''),
      'transaction_id', NEW.id::text
    )
  );

  return NEW;
end;
$function$;
