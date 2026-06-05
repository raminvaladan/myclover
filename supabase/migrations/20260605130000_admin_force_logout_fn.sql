-- Admin "force logout": revoke ALL of a user's sessions (refresh tokens cascade
-- from auth.sessions), kicking them on their next token refresh while still
-- allowing them to sign back in (unlike a ban). supabase-js auth.admin.signOut
-- only accepts a JWT, so this is the reliable by-user-id path.
--
-- SECURITY DEFINER so it can touch the auth schema. Execute is revoked from the
-- API roles and granted only to service_role, so it is NOT callable from the
-- public REST API (won't trip the SECURITY DEFINER exposure linter).
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.
create or replace function public.admin_force_logout(p_user uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from auth.sessions where user_id = p_user;
$$;

revoke execute on function public.admin_force_logout(uuid) from public, anon, authenticated;
grant execute on function public.admin_force_logout(uuid) to service_role;
