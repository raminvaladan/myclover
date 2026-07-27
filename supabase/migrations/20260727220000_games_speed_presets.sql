-- MY CLOVER — Backgammon lobby redesign, Phase 4: speed presets.
--
-- Adds `clock.presets` to platform_settings['games_settings']: the alternative clocks a player may
-- choose when they create a challenge for a link or a named friend.
--
-- ── Why the presets live here and not in code ─────────────────────────────────────────────────────
-- Because this blob is already the allow-list the API resolves a preset NAME against. The client sends
-- `speed: "casual"`, never a number of milliseconds — the clock decides when a STAKED match times out,
-- so a client-supplied clock would be a client-supplied term of the bet. One list, in one place, read
-- by `MatchSettings.SpeedsFrom` (enforcement) and projected to the browser by `GamesService`
-- (presentation), so the lobby cannot advertise a clock the server would not play.
--
-- ── `standard` is deliberately absent ────────────────────────────────────────────────────────────
-- Standard IS `clock.per_move_seconds` / `clock.reserve_seconds` above — the clock every match on this
-- platform has already been played on. Storing it a second time inside `presets` would create two
-- numbers that can disagree, and a player who chooses nothing must play exactly today's game. Both the
-- C# resolver and the SQL projection treat the name as reserved and ignore it if a blob defines it.
--
-- Grace (`grace_trigger_seconds` / `grace_floor_seconds`) stays section-wide on purpose: a dropped
-- player's one rescue is a fair-play guarantee, not a speed dial, and it should not shrink because the
-- opponent liked a faster game.
--
-- Idempotent, and a no-op on the numbers if a preset has already been tuned by an operator: it only
-- writes the two keys when they are absent.

do $$
declare
  cfg jsonb;
begin
  select value into cfg from public.platform_settings where key = 'games_settings';
  if cfg is null then
    -- No settings row at all: Phase 0 seeds it, and both readers degrade to "standard only" until it
    -- exists. Nothing to patch, and inventing a row here would seed a section switch as a side effect.
    raise notice 'games_settings is absent — speed presets not seeded';
    return;
  end if;

  -- `jsonb_set` only ever creates the LAST level of a path, so the container has to exist before the
  -- two keys below can be written into it. Without this the migration would silently do nothing.
  if jsonb_typeof(cfg #> '{clock}') is distinct from 'object' then
    cfg = jsonb_set(cfg, '{clock}', '{}'::jsonb, true);
  end if;
  if jsonb_typeof(cfg #> '{clock,presets}') is distinct from 'object' then
    cfg = jsonb_set(cfg, '{clock,presets}', '{}'::jsonb, true);
  end if;

  if cfg #> '{clock,presets,speed}' is null then
    cfg = jsonb_set(cfg, '{clock,presets,speed}',
                    '{"per_move_seconds": 10, "reserve_seconds": 60}'::jsonb, true);
  end if;

  if cfg #> '{clock,presets,casual}' is null then
    cfg = jsonb_set(cfg, '{clock,presets,casual}',
                    '{"per_move_seconds": 30, "reserve_seconds": 180}'::jsonb, true);
  end if;

  -- The reserved name, removed if a previous hand-edit put it here. Harmless to both readers, which
  -- ignore it — but leaving it would invite the next person to edit the copy that does nothing.
  cfg = cfg #- '{clock,presets,standard}';

  update public.platform_settings
     set value = cfg, updated_at = now()
   where key = 'games_settings' and value <> cfg;
end $$;
