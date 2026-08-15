-- MY CLOVER — Gift a ticket, Phase 2: the counterpart's face, not just their handle.
--
-- Phase 1 gave `my_ticket_purchases()` the two USERNAMES, which was enough to say "gifted by @x" on one
-- line. The "Gifts I sent" tab lists people rather than mentioning them, and a list of people with no
-- faces is a list of strings — so the same function now also returns each party's display name and
-- avatar. Phase 3 (both avatars on the lottery's transaction card) needs exactly these two columns too.
--
-- Still the same bargain as Phase 1, and worth restating because it is what keeps this safe: the caller
-- gets these fields ONLY for a ticket they are one of the two parties to, the fields themselves are
-- already public (every profile is served at /u/{username}), and the function still cannot reach a
-- balance column. `users` is own-row under RLS, which is why this cannot be an ordinary join from the
-- browser.
--
-- ⚠️ DROP before CREATE: Postgres refuses to `create or replace` a function whose RETURN TYPE changed
-- ("cannot change return type of existing function"), and adding columns to a RETURNS TABLE is exactly
-- that. Nothing depends on the old shape except the webapp, which ships in the same batch.
-- ⚠️ And the ACL must be restated afterwards — a dropped function takes its grants with it, and
-- Supabase's default privileges would otherwise hand EXECUTE straight back to anon.

drop function if exists public.my_ticket_purchases();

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
  payer_username text,
  owner_display_name text,
  owner_avatar_url text,
  payer_display_name text,
  payer_avatar_url text
)
language sql
security definer
stable
set search_path = public
as $$
  select t.id, tx.id, tx.tx_hash, tx.amount, tx.currency, tx.network, tx.confirmed_at,
         t.user_id, t.purchased_by,
         ou.username, pu.username,
         ou.display_name, ou.avatar_url,
         pu.display_name, pu.avatar_url
  from public.lottery_tickets t
  left join public.transactions tx on tx.id = t.transaction_id
  left join public.users ou on ou.id = t.user_id
  left join public.users pu on pu.id = t.purchased_by
  where (select auth.uid()) is not null
    and (t.user_id = (select auth.uid()) or t.purchased_by = (select auth.uid()));
$$;

revoke all on function public.my_ticket_purchases() from public, anon;
grant execute on function public.my_ticket_purchases() to authenticated, service_role;
