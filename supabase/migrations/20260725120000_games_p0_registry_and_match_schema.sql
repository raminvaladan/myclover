-- MY CLOVER — Games section, Phase 0: registry + match/transcript schema + visibility framework.
--
-- Opens a new product surface: skill games playable free or for native-TRX stakes, starting with
-- Backgammon. This migration ships the persistent shapes ONLY — no gameplay, no money movement.
-- The section is DARK on arrival (`games.status = 'hidden'`, `games_settings.enabled = false`), so
-- applying it changes nothing a user can see.
--
-- Three tables + one settings key:
--   games         — the registry an admin operates: which games exist, their state, who may see
--                   them, stake bounds, rake. One row per game (backgammon today, chess later).
--   game_matches  — one row per match, free or staked, from open challenge to settled result.
--   game_moves    — the append-only transcript. THE source of truth for replay, dispute and the
--                   public provably-fair verify page built in Phase 4.
--
-- ══ ACCESS MODEL — read this before adding a column ══
--
-- Every DB tier connects as `postgres` (which owns these tables and bypasses RLS), so the policies
-- below exist for exactly one caller: the BROWSER, via PostgREST as `anon` / `authenticated`.
-- Two deliberate choices, both learned the hard way on this platform:
--
--  1. The browser gets NO INSERT/UPDATE/DELETE grant on any of these tables. Not "a policy that
--     forbids it" — no grant at all. Row-level security scopes ROWS, not COLUMNS, so a row policy
--     paired with a table-wide write grant leaves every privileged column writable by whoever can
--     write the row. Writes here happen server-side or not at all.
--
--  2. Browser SELECT grants are COLUMN-SCOPED, listing today's columns by name. This is not
--     bookkeeping. Phase 4 adds `server_seed` to game_matches — the secret whose hash is published
--     before the dice are rolled and which must stay invisible until the match ends. With a
--     table-wide `GRANT SELECT`, that column would become world-readable the instant it existed,
--     silently, with no line of code to review. Column-scoped grants make every new column
--     deny-by-default; publishing one becomes a decision someone has to write down.
--
-- Statuses are CHECK constraints, and the code that reads them must state RULES ("not hidden"),
-- never allow-lists of statuses — an enumerated list is how sealed/refunding lotteries once fell
-- off the public grid. The full terminal set is defined here so later phases don't alter it.
--
-- Idempotent. Applied to the SELF-HOSTED stack (/opt/supabase on the OVH box) — the Supabase cloud
-- project is rollback-only since the 2026-07-22 cutover. Tracked here for git parity.
-- See docs/games-backgammon-plan.md — Phase 0.

/* ═══════════════════════════════ games (registry) ═══════════════════════════════ */

CREATE TABLE IF NOT EXISTS public.games (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug              text NOT NULL UNIQUE,                      -- stable key: 'backgammon', later 'chess'
  name_i18n         jsonb NOT NULL DEFAULT '{}'::jsonb,        -- { "en": "Backgammon", "fa": "تخته‌نرد", … }
  description_i18n  jsonb NOT NULL DEFAULT '{}'::jsonb,
  icon              text,                                      -- emoji / icon key for compact UI
  cover_image_url   text,                                      -- hub card + OG art
  status            text NOT NULL DEFAULT 'hidden'
                      CHECK (status IN ('hidden','coming_soon','free_only','live')),
  -- Groups this game is hidden FROM. Empty array = visible to everyone the status allows.
  -- Admins are never in this list: the panel always sees every game, including hidden ones.
  hidden_for_groups jsonb NOT NULL DEFAULT '[]'::jsonb,
  min_stake_sun     bigint NOT NULL DEFAULT 0 CHECK (min_stake_sun >= 0),
  max_stake_sun     bigint NOT NULL DEFAULT 0 CHECK (max_stake_sun >= 0),   -- 0 = no ceiling
  rake_bps          integer NOT NULL DEFAULT 0 CHECK (rake_bps >= 0 AND rake_bps <= 2000),
  sort_order        integer NOT NULL DEFAULT 0,
  meta              jsonb NOT NULL DEFAULT '{}'::jsonb,        -- per-game knobs (clock presets, …)
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- A ceiling below the floor would make every stake invalid; 0 means "unbounded", not "zero".
  CONSTRAINT games_stake_range CHECK (max_stake_sun = 0 OR max_stake_sun >= min_stake_sun),
  -- Subquery-free shape guard: must be an ARRAY, and every element must be a known group.
  -- jsonb containment (<@) does the element check without a subquery, which CHECK forbids.
  CONSTRAINT games_hidden_groups_shape CHECK (
    jsonb_typeof(hidden_for_groups) = 'array'
    AND hidden_for_groups <@ '["guest","authenticated","creator"]'::jsonb
  )
);

COMMENT ON TABLE public.games IS
  'MY CLOVER games registry (backgammon first). status + hidden_for_groups drive per-group visibility so the whole section is dark-launchable. Writes service_role only; browser reads only rows visible to its group (column-scoped SELECT).';
COMMENT ON COLUMN public.games.status IS
  'hidden = invisible to non-admins · coming_soon = visible teaser, not playable · free_only = playable with stake 0 · live = free + staked.';
COMMENT ON COLUMN public.games.hidden_for_groups IS
  'jsonb array of guest|authenticated|creator. A viewer in a listed group does not see this game at all. Admins bypass.';
COMMENT ON COLUMN public.games.max_stake_sun IS
  '0 means no ceiling — read it as "unbounded", never as "staking disabled" (that is what status=free_only is for).';

CREATE INDEX IF NOT EXISTS idx_games_visible ON public.games (status, sort_order);

CREATE OR REPLACE FUNCTION public.touch_games_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS trg_games_touch ON public.games;
CREATE TRIGGER trg_games_touch
  BEFORE UPDATE ON public.games
  FOR EACH ROW EXECUTE FUNCTION public.touch_games_updated_at();

/* ═══════════════════════════════ game_matches ═══════════════════════════════ */

CREATE TABLE IF NOT EXISTS public.game_matches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id      uuid NOT NULL REFERENCES public.games(id) ON DELETE RESTRICT,
  status       text NOT NULL DEFAULT 'open_challenge'
                 CHECK (status IN (
                   'open_challenge',  -- waiting for an opponent; no stake locked yet
                   'matched',         -- both players present, seeds exchanged (Phase 4)
                   'staking',         -- escrow in flight (Phase 5)
                   'in_progress',     -- the clock is running
                   'finished',        -- played to a result and settled
                   'adjudicating',    -- disputed; stakes stay escrowed until an admin rules
                   'voided',          -- no result stands; stakes refunded
                   'cancelled'        -- open challenge withdrawn before any stake existed
                 )),
  player_a     uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,   -- challenger
  player_b     uuid REFERENCES public.users(id) ON DELETE RESTRICT,            -- null until matched
  stake_sun    bigint NOT NULL DEFAULT 0 CHECK (stake_sun >= 0),               -- 0 = free play
  network      wallet_network NOT NULL DEFAULT active_network_dbvalue()::wallet_network,
  winner       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  result_kind  text CHECK (result_kind IN (
                 'normal','gammon','backgammon','timeout','resign','forfeit_abandon','void'
               )),
  -- Canonical engine state (Phase 1 serialization). The transcript in game_moves is authoritative;
  -- this is the fast-path snapshot so a reconnect does not replay every ply.
  state        jsonb NOT NULL DEFAULT '{}'::jsonb,
  clock        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- per-side remaining move time + reserve bank
  -- Rake/clock knobs SNAPSHOTTED at creation, so retuning games_settings never changes the terms of
  -- a match already in flight (same discipline as the lottery's draw-settings snapshot).
  settings     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ply_count    integer NOT NULL DEFAULT 0 CHECK (ply_count >= 0),
  started_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT game_matches_distinct_players CHECK (player_b IS NULL OR player_b <> player_a),
  CONSTRAINT game_matches_winner_is_a_player CHECK (
    winner IS NULL OR winner = player_a OR winner = player_b
  )
);

COMMENT ON TABLE public.game_matches IS
  'MY CLOVER game matches (free and staked). Writes service_role only — stake_sun/winner/settlement are never client-writable. Players read their own matches and the open-challenge lobby via RLS.';
COMMENT ON COLUMN public.game_matches.settings IS
  'Snapshot of the rake/clock knobs at creation. A match is settled on the terms it started with, never on whatever games_settings holds at the end.';
COMMENT ON COLUMN public.game_matches.stake_sun IS
  'Stake per player, in sun. 0 = free play, which skips the entire escrow layer.';

CREATE INDEX IF NOT EXISTS idx_game_matches_lobby   ON public.game_matches (game_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_matches_a       ON public.game_matches (player_a, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_matches_b       ON public.game_matches (player_b, created_at DESC) WHERE player_b IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_game_matches_winner  ON public.game_matches (winner) WHERE winner IS NOT NULL;
-- The recovery/settlement sweeps scan "still in flight" — a partial index keeps that O(open matches),
-- not O(all matches ever played).
CREATE INDEX IF NOT EXISTS idx_game_matches_active  ON public.game_matches (status, updated_at)
  WHERE status IN ('matched','staking','in_progress','adjudicating');

CREATE OR REPLACE FUNCTION public.touch_game_matches_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS trg_game_matches_touch ON public.game_matches;
CREATE TRIGGER trg_game_matches_touch
  BEFORE UPDATE ON public.game_matches
  FOR EACH ROW EXECUTE FUNCTION public.touch_game_matches_updated_at();

/* ═══════════════════════════════ game_moves ═══════════════════════════════ */
-- The transcript. Every roll, move, pass, resignation and timeout, in order, with the state hash
-- that resulted. Phase 4's public verifier replays this stream and must reach the same hashes;
-- Phase 6's crash recovery rebuilds a match from it. It is therefore append-only (below).

CREATE TABLE IF NOT EXISTS public.game_moves (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id         uuid NOT NULL REFERENCES public.game_matches(id) ON DELETE CASCADE,
  ply              integer NOT NULL CHECK (ply >= 0),
  side             text NOT NULL CHECK (side IN ('a','b','system')),
  player           uuid REFERENCES public.users(id) ON DELETE SET NULL,   -- null for system entries
  kind             text NOT NULL CHECK (kind IN ('roll','move','pass','resign','timeout','system')),
  dice             jsonb,                                    -- [d1,d2] on a roll; null otherwise
  move             jsonb NOT NULL DEFAULT '{}'::jsonb,       -- canonical move payload
  state_hash_after text,                                     -- hash of the canonical state after this ply
  server_ts        timestamptz NOT NULL DEFAULT now(),       -- server clock, the only clock that counts
  CONSTRAINT game_moves_unique_ply UNIQUE (match_id, ply)
);

COMMENT ON TABLE public.game_moves IS
  'MY CLOVER append-only match transcript — the replay/dispute/verify source of truth. UPDATE is blocked by trigger. Writes service_role only; players read their own matches'' moves.';

CREATE INDEX IF NOT EXISTS idx_game_moves_player ON public.game_moves (player) WHERE player IS NOT NULL;

-- Append-only, enforced by the database rather than by convention. There is no legitimate reason to
-- edit a ply: a correction is a new ply. Blocking UPDATE here means that when a staked match is
-- disputed, neither a future bug nor an operator with a psql prompt can quietly rewrite what
-- happened. DELETE is deliberately left alone so `ON DELETE CASCADE` from game_matches still works.
CREATE OR REPLACE FUNCTION public.game_moves_block_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'game_moves is append-only: ply % of match % cannot be modified', OLD.ply, OLD.match_id
    USING ERRCODE = 'restrict_violation';
END; $$;
DROP TRIGGER IF EXISTS trg_game_moves_append_only ON public.game_moves;
CREATE TRIGGER trg_game_moves_append_only
  BEFORE UPDATE ON public.game_moves
  FOR EACH ROW EXECUTE FUNCTION public.game_moves_block_update();

/* ═════════════════════════════════ grants ═════════════════════════════════ */

-- 🚨 REVOKE FIRST — a new table in `public` is NOT born empty-handed.
-- This stack carries `ALTER DEFAULT PRIVILEGES … GRANT ALL ON TABLES TO anon, authenticated,
-- service_role` (visible in pg_default_acl as `arwdDxtm`). Every CREATE TABLE above therefore
-- arrived with anon and authenticated already holding INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES and
-- a table-wide SELECT — leaving RLS as the only thing between a logged-in browser and the data.
-- That was measured, not assumed: the first apply of this migration was probed and came back with
-- 30 unwanted table-level write grants and 252 column-level ones, despite this file granting only
-- column-scoped SELECT. It is the same family as the SECURITY DEFINER auto-grant already
-- documented on this platform: the default is generous, and silence means it applied.
--
-- Two things break without this revoke:
--   • the column-scoped SELECT below becomes decoration — a table-wide SELECT already covers every
--     column, including ones added later, which is precisely how Phase 4's `server_seed` would end
--     up readable by every logged-in browser; and
--   • writes are held back by RLS alone, so the day anyone adds a permissive policy for an
--     unrelated reason, the write path opens with it.
REVOKE ALL ON public.games        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.game_matches FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.game_moves   FROM PUBLIC, anon, authenticated;

-- service_role: the trusted server-side path (backend + admin panel).
GRANT ALL ON public.games        TO service_role;
GRANT ALL ON public.game_matches TO service_role;
GRANT ALL ON public.game_moves   TO service_role;

-- Browser roles: SELECT only, and only on columns that exist TODAY. See the header — this is what
-- keeps Phase 4's server_seed out of the browser without anyone having to remember.
-- No INSERT/UPDATE/DELETE is granted to anon or authenticated anywhere in this file.
GRANT SELECT (
  id, slug, name_i18n, description_i18n, icon, cover_image_url, status,
  hidden_for_groups, min_stake_sun, max_stake_sun, rake_bps, sort_order, meta,
  created_at, updated_at
) ON public.games TO anon, authenticated;

GRANT SELECT (
  id, game_id, status, player_a, player_b, stake_sun, network, winner, result_kind,
  state, clock, settings, ply_count, started_at, finished_at, created_at, updated_at
) ON public.game_matches TO authenticated;

GRANT SELECT (
  id, match_id, ply, side, player, kind, dice, move, state_hash_after, server_ts
) ON public.game_moves TO authenticated;

-- ⚠️ CONSEQUENCE OF COLUMN-SCOPED GRANTS, and it is the point rather than a side effect:
-- once ANY ungranted column exists on a table, `SELECT *` from the browser fails outright with
-- "permission denied" — it does not quietly return the granted subset. So browser queries against
-- these tables must LIST their columns (`.select('id, slug, status, …')`), never `select('*')`.
-- Verified by probe: adding a throwaway column made both the targeted read and `SELECT *` fail for
-- `authenticated`, and dropping it restored them. When Phase 4 adds `server_seed`, a `select('*')`
-- left anywhere will break loudly at that moment — which is precisely the alarm we want, instead of
-- the dice secret shipping to every browser in silence.

-- Functions: same auto-grant problem, different object type. pg_default_acl also carries
-- `GRANT EXECUTE ON FUNCTIONS TO anon, authenticated`, so the three trigger functions above are
-- born callable by any browser. They are SECURITY INVOKER and refuse to run outside a trigger, so
-- the exposure is small — but the platform's standing rule is a target ACL of postgres|service_role,
-- and a rule that is followed only when the stakes look high is not a rule.
REVOKE ALL ON FUNCTION public.touch_games_updated_at()        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.touch_game_matches_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.game_moves_block_update()       FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touch_games_updated_at()        TO service_role;
GRANT EXECUTE ON FUNCTION public.touch_game_matches_updated_at() TO service_role;
GRANT EXECUTE ON FUNCTION public.game_moves_block_update()       TO service_role;

/* ══════════════════════════════════ RLS ══════════════════════════════════ */

ALTER TABLE public.games        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_moves   ENABLE ROW LEVEL SECURITY;

-- ── games ──
-- The visibility rule, stated once here and mirrored (not re-invented) in Clover.Api's GamesService
-- and webapp/lib/games/registry.ts:
--     visible to group G  ⇔  status <> 'hidden' AND hidden_for_groups does not contain G
-- Admins bypass it entirely so the panel can operate a dark game.

-- Logged-out visitors are the 'guest' group.
DROP POLICY IF EXISTS games_guest_read ON public.games;
CREATE POLICY games_guest_read ON public.games
  FOR SELECT TO anon
  USING (status <> 'hidden' AND NOT (hidden_for_groups @> '["guest"]'::jsonb));

-- Logged-in visitors are 'creator' if they hold the creator role, else 'authenticated'.
DROP POLICY IF EXISTS games_member_read ON public.games;
CREATE POLICY games_member_read ON public.games
  FOR SELECT TO authenticated
  USING (
    status <> 'hidden'
    -- jsonb containment accepts a bare scalar on the right: '["guest","creator"]' @> '"creator"'
    -- is true. COALESCE defaults an unreadable/absent user row to the least-privileged group.
    AND NOT (hidden_for_groups @> to_jsonb(
      COALESCE(
        (SELECT CASE WHEN u.role = 'creator' THEN 'creator' ELSE 'authenticated' END
           FROM public.users u WHERE u.id = auth.uid()),
        'authenticated'
      )
    ))
  );

DROP POLICY IF EXISTS games_admin_read ON public.games;
CREATE POLICY games_admin_read ON public.games
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

-- ── game_matches ──
DROP POLICY IF EXISTS game_matches_player_read ON public.game_matches;
CREATE POLICY game_matches_player_read ON public.game_matches
  FOR SELECT TO authenticated
  USING (player_a = auth.uid() OR player_b = auth.uid());

-- The lobby: anyone logged in may see challenges that are still waiting for an opponent — that is
-- the whole point of an open challenge. Nothing else about other people's matches is readable here.
DROP POLICY IF EXISTS game_matches_lobby_read ON public.game_matches;
CREATE POLICY game_matches_lobby_read ON public.game_matches
  FOR SELECT TO authenticated
  USING (status = 'open_challenge');

DROP POLICY IF EXISTS game_matches_admin_read ON public.game_matches;
CREATE POLICY game_matches_admin_read ON public.game_matches
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

-- ── game_moves ──
-- Players read the transcript of matches they played. The PUBLIC verify page (Phase 4) is served
-- server-side, so no anon policy is opened here — publishing a finished match's transcript to the
-- world is a Phase 4 decision, made in Phase 4, not a door left ajar now.
DROP POLICY IF EXISTS game_moves_player_read ON public.game_moves;
CREATE POLICY game_moves_player_read ON public.game_moves
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.game_matches m
    WHERE m.id = match_id AND (m.player_a = auth.uid() OR m.player_b = auth.uid())
  ));

DROP POLICY IF EXISTS game_moves_admin_read ON public.game_moves;
CREATE POLICY game_moves_admin_read ON public.game_moves
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

/* ═══════════════════════════ games_settings (defaults) ═══════════════════════════ */
-- Section master switch + the knobs later phases read. `enabled = false` keeps the whole section
-- dark regardless of any individual game's status; Phase 7's admin panel flips these.
-- ON CONFLICT DO NOTHING: re-running must never reset a switch an admin has already set.

INSERT INTO public.platform_settings (key, value) VALUES (
  'games_settings',
  jsonb_build_object(
    'enabled',             false,                 -- master switch for the whole Games section
    'default_rake_bps',    500,                   -- 5% of the pot on staked matches
    'daily_stake_cap_sun', 0,                     -- 0 = no per-user daily cap yet (Phase 5)
    'clock', jsonb_build_object(
      'per_move_seconds',      20,
      'reserve_seconds',       120,
      'grace_trigger_seconds', 15,                -- reserve below this arms the one-time floor…
      'grace_floor_seconds',   30                 -- …giving a dropped player this long to return
    ),
    'matchmaking', jsonb_build_object(
      'queue_timeout_seconds',   120,
      'challenge_expiry_seconds', 900
    )
  )
) ON CONFLICT (key) DO NOTHING;

/* ═══════════════════════════════ seed: backgammon ═══════════════════════════════ */
-- Ships HIDDEN. Names/descriptions in all 22 shipped locales (same locale→text map convention as
-- support_categories, so the hub is localized from day one). Re-running refreshes the copy but
-- never the operational columns — status, visibility, stakes and rake belong to the admin panel
-- once it exists, and a migration replay must not silently un-hide a live game or reset its rake.

INSERT INTO public.games (slug, name_i18n, description_i18n, icon, status, sort_order, min_stake_sun, max_stake_sun, rake_bps)
VALUES (
  'backgammon',
  '{"en":"Backgammon","fa":"تخته‌نرد","ar":"الطاولة","he":"שש בש","de":"Backgammon","fr":"Backgammon","it":"Backgammon","ro":"Table","tr":"Tavla","es":"Backgammon","pt-BR":"Gamão","pt-PT":"Gamão","ru":"Нарды","uk":"Нарди","bg":"Табла","el":"Τάβλι","zh-CN":"双陆棋","zh-SG":"双陆棋","ja":"バックギャモン","ko":"백개먼","th":"แบ็กแกมมอน","hi":"बैकगैमौन"}'::jsonb,
  '{"en":"Play live backgammon — free or for TRX stakes — with provably fair dice you can verify yourself.","fa":"تخته‌نرد زنده بازی کنید — رایگان یا با شرط TRX — با تاس‌هایی که منصفانه بودنشان قابل اثبات و بررسی است.","ar":"العب الطاولة مباشرة — مجانًا أو برهان TRX — بنرد عادل يمكنك التحقق منه بنفسك.","he":"שחקו שש בש בזמן אמת — בחינם או בהימור TRX — עם קוביות הוגנות שניתן לאמת בעצמכם.","de":"Spiele Backgammon live — kostenlos oder um TRX — mit beweisbar fairen Würfeln, die du selbst prüfen kannst.","fr":"Jouez au backgammon en direct — gratuitement ou avec des mises en TRX — avec des dés à équité prouvable que vous pouvez vérifier vous-même.","it":"Gioca a backgammon dal vivo — gratis o con puntate in TRX — con dadi a equità dimostrabile che puoi verificare tu stesso.","ro":"Joacă table live — gratuit sau pe mize în TRX — cu zaruri corecte, verificabile de tine.","tr":"Canlı tavla oyna — ücretsiz veya TRX bahisleriyle — kendin doğrulayabileceğin kanıtlanabilir adil zarlarla.","es":"Juega backgammon en vivo — gratis o apostando TRX — con dados de equidad demostrable que puedes verificar tú mismo.","pt-BR":"Jogue gamão ao vivo — grátis ou apostando TRX — com dados de justiça comprovável que você mesmo pode verificar.","pt-PT":"Jogue gamão ao vivo — grátis ou com apostas em TRX — com dados de justiça comprovável que pode verificar você mesmo.","ru":"Играйте в нарды онлайн — бесплатно или на ставки в TRX — с честными костями, которые вы можете проверить сами.","uk":"Грайте в нарди онлайн — безкоштовно або на ставки в TRX — з чесними кубиками, які ви можете перевірити самі.","bg":"Играйте табла на живо — безплатно или на залози в TRX — със зарове с доказуема честност, които можете да проверите сами.","el":"Παίξτε τάβλι ζωντανά — δωρεάν ή με στοίχημα σε TRX — με ζάρια αποδεδειγμένης δικαιοσύνης που μπορείτε να επαληθεύσετε μόνοι σας.","zh-CN":"在线畅玩双陆棋——免费或以 TRX 下注——骰子公平可证，人人可自行验证。","zh-SG":"在线畅玩双陆棋——免费或以 TRX 下注——骰子公平可证，人人可自行验证。","ja":"バックギャモンをライブでプレイ — 無料でも TRX を賭けても。サイコロの公平性は自分で検証できます。","ko":"백개먼을 실시간으로 즐기세요 — 무료 또는 TRX 베팅으로. 주사위의 공정성은 직접 검증할 수 있습니다.","th":"เล่นแบ็กแกมมอนสด — ฟรีหรือเดิมพันด้วย TRX — ด้วยลูกเต๋าที่พิสูจน์ความยุติธรรมได้ด้วยตัวคุณเอง","hi":"बैकगैमौन लाइव खेलें — मुफ़्त या TRX दांव पर — ऐसे पासों के साथ जिनकी निष्पक्षता आप खुद जाँच सकते हैं।"}'::jsonb,
  '🎲',
  'hidden',
  1,
  0,
  0,
  500
)
ON CONFLICT (slug) DO UPDATE
  SET name_i18n        = EXCLUDED.name_i18n,
      description_i18n = EXCLUDED.description_i18n,
      icon             = EXCLUDED.icon;
