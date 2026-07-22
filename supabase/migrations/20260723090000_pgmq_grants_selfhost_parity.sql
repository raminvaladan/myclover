-- pgmq schema ACL parity for the self-hosted Supabase stack.
--
-- OUT-OF-BAND DDL — apply as `supabase_admin` (a superuser). The default `postgres`
-- migration role CANNOT run this: on self-host `postgres` is NOT a superuser and the
-- pgmq queue tables/sequences are owned by `supabase_admin`. This file belongs to the
-- same manual parity set as the storage buckets, realtime publication membership and
-- REPLICA IDENTITY FULL that Phase 2 recreated outside `public` (see
-- docs/supabase-selfhost-migration-plan.md). On the box it was applied via
--   docker exec supabase-db psql -U supabase_admin -f <this file>
--
-- WHY: the .NET backend connects to Postgres directly as `postgres`. On the managed
-- cloud `postgres` had rights on the pgmq schema; a fresh self-host grants none, and
-- `postgres` is not a superuser (rolsuper=f). `pgmq.send()` is SECURITY INVOKER, so
-- enqueuing runs as the caller and threw
--   ERROR: 42501 permission denied for table q_onchain_ops
-- from the INSERT inside pgmq.send(), at LotteryWriteService.EnqueuePaymentAsync —
-- so EVERY ticket purchase returned HTTP 500 after cutover. This restores the ACL the
-- cloud had. Idempotent (GRANT/ALTER DEFAULT PRIVILEGES can be re-run safely).

grant usage on schema pgmq to postgres, service_role, authenticator;
grant all on all tables in schema pgmq to postgres, service_role;
grant all on all sequences in schema pgmq to postgres, service_role;
alter default privileges in schema pgmq grant all on tables to postgres, service_role;
alter default privileges in schema pgmq grant all on sequences to postgres, service_role;
