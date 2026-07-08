-- Phase 2 (Live Glass Draw) — the reveal claim.
-- In the new lifecycle a lottery must be SEALED (countdown started) before it can be drawn, so the claim
-- no longer flips active→drawing (active is sealed first). It now claims:
--   • sealed whose countdown has elapsed (draw_scheduled_at ≤ now())  → the normal reveal, OR
--   • drawing stuck past the stale window                            → crash recovery.
-- Returns whether THIS call won the claim, so only the winner enqueues the reveal (no duplicate jobs).
create or replace function public.claim_lottery_for_draw(p_lottery_id uuid, p_stale_seconds integer default 600)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v_claimed boolean := false;
begin
  update public.lotteries
  set status = 'drawing',
      draw_enqueued_at = now(),
      updated_at = now()
  where id = p_lottery_id
    and (
      -- normal reveal: the countdown after seal has elapsed
      (status = 'sealed'
       and draw_scheduled_at is not null
       and draw_scheduled_at <= now())
      -- crash recovery: a reveal stuck 'drawing' past the stale window
      or (status = 'drawing'
          and (draw_enqueued_at is null
               or draw_enqueued_at < now() - make_interval(secs => p_stale_seconds)))
    )
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$$;

revoke all on function public.claim_lottery_for_draw(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_lottery_for_draw(uuid, integer) to service_role;
