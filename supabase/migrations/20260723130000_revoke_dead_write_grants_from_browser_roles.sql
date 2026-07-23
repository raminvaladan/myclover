-- Take INSERT/UPDATE/DELETE away from `anon` and `authenticated` wherever no RLS policy could ever
-- have let the write through — restoring the second of the two layers the money tables should have.
--
-- WHY THIS IS NEEDED
-- ------------------
-- Supabase's self-host bootstrap runs `GRANT ALL ON ALL TABLES IN SCHEMA public TO anon,
-- authenticated`, and the 2026-07-22 rebuild replayed it. Verified on the live DB 2026-07-23: anon
-- and authenticated held INSERT/UPDATE/DELETE on every money table — users, wallets,
-- platform_wallets, transactions, withdrawal_requests, lotteries, lottery_tickets. The README claimed
-- the opposite ("no write privilege at all"), which had been true of the hosted project.
--
-- Those grants were NOT exploitable: RLS refused every one of those writes, proven by simulating a
-- real logged-in user (role + JWT claims, rolled back) attempting self-escalation on `users`,
-- crediting their own wallet, inserting a fake completed deposit, approving withdrawals and hijacking
-- lotteries — all five refused. So this closes a defence-in-depth gap, not an open door. Worth
-- closing anyway: RLS scopes rows and never columns, so one future policy written slightly too
-- loosely is the whole distance between "one row" and "one column of every row".
--
-- 🩸 THE TRAP THIS MIGRATION EXISTS TO DOCUMENT
-- ---------------------------------------------
-- The rule "a write grant with no permissive policy behind it is dead, so revoking it cannot change
-- an outcome" is WRONG on its own, and revoking on that basis broke posting a comment and following
-- a user on the live database (caught by a smoke test, reverted within a minute).
--
-- The reason: three counter/denormalisation triggers are SECURITY INVOKER, so they execute with the
-- privileges of whoever fired them. A user inserting into a child table therefore needs UPDATE on the
-- PARENT table, even though they never write it directly and no policy mentions them there:
--
--     follows           -> update_follow_counts             writes users.followers_count/following_count
--     lottery_comments  -> update_lottery_comment_count     writes lotteries.comment_count
--     messages          -> update_conversation_last_message writes conversations.last_message*
--
-- That is also why those blanket grants looked load-bearing. The fix is not to keep them: it is to
-- stop the trigger from borrowing the caller's rights. Each is a pure counter update driven by NEW/OLD
-- of a row RLS has already validated, takes no user-supplied identifiers, and already carries
-- `SET search_path = public` — so SECURITY DEFINER is both safe and the conventional shape for them.
-- Ordering matters: convert first, revoke second, or the revoke breaks the app in between.
--
-- SELECT is deliberately untouched (public browsing depends on it). service_role and postgres are
-- untouched — they are how every legitimate server-side write reaches these tables.
--
-- Expected survivors, every one auth.uid()-scoped:
--   conversations INSERT · follows INSERT/DELETE · lottery_comments INSERT/UPDATE
--   messages INSERT/UPDATE · notifications UPDATE

-- ── 1. stop the counter triggers from needing the caller's privileges ────────────────────────────
-- ALTER rather than CREATE OR REPLACE: the bodies are correct as they are, and re-declaring them
-- would risk drifting from what is actually deployed.
alter function public.update_follow_counts()             security definer;
alter function public.update_lottery_comment_count()     security definer;
alter function public.update_conversation_last_message() security definer;

-- They are trigger functions, so they are never invoked through PostgREST; EXECUTE stays with the
-- owner. (PostgreSQL does not check EXECUTE when a trigger fires, so this costs nothing at run time.)
revoke all on function public.update_follow_counts()             from public, anon, authenticated;
revoke all on function public.update_lottery_comment_count()     from public, anon, authenticated;
revoke all on function public.update_conversation_last_message() from public, anon, authenticated;

-- ── 2. drop every write grant no policy can use ──────────────────────────────────────────────────
do $$
declare
  g         record;
  n_revoked int := 0;
  n_kept    int := 0;
begin
  for g in
    select t.relname, r.role, c.cmd,
           exists (
             select 1 from pg_policies p
             where p.schemaname = 'public'
               and p.tablename  = t.relname
               and p.permissive = 'PERMISSIVE'
               and (p.cmd = c.cmd or p.cmd = 'ALL')
               and (p.roles && array[r.role, 'public']::name[])
               -- 🩸 a `no_client_access` policy is PERMISSIVE with USING(false) WITH CHECK(false):
               -- it exists, it names these roles, and it permits nothing. Testing for a policy's mere
               -- existence classified the service-served tables (creator_plans, platform_wallets, …)
               -- as real user paths and would have kept exactly the grants this is meant to remove.
               and coalesce(p.qual, 'true')       <> 'false'
               and coalesce(p.with_check, 'true') <> 'false'
           ) as enabled
    from (select oid, relname from pg_class
          where relnamespace = 'public'::regnamespace and relkind = 'r') t
    cross join (values ('anon'), ('authenticated')) r(role)
    cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) c(cmd)
    where has_table_privilege(r.role, t.oid, c.cmd)
  loop
    if g.enabled then
      n_kept := n_kept + 1;
    else
      execute format('revoke %s on table public.%I from %I', g.cmd, g.relname, g.role);
      n_revoked := n_revoked + 1;
    end if;
  end loop;

  raise notice 'revoked % dead write grant(s); kept % policy-backed', n_revoked, n_kept;
end
$$;

-- ── 3. assert the outcome rather than trusting the loop ──────────────────────────────────────────
do $$
declare
  dead    text;
  lost    text;
  invoker text;
begin
  select string_agg(p.proname, ', ') into invoker
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and not p.prosecdef
    and p.proname in ('update_follow_counts','update_lottery_comment_count',
                      'update_conversation_last_message');
  if invoker is not null then
    raise exception 'counter trigger(s) still SECURITY INVOKER, revoking would break writes: %', invoker;
  end if;

  select string_agg(x.relname || '.' || x.role || '.' || x.cmd, ', ') into dead
  from (
    select t.relname, r.role, c.cmd
    from (select oid, relname from pg_class
          where relnamespace = 'public'::regnamespace and relkind = 'r') t
    cross join (values ('anon'), ('authenticated')) r(role)
    cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) c(cmd)
    where has_table_privilege(r.role, t.oid, c.cmd)
      and not exists (
        select 1 from pg_policies p
        where p.schemaname='public' and p.tablename=t.relname and p.permissive='PERMISSIVE'
          and (p.cmd = c.cmd or p.cmd='ALL') and (p.roles && array[r.role,'public']::name[])
          and coalesce(p.qual,'true') <> 'false' and coalesce(p.with_check,'true') <> 'false')
  ) x;
  if dead is not null then
    raise exception 'dead write grants remain: %', dead;
  end if;

  select string_agg(v.t || '.' || v.c, ', ') into lost
  from (values ('conversations','INSERT'), ('follows','INSERT'), ('follows','DELETE'),
               ('lottery_comments','INSERT'), ('lottery_comments','UPDATE'),
               ('messages','INSERT'), ('messages','UPDATE'),
               ('notifications','UPDATE')) v(t, c)
  where not has_table_privilege('authenticated', ('public.' || v.t)::regclass, v.c);
  if lost is not null then
    raise exception 'a real user path lost its grant: %', lost;
  end if;
end
$$;
