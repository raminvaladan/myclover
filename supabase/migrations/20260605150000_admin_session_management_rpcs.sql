-- Admin device/session management. auth.sessions (which holds per-login ip +
-- user_agent) is NOT exposed via PostgREST, so SECURITY DEFINER RPCs are the
-- access path. Service-role only (execute revoked from API roles) so they don't
-- trip the SECURITY DEFINER exposure linter.
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.

-- List a user's active login sessions (newest activity first).
create or replace function public.admin_list_sessions(p_user uuid)
returns table (
  id uuid,
  ip text,
  user_agent text,
  created_at timestamptz,
  updated_at timestamptz,
  refreshed_at timestamptz,
  not_after timestamptz
)
language sql
security definer
set search_path = ''
as $$
  select s.id,
         host(s.ip),
         s.user_agent,
         s.created_at,
         s.updated_at,
         (s.refreshed_at at time zone 'UTC'),   -- stored tz-naive (UTC) → instant
         s.not_after
  from auth.sessions s
  where s.user_id = p_user
  order by coalesce((s.refreshed_at at time zone 'UTC'), s.updated_at, s.created_at) desc;
$$;
revoke execute on function public.admin_list_sessions(uuid) from public, anon, authenticated;
grant execute on function public.admin_list_sessions(uuid) to service_role;

-- Terminate a single session (refresh tokens cascade from auth.sessions).
create or replace function public.admin_terminate_session(p_session uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from auth.sessions where id = p_session;
$$;
revoke execute on function public.admin_terminate_session(uuid) from public, anon, authenticated;
grant execute on function public.admin_terminate_session(uuid) to service_role;
