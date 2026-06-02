-- page-view counter for lottery detail pages
alter table public.lotteries
  add column if not exists views integer not null default 0;

-- atomic increment, callable from the server (service role) and safe under RLS
create or replace function public.increment_lottery_views(p_lottery_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.lotteries set views = coalesce(views, 0) + 1 where id = p_lottery_id;
$$;
