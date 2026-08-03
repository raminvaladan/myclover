-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- A TOURNAMENT'S TWO FEES BECOME THE LOTTERY'S TWO FEES — 10% platform, 10% creator.
--
-- 🎯 The product answered the same question two different ways. Hosting a LOTTERY on this platform
-- has paid 10 / 10 / 80 since the first one — `lotteries.platform_fee_percent`,
-- `.creator_fee_percent`, `.winners_percent` are literally 10 / 10 / 80 on every live row — while a
-- tournament took a 5% rake and asked its host to invent their own cut anywhere in 0..10%. Ramin's
-- reading, and the correct one: the host's share is not a question, and the platform's is not 5.
--
-- Two changes, both in `games_settings`:
--   • rake_bps            500 → 1000   (the platform's ten)
--   • creator_fee_bps     new  = 1000  (the host's ten; the API used to read this off the request)
--
-- ⚠️ NOT idempotent-by-absence like the P1 seeder — this one OVERWRITES `rake_bps`, because the
-- whole point is to change a value that is already there. It is still safe to re-run: setting a key
-- to the value it already holds is a no-op, and it is written as a plain jsonb_set rather than an
-- `if … is null` guard so a second run cannot silently leave 500 in place.
--
-- 🚨 WHAT THIS DOES NOT TOUCH, and that is the important half: every `game_tournaments` row carries
-- its OWN `rake_bps` and `creator_fee_bps`, snapshotted at creation and frozen by
-- `game_tournaments_guard()` the moment it leaves draft. Retuning the platform has never changed an
-- event already advertised and does not start now — a tournament that took entries at 5% settles at
-- 5%. Drafts are the one exception, and deliberately: the API re-snapshots both when a draft is
-- edited, so a draft reopened after this migration comes back agreeing with the form that is now
-- STATING the platform's terms rather than asking for them.
-- ════════════════════════════════════════════════════════════════════════════════════════════════

do $$
declare
  cfg jsonb;
begin
  select value into cfg from public.platform_settings where key = 'games_settings';
  if cfg is null then
    -- Nothing to retune. TournamentSettings.Defaults already carries 1000 / 1000, so a platform with
    -- no settings row hosts on exactly these terms — the same posture the P1 seeder keeps.
    raise notice 'games_settings absent — nothing to retune; the API defaults are already 1000/1000';
    return;
  end if;

  cfg = jsonb_set(cfg, '{tournaments,rake_bps}',        '1000'::jsonb, true);
  cfg = jsonb_set(cfg, '{tournaments,creator_fee_bps}', '1000'::jsonb, true);

  update public.platform_settings
     set value = cfg, updated_at = now()
   where key = 'games_settings';
end $$;

-- Make the mutation prove it mutated — the section's standing rule. A migration that silently did
-- nothing is the one that gets discovered by an accountant.
do $$
declare
  v_rake int;
  v_fee  int;
begin
  select (value #>> '{tournaments,rake_bps}')::int,
         (value #>> '{tournaments,creator_fee_bps}')::int
    into v_rake, v_fee
    from public.platform_settings
   where key = 'games_settings';

  if v_rake is null and v_fee is null then
    return;  -- no settings row; covered above
  end if;

  if v_rake is distinct from 1000 or v_fee is distinct from 1000 then
    raise exception 'tournament fees did not land: rake_bps=%, creator_fee_bps=% (both must be 1000)',
      v_rake, v_fee;
  end if;
end $$;
