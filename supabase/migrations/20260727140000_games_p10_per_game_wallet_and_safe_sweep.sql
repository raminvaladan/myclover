-- MY CLOVER — Games Phase 10: the escrow wallet becomes a PER-GAME wallet, and its rake becomes
-- sweepable WITHOUT ever touching a player's money.
--
-- ══ THE TWO PROBLEMS THIS CLOSES ══
--
-- 1. ONE WALLET FOR EVERY GAME. Phase 5 shipped a single `games_escrow` role. Backgammon is the first
--    game, not the only one — chess is next — and a shared wallet means the day you ask "what did chess
--    earn" the honest answer is "it is mixed in with backgammon and cannot be separated". The role is
--    now derived from the game's SLUG (`backgammon` ⇒ `backgammon_wallet`), so a new game gets its own
--    wallet with no migration and no code change.
--
-- 2. THE RAKE HAD NO WAY OUT. Phase 5 deliberately excluded the escrow wallet from the treasury sweep,
--    for a reason that is still correct: between the two settlement legs the wallet holds a loser's
--    stake that is owed to a winner, and a sweep in that window takes somebody else's money. The
--    conclusion drawn from that was "not sweepable at all", which is safe and also means real revenue
--    accrues with no exit. The fix is not to relax the rule — it is to make the wallet able to ANSWER
--    the question the rule depends on.
--
-- ══ THE ONE IDEA ══
--
-- **A mixed wallet is only dangerous while it cannot tell you which part is which.** So the sweep does
-- not ask "what is the balance" — it asks `game_wallet_accounting()` what the wallet OWES, and may only
-- ever move the part above that. The obligation is computed from the same `game_matches` rows the
-- settlement path itself writes, so the number cannot drift from reality: if a match is settled and not
-- yet disbursed, its winner's payout is subtracted, full stop.
--
-- Deliberately CONSERVATIVE in three places, because every one of them errs toward sweeping too little:
--   * a match settled but whose collect leg has NOT landed still counts as an obligation — the escrow
--     does not hold that coin yet, but it is about to owe it, and reserving early costs nothing;
--   * the obligation is `stake − rake`, the pre-fee payout, not the smaller post-fee transfer;
--   * an operating reserve is held back on top, so a settlement arriving mid-sweep can still pay its
--     own network burn.
--
-- Idempotent. Applied to the SELF-HOSTED stack (/opt/supabase on the OVH box).
-- See docs/games-backgammon-plan.md — Phase 10.

/* ═══════════════════════ 1. the role is now per-game, and open-ended ═══════════════════════ */
-- Phase 5 enumerated `games_escrow`. Enumerations of things that grow are how this codebase has already
-- been bitten (see the lost-lotteries status list), so the game wallets are matched by SHAPE instead:
-- any `{something}_wallet` role is a game wallet. Chess will need no migration at all.
--
-- The three fixed treasury roles stay enumerated because they are genuinely a closed set — there is one
-- platform-fee wallet, one Pro wallet, and cold storage, and a fourth would be a design decision rather
-- than a new row.

-- 🩸 ORDER MATTERS, and getting it wrong fails loudly: the rename has to happen BETWEEN dropping the old
-- constraint and adding the new one. Add-then-rename fails because the live `games_escrow` row satisfies
-- neither constraint at the moment the new one is validated; rename-then-drop fails because the OLD
-- constraint does not know the new name. Drop → rename → add is the only sequence with a legal state at
-- every step.

ALTER TABLE public.platform_wallets DROP CONSTRAINT IF EXISTS platform_wallets_role_check;

-- Carry the live wallet across. `games_escrow` held backgammon's money and nothing else, so this is a
-- rename rather than a migration of funds: same address, same key, same balance, new name.
UPDATE public.platform_wallets
   SET role  = 'backgammon_wallet',
       label = CASE WHEN label IS NULL OR label = 'Games escrow wallet' OR label = 'Games escrow'
                    THEN 'Backgammon wallet' ELSE label END
 WHERE role = 'games_escrow';

ALTER TABLE public.platform_wallets ADD CONSTRAINT platform_wallets_role_check
  CHECK (
    role = ANY (ARRAY['platform_fee','pro','cold_external'])
    OR role ~ '^[a-z][a-z0-9_]*_wallet$'
  );

COMMENT ON COLUMN public.platform_wallets.role IS
  'platform_fee | pro | cold_external, or a per-game wallet named {game_slug}_wallet (e.g. backgammon_wallet). A game wallet holds that game''s stakes in transit AND its accrued rake — see game_wallet_accounting() before moving anything out of one.';

/* ═══════════════════════ 2. what does this wallet OWE right now? ═══════════════════════ */
-- The question the sweep is not allowed to guess at. One row per game+network.
--
-- `owed_to_winners_sun` is the ONLY number that gates the sweep. Everything else is reporting — useful
-- for the admin screen, load-bearing for nothing, which is deliberate: a safety check that depends on
-- five figures fails in five ways.
--
-- Note what is NOT an obligation: a match still being PLAYED. Its stakes are held in the players' own
-- wallets (this platform has no internal balance — see the Phase 5 migration header), so the escrow
-- wallet owes nothing for it. It is reported as `live_holds_sun` so the screen can say so, and it is
-- excluded from the gate on purpose.

CREATE OR REPLACE FUNCTION public.game_wallet_accounting(p_game_slug text, p_network text)
RETURNS TABLE (
  owed_to_winners_sun bigint,   -- 🚨 THE GATE: settled, not yet disbursed. Never sweepable.
  matches_in_flight   integer,  -- how many matches that figure covers
  live_holds_sun      bigint,   -- staked in matches still running — in PLAYERS' wallets, not this one
  rake_earned_sun     bigint,   -- all-time rake booked for this game on this network
  rake_swept_sun      bigint,   -- how much has already been swept out of the wallet
  stakes_collected_sun bigint,  -- all-time inflow (losers' stakes that confirmed)
  payouts_sent_sun    bigint    -- all-time outflow to winners that confirmed
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH g AS (
    SELECT id FROM public.games WHERE slug = p_game_slug
  ),
  addr AS (
    SELECT address FROM public.platform_wallets
     WHERE role = p_game_slug || '_wallet' AND network = p_network AND is_active
     LIMIT 1
  )
  SELECT
    -- The gate. `stake − rake` is what settle_game_match promised the winner before the network fee is
    -- withheld; using the pre-fee figure means a rounding change in the fee reserve can never make the
    -- sweep too generous.
    coalesce((SELECT sum(m.stake_sun - m.rake_sun) FROM public.game_matches m
               WHERE m.game_id = (SELECT id FROM g) AND m.network::text = p_network
                 AND m.stake_sun > 0 AND m.settled_at IS NOT NULL AND m.disbursed_at IS NULL), 0)::bigint,
    coalesce((SELECT count(*) FROM public.game_matches m
               WHERE m.game_id = (SELECT id FROM g) AND m.network::text = p_network
                 AND m.stake_sun > 0 AND m.settled_at IS NOT NULL AND m.disbursed_at IS NULL), 0)::integer,
    coalesce((SELECT sum(l.amount_sun) FROM public.game_ledger l
               JOIN public.game_matches m ON m.id = l.match_id
              WHERE m.game_id = (SELECT id FROM g) AND l.network = p_network
                AND l.kind = 'stake_lock' AND l.released_at IS NULL), 0)::bigint,
    coalesce((SELECT sum(l.amount_sun) FROM public.game_ledger l
               JOIN public.game_matches m ON m.id = l.match_id
              WHERE m.game_id = (SELECT id FROM g) AND l.network = p_network
                AND l.kind = 'rake'), 0)::bigint,
    -- Enum casts are schema-qualified because this function runs with an EMPTY search_path (the project's
    -- standard for SECURITY DEFINER). An unqualified `::tx_type` resolves to nothing here — and it fails
    -- at CREATE time, not at call time, which is the good kind of failure.
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.from_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'sweep'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint,
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.to_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'game_stake'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint,
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.from_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'game_payout'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint;
$$;

COMMENT ON FUNCTION public.game_wallet_accounting(text, text) IS
  'Splits a per-game wallet''s balance into what the platform owns and what it owes. owed_to_winners_sun is the ONLY figure the sweep may gate on: settled-but-not-disbursed matches, valued at the pre-fee payout. Everything else is reporting. Service-role only.';

REVOKE ALL ON FUNCTION public.game_wallet_accounting(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.game_wallet_accounting(text, text) TO service_role;

/* ═══════════════════════ 3. every game that has a wallet, in one read ═══════════════════════ */
-- So the admin screen does not have to know which games exist, and a game added later appears by
-- itself. Returns one row per (game, active wallet) pair on the given network.

CREATE OR REPLACE FUNCTION public.game_wallets_on_network(p_network text)
RETURNS TABLE (game_slug text, game_name text, role text, address varchar, wallet_id uuid, label text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT g.slug,
         coalesce(g.name_i18n ->> 'en', g.slug),
         pw.role, pw.address, pw.wallet_id, pw.label
    FROM public.games g
    JOIN public.platform_wallets pw
      ON pw.role = g.slug || '_wallet' AND pw.network = p_network AND pw.is_active
   ORDER BY g.sort_order, g.slug;
$$;

COMMENT ON FUNCTION public.game_wallets_on_network(text) IS
  'Every game that has an active per-game wallet on this network. Drives the admin finance screen so a newly-added game needs no UI change.';

REVOKE ALL ON FUNCTION public.game_wallets_on_network(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.game_wallets_on_network(text) TO service_role;

/* ═══════════════════════ 4. the sweep policy, per game wallet ═══════════════════════ */
-- Same shape as the platform_fee / pro roles so there is one mental model for "how does money leave a
-- treasury wallet", and the same hard rule: THE DESTINATION IS NEVER IN THE REQUEST. It is read from
-- here, written ahead of time, so a compromised admin session cannot redirect a sweep in one step.
--
-- Keys are `{role}_*`, derived — adding chess means inserting four rows, not editing code.
--
-- Deliberately seeded with NO destination: a sweep that cannot name where it is going must refuse, and
-- an address invented by a migration is exactly the kind of default nobody chose.

INSERT INTO public.platform_settings (key, value)
VALUES
  ('backgammon_wallet_cold_wallet_address', 'null'::jsonb),
  -- The threshold is compared against the PLATFORM'S SHARE, never the raw balance. 50 native units on a
  -- 5% rake is roughly a hundred 10-TRX matches — often enough to be worth a transfer's burn, rare
  -- enough that the burn is noise against the amount.
  ('backgammon_wallet_sweep_threshold',     '50'::jsonb),
  -- Left in the wallet on top of everything owed: a settlement landing mid-sweep still has to be able to
  -- pay its own network burn, and an empty wallet cannot. 5 native units ≈ 18 transfers' worth of TRON
  -- bandwidth burn at the observed ~0.27.
  ('backgammon_wallet_sweep_reserve',       '5'::jsonb),
  ('backgammon_wallet_auto_sweep_enabled',  'false'::jsonb)
ON CONFLICT (key) DO NOTHING;

/* ═══════════════════════ 5. the USD rate stops being a number somebody typed ═══════════════════════ */
-- 🩸 `trx_usd_rate` was seeded '0.12' in 20260605180000 and never touched again. Every USD figure in the
-- admin finance screens multiplied by it, so on the day this was written it reported TRX at 0.12 against
-- a real 0.33 — every treasury balance shown at roughly a THIRD of its value. A rate that has to be
-- maintained by hand is a rate that is wrong, and a wrong one here is worse than none: it looks
-- authoritative.
--
-- The platform already runs a live oracle (PriceOracleService → CoinGecko) for ticket pricing, which is
-- fail-closed and cached. The admin screens now read THAT. This row is kept only as the last-resort
-- fallback for when the oracle cannot be reached, and is re-seeded to something honest so that even the
-- fallback is not a fabrication — but the UI labels it as stale whenever it is the one being used.

UPDATE public.platform_settings
   SET value = '0.33'::jsonb
 WHERE key = 'trx_usd_rate' AND (value::text)::numeric < 0.2;

COMMENT ON TABLE public.platform_settings IS
  'Platform-wide key/value config (jsonb). NOTE: trx_usd_rate is a FALLBACK only — the admin finance screens read the live CoinGecko oracle and use this value solely when the oracle cannot be reached.';
