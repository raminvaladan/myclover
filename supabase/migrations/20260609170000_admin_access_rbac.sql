-- MY CLOVER — Granular admin permissions (RBAC) + approval workflow.
--
-- Until now `users.role = 'admin'` was all-or-nothing. This introduces PER-ADMIN,
-- PER-CAPABILITY grants with a 3-state model:
--   allow     → the admin performs the action immediately
--   approval  → the admin queues a request a senior admin must approve; it then executes
--   block     → hidden / denied
-- An OWNER (is_owner) always has full access and is the only one who can manage admins
-- and approve requests. The capability catalog itself lives in the app
-- (webapp/lib/admin/capabilities.ts) — the DB only stores the granted state map.
--
-- Two tables:
--   admin_access          — one row per admin: owner flag + capabilityKey→state map
--   admin_action_requests — the approval queue for "approval"-state actions
--
-- Writers: admin Server Actions + backend (service_role, bypasses RLS). Readers: the admin
-- BROWSER reads its own grants (UI gating) and the approval queue (realtime badge) via RLS;
-- server components list everything with the service-role client (as the rest of the panel does).

/* ════════════════════════════ admin_access ════════════════════════════ */

CREATE TABLE IF NOT EXISTS public.admin_access (
  user_id     uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  is_owner    boolean NOT NULL DEFAULT false,
  permissions jsonb   NOT NULL DEFAULT '{}'::jsonb,   -- { "users.role": "allow"|"approval"|"block", ... }
  note        text,
  granted_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.admin_access IS
  'MY CLOVER per-admin capability grants. is_owner ⇒ full access + can manage admins/approve. permissions maps capabilityKey→allow|approval|block. Writes service_role only; admin browser reads its OWN row via RLS for UI gating.';

-- covering index for the granted_by FK (avoids the unindexed-FK advisor)
CREATE INDEX IF NOT EXISTS idx_admin_access_granted_by ON public.admin_access(granted_by);

-- keep updated_at fresh even on direct SQL writes
CREATE OR REPLACE FUNCTION public.touch_admin_access_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_access_touch ON public.admin_access;
CREATE TRIGGER trg_admin_access_touch
  BEFORE UPDATE ON public.admin_access
  FOR EACH ROW EXECUTE FUNCTION public.touch_admin_access_updated_at();

/* ═══════════════════════ admin_action_requests ═══════════════════════ */

CREATE TABLE IF NOT EXISTS public.admin_action_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id  uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  action_key    text NOT NULL,                       -- registry key, e.g. 'user.set_role'
  capability    text NOT NULL,                       -- e.g. 'users.role'
  target_type   text,                                -- 'user' | 'lottery' | 'comment' | ...
  target_id     uuid,                                -- the entity, when it is a uuid
  target_label  text,                                -- human snapshot (e.g. @username) for the queue UI
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,  -- raw inputs only (never computed values)
  reason        text,                                -- optional note from the requester
  status        text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','executing','executed','rejected','failed','expired')),
  reviewed_by   uuid REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at   timestamptz,
  decision_note text,
  result        jsonb,                               -- executor result or { error }
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL DEFAULT (now() + interval '7 days')
);

COMMENT ON TABLE public.admin_action_requests IS
  'MY CLOVER approval queue: an admin with an "approval"-state capability files a request here; a senior admin (owner / access.approve) approves → it executes once (claim_action_request) under the approver session. Writes service_role only; requester reads own rows, approvers read all (RLS).';

-- queue view (pending first), requester history, and the reviewed_by FK cover
CREATE INDEX IF NOT EXISTS idx_aar_status_created ON public.admin_action_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_aar_requester     ON public.admin_action_requests(requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_aar_reviewed_by   ON public.admin_action_requests(reviewed_by);

/* ───────────── atomic claim (at-most-once execution) ───────────── */
-- Mirrors public.claim_lottery_for_draw: flips pending→executing only if still pending and
-- not expired, returning whether THIS caller won — so two approvers clicking at once can
-- never double-execute. reviewed_by/reviewed_at are stamped by the caller (service_role, so
-- auth.uid() is null here) right after a winning claim.
CREATE OR REPLACE FUNCTION public.claim_action_request(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_claimed boolean := false;
BEGIN
  UPDATE public.admin_action_requests
     SET status = 'executing'
   WHERE id = p_id
     AND status = 'pending'
     AND expires_at > now()
  RETURNING true INTO v_claimed;
  RETURN COALESCE(v_claimed, false);
END;
$$;

/* ───────────── expiry / crash-recovery sweep ───────────── */
-- Pending rows past expires_at → expired (never auto-executed). Rows stuck 'executing'
-- for >15m (a crash mid-execute) → failed for manual review. Wired into the periodic
-- alert-check scheduler in Phase 3.
CREATE OR REPLACE FUNCTION public.expire_stale_action_requests()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_count integer;
BEGIN
  UPDATE public.admin_action_requests
     SET status = 'expired'
   WHERE status = 'pending' AND expires_at <= now();
  GET DIAGNOSTICS v_count = ROW_COUNT;

  UPDATE public.admin_action_requests
     SET status = 'failed',
         result = COALESCE(result, '{}'::jsonb) || jsonb_build_object('error', 'stale execution recovered')
   WHERE status = 'executing' AND reviewed_at IS NOT NULL
     AND reviewed_at < now() - interval '15 minutes';

  RETURN COALESCE(v_count, 0);
END;
$$;

/* ═════════════════════════════ grants ═════════════════════════════ */

REVOKE ALL ON FUNCTION public.claim_action_request(uuid)        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_stale_action_requests()    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_action_request(uuid)     TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_stale_action_requests() TO service_role;

/* ══════════════════════════════ RLS ══════════════════════════════ */

ALTER TABLE public.admin_access          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_action_requests ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.admin_access          TO authenticated;
GRANT SELECT ON public.admin_action_requests TO authenticated;
GRANT ALL    ON public.admin_access          TO service_role;
GRANT ALL    ON public.admin_action_requests TO service_role;

-- admin_access: an admin reads ONLY its own grants (drives client UI gating). Managers list
-- everyone via the service-role client server-side, so no recursive manager-read policy here.
DROP POLICY IF EXISTS admin_access_self_read ON public.admin_access;
CREATE POLICY admin_access_self_read ON public.admin_access
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- admin_action_requests: requester reads its own rows…
DROP POLICY IF EXISTS aar_requester_read ON public.admin_action_requests;
CREATE POLICY aar_requester_read ON public.admin_action_requests
  FOR SELECT TO authenticated
  USING (requester_id = auth.uid());

-- …and approvers (owner / access.approve=allow) read all — for the realtime badge + queue.
-- The subquery hits admin_access (a different table → no recursion); admin_access's own
-- self-read policy returns the caller's row, which is exactly what this EXISTS needs.
DROP POLICY IF EXISTS aar_approver_read ON public.admin_action_requests;
CREATE POLICY aar_approver_read ON public.admin_action_requests
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.admin_access me
    WHERE me.user_id = auth.uid()
      AND (me.is_owner OR me.permissions->>'access.approve' = 'allow')
  ));

/* ═══════════════════════════ realtime ═══════════════════════════ */
-- stream the approval queue so the admin sidebar badge updates live (mirrors admin_alerts).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'admin_action_requests'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.admin_action_requests;
  END IF;
END $$;

/* ════════════════════════════ owner seed ════════════════════════════ */
-- Seed the platform owner (full access). Idempotent. The system fee account
-- platform@lotto.internal (00000000-0000-0000-0000-000000000001) is intentionally NEVER
-- given an admin_access row and is excluded from the admin-management UI.
INSERT INTO public.admin_access (user_id, is_owner, permissions, note)
SELECT u.id, true, '{}'::jsonb, 'Platform owner (seeded)'
FROM public.users u
WHERE u.email = 'myclover.win@gmail.com'
ON CONFLICT (user_id) DO UPDATE SET is_owner = true;

-- Zero-owner fallback: if that email was not found, promote the earliest HUMAN admin
-- (excluding the system fee account) so the panel is never ownerless.
INSERT INTO public.admin_access (user_id, is_owner, permissions, note)
SELECT u.id, true, '{}'::jsonb, 'Platform owner (fallback seed)'
FROM public.users u
WHERE u.role = 'admin'
  AND u.id <> '00000000-0000-0000-0000-000000000001'::uuid
  AND NOT EXISTS (SELECT 1 FROM public.admin_access a WHERE a.is_owner)
ORDER BY u.created_at
LIMIT 1
ON CONFLICT (user_id) DO NOTHING;
