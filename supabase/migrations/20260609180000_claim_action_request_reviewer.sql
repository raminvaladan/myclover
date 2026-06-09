-- RBAC approval queue refinement: claim the request AND stamp the reviewer in one atomic UPDATE,
-- so there is no window where a row is 'executing' with no reviewer (which the stale-execution
-- sweep keys off via reviewed_at). Supersedes the 1-arg claim_action_request from
-- 20260609170000_admin_access_rbac.sql.
DROP FUNCTION IF EXISTS public.claim_action_request(uuid);

CREATE OR REPLACE FUNCTION public.claim_action_request(p_id uuid, p_reviewer uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_claimed boolean := false;
BEGIN
  UPDATE public.admin_action_requests
     SET status = 'executing', reviewed_by = p_reviewer, reviewed_at = now()
   WHERE id = p_id
     AND status = 'pending'
     AND expires_at > now()
  RETURNING true INTO v_claimed;
  RETURN COALESCE(v_claimed, false);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_action_request(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_action_request(uuid, uuid) TO service_role;
