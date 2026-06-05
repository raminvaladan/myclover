-- track_user_login() is a TRIGGER function only (fires on auth.sessions insert).
-- New functions grant EXECUTE to PUBLIC by default, which exposed it as an
-- anon/authenticated-callable SECURITY DEFINER RPC (Supabase linter 0028/0029).
-- Revoke EXECUTE from the API roles — triggers fire regardless of these grants,
-- so login counting is unaffected. (admin_force_logout was locked down at birth.)
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.
revoke execute on function public.track_user_login() from public, anon, authenticated;
