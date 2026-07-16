-- Lock down two SECURITY DEFINER functions that Postgres left callable by PUBLIC.
--
-- `create function` grants EXECUTE to PUBLIC by default. claim_lottery_for_draw (phase 3b,
-- 20260608150000) revoked it; claim_lottery_for_refund (phase 5, 20260708120100) copied that
-- function's body — its header even says "mirroring claim_lottery_for_draw" — but not its grants.
--
-- The gap was reachable, not theoretical: PostgREST exposes public-schema functions to anon, so
-- ANY unauthenticated caller could POST /rest/v1/rpc/claim_lottery_for_refund with a lottery id —
-- a value every lottery URL already publishes — and flip a live ACTIVE lottery to 'refunding'.
-- That alone kills the draw (the claim requires 'active'), and because the call refreshes
-- draw_enqueued_at it ALSO blocks the genuine refund's claim for p_stale_seconds, which a caller
-- can renew indefinitely. Result: a paid-up lottery stranded with neither a draw nor a refund.
--
-- Nothing legitimate loses access. The only caller is Clover.Api's RefundService
-- (Services/RefundService.cs), which connects straight to Postgres as the pooler role rather than
-- through PostgREST, and service_role is granted back explicitly below.
revoke all on function public.claim_lottery_for_refund(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_lottery_for_refund(uuid, integer) to service_role;

-- Same omission, far smaller blast radius: the view counter is only ever called by the webapp's
-- /api/lottery-view route with the service-role key, so anon EXECUTE buys nothing and leaves a
-- free view-inflation vector. (This supersedes the "kept as-is" note in docs/scale-topology-plan.md,
-- which weighed inflation against a client access path that turned out not to exist.)
revoke all on function public.increment_lottery_views(uuid) from public, anon, authenticated;
grant execute on function public.increment_lottery_views(uuid) to service_role;
