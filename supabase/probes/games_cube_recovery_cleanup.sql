-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- Undo games_cube_recovery_proof.sql. Match play Phase 10, part 1.
--
-- Run it as soon as the check is read. The REFUSED match (…c10b) is deliberately left `in_progress`
-- by the sweeper — that is the correct verdict for a disputed score — which means it logs
-- "has unreadable state — not being clocked" once a minute for as long as it exists. A probe that
-- keeps talking is a probe somebody will one day mistake for an incident.
--
-- `game_moves.match_id` is ON DELETE CASCADE, so the transcripts go with the rows. Neither match ever
-- held a stake, so there is nothing in `game_ledger` to unwind — and the guard below proves that
-- rather than assuming it.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════

do $$
declare v_ledger integer;
begin
  select count(*) into v_ledger from public.game_ledger
   where match_id in ('aaaaaaaa-0000-4000-8000-00000000c10a','aaaaaaaa-0000-4000-8000-00000000c10b');
  -- If this ever fires, something turned a probe row into a match with money on it. Stop and look.
  if v_ledger > 0 then
    raise exception 'REFUSING to delete: % ledger row(s) exist against the probe matches', v_ledger;
  end if;
end $$;

delete from public.game_matches
 where id in ('aaaaaaaa-0000-4000-8000-00000000c10a','aaaaaaaa-0000-4000-8000-00000000c10b');

select count(*) as probe_rows_left from public.game_matches
 where id in ('aaaaaaaa-0000-4000-8000-00000000c10a','aaaaaaaa-0000-4000-8000-00000000c10b');
