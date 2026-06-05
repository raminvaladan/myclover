-- Admin panel phase 2 (user management): per-user moderation / money-control
-- fields on public.users + reliable login tracking.
-- Applied to the remote project (hqgpmgdfwzajmsgdoxab) via the Supabase MCP;
-- tracked here for git history parity. Idempotent.

-- 1) New columns for admin user-management controls
alter table public.users
  add column if not exists withdrawal_disabled boolean not null default false,
  -- USDT held back from withdrawal, stored in "sun" (1 USDT = 1e6). Logical hold:
  -- funds stay in the user's on-chain wallet but are blocked at withdrawal time.
  add column if not exists frozen_amount bigint not null default 0,
  add column if not exists login_count integer not null default 0,
  add column if not exists last_login_at timestamptz;

-- 2) Login tracking — count every sign-in and stamp the latest one.
--    A new auth.sessions row is created per login (web AND mobile), so an
--    AFTER INSERT trigger there is the most reliable, client-agnostic hook.
--    SECURITY DEFINER so the supabase_auth_admin role (which inserts the session)
--    is allowed to write public.users.
create or replace function public.track_user_login()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.users
     set login_count   = coalesce(login_count, 0) + 1,
         last_login_at = now()
   where id = new.user_id;
  return new;
end;
$$;

drop trigger if exists trg_track_login on auth.sessions;
create trigger trg_track_login
  after insert on auth.sessions
  for each row execute function public.track_user_login();
