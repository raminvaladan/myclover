-- Phase 3b — draw queue + crash recovery + idempotent payouts.

-- (1) Recovery bookkeeping: stamped when a draw is claimed/queued. The scheduler
-- re-enqueues any lottery stuck in 'drawing' whose stamp is older than the stale window
-- (a crash mid-draw), so winners are always drawn + paid once the server is back online.
alter table public.lotteries
  add column if not exists draw_enqueued_at timestamptz;

-- (2) Payout idempotency marker: set right BEFORE a prize transfer is attempted. On a
-- retry, a winner with payout_attempted_at set but tx_hash still null is "uncertain"
-- (the transfer may have gone through) and is NEVER blindly re-paid — it becomes a pending
-- claim for manual reconcile. Guarantees at-most-once on-chain prize transfer per place.
alter table public.lottery_winners
  add column if not exists payout_attempted_at timestamptz;

-- (3) Atomic claim for draw. Flips active→drawing (normal) or re-claims a STALE 'drawing'
-- (crash recovery) → drawing, stamping draw_enqueued_at. Returns whether THIS call won the
-- claim, so only the winner enqueues (no duplicate jobs); an in-flight draw (recent stamp)
-- is not re-claimed until it goes stale.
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
      status = 'active'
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
