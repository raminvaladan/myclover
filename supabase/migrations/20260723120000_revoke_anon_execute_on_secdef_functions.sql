-- Close the public REST surface on every SECURITY DEFINER function in `public`.
--
-- WHY THIS EXISTS AS A MIGRATION, NOT A ONE-OFF REVOKE
-- ----------------------------------------------------
-- These grants were already revoked once, by hand, on the hosted project. The 2026-07-22 self-host
-- migration rebuilt the schema and PostgreSQL re-applied its default `GRANT EXECUTE TO PUBLIC` to
-- every re-created function, silently undoing all of it. Verified on the live DB on 2026-07-23: 39
-- SECURITY DEFINER functions were callable by `anon` — including claim_withdrawal, all four
-- finalize_* payment functions, reserve/release_lottery_tickets, every queue_* pgmq wrapper, and
-- raise/resolve_admin_alert. Not theoretical: POST /rest/v1/rpc/admin_force_logout with the PUBLIC
-- anon key returned 204, i.e. anyone could log out any user by id.
--
-- A hand-run REVOKE would be reverted by the next rebuild exactly as before. This file is the fix
-- *and* the guard: re-running it after any restore re-closes whatever came back open.
--
-- WHY A LOOP INSTEAD OF 37 EXPLICIT SIGNATURES
-- --------------------------------------------
-- Signatures drift (an added parameter silently turns an explicit REVOKE into a no-op against the
-- old signature, leaving the new one open). Enumerating from the catalogue cannot miss one, and it
-- also closes functions added later. The risk of a loop — revoking something that legitimately needs
-- to be called from a browser — is handled by an explicit allow-list rather than by hoping.
--
-- THE ALLOW-LIST (both entries verified against the code, not assumed)
-- -------------------------------------------------------------------
-- * terminate_my_session — the ONLY RPC in the entire codebase invoked with a user-scoped client
--   (webapp/app/api/account/sessions/route.ts, the "my devices" screen). It self-scopes to
--   auth.uid(), so `authenticated` is correct; `anon` is not, and is revoked below.
-- * active_network_dbvalue — it is the column DEFAULT on transactions.network, and a DEFAULT is
--   evaluated as the *inserting* role. anon and authenticated both hold INSERT on that table, so
--   revoking EXECUTE here would turn those inserts into "permission denied for function". Left as
--   is deliberately: it is a read-only lookup returning a settings string. The better fix is to take
--   INSERT on `transactions` away from anon, which is a wider blast radius and a separate change.
--
-- Everything else is called server-side only: the webapp uses createAdminClient() (service_role),
-- and .NET/Go connect as `postgres`. Neither the mobile app nor .NET calls PostgREST RPCs at all
-- (grepped). Trigger functions are safe to revoke — PostgreSQL does not check EXECUTE when a trigger
-- fires. No RLS policy references any of these (checked pg_policies).

do $$
declare
  fn        record;
  keep_auth constant text[] := array['terminate_my_session'];
  skip      constant text[] := array['active_network_dbvalue'];
  n_closed  int := 0;
begin
  for fn in
    select p.oid,
           p.proname,
           'public.' || quote_ident(p.proname)
             || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public'
      and p.prokind = 'f'
      and p.prosecdef                       -- SECURITY DEFINER only: those run as the owner
      and not (p.proname = any(skip))
      and (has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    -- `public` is revoked too: the pseudo-role and the named roles are separate grants, and
    -- revoking only one of them leaves the function callable. That asymmetry is what made an
    -- earlier attempt at this look like it had worked when it had not.
    execute format('revoke all on function %s from public, anon, authenticated', fn.sig);

    if fn.proname = any(keep_auth) then
      execute format('grant execute on function %s to authenticated', fn.sig);
    end if;

    -- service_role is how every server-side caller reaches these; postgres owns them already.
    execute format('grant execute on function %s to service_role', fn.sig);

    n_closed := n_closed + 1;
  end loop;

  raise notice 'revoked anon/authenticated EXECUTE on % SECURITY DEFINER function(s)', n_closed;
end
$$;

-- Fail the migration rather than report success on a half-applied state. Anything still reachable by
-- `anon` here would be reachable from the browser bundle, so "mostly closed" is not a useful outcome.
do $$
declare
  leftover text;
begin
  select string_agg(p.proname, ', ' order by p.proname)
    into leftover
  from pg_proc p
  join pg_namespace ns on ns.oid = p.pronamespace
  where ns.nspname = 'public'
    and p.prokind = 'f'
    and p.prosecdef
    and p.proname <> 'active_network_dbvalue'
    and has_function_privilege('anon', p.oid, 'EXECUTE');

  if leftover is not null then
    raise exception 'still anon-executable after revoke: %', leftover;
  end if;
end
$$;
