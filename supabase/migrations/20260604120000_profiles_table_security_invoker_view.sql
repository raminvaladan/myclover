-- ============================================================================
-- Public `profiles` projection table + SECURITY INVOKER rewrite of the
-- `user_public_profiles` view.
-- ----------------------------------------------------------------------------
-- WHY: Supabase linter 0010 flags `user_public_profiles` as a SECURITY DEFINER
-- view (an ERROR — it runs with the creator's rights and bypasses RLS). The
-- view must stay readable by `anon` and EVERY authenticated user (public
-- profile pages, host names on cards, the gold Pro badge everywhere). But the
-- base tables it reads are locked down by RLS:
--     users           -> own row only        (users_select_own)
--     lottery_tickets -> own tickets only     (needed for tickets_bought)
--     subscriptions   -> own subscription only (needed for is_pro)
-- so a plain `security_invoker` view would return nothing for other users, and
-- opening `users` up would leak private columns (email, referral_code, ...)
-- that the dashboard reads from the browser client.
--
-- The standard Supabase fix is a dedicated public projection table. `profiles`
-- holds ONLY public columns plus two denormalized fields (`pro_expires_at`,
-- `tickets_bought`) kept in sync by SECURITY DEFINER triggers, has a permissive
-- `using (true)` read policy, and the view now reads from it with
-- `security_invoker = on`. The `users` table is left completely untouched.
--
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.
-- ============================================================================

-- 1. Public projection table -------------------------------------------------
create table if not exists public.profiles (
  id               uuid primary key references public.users(id) on delete cascade,
  username         character varying,
  display_name     text,
  avatar_url       text,
  role             public.user_role,
  social_platform  character varying,
  social_handle    character varying,
  social_followers integer,
  followers_count  integer,
  following_count  integer,
  created_at       timestamptz,
  pro_expires_at   timestamptz,            -- max(expires_at) over active subs; is_pro = (> now())
  tickets_bought   bigint not null default 0,
  updated_at       timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists profiles_public_read on public.profiles;
create policy profiles_public_read on public.profiles
  for select using (true);

-- read-only to the API roles; every write goes through the triggers below
revoke insert, update, delete on public.profiles from anon, authenticated;
grant select on public.profiles to anon, authenticated;

-- 2. Sync triggers -----------------------------------------------------------
-- 2a. mirror the public columns from users
create or replace function public.sync_profile_from_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles as p (
    id, username, display_name, avatar_url, role,
    social_platform, social_handle, social_followers,
    followers_count, following_count, created_at, updated_at)
  values (
    new.id, new.username, new.display_name, new.avatar_url, new.role,
    new.social_platform, new.social_handle, new.social_followers,
    new.followers_count, new.following_count, new.created_at, now())
  on conflict (id) do update set
    username         = excluded.username,
    display_name     = excluded.display_name,
    avatar_url       = excluded.avatar_url,
    role             = excluded.role,
    social_platform  = excluded.social_platform,
    social_handle    = excluded.social_handle,
    social_followers = excluded.social_followers,
    followers_count  = excluded.followers_count,
    following_count  = excluded.following_count,
    created_at       = excluded.created_at,
    updated_at       = now();
  return new;
end $$;
revoke execute on function public.sync_profile_from_user() from public, anon, authenticated;

drop trigger if exists trg_sync_profile_from_user on public.users;
create trigger trg_sync_profile_from_user
  after insert or update on public.users
  for each row execute function public.sync_profile_from_user();

-- 2b. recompute pro_expires_at from subscriptions
create or replace function public.sync_profile_pro()
returns trigger language plpgsql security definer set search_path = '' as $$
declare uid uuid := coalesce(new.user_id, old.user_id);
begin
  update public.profiles
     set pro_expires_at = (
           select max(s.expires_at) from public.subscriptions s
            where s.user_id = uid and s.status = 'active'),
         updated_at = now()
   where id = uid;
  return coalesce(new, old);
end $$;
revoke execute on function public.sync_profile_pro() from public, anon, authenticated;

drop trigger if exists trg_sync_profile_pro on public.subscriptions;
create trigger trg_sync_profile_pro
  after insert or update or delete on public.subscriptions
  for each row execute function public.sync_profile_pro();

-- 2c. recompute tickets_bought from lottery_tickets
create or replace function public.sync_profile_tickets()
returns trigger language plpgsql security definer set search_path = '' as $$
declare uid uuid := coalesce(new.user_id, old.user_id);
begin
  update public.profiles
     set tickets_bought = (
           select count(*) from public.lottery_tickets lt where lt.user_id = uid),
         updated_at = now()
   where id = uid;
  return coalesce(new, old);
end $$;
revoke execute on function public.sync_profile_tickets() from public, anon, authenticated;

drop trigger if exists trg_sync_profile_tickets on public.lottery_tickets;
create trigger trg_sync_profile_tickets
  after insert or update or delete on public.lottery_tickets
  for each row execute function public.sync_profile_tickets();

-- 3. Backfill existing data --------------------------------------------------
insert into public.profiles (
  id, username, display_name, avatar_url, role,
  social_platform, social_handle, social_followers,
  followers_count, following_count, created_at,
  pro_expires_at, tickets_bought, updated_at)
select
  u.id, u.username, u.display_name, u.avatar_url, u.role,
  u.social_platform, u.social_handle, u.social_followers,
  u.followers_count, u.following_count, u.created_at,
  (select max(s.expires_at) from public.subscriptions s
     where s.user_id = u.id and s.status = 'active'),
  (select count(*) from public.lottery_tickets lt where lt.user_id = u.id),
  now()
from public.users u
on conflict (id) do update set
  username         = excluded.username,
  display_name     = excluded.display_name,
  avatar_url       = excluded.avatar_url,
  role             = excluded.role,
  social_platform  = excluded.social_platform,
  social_handle    = excluded.social_handle,
  social_followers = excluded.social_followers,
  followers_count  = excluded.followers_count,
  following_count  = excluded.following_count,
  created_at       = excluded.created_at,
  pro_expires_at   = excluded.pro_expires_at,
  tickets_bought   = excluded.tickets_bought,
  updated_at       = now();

-- 4. Rewrite the view as SECURITY INVOKER over the public projection ---------
-- profiles is publicly readable (using true) and `lotteries` already exposes
-- completed rows publicly, so the view now returns correct data for anon and
-- every authenticated user without any SECURITY DEFINER elevation.
create or replace view public.user_public_profiles
with (security_invoker = on) as
  select p.id,
         p.username,
         p.role,
         p.social_platform,
         p.social_handle,
         p.social_followers,
         p.followers_count,
         p.following_count,
         p.created_at,
         count(distinct l.id) filter (where l.status = 'completed'::public.lottery_status) as lotteries_hosted,
         p.tickets_bought,
         p.display_name,
         p.avatar_url,
         (p.pro_expires_at is not null and p.pro_expires_at > now()) as is_pro
    from public.profiles p
    left join public.lotteries l on l.creator_id = p.id
   group by p.id, p.username, p.role, p.social_platform, p.social_handle,
            p.social_followers, p.followers_count, p.following_count, p.created_at,
            p.tickets_bought, p.display_name, p.avatar_url, p.pro_expires_at;

grant select on public.user_public_profiles to anon, authenticated;
