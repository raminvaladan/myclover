-- MY CLOVER — user-facing self-service session termination.
-- A signed-in user can end ONE of their OWN login sessions (device) from the
-- Security page. Ownership is enforced inside the function via auth.uid(), so a
-- forged p_session for someone else's session deletes nothing. Mirrors the
-- admin-side admin_terminate_session, but scoped to the caller.
create or replace function public.terminate_my_session(p_session uuid)
returns boolean
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_deleted int;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  delete from auth.sessions
    where id = p_session and user_id = auth.uid();
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

-- SECURITY DEFINER + touches auth.sessions → never expose to anon; authenticated
-- only (the guard needs a real auth.uid()).
revoke all on function public.terminate_my_session(uuid) from public, anon;
grant execute on function public.terminate_my_session(uuid) to authenticated;
