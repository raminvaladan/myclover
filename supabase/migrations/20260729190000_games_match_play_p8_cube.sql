-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Match play, Phase 8 — the doubling cube reaches the database. INERT until an operator says so.
--
-- Plan: docs/games-match-play-plan.md. Phase 7 taught `Clover.Core` the cube's rules; this migration
-- gives a match somewhere to keep one, and gives the transcript three new kinds of ply to record.
--
-- ── Why the cube is COLUMNS and not the state blob ────────────────────────────────────────────
-- Exactly the reason the series is (Phase 1): `BackgammonMatchState.FromJson` THROWS on a version
-- mismatch, and a match whose state cannot be read is voided and refunded by design — so a blob
-- version bump voids every match in flight at the instant of deploy. Phase 7 also established a
-- second consequence nobody had written down: `BackgammonGame.Canonical()` is what
-- `game_moves.state_hash_after` hashes, so changing what it emits invalidates every hash EVER
-- recorded, and both replayers start rejecting honest finished matches. Columns cost nothing and
-- avoid both. Nothing in this initiative bumps either version.
--
-- ── Why `cube_offer` exists, when the plan only listed three columns ──────────────────────────
-- A double that has been offered and not yet answered is durable state: both players may reconnect
-- while it sits on the table, and the answerer's clock is running the whole time. It cannot live in
-- the state blob (above), so it is a column like the rest of the cube.
--
-- ── Born inert, again ─────────────────────────────────────────────────────────────────────────
-- `cube_value` 1, `cube_owner`/`cube_offer` null, `crawford_done` false: a centred, unturned cube,
-- which is what every match ever played here has had. And the cube is not reachable at all unless
-- `games_settings.match.cube` is true, which it is not — `MatchSettings.Cube` defaults to false.
--
-- ── PG 11+ ────────────────────────────────────────────────────────────────────────────────────
-- ADD COLUMN ... NOT NULL DEFAULT <constant> stores the default in the catalog rather than rewriting
-- the table, so game_matches is metadata-only here. The CHECK on game_moves.kind is re-created,
-- which DOES scan the table once to validate — game_moves is append-only and every existing row
-- carries one of the six old kinds, so it passes; stated because a constraint swap on the biggest
-- table in the section is the thing a reader should be told about rather than left to discover.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════

/* ═════════════════════════════ game_matches — the cube's four facts ═════════════════════════ */

ALTER TABLE public.game_matches
  ADD COLUMN IF NOT EXISTS cube_value    smallint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS cube_owner    text,
  ADD COLUMN IF NOT EXISTS cube_offer    text,
  ADD COLUMN IF NOT EXISTS crawford_done boolean  NOT NULL DEFAULT false;

ALTER TABLE public.game_matches DROP CONSTRAINT IF EXISTS game_matches_cube_value_sane;
ALTER TABLE public.game_matches DROP CONSTRAINT IF EXISTS game_matches_cube_owner_sane;
ALTER TABLE public.game_matches DROP CONSTRAINT IF EXISTS game_matches_cube_offer_sane;
ALTER TABLE public.game_matches DROP CONSTRAINT IF EXISTS game_matches_cube_centred_sane;

-- The seven faces a cube can show. Enumerated rather than bounded, because the values BETWEEN them
-- are the tell: a 3 or a 6 did not come from doubling, it came from something going wrong, and a
-- range check would let it through to multiply somebody's score.
ALTER TABLE public.game_matches ADD CONSTRAINT game_matches_cube_value_sane
  CHECK (cube_value IN (1, 2, 4, 8, 16, 32, 64));

ALTER TABLE public.game_matches ADD CONSTRAINT game_matches_cube_owner_sane
  CHECK (cube_owner IS NULL OR cube_owner IN ('a', 'b'));

ALTER TABLE public.game_matches ADD CONSTRAINT game_matches_cube_offer_sane
  CHECK (cube_offer IS NULL OR cube_offer IN ('a', 'b'));

-- Centred and turned are the same fact stated twice, so the database refuses to hold them apart:
-- a cube above 1 was taken by somebody and is owned; a cube at 1 has not been turned and is not.
-- `BackgammonCube`'s constructor enforces the identical pair in C# — deliberately both, because the
-- engine protects the code path and this protects the row against everything else.
ALTER TABLE public.game_matches ADD CONSTRAINT game_matches_cube_centred_sane
  CHECK ((cube_value = 1) = (cube_owner IS NULL));

COMMENT ON COLUMN public.game_matches.cube_value IS
  'What the game in flight is worth: 1, 2, 4, 8, 16, 32 or 64. Multiplies POINTS, never money — the pot is flat and settles once, at match end. Resets to 1 at the start of every game.';
COMMENT ON COLUMN public.game_matches.cube_owner IS
  'Who may turn the cube next: a, b, or NULL for centred (either may). Ownership passes to whoever TAKES a double.';
COMMENT ON COLUMN public.game_matches.cube_offer IS
  'The side that has doubled and is waiting for an answer, or NULL. While this is set the OPPONENT is the one on the clock, not the side on roll.';
COMMENT ON COLUMN public.game_matches.crawford_done IS
  'Has the Crawford game been played? The one game after either player first reaches match_to - 1 is played without the cube; after it, doubling resumes. A column and not a derivation, because once both players are past match point the score can no longer say whether the free game already happened.';

/* ═════════════════════════════ game_moves — three new kinds of ply ═══════════════════════════ */

-- ⚠️ `pass` ALREADY MEANS "a turn with no legal move" and has since Phase 0. The cube's decline is
-- therefore `drop`, never `pass`. Confusing the two would make a declined double look like an
-- unplayable roll to both replayers and to anybody reading the transcript.
ALTER TABLE public.game_moves DROP CONSTRAINT IF EXISTS game_moves_kind_check;
ALTER TABLE public.game_moves ADD CONSTRAINT game_moves_kind_check
  CHECK (kind IN ('roll', 'move', 'pass', 'resign', 'timeout', 'system', 'double', 'take', 'drop'));

COMMENT ON CONSTRAINT game_moves_kind_check ON public.game_moves IS
  'roll/move/pass/resign/timeout/system since Phase 0; double/take/drop added by match play Phase 8. `pass` is an unplayable ROLL, not a declined double — that is `drop`.';

/* ═════════════════════════════ grants — deliberately none, again ════════════════════════════ */
--
-- 🚨 Read the Phase 1 migration's grants note before "fixing" this. game_matches carries a
-- COLUMN-SCOPED `GRANT SELECT (…) TO authenticated`, so these four columns are NOT covered by it —
-- and that is correct, because the browser reads neither game_matches nor game_moves. Every byte a
-- player sees arrives through the API's MatchSnapshot or the SignalR hub, the public verifier
-- included. A grant with no consumer is a widening pretending to be a schema change.
--
-- No index either: nothing queries these columns. They are read as part of the row a match's own
-- turn loop already locks by primary key.
