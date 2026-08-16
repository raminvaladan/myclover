-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- The platform SYSTEM account stops claiming to be an admin
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- `000…001` is a bookkeeping counterparty, not a person: every platform fee, residual sweep and
-- treasury sweep books its `transactions` row against it so those movements never surface in a
-- user's feed. It was seeded with `role = 'admin'` in 20260713120100, whose comment reasons that the
-- role is "inert (admin capabilities are gated by admin_access, not by this flag)".
--
-- That is *almost* right, and the gap is worth naming precisely, because the reasoning is the kind
-- that stays true until one day it isn't:
--
--   * Capabilities ARE gated by `admin_access`, and this row has none. Correct.
--   * But ENTRY to the admin panel is gated by `requireAdmin()`, which reads `users.role` and
--     nothing else. So the role is not inert — it is load-bearing for the front door.
--   * `public.users` has NO foreign key to `auth.users`. Nothing in the schema stops an auth
--     identity being created for that id later by a restore, a migration or a re-seed.
--
-- Today the account cannot sign in (verified: no `auth.users` row, no password, no identities, no
-- sessions), so nothing was ever exposed. This is the fix for the day that stops being true.
--
-- Two layers, because either alone is incomplete:
--   1. `requireAdmin()` now refuses this account BY ID (webapp/lib/admin/guard.ts) — that holds
--      regardless of what the row's role says.
--   2. This migration stops the row claiming a role it should never have had, AND fixes
--      `ensure_system_user()` so a clean-slate wipe cannot quietly re-create it as an admin. Without
--      the second half, the first wipe would undo the first half and nobody would notice.
--
-- Nothing depends on this row being an admin, verified against the live database before writing:
--   * all 12 RLS policies that mention `role = 'admin'` also require `auth.uid()`, which this row can
--     never be (checked: zero such policies key off anything else);
--   * the admin-management UI already excludes it by id (`lib/admin/access.ts`), and
--     `access-actions.ts` refuses to manage or promote it;
--   * its only inbound references are one `platform_fee` transaction, one cancelled free match and
--     its own `profiles` row — none of which read `role`.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260816200000_system_account_not_admin.sql

/* ═══════════════════════════ 1. the live row ═══════════════════════════ */
-- Idempotent by predicate: re-running finds nothing to change.
UPDATE public.users
   SET role = 'user'
 WHERE id = '00000000-0000-0000-0000-000000000001'
   AND role <> 'user';

/* ══════════════════════ 2. the function that re-creates it ══════════════════════ */
-- `CREATE OR REPLACE` of 20260713120100's function, with `role` corrected. Repeated in full rather
-- than patched so the current behaviour is readable end to end, following the convention the money
-- functions already set. The `on conflict do nothing` is preserved: this must never clobber a row an
-- operator has edited.

CREATE OR REPLACE FUNCTION public.ensure_system_user()
RETURNS void
LANGUAGE sql
SET search_path = ''  -- pinned; the body fully-qualifies public.users (no search-path hijack)
AS $$
    insert into public.users (id, email, username, role, status)
    values ('00000000-0000-0000-0000-000000000001', 'platform_fee', 'system', 'user', 'active')
    on conflict (id) do nothing;
$$;

COMMENT ON FUNCTION public.ensure_system_user() IS
  'Idempotently (re)creates the platform system user 000...001 that platform fee/sweep ledger rows are booked against. Call after any clean-slate users wipe so on-chain fee booking never breaks again. Its role is deliberately `user`: admin-panel ENTRY is decided from users.role, and this account is not a person — requireAdmin() also refuses it by id.';

/* ═════════════════════════════ 3. prove it ═════════════════════════════ */
DO $$
DECLARE v_role text; v_admins int;
BEGIN
  SELECT role::text INTO v_role FROM public.users WHERE id = '00000000-0000-0000-0000-000000000001';
  IF v_role IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'system account role is % — expected user', v_role;
  END IF;
  -- The only admins left must be real people. If this ever counts something unexpected, the operator
  -- finds out here rather than from an audit log months later.
  SELECT count(*) INTO v_admins FROM public.users WHERE role = 'admin';
  RAISE NOTICE 'system account role=user OK; % human admin(s) remain', v_admins;
END $$;
