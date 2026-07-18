-- Ticket confirming-lifecycle — Phase 3 (docs/ticket-confirming-lifecycle.md).
--
-- The finalize SPLIT: three functions that replace the current one-shot finalize_lottery_tickets with a
-- two-step (record → confirm) flow mirroring the payout reconciler. Created here INERT — NOTHING calls them
-- yet (Phase 4 wires the reconciler, Phase 5 flips the handler), so this migration is zero behaviour change.
-- finalize_lottery_tickets is deliberately KEPT (Phase 5 stops calling it; Phase 7 retires it).
--
-- Verified against the live DB 2026-07-18: transactions/lottery_tickets column shapes mirror
-- finalize_lottery_tickets exactly; tx_status already has 'confirming'; the money functions are
-- SECURITY DEFINER with EXECUTE revoked from PUBLIC/anon/authenticated and granted only to service_role —
-- these three replicate that ACL so no new SECURITY-DEFINER advisor fires.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) record_confirming_ticket_purchase — the reconciler's WORK ITEM.
--    Same signature as finalize_lottery_tickets so Phase 5 is a drop-in call swap. Marks the batch
--    'confirming', inserts a 'confirming' ticket_purchase tx (confirmed_at null), and does NOT credit
--    total_collected and does NOT stamp points — those wait for confirmation. Idempotent.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.record_confirming_ticket_purchase(
  p_ticket_ids uuid[], p_wallet_id uuid, p_tx_hash text, p_amount_total bigint,
  p_from text, p_to text, p_note text, p_balance_before bigint, p_balance_after bigint)
returns uuid
language plpgsql security definer set search_path to 'public'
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
  -- Idempotency: a redelivery finds the batch already recorded (or already finalized) → return its tx,
  -- never insert a second ledger row. (transaction_id is set the moment record/finalize touches the batch.)
  if v_first.transaction_id is not null then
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
    v_first.user_id, p_wallet_id, 'ticket_purchase', 'confirming', p_amount_total, 0,
    coalesce(v_currency, public.native_symbol_for(v_network)), v_network,
    p_from, p_to, p_tx_hash, v_first.lottery_id, v_first.id, p_note,
    jsonb_build_object(
      'lottery_id', v_first.lottery_id,
      'ticket_count', v_count,
      'ticket_numbers', (select json_agg(ticket_number order by ticket_number)
                           from public.lottery_tickets where id = any(p_ticket_ids))
    ),
    p_balance_before, p_balance_after, null   -- confirmed_at null: the chain has NOT confirmed it yet
  ) returning id into v_tx;

  -- Slots stay held (tickets_sold was bumped at reserve and is untouched here). No total_collected credit,
  -- no points — invariant #1/#3: a confirming ticket is not yet real money.
  update public.lottery_tickets set status = 'confirming', transaction_id = v_tx
    where id = any(p_ticket_ids);

  return v_tx;
end;
$function$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) finalize_confirmed_ticket_purchase — the chain confirmed the transfer. Flip the batch active + credit
--    the pool, EXACTLY ONCE (the FOR UPDATE lock + the 'confirming' precondition serialize concurrent ticks).
--    DR1: only finalize into a still-ACTIVE lottery. A confirming purchase that resolves after the lottery
--    sealed/drew/refunded is an ORPHAN (coin moved, but there is no draw entry) — do NOT credit it; return
--    'lottery_not_active:<status>' so the caller (the Phase 4 reconciler) refunds the buyer instead.
--    Returns: 'finalized' | 'already_finalized' | 'lottery_not_active:<s>' | 'not_found' |
--             'not_ticket_purchase' | 'not_confirming:<s>'.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.finalize_confirmed_ticket_purchase(p_tx_id uuid)
returns text
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_tx             public.transactions%rowtype;
  v_lottery_status public.lottery_status;
begin
  select * into v_tx from public.transactions where id = p_tx_id for update;
  if not found then return 'not_found'; end if;
  if v_tx.type <> 'ticket_purchase' then return 'not_ticket_purchase'; end if;
  if v_tx.status = 'completed'      then return 'already_finalized'; end if;         -- idempotent
  if v_tx.status <> 'confirming'    then return 'not_confirming:' || v_tx.status::text; end if;

  -- Lock the batch (transaction_id links every ticket in it) in id order to match the other functions.
  perform 1 from public.lottery_tickets where transaction_id = p_tx_id order by id for update;

  -- DR1 — the orphan guard. Read the lottery's live status; only an ACTIVE lottery may still absorb money.
  select status into v_lottery_status from public.lotteries where id = v_tx.lottery_id;
  if v_lottery_status is distinct from 'active'::public.lottery_status then
    return 'lottery_not_active:' || coalesce(v_lottery_status::text, 'gone');
  end if;

  -- Flip the batch active + stamp the merit-weight points snapshot (locked at confirmation, well before seal).
  update public.lottery_tickets
    set status = 'active',
        points_at_purchase = coalesce((select points from public.users where id = v_tx.user_id), 0)
    where transaction_id = p_tx_id and status = 'confirming';

  -- Credit the pool exactly once (we hold the tx row lock and verified status='confirming').
  update public.lotteries set total_collected = total_collected + v_tx.amount, updated_at = now()
    where id = v_tx.lottery_id;

  -- Retire the work item.
  update public.transactions set status = 'completed', confirmed_at = now() where id = p_tx_id;

  return 'finalized';
end;
$function$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) release_reverted_ticket_purchase — the chain REVERTED the transfer. The buyer's coin never left their
--    custodial wallet, so charge nobody: delete the confirming batch and fail the ledger row.
--    DR2: release_lottery_tickets only decrements tickets_sold for the 'reserved' rows it deletes, so a
--    reverted CONFIRMING batch must give back its held slots HERE — else tickets_sold stays inflated forever
--    (false SOLD_OUT / wrong target math). Idempotent (guarded on the tx still being 'confirming').
--    Returns: 'released:<n>' | 'already_released' | 'not_found' | 'not_ticket_purchase' | 'not_confirming:<s>'.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.release_reverted_ticket_purchase(p_tx_id uuid)
returns text
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_tx         public.transactions%rowtype;
  v_lottery_id uuid;
  v_deleted    int;
begin
  select * into v_tx from public.transactions where id = p_tx_id for update;
  if not found then return 'not_found'; end if;
  if v_tx.type <> 'ticket_purchase' then return 'not_ticket_purchase'; end if;
  if v_tx.status = 'failed'         then return 'already_released'; end if;          -- idempotent
  if v_tx.status <> 'confirming'    then return 'not_confirming:' || v_tx.status::text; end if;

  v_lottery_id := v_tx.lottery_id;

  perform 1 from public.lottery_tickets where transaction_id = p_tx_id order by id for update;

  -- Fail the ledger row and DROP its ticket_id anchor BEFORE deleting the tickets: transactions.ticket_id
  -- FK-references the batch's anchor ticket, so the DELETE is blocked while the tx still points at one of
  -- them. (A reserved batch has no such tx row, which is why release_lottery_tickets never hit this.) No
  -- total_collected is touched (it was never credited); the buyer was never charged (coin never moved).
  update public.transactions set status = 'failed', confirmed_at = null, ticket_id = null where id = p_tx_id;

  with del as (
    delete from public.lottery_tickets where transaction_id = p_tx_id and status = 'confirming'
      returning 1
  )
  select count(*) into v_deleted from del;

  -- DR2: give back the held slots that reserve counted and record never released.
  if v_deleted > 0 and v_lottery_id is not null then
    update public.lotteries
      set tickets_sold = greatest(0, tickets_sold - v_deleted), updated_at = now()
      where id = v_lottery_id;
  end if;

  return 'released:' || v_deleted::text;
end;
$function$;

-- Mirror the money-function ACL exactly: no PUBLIC/anon/authenticated EXECUTE (they must never be callable
-- via PostgREST), only the owner (postgres) and service_role — the backend's connection role. NOTE the
-- explicit anon/authenticated revoke: Supabase's default privileges auto-GRANT EXECUTE on new public
-- functions to anon+authenticated, and `revoke … from public` does NOT undo those role-specific grants —
-- so a bare `from public` leaves the functions anon-callable (a SECURITY DEFINER advisor WARN). Verified
-- against the live DB: the final ACL is `postgres=X | service_role=X`, identical to finalize_lottery_tickets.
revoke all on function public.record_confirming_ticket_purchase(uuid[], uuid, text, bigint, text, text, text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.finalize_confirmed_ticket_purchase(uuid) from public, anon, authenticated;
revoke all on function public.release_reverted_ticket_purchase(uuid) from public, anon, authenticated;
grant execute on function public.record_confirming_ticket_purchase(uuid[], uuid, text, bigint, text, text, text, bigint, bigint) to service_role;
grant execute on function public.finalize_confirmed_ticket_purchase(uuid) to service_role;
grant execute on function public.release_reverted_ticket_purchase(uuid) to service_role;
