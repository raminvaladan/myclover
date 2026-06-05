-- Admin finance (Phase 1): explicit deny-all RLS policies for client roles.
-- service_role bypasses RLS, and the Go wallet service connects as a direct DB
-- user (also bypasses RLS), so these tables stay fully usable server-side while
-- being invisible to anon/authenticated via PostgREST. Also satisfies the
-- rls_enabled_no_policy advisor lint.

create policy "no_client_access" on public.platform_wallets
  for all to anon, authenticated using (false) with check (false);

create policy "no_client_access" on public.platform_settings
  for all to anon, authenticated using (false) with check (false);
