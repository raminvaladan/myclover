-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Match play, Phase 1 — a match becomes a series of games. INERT.
--
-- Plan: docs/games-match-play-plan.md. Today a MY CLOVER match is ONE game: there is no score, no
-- series and no doubling cube anywhere. This adds the columns that make "first to N points" possible
-- and NOTHING reads them yet — Phase 2 teaches the engine, Phase 3 the server, Phase 4 the lobby.
--
-- ── Why there is no new table ──────────────────────────────────────────────────────────────────
-- `game_matches` becomes the MATCH and the games inside it are numbered, rather than a `game_series`
-- parent owning child matches. Everything in the section keys off `match_id`: game_ledger, the hub
-- and presence, the share link, notifications, history, the public verifier's URL, RecoverAsync and
-- game_settlement_audit(). A parent table means re-pointing every one of them, and the money path is
-- among them. Extending the row keeps the hold, the settlement and the audit byte for byte what they
-- are today — which is the whole safety argument of this initiative.
--
-- ── Why `match_to` defaults to 1, and why that makes this migration safe ───────────────────────
-- Every existing row, and every code path that has not been taught about matches yet, reads as
-- "first to 1 point" — which is one game, which is exactly today. The feature is born inert and each
-- later phase turns on one more piece of it. Verified before writing this, because "inert" is a
-- claim and not a hope:
--
--   * GameMatchService.LoadAsync names its columns explicitly — a new column is not selected.
--   * ListHistoryJsonAsync does `select m.*`, but only into a CTE whose rows are then projected
--     through an explicit json_build_object. A wider CTE reaches nothing and nobody.
--   * MatchRow is a sealed class of init properties, not a positional record, so Dapper matches by
--     name and an unmapped column is ignored rather than shifting the mapping.
--   * The browser reads NEITHER of these tables — see the grants note at the bottom.
--
-- ── PG 11+ ────────────────────────────────────────────────────────────────────────────────────
-- ADD COLUMN ... NOT NULL DEFAULT <constant> stores the default in the catalog instead of rewriting
-- the table, so this is metadata-only on both tables. Worth stating for game_moves, which is
-- append-only and carries a BEFORE UPDATE trigger that raises: DDL is not an UPDATE, so the trigger
-- is not involved either way, but the question is the first one a careful reader asks.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════

/* ═══════════════════════════════ game_matches — the series ═══════════════════════════════ */

ALTER TABLE public.game_matches
  ADD COLUMN IF NOT EXISTS match_to   smallint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS score_a    smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS score_b    smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS game_index smallint NOT NULL DEFAULT 0;

-- Named and re-created rather than added inline, so a replay of this file is not a second anonymous
-- constraint with a serial-numbered name.
ALTER TABLE public.game_matches DROP CONSTRAINT IF EXISTS game_matches_match_to_sane;
ALTER TABLE public.game_matches DROP CONSTRAINT IF EXISTS game_matches_scores_sane;
ALTER TABLE public.game_matches DROP CONSTRAINT IF EXISTS game_matches_game_index_sane;

-- A SANITY bound, deliberately not the product's list.
--
-- Ramin's chosen lengths are 1,3,5,7,9,11,13,15 and they live in `games_settings.match.lengths`
-- (Phase 4), where an operator can change them — the same discipline the speed presets already use:
-- the allow-list is the gate, and the server refuses a value that is not on it. Hard-coding 15 here
-- would mean a migration to offer 21, and a raw constraint violation instead of a clean refusal.
--
-- ⚠️ Oddness is deliberately NOT enforced, and the reason is worth writing down because the opposite
-- looks obviously right: real matches are odd by TRADITION, not because an even one can tie. A tie is
-- structurally impossible here — exactly one player scores per game and the match ends the instant
-- someone reaches the target — so an even length is perfectly playable, and a CHECK forbidding it
-- would be a second, stricter, silent gate behind the allow-list that is already the gate.
ALTER TABLE public.game_matches ADD CONSTRAINT game_matches_match_to_sane
  CHECK (match_to >= 1 AND match_to <= 99);

-- No upper bound: a single game is worth up to 3 points (backgammon) times up to 64 (the cube), so a
-- final score legitimately overshoots the target by a lot. smallint has the room; a tighter CHECK
-- would only be a bug waiting for the first 8-cube gammon.
ALTER TABLE public.game_matches ADD CONSTRAINT game_matches_scores_sane
  CHECK (score_a >= 0 AND score_b >= 0);

ALTER TABLE public.game_matches ADD CONSTRAINT game_matches_game_index_sane
  CHECK (game_index >= 0);

COMMENT ON COLUMN public.game_matches.match_to IS
  'Points that win this MATCH. 1 = a single game, which is every row that existed before match play and the behaviour of the whole section until Phase 3. Chosen at creation from the games_settings.match.lengths allow-list and never retuned — the column IS the snapshot.';
COMMENT ON COLUMN public.game_matches.score_a IS
  'Points player_a has won in this match. A game is worth 1 (normal), 2 (gammon) or 3 (backgammon), multiplied by the doubling cube. Points decide the MATCH; they never decide the money — the pot is flat and settles once, at match end.';
COMMENT ON COLUMN public.game_matches.score_b IS
  'Points player_b has won in this match. See score_a.';
COMMENT ON COLUMN public.game_matches.game_index IS
  'Which game inside the match is in flight, 0-based. Stays 0 for a 1-point match.';

/* ═══════════════════════════════ game_moves — which game a ply belongs to ═══════════════════ */

-- `ply` stays MATCH-wide and monotonic, so UNIQUE (match_id, ply) and the append-only trigger are
-- untouched; this column only says which game inside the match a ply belongs to, so the transcript
-- can be sliced per game by the replayers in Phase 6.
ALTER TABLE public.game_moves
  ADD COLUMN IF NOT EXISTS game_index smallint NOT NULL DEFAULT 0;

ALTER TABLE public.game_moves DROP CONSTRAINT IF EXISTS game_moves_game_index_sane;
ALTER TABLE public.game_moves ADD CONSTRAINT game_moves_game_index_sane
  CHECK (game_index >= 0);

COMMENT ON COLUMN public.game_moves.game_index IS
  'Which game inside the match this ply belongs to, 0-based. `ply` remains match-wide and monotonic — this is a slice key, not a sequence.';

/* ═════════════════════════════════ grants — deliberately none ═════════════════════════════════ */
--
-- 🚨 Read this before "fixing" it.
--
-- game_matches carries a COLUMN-SCOPED `GRANT SELECT (…) TO authenticated` from Phase 0
-- (20260725120000), so a new column is NOT covered by it. The reflex is to add one. Don't:
--
--   * Phase 0 of this initiative read the live DB and found game_matches at 40 columns with only 30
--     granted. Among the ungranted are `visibility` and `invited_player`, which games Phase 9 added
--     — ungranted — and nothing broke.
--   * There is no `.from('game_matches')` or `.from('game_moves')` anywhere in the webapp outside
--     lib/admin/* (which uses createAdminClient() ⇒ service_role, unaffected by these grants), and
--     no `select('*')` against either. The three non-admin mentions in the codebase are comments.
--   * Every match byte a player sees arrives through the ASP.NET API's MatchSnapshot or the SignalR
--     hub — INCLUDING the public verifier, which fetches /api/v1/games/matches/{id}/verify rather
--     than the table.
--
-- So the established posture on these two tables is: grant only what the browser reads, and the
-- browser reads nothing. A grant with no consumer is a widening pretending to be a schema change.
-- The rule still bites in full on `games`, the registry, which the browser DOES read directly — any
-- column Phase 4 adds there needs its own GRANT SELECT and a place in every `.select('…')` list.
--
-- No index either, and for the same reason: nothing queries these columns yet. Phase 6 adds one if
-- slicing the transcript by game turns out to need it, measured rather than guessed.
