-- Phase 5 — atomic claim for the refund path, mirroring claim_lottery_for_draw. Transitions an ACTIVE
-- lottery to 'refunding' (or re-claims a STALE 'refunding' for crash recovery), reusing draw_enqueued_at
-- as the enqueued-at marker. Only the one caller that wins the UPDATE gets true → no duplicate refund runs.
create or replace function public.claim_lottery_for_refund(p_lottery_id uuid, p_stale_seconds integer default 600)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare v_claimed boolean := false;
begin
  update public.lotteries
  set status = 'refunding',
      draw_enqueued_at = now(),
      updated_at = now()
  where id = p_lottery_id
    and (
      status = 'active'
      or (status = 'refunding'
          and (draw_enqueued_at is null
               or draw_enqueued_at < now() - make_interval(secs => p_stale_seconds)))
    )
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$function$;
