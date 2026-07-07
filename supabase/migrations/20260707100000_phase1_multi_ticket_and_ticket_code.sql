-- Phase 1 (lottery redesign) — Conventional-lottery foundation:
--   • a user may buy AS MANY tickets as they like (raises their odds), and
--   • every ticket carries its own globally-unique 16-digit number (for the receipt + search-by-number).
--
-- Forward-only + additive. The original SINGULAR reserve/finalize/release functions and the old
-- one-ticket-per-user behavior are left in place but superseded — the going-forward .NET services call the
-- new PLURAL (batch) functions below. Nothing here edits an existing migration.
--
--   1. drop unique_user_per_lottery  → many tickets per user per lottery
--   2. lottery_tickets.ticket_code text  → random, globally-unique 16-digit numeric string
--      (stored as TEXT, not bigint: a 16-digit value exceeds JS's 2^53 safe-integer range, so a numeric
--       column would lose precision the moment the webapp reads it as JSON — text is exact everywhere)
--   3. gen_ticket_code()               → collision-checked 16-digit generator
--   4. reserve_lottery_tickets(lid,uid,qty)  → reserve N slots atomically (N codes, N 'reserved' rows)
--   5. finalize_lottery_tickets(ids[],…)     → activate N tickets under ONE payment transaction
--   6. release_lottery_tickets(ids[])        → release a whole reserved batch on a pre-payment failure

-- ── 1. multiple tickets per user ─────────────────────────────────────────────────────────────────────
alter table public.lottery_tickets drop constraint if exists unique_user_per_lottery;

-- ── 2. + 3. 16-digit ticket code + generator ─────────────────────────────────────────────────────────
alter table public.lottery_tickets add column if not exists ticket_code text;

-- A 16-digit numeric string in [1000000000000000, 9999999999999999] (first digit 1-9 → always 16 digits),
-- retried until unused. SECURITY DEFINER + service_role-only, off the anon/authenticated API surface.
create or replace function public.gen_ticket_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
begin
  loop
    v_code := (1000000000000000 + floor(random() * 9000000000000000)::bigint)::text;
    exit when not exists (select 1 from public.lottery_tickets where ticket_code = v_code);
  end loop;
  return v_code;
end;
$$;

-- Backfill existing rows with unique codes (each generated code is visible to the next iteration's
-- collision check within this transaction, so the batch is internally unique too).
do $$
declare r record;
begin
  for r in select id from public.lottery_tickets where ticket_code is null loop
    update public.lottery_tickets set ticket_code = public.gen_ticket_code() where id = r.id;
  end loop;
end $$;

create unique index if not exists lottery_tickets_ticket_code_key on public.lottery_tickets (ticket_code);
alter table public.lottery_tickets alter column ticket_code set not null;
alter table public.lottery_tickets
  add constraint lottery_tickets_ticket_code_format check (ticket_code ~ '^[0-9]{16}$') not valid;
alter table public.lottery_tickets validate constraint lottery_tickets_ticket_code_format;

-- ── 4. RESERVE (batch) ───────────────────────────────────────────────────────────────────────────────
create or replace function public.reserve_lottery_tickets(
  p_lottery_id uuid,
  p_user_id uuid,
  p_quantity int default 1
) returns table (
  ticket_id uuid,
  ticket_number integer,
  ticket_code text,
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
  v_lottery   public.lotteries%rowtype;
  v_qty       int;
  v_remaining int;
  v_number    integer;
  v_code      text;
  v_ticket    uuid;
  i           int;
begin
  v_qty := coalesce(p_quantity, 1);
  if v_qty < 1   then raise exception 'INVALID_QUANTITY'; end if;
  if v_qty > 100 then raise exception 'QUANTITY_TOO_HIGH'; end if;

  -- serialize concurrent buys for this lottery (held only for this fast DB work, never during the
  -- on-chain transfer which happens after this function returns)
  select * into v_lottery from public.lotteries where id = p_lottery_id for update;
  if not found then raise exception 'LOTTERY_NOT_FOUND'; end if;
  if v_lottery.status <> 'active' then raise exception 'LOTTERY_NOT_ACTIVE'; end if;
  if v_lottery.creator_id = p_user_id then raise exception 'OWN_LOTTERY'; end if;
  if v_lottery.ends_at is not null and v_lottery.ends_at < now() then raise exception 'LOTTERY_ENDED'; end if;
  if v_lottery.lottery_wallet_address is null then raise exception 'WALLET_NOT_READY'; end if;

  if v_lottery.max_tickets is not null then
    v_remaining := v_lottery.max_tickets - v_lottery.tickets_sold;
    if v_remaining <= 0    then raise exception 'SOLD_OUT'; end if;
    if v_remaining < v_qty then raise exception 'NOT_ENOUGH_LEFT:%', v_remaining; end if;
  end if;

  -- bump the counter once for the whole batch (v_lottery still holds the PRE-update tickets_sold)
  update public.lotteries set tickets_sold = tickets_sold + v_qty, updated_at = now()
    where id = p_lottery_id;

  for i in 1 .. v_qty loop
    v_number := v_lottery.tickets_sold + i;      -- per-lottery sequential number (unchanged semantics)
    v_code   := public.gen_ticket_code();        -- globally-unique 16-digit display code
    insert into public.lottery_tickets (lottery_id, user_id, ticket_number, ticket_code, status, referral_entries)
      values (p_lottery_id, p_user_id, v_number, v_code, 'reserved', 1)
      returning id into v_ticket;

    ticket_id              := v_ticket;
    ticket_number          := v_number;
    ticket_code            := v_code;
    ticket_price           := v_lottery.ticket_price;
    lottery_title          := v_lottery.title;
    lottery_wallet_address := v_lottery.lottery_wallet_address;
    lottery_wallet_id      := v_lottery.lottery_wallet_id;
    return next;
  end loop;
end;
$$;

-- ── 5. FINALIZE (batch) ──────────────────────────────────────────────────────────────────────────────
-- Activate every ticket in the batch under ONE ticket_purchase transaction (one on-chain payment for N
-- tickets). p_amount_total is the NATIVE smallest-unit total actually paid (added once to total_collected).
create or replace function public.finalize_lottery_tickets(
  p_ticket_ids uuid[],
  p_wallet_id uuid,
  p_tx_hash text,
  p_amount_total bigint,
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
  v_first    public.lottery_tickets%rowtype;
  v_tx       uuid;
  v_network  text;
  v_currency text;
  v_count    int;
begin
  -- lock the whole batch in a stable order (deadlock-safe)
  perform 1 from public.lottery_tickets where id = any(p_ticket_ids) order by id for update;

  select * into v_first from public.lottery_tickets where id = p_ticket_ids[1];
  if not found then raise exception 'TICKET_NOT_FOUND'; end if;
  -- idempotent: the batch was already finalized (retry after a dropped connection) → return its tx
  if v_first.status = 'active' and v_first.transaction_id is not null then
    return v_first.transaction_id;
  end if;

  -- native-coin-only: stamp the tx with the LOTTERY's own network + settlement symbol
  select l.network, l.token into v_network, v_currency
    from public.lotteries l where l.id = v_first.lottery_id;

  select count(*) into v_count from public.lottery_tickets where id = any(p_ticket_ids);

  insert into public.transactions (
    user_id, wallet_id, type, status, amount, fee, currency, network,
    from_address, to_address, tx_hash, lottery_id, ticket_id, note,
    metadata, balance_before, balance_after, confirmed_at
  ) values (
    v_first.user_id, p_wallet_id, 'ticket_purchase', 'completed', p_amount_total, 0,
    coalesce(v_currency, 'USDT'), coalesce(v_network, public.active_network_dbvalue()),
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
$$;

-- ── 6. RELEASE (batch) ───────────────────────────────────────────────────────────────────────────────
-- Free a whole reserved batch on a pre-payment failure. Only still-'reserved' rows are removed — a
-- finalized (paid) ticket is never undone — and tickets_sold is decremented by the count actually freed.
create or replace function public.release_lottery_tickets(
  p_ticket_ids uuid[]
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lottery_id uuid;
  v_released   int;
begin
  select lottery_id into v_lottery_id from public.lottery_tickets
    where id = any(p_ticket_ids) limit 1;
  if v_lottery_id is null then return; end if;

  with del as (
    delete from public.lottery_tickets
      where id = any(p_ticket_ids) and status = 'reserved'
      returning 1
  )
  select count(*) into v_released from del;

  if v_released > 0 then
    update public.lotteries set tickets_sold = greatest(0, tickets_sold - v_released), updated_at = now()
      where id = v_lottery_id;
  end if;
end;
$$;

-- Keep them off the anon/authenticated API surface (service_role / backend only).
revoke all on function public.gen_ticket_code() from public, anon, authenticated;
revoke all on function public.reserve_lottery_tickets(uuid, uuid, int) from public, anon, authenticated;
revoke all on function public.finalize_lottery_tickets(uuid[], uuid, text, bigint, text, text, text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.release_lottery_tickets(uuid[]) from public, anon, authenticated;
grant execute on function public.gen_ticket_code() to service_role;
grant execute on function public.reserve_lottery_tickets(uuid, uuid, int) to service_role;
grant execute on function public.finalize_lottery_tickets(uuid[], uuid, text, bigint, text, text, text, bigint, bigint) to service_role;
grant execute on function public.release_lottery_tickets(uuid[]) to service_role;
