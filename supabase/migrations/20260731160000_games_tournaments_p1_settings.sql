-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- MY CLOVER — Backgammon TOURNAMENTS, Phase 1: the operator knobs.
--
-- Adds `tournaments` to platform_settings['games_settings'] — the allow-lists the API resolves a
-- creator's choices against, and the two switches that keep Phase 1 safe.
--
-- ── Why every choosable term is an allow-list and not a number the client sends ─────────────────
--
-- The section already learned this twice: a speed is a NAME resolved server-side, and a match length
-- is looked up rather than accepted, because the clock and the length are TERMS OF THE BET and a
-- client-supplied term is not a term at all. A tournament has more of them, so the same rule is
-- applied to every one: capacity, the match-length ladder, the clock, and — the important one — the
-- PRIZE SPLIT. A creator picks the name `top_3`; they never send `[{"place":1,"bps":5000}, …]`.
-- That is what stops a hosted event from advertising a split the platform would not pay.
--
-- ── The two switches, and why Phase 1 is safe without any code enforcing it twice ───────────────
--
--   `enabled`         — false. Tournaments are DARK on arrival, exactly as the games section itself
--                       was: admins see them, nobody else does. Phase 1 can create and register but
--                       there is no engine yet (that is P3), so a filled bracket would simply sit
--                       there. Turning this on before P3 would be advertising a race with no track.
--
--   `max_buy_in_sun`  — 0. 🚨 THIS IS THE MONEY GATE. The plan's standing rule is that money may not
--                       enter a system that cannot yet pay it out, and prize settlement is Phase 4.
--                       Expressing it as a ceiling rather than as an `if (buyIn > 0) throw` buried in
--                       C# means the constraint is visible to an operator, is one row to lift when
--                       P4 deploys, and cannot be forgotten in a refactor. Until then the API refuses
--                       any buy-in above it — server-side, where gates belong.
--
-- Idempotent, and a no-op on any key an operator has already tuned: it writes only what is absent.
-- Mirrors the shape of 20260727220000_games_speed_presets.sql, including its "the container must
-- exist before jsonb_set can write into it" trap.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════

do $$
declare
  cfg jsonb;
begin
  select value into cfg from public.platform_settings where key = 'games_settings';
  if cfg is null then
    -- Games Phase 0 seeds this row. Inventing one here would seed the SECTION master switch as a
    -- side effect of a tournament migration, which is not this file's decision to make.
    raise notice 'games_settings is absent — tournament settings not seeded';
    return;
  end if;

  -- `jsonb_set` only ever creates the LAST level of a path, so the container has to exist first.
  -- Without this the whole block silently does nothing.
  if jsonb_typeof(cfg #> '{tournaments}') is distinct from 'object' then
    cfg = jsonb_set(cfg, '{tournaments}', '{}'::jsonb, true);
  end if;

  -- Dark on arrival. See the header.
  if cfg #> '{tournaments,enabled}' is null then
    cfg = jsonb_set(cfg, '{tournaments,enabled}', 'false'::jsonb, true);
  end if;

  -- 🚨 The money gate. 0 until Phase 4 can pay a prize out.
  if cfg #> '{tournaments,max_buy_in_sun}' is null then
    cfg = jsonb_set(cfg, '{tournaments,max_buy_in_sun}', '0'::jsonb, true);
  end if;

  -- The bracket sizes on offer. Powers of two, because single elimination has no other shape; the
  -- DB's CHECK allows 4..1024 as a SANITY bound and this is the product's list inside it. The
  -- scheduled type's larger fields (128..1024) join this list in Phase 6, when there is a format
  -- that can actually run them — offering a 1024 bracket to a one-sitting event would be a control
  -- that only ever produces a bad afternoon.
  if cfg #> '{tournaments,capacities}' is null then
    cfg = jsonb_set(cfg, '{tournaments,capacities}', '[8, 16, 32, 64]'::jsonb, true);
  end if;

  -- What the platform takes, and the ceiling on what a host may take. Both are recorded on every
  -- tournament at creation and locked there, so retuning these never changes an event already
  -- advertised. Irrelevant while max_buy_in_sun is 0 — a percentage of an empty pool is empty — but
  -- recorded truthfully from the first free tournament rather than back-filled later.
  if cfg #> '{tournaments,rake_bps}' is null then
    cfg = jsonb_set(cfg, '{tournaments,rake_bps}', '500'::jsonb, true);
  end if;
  if cfg #> '{tournaments,max_creator_fee_bps}' is null then
    cfg = jsonb_set(cfg, '{tournaments,max_creator_fee_bps}', '1000'::jsonb, true);
  end if;

  -- How far ahead registration may close. The floor stops a tournament that shuts before anyone
  -- could have seen it; the ceiling stops a "tournament" that is really an open-ended sign-up sheet
  -- holding buy-ins for a year.
  if cfg #> '{tournaments,registration_min_minutes}' is null then
    cfg = jsonb_set(cfg, '{tournaments,registration_min_minutes}', '15'::jsonb, true);
  end if;
  if cfg #> '{tournaments,registration_max_days}' is null then
    cfg = jsonb_set(cfg, '{tournaments,registration_max_days}', '30'::jsonb, true);
  end if;

  -- 🎯 The prize splits, BY NAME. A creator chooses `top_3`; the server looks the bps up here. The
  -- client never sends basis points, for the same reason it never sends milliseconds of clock.
  --
  -- Each must sum to exactly 10000 — game_tournaments_guard() refuses anything else, so a mis-typed
  -- split fails loudly at creation rather than at payout time. `places` must also fit the bracket:
  -- a top_8 split in an 8-player field would pay everyone including the first player knocked out,
  -- so the API refuses a split with more places than half the capacity.
  if cfg #> '{tournaments,prize_splits}' is null then
    cfg = jsonb_set(cfg, '{tournaments,prize_splits}', jsonb_build_object(
      'winner_takes_all', jsonb_build_array(
        jsonb_build_object('place', 1, 'bps', 10000)),
      'top_2', jsonb_build_array(
        jsonb_build_object('place', 1, 'bps', 6500),
        jsonb_build_object('place', 2, 'bps', 3500)),
      'top_3', jsonb_build_array(
        jsonb_build_object('place', 1, 'bps', 5000),
        jsonb_build_object('place', 2, 'bps', 3000),
        jsonb_build_object('place', 3, 'bps', 2000)),
      'top_4', jsonb_build_array(
        jsonb_build_object('place', 1, 'bps', 4000),
        jsonb_build_object('place', 2, 'bps', 2500),
        jsonb_build_object('place', 3, 'bps', 2000),
        jsonb_build_object('place', 4, 'bps', 1500))
    ), true);
  end if;

  update public.platform_settings
     set value = cfg, updated_at = now()
   where key = 'games_settings' and value <> cfg;
end $$;
