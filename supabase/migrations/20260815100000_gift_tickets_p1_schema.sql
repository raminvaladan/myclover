-- MY CLOVER — Gift a ticket, Phase 1 schema (docs/gift-tickets-plan.md).
--
-- A buyer may pay for a ticket that belongs to SOMEONE ELSE. The recipient holds the ticket; the payer
-- holds the receipt. The split is expressed entirely in two columns, and everything downstream is
-- correct because of WHICH column each consumer already reads:
--
--   lottery_tickets.user_id       → the RECIPIENT. DrawService.FairDraw freezes its participant line
--                                   from this column and nothing else, so the payer simply is not in
--                                   the draw. There is no "exclude the gifter" branch to get wrong.
--   lottery_tickets.purchased_by  → the PAYER, NULL when the buyer bought for themselves.
--   transactions.user_id          → the PAYER (their wallet is what moved). RefundService sums
--                                   transactions GROUPED BY user_id, so a missed target refunds the
--                                   person who actually paid. Attributing the ledger row to the
--                                   recipient instead would have refunded a gift to someone who never
--                                   spent a thing.
--
-- Forward-only, replayable (drop-if-exists before every add), and safe to run twice.

-- ── 1. purchased_by ──────────────────────────────────────────────────────────────────────────────────
-- NULLABLE, and NULL means "bought for myself". Every row already in this table means exactly that, so
-- there is no backfill and no migration-day ambiguity — and `purchased_by is not null` is a single
-- predicate for "this was a gift" that cannot be got wrong later.
alter table public.lottery_tickets add column if not exists purchased_by uuid;

alter table public.lottery_tickets drop constraint if exists lottery_tickets_purchased_by_fkey;
alter table public.lottery_tickets
  add constraint lottery_tickets_purchased_by_fkey foreign key (purchased_by) references public.users(id);
-- No ON DELETE action, matching user_id's FK. `on delete set null` would have been worse than a blocked
-- delete: it silently rewrites a gift into a self-purchase, changing who the record says paid.

-- Gifting yourself is a normal purchase, not a gift with extra steps. Enforced in the schema so no
-- caller can invent a third state where the two columns disagree about the same person.
alter table public.lottery_tickets drop constraint if exists lottery_tickets_purchased_by_not_self;
alter table public.lottery_tickets
  add constraint lottery_tickets_purchased_by_not_self check (purchased_by is null or purchased_by <> user_id);

-- Partial: the index exists to answer "what have I bought for other people", and a self-purchase is
-- never an answer to that question, so NULLs stay out of it entirely.
create index if not exists idx_lottery_tickets_purchased_by
  on public.lottery_tickets (purchased_by, purchased_at desc)
  where purchased_by is not null;

-- ── 2. RLS — the payer must be able to see what they paid for ────────────────────────────────────────
-- tickets_select_own was `user_id = auth.uid()`, which is now the RECIPIENT only: the gifter would have
-- been unable to read the very rows they had just been charged for. The predicate is restated, not
-- extended by a second policy, so there is exactly one place that answers "who may see this ticket".
--
-- ⚠️ lottery_tickets carries a TABLE-level SELECT grant to authenticated (not column-scoped ones), so
-- purchased_by became readable the moment it existed. The policy, not the grant, is what scopes it —
-- and a user id is precisely what both parties are meant to see here.
drop policy if exists tickets_select_own on public.lottery_tickets;
create policy tickets_select_own on public.lottery_tickets
  for select
  using (
    user_id = (select auth.uid())
    or purchased_by = (select auth.uid())
  );

-- ── 3. my_ticket_purchases() — the recipient's five columns of a payment that is not theirs ──────────
--
-- 🩸 The trap this whole design creates. transactions is protected by `transactions_select_own`
-- (user_id = auth.uid()), and the ledger row belongs to the PAYER — so it is invisible to the
-- recipient. The dashboard reads it as a PostgREST embed:
--
--   lottery_tickets … transactions!lottery_tickets_transaction_id_fkey(tx_hash, amount, …)
--
-- and a LEFT-joined embed under RLS does not error, it returns NULL. The recipient's gifted ticket
-- would have rendered with no hash, no explorer link and a half-built receipt, and it would have read
-- as a UI bug rather than a permission one.
--
-- It is deliberately NOT fixed with a policy on transactions: a row policy grants the WHOLE row, and
-- that row carries the payer's balance_before / balance_after. Letting a recipient read their gifter's
-- wallet balance in order to show them a transaction hash is not a trade worth making. This function
-- projects a named list of columns and cannot reach a balance column at all.
--
-- It carries the two USERNAMES for the same reason: `users` is own-row under RLS, so a recipient cannot
-- read the handle of the person who paid for their ticket, and "a ticket appeared in your account, from
-- nobody" is worse than not shipping the feature. Both handles are already public — every profile lives
-- at /u/{username} — and they are only returned for a ticket the caller is one of the two parties to.
--
-- LEFT JOIN, not JOIN: a ticket that is still reserved has no transaction yet, and it must still be
-- possible to say who it is for.
create or replace function public.my_ticket_purchases()
returns table (
  ticket_id uuid,
  transaction_id uuid,
  tx_hash text,
  amount bigint,
  currency text,
  network text,
  confirmed_at timestamptz,
  owner_id uuid,
  purchased_by uuid,
  owner_username text,
  payer_username text
)
language sql
security definer
stable
set search_path = public
as $$
  select t.id, tx.id, tx.tx_hash, tx.amount, tx.currency, tx.network, tx.confirmed_at,
         t.user_id, t.purchased_by, ou.username, pu.username
  from public.lottery_tickets t
  left join public.transactions tx on tx.id = t.transaction_id
  left join public.users ou on ou.id = t.user_id
  left join public.users pu on pu.id = t.purchased_by
  where (select auth.uid()) is not null
    and (t.user_id = (select auth.uid()) or t.purchased_by = (select auth.uid()));
$$;

-- ⚠️ The explicit anon revoke is not decoration: Supabase's default privileges auto-GRANT EXECUTE on
-- every new public function to anon + authenticated, and `revoke … from public` does NOT undo a
-- role-specific grant. Without this line the function is anon-callable — where auth.uid() is null and
-- it returns nothing, but it would still be a SECURITY DEFINER advisor finding.
revoke all on function public.my_ticket_purchases() from public, anon;
grant execute on function public.my_ticket_purchases() to authenticated, service_role;

-- ── 4. reserve_lottery_tickets — owner / payer split ─────────────────────────────────────────────────
--
-- ⚠️ `create or replace` with an extra parameter does NOT replace — it creates a second OVERLOAD, and
-- if that new parameter carries a DEFAULT then both signatures match a 3-argument call and Postgres
-- raises 42725 (ambiguous). So the fourth parameter has **no default**, and the old 3-argument signature
-- survives as an explicit shim (below) that passes NULL.
--
-- 🎯 That shim is not tidiness, it is the deploy. Dropping the 3-argument form would break every ticket
-- purchase from the instant this migration lands until the new binary is running — migrations here are
-- applied by hand, minutes ahead of the code, and that gap sits on a money path. With the shim the two
-- can land in either order and nothing between them fails.
create or replace function public.reserve_lottery_tickets(
  p_lottery_id uuid,
  p_user_id uuid,          -- the OWNER: who holds the ticket and who can win
  p_quantity int,
  p_purchased_by uuid      -- the PAYER, NULL for an ordinary self-purchase. NO DEFAULT — see above.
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

  -- A gift to yourself is an ordinary purchase; refuse the ambiguous form rather than normalising it,
  -- so a caller that muddles its two ids finds out here instead of writing a row that lies.
  if p_purchased_by is not null and p_purchased_by = p_user_id then
    raise exception 'SELF_GIFT';
  end if;

  -- serialize concurrent buys for this lottery (held only for this fast DB work, never during the
  -- on-chain transfer which happens after this function returns)
  select * into v_lottery from public.lotteries where id = p_lottery_id for update;
  if not found then raise exception 'LOTTERY_NOT_FOUND'; end if;
  if v_lottery.status <> 'active' then raise exception 'LOTTERY_NOT_ACTIVE'; end if;
  -- The host may never HOLD a ticket in their own lottery — the check now tests the OWNER, which is
  -- what it always meant. (Before the split, owner and buyer were the same person.) Two tokens, because
  -- one message cannot serve both: "you cannot buy into your own lottery" is simply untrue when the
  -- person who is hosting it is the one being bought a present.
  if v_lottery.creator_id = p_user_id then
    if p_purchased_by is null then
      raise exception 'OWN_LOTTERY';
    else
      raise exception 'RECIPIENT_IS_HOST';
    end if;
  end if;
  -- And, conservatively, the host may not FUND one either. It costs a host nothing to promote their
  -- lottery by paying into its own pool, but that is also exactly how fake volume gets manufactured,
  -- so the restrictive answer ships first and can be relaxed as a deliberate product decision.
  if p_purchased_by is not null and v_lottery.creator_id = p_purchased_by then
    raise exception 'CREATOR_CANNOT_GIFT';
  end if;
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
    insert into public.lottery_tickets (lottery_id, user_id, purchased_by, ticket_number, ticket_code, status, referral_entries)
      values (p_lottery_id, p_user_id, p_purchased_by, v_number, v_code, 'reserved', 1)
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

-- The pre-gift signature, kept so the running binary keeps working across the deploy window. It is also
-- the honest name for "buying for myself", which is what every caller that does not know about gifts is
-- doing. Adding a DEFAULT to the 4-argument form instead of keeping this would reintroduce 42725.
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
language sql
security definer
set search_path = public
as $$
  select * from public.reserve_lottery_tickets(p_lottery_id, p_user_id, coalesce(p_quantity, 1), null::uuid);
$$;

revoke all on function public.reserve_lottery_tickets(uuid, uuid, int, uuid) from public, anon, authenticated;
revoke all on function public.reserve_lottery_tickets(uuid, uuid, int) from public, anon, authenticated;
grant execute on function public.reserve_lottery_tickets(uuid, uuid, int, uuid) to service_role;
grant execute on function public.reserve_lottery_tickets(uuid, uuid, int) to service_role;

-- ── 5. record_confirming_ticket_purchase — the ledger row belongs to whoever PAID ────────────────────
-- Only two things change from the Phase-3 confirming-lifecycle version: the tx's user_id is now the
-- payer, and the metadata says who the tickets were for. Everything else — the FOR UPDATE lock order,
-- the idempotency guard on transaction_id, "no total_collected credit, no points" — is untouched.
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
  v_payer    uuid;
begin
  perform 1 from public.lottery_tickets where id = any(p_ticket_ids) order by id for update;

  select * into v_first from public.lottery_tickets where id = p_ticket_ids[1];
  if not found then raise exception 'TICKET_NOT_FOUND'; end if;
  -- Idempotency: a redelivery finds the batch already recorded (or already finalized) → return its tx,
  -- never insert a second ledger row. (transaction_id is set the moment record/finalize touches the batch.)
  if v_first.transaction_id is not null then
    return v_first.transaction_id;
  end if;

  -- Whose coin actually moved. p_wallet_id, p_from and the two balance figures are all the payer's
  -- already — this is the column that used to disagree with them.
  v_payer := coalesce(v_first.purchased_by, v_first.user_id);

  select l.network, l.token into v_network, v_currency
    from public.lotteries l where l.id = v_first.lottery_id;
  v_network := coalesce(v_network, public.active_network_dbvalue());

  select count(*) into v_count from public.lottery_tickets where id = any(p_ticket_ids);

  insert into public.transactions (
    user_id, wallet_id, type, status, amount, fee, currency, network,
    from_address, to_address, tx_hash, lottery_id, ticket_id, note,
    metadata, balance_before, balance_after, confirmed_at
  ) values (
    v_payer, p_wallet_id, 'ticket_purchase', 'confirming', p_amount_total, 0,
    coalesce(v_currency, public.native_symbol_for(v_network)), v_network,
    p_from, p_to, p_tx_hash, v_first.lottery_id, v_first.id, p_note,
    jsonb_build_object(
      'lottery_id', v_first.lottery_id,
      'ticket_count', v_count,
      'ticket_numbers', (select json_agg(ticket_number order by ticket_number)
                           from public.lottery_tickets where id = any(p_ticket_ids)),
      -- Self-describing: a gift's ledger row states who received it, so the record stands on its own
      -- without a join back to tickets that may later be deleted by a revert.
      'gifted_to', case when v_first.purchased_by is not null then v_first.user_id else null end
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

-- ── 6. finalize_confirmed_ticket_purchase — the points snapshot follows the TICKET ───────────────────
-- One line changes: points_at_purchase is read per-row from the ticket's own owner instead of from
-- v_tx.user_id, which is now the payer. That column is the merit weight the draw multiplies by, so
-- leaving it would have handed a gifted ticket the GIFTER's loyalty standing — a stranger's draw
-- weight, on a ticket they cannot win with.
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

  -- Flip the batch active + stamp the merit-weight points snapshot (locked at confirmation, well before
  -- seal). Correlated on t.user_id: the points belong to whoever HOLDS the ticket.
  update public.lottery_tickets t
    set status = 'active',
        points_at_purchase = coalesce((select u.points from public.users u where u.id = t.user_id), 0)
    where t.transaction_id = p_tx_id and t.status = 'confirming';

  -- Credit the pool exactly once (we hold the tx row lock and verified status='confirming').
  update public.lotteries set total_collected = total_collected + v_tx.amount, updated_at = now()
    where id = v_tx.lottery_id;

  -- Retire the work item.
  update public.transactions set status = 'completed', confirmed_at = now() where id = p_tx_id;

  return 'finalized';
end;
$function$;

revoke all on function public.record_confirming_ticket_purchase(uuid[], uuid, text, bigint, text, text, text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.finalize_confirmed_ticket_purchase(uuid) from public, anon, authenticated;
grant execute on function public.record_confirming_ticket_purchase(uuid[], uuid, text, bigint, text, text, text, bigint, bigint) to service_role;
grant execute on function public.finalize_confirmed_ticket_purchase(uuid) to service_role;
