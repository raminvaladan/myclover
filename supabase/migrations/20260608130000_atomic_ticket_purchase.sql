-- Phase 1 — Atomic ticket purchase (reserve -> pay -> finalize / release).
--
-- Fixes (audit R1+R2): the old flow transferred USDT on-chain BEFORE inserting the
-- ticket/transaction and bumped tickets_sold/total_collected with a non-atomic
-- read-modify-write. Under failure or concurrency that caused "paid but no ticket",
-- duplicate ticket numbers, lost counter updates, and oversell.
--
-- New model: a row-locked RESERVE claims a unique slot + ticket number atomically and
-- inserts a 'reserved' ticket BEFORE any money moves. The backend then pays on-chain and
-- calls FINALIZE (records the tx, activates the ticket, bumps total_collected) — or
-- RELEASE if payment never happened (safe; nothing moved). A 'reserved' ticket is never a
-- participant in a draw, so an abandoned reservation can't poison results.

-- ticket lifecycle marker. Default 'active' → every existing (already-paid) ticket and any
-- reader that does not filter keeps behaving exactly as before this migration.
alter table public.lottery_tickets
  add column if not exists status text not null default 'active'
  check (status in ('reserved', 'active'));

-- ── RESERVE ────────────────────────────────────────────────────────────────────────
create or replace function public.reserve_lottery_ticket(
  p_lottery_id uuid,
  p_user_id uuid
) returns table (
  ticket_id uuid,
  ticket_number integer,
  ticket_price bigint,
  lottery_title text,
  lottery_wallet_address text,
  lottery_wallet_id uuid
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lottery  public.lotteries%rowtype;
  v_existing public.lottery_tickets%rowtype;
  v_number   integer;
  v_ticket   uuid;
begin
  -- serialize concurrent buys for this lottery (held only for this fast DB work,
  -- never during the on-chain transfer which happens after this function returns)
  select * into v_lottery from public.lotteries where id = p_lottery_id for update;
  if not found then raise exception 'LOTTERY_NOT_FOUND'; end if;
  if v_lottery.status <> 'active' then raise exception 'LOTTERY_NOT_ACTIVE'; end if;
  if v_lottery.creator_id = p_user_id then raise exception 'OWN_LOTTERY'; end if;
  if v_lottery.ends_at is not null and v_lottery.ends_at < now() then raise exception 'LOTTERY_ENDED'; end if;
  if v_lottery.lottery_wallet_address is null then raise exception 'WALLET_NOT_READY'; end if;

  select * into v_existing from public.lottery_tickets
    where lottery_id = p_lottery_id and user_id = p_user_id;
  if found then
    if v_existing.status = 'active' then
      raise exception 'ALREADY_OWNED';
    elsif v_existing.status = 'reserved' and v_existing.purchased_at > now() - interval '3 minutes' then
      raise exception 'PURCHASE_IN_PROGRESS';
    else
      -- stale reservation (a previous buy crashed mid-flight): reclaim the slot it
      -- already holds, without touching the counter (it was already counted).
      update public.lottery_tickets set purchased_at = now()
        where id = v_existing.id
        returning id, ticket_number into v_ticket, v_number;
      return query select v_ticket, v_number, v_lottery.ticket_price,
        v_lottery.title::text, v_lottery.lottery_wallet_address::text, v_lottery.lottery_wallet_id;
      return;
    end if;
  end if;

  if v_lottery.max_tickets is not null and v_lottery.tickets_sold >= v_lottery.max_tickets then
    raise exception 'SOLD_OUT';
  end if;

  v_number := v_lottery.tickets_sold + 1;
  update public.lotteries set tickets_sold = tickets_sold + 1, updated_at = now()
    where id = p_lottery_id;

  insert into public.lottery_tickets (lottery_id, user_id, ticket_number, status, referral_entries)
    values (p_lottery_id, p_user_id, v_number, 'reserved', 1)
    returning id into v_ticket;

  return query select v_ticket, v_number, v_lottery.ticket_price,
    v_lottery.title::text, v_lottery.lottery_wallet_address::text, v_lottery.lottery_wallet_id;
end;
$$;

-- ── FINALIZE ───────────────────────────────────────────────────────────────────────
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
    v_ticket.user_id, p_wallet_id, 'ticket_purchase', 'completed', p_amount, 0, 'USDT', 'tron_nile',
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

-- ── RELEASE ────────────────────────────────────────────────────────────────────────
create or replace function public.release_lottery_ticket(
  p_ticket_id uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket public.lottery_tickets%rowtype;
begin
  select * into v_ticket from public.lottery_tickets where id = p_ticket_id for update;
  if not found then return; end if;
  if v_ticket.status <> 'reserved' then return; end if; -- finalized → never undo a paid ticket
  update public.lotteries set tickets_sold = greatest(0, tickets_sold - 1), updated_at = now()
    where id = v_ticket.lottery_id;
  delete from public.lottery_tickets where id = p_ticket_id;
end;
$$;

-- Only the backend service role may call these (keeps them off the anon/authenticated
-- API surface and out of the SECURITY DEFINER advisor findings).
revoke all on function public.reserve_lottery_ticket(uuid, uuid) from public, anon, authenticated;
revoke all on function public.finalize_lottery_ticket(uuid, uuid, text, bigint, text, text, text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.release_lottery_ticket(uuid) from public, anon, authenticated;
grant execute on function public.reserve_lottery_ticket(uuid, uuid) to service_role;
grant execute on function public.finalize_lottery_ticket(uuid, uuid, text, bigint, text, text, text, bigint, bigint) to service_role;
grant execute on function public.release_lottery_ticket(uuid) to service_role;
