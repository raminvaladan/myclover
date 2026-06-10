-- Scale-topology Phase 3: Supabase advisor perf fixes (2026-06-10).
-- Applied to the live project via MCP apply_migration ("advisor_perf_fixes_rls_initplan_fk_indexes");
-- this file tracks the same SQL in the repo (project convention).
--
-- 1) auth_rls_initplan — wrap auth.uid() as (select auth.uid()) in the RBAC-era
--    policies so it is evaluated ONCE per query instead of per row.
-- 2) multiple_permissive_policies — merge the two permissive SELECT policies on
--    admin_action_requests into one. Permissive policies combine with OR anyway,
--    so a single OR'd policy is semantically IDENTICAL and cheaper to evaluate.
-- 3) unindexed_foreign_keys — covering indexes for the three uncovered FKs.
--
-- Reviewed and intentionally NOT changed: increment_lottery_views stays
-- SECURITY DEFINER + EXECUTE for anon/authenticated (public view counter; body is a
-- single guarded UPDATE, search_path pinned; inflation risk is cosmetic-only and a
-- product-level rate-limit decision for later).
--
-- Verified post-apply: admin JWT sees own admin_access row + all requests/alerts;
-- non-admin JWT sees 0/0/0 (semantics unchanged); all 8 advisor warnings cleared.

-- ── admin_access: self-read for admin-UI gating ──────────────────────────────
alter policy admin_access_self_read on public.admin_access
  using (user_id = (select auth.uid()));

-- ── admin_action_requests: requester ∪ approver merged into one SELECT policy ─
drop policy if exists aar_requester_read on public.admin_action_requests;
drop policy if exists aar_approver_read on public.admin_action_requests;

create policy aar_read on public.admin_action_requests
  for select to authenticated
  using (
    requester_id = (select auth.uid())
    or exists (
      select 1
      from public.admin_access me
      where me.user_id = (select auth.uid())
        and (me.is_owner or (me.permissions ->> 'access.approve') = 'allow')
    )
  );

-- ── admin_alerts: admin-only feed read ────────────────────────────────────────
alter policy admin_alerts_admin_read on public.admin_alerts
  using (
    exists (
      select 1
      from public.users u
      where u.id = (select auth.uid())
        and u.role = 'admin'::user_role
    )
  );

-- ── FK covering indexes ───────────────────────────────────────────────────────
create index if not exists idx_admin_alerts_acknowledged_by
  on public.admin_alerts (acknowledged_by);

create index if not exists idx_admin_alerts_resolved_by
  on public.admin_alerts (resolved_by);

create index if not exists idx_platform_wallets_wallet_id
  on public.platform_wallets (wallet_id);
