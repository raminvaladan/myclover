-- OAuth (Google) sign-in mints its session inside our /auth/callback SERVER
-- route (exchangeCodeForSession is a server->Supabase call), so auth.sessions
-- records THIS box's IP + a "node" user-agent instead of the user's device. The
-- device list then shows a bogus "Server session" in Germany (the OVH box) —
-- both on the account page and in the admin panel.
--
-- Password sign-in doesn't have this problem: signInWithPassword runs in the
-- browser, so Supabase records the real client IP/UA. This RPC lets the callback
-- correct the just-minted OAuth session to the real browser that was redirected
-- back to it (that request carries the client's User-Agent + X-Real-IP).
--
-- Service-role-only, matching admin_list_sessions: the auth schema isn't exposed
-- over REST, and only trusted server code (the callback) ever calls this.
CREATE OR REPLACE FUNCTION public.set_session_client_info(
  p_session uuid, p_user uuid, p_ip text, p_ua text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
  v_updated int;
  v_ip inet;
begin
  -- Parse the IP defensively: a malformed value must never abort the caller
  -- (the sign-in callback), so fall back to leaving the stored IP unchanged.
  begin
    v_ip := nullif(p_ip, '')::inet;
  exception when others then
    v_ip := null;
  end;

  update auth.sessions
     set ip = coalesce(v_ip, ip),
         user_agent = coalesce(nullif(p_ua, ''), user_agent)
   where id = p_session and user_id = p_user;

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$function$;

-- SECURITY DEFINER functions are EXECUTE-able by PUBLIC on creation; lock it down
-- to service_role only (so it never appears as an anon/authenticated-callable
-- SECURITY DEFINER function, and can't be invoked from the browser).
REVOKE ALL ON FUNCTION public.set_session_client_info(uuid, uuid, text, text) FROM public;
REVOKE ALL ON FUNCTION public.set_session_client_info(uuid, uuid, text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_session_client_info(uuid, uuid, text, text) TO service_role;
