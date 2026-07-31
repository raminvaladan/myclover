-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- MY CLOVER — Backgammon TOURNAMENTS, Phase 0b: the undersubscribed field, decided. Still INERT.
--
-- Phase 0 (20260731120000) deliberately refused to answer one question in a CHECK constraint and
-- tabled it for a human: single elimination needs a power-of-two field, so what happens when 13
-- people pay into a 16-slot bracket? Ramin asked for the standard answer. This is it, and it is
-- BYES — the same thing every real tournament on earth does.
--
-- ── Why byes, and not the two alternatives ──────────────────────────────────────────────────────
--
-- The plan's original instinct was "no byes", on the fair reasoning that a bye is a free win. The
-- two bye-free options were:
--
--   (a) run only on a FULL field (min_players = capacity). On a platform this young, that means
--       almost every early tournament dies at 15/16 and refunds a field that WANTED to play. A
--       tournament that cancels is a worse experience for the host and for all fifteen of them than
--       any bye could ever be.
--   (b) shrink the bracket to the largest power of two ≤ entries, refunding the rest. This refuses
--       people AFTER taking their money, and it scales the wrong way: a 31-entry field would turn
--       15 payers away.
--
-- Both fail the same test — somebody who paid does not get to play. Byes fail nobody. And the usual
-- objection to a bye, that whoever hands them out can steer the bracket, does not survive contact
-- with this platform: the draw is provably fair, so the byes fall out of the SAME commit-reveal +
-- future-TRON-block permutation as the pairings. Neither the creator nor MY CLOVER can choose who
-- gets one, and a stranger can recompute every one of them. That is strictly stronger than the real
-- world, where byes are handed to top seeds by a committee's ranking.
--
-- ── The rule, in full, for the engine to implement in P3 ────────────────────────────────────────
--
--   N = entries `confirmed` at registration close.
--   N < min_players            ⇒ cancel + full refund. Unchanged: still the target-lottery shape.
--   otherwise bracket_size B    = the SMALLEST power of two ≥ N  (never the largest ≤ N — that is
--                                 option (b), the one that cuts payers).
--   byes = B − N, placed in round 1, one per round-1 slot, chosen by the fair permutation.
--
-- Two properties worth stating because they are provable rather than hoped for:
--   * B − N < B/2 always. B is the smallest power of two ≥ N, so N > B/2, so byes < B/2 = the number
--     of round-1 slots. There is therefore ALWAYS room to give every bye its own round-1 slot, which
--     means no two byes can ever meet in round 2 — the standard requirement of bracket construction,
--     satisfied structurally rather than by a placement heuristic that might fail.
--   * Nobody who paid is ever turned away. That is the whole point.
--
-- Seeding note for whenever ratings exist: the world standard is to give byes to the TOP seeds.
-- MY CLOVER has no rating system, so the draw is uniform and so are the byes — which is the fairest
-- thing available without ratings, and the only one that stays verifiable.
--
-- ── What actually changes here ─────────────────────────────────────────────────────────────────
--
-- Almost nothing, because Phase 0 kept `capacity` and `bracket_size` apart precisely so this
-- decision would cost one migration instead of a redesign. A bracket node gains a `bye` status, and
-- two shape constraints pin down what each status means about the players in the slot.
--
-- 🚨 A bye is NOT a walkover, and merging them would be a modelling error with a user-visible cost:
--     walkover — both players were known and one did not show inside their window. Someone forfeited.
--     bye      — there was never an opponent. Nobody did anything wrong.
-- They read differently on the bracket page, they say different things to the player, and only one
-- of them is anybody's fault. Same outcome, different fact.
--
-- Idempotent. Applied to the SELF-HOSTED stack. Nothing reads these tables yet.
--
-- ⚠️ Phase 0's migration is already applied and pushed, so it is not edited: a migration file that
-- no longer describes what ran is worse than an extra file.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE public.game_tournament_matches DROP CONSTRAINT IF EXISTS game_tournament_matches_status_check;
ALTER TABLE public.game_tournament_matches ADD CONSTRAINT game_tournament_matches_status_check
  CHECK (status IN (
    'pending',     -- the slot exists; at least one player is still undecided
    'ready',       -- both players known, the game_matches row is created, not started
    'in_progress',
    'finished',    -- played to a result
    'walkover',    -- a side did not show inside its window; the other advances, no game played
    'bye',         -- there was no opponent to begin with; the fair draw put this player through
    'void'         -- the tournament was cancelled while this node was live
  ));

-- A bye is exactly one player and no opponent. Stating it as a constraint stops the shape that would
-- otherwise be easy to write by accident — a "bye" node carrying two players, which is a match.
ALTER TABLE public.game_tournament_matches DROP CONSTRAINT IF EXISTS game_tournament_matches_bye_shape;
ALTER TABLE public.game_tournament_matches ADD CONSTRAINT game_tournament_matches_bye_shape
  CHECK (status <> 'bye' OR (player_a IS NOT NULL AND player_b IS NULL));

-- ...and the mirror image: anything that was PLAYED, or that someone failed to turn up for, had two
-- players by definition. This is what stops a half-built round being marked in progress.
ALTER TABLE public.game_tournament_matches DROP CONSTRAINT IF EXISTS game_tournament_matches_played_shape;
ALTER TABLE public.game_tournament_matches ADD CONSTRAINT game_tournament_matches_played_shape
  CHECK (
    status NOT IN ('in_progress','finished','walkover')
    OR (player_a IS NOT NULL AND player_b IS NOT NULL)
  );

COMMENT ON COLUMN public.game_tournament_matches.status IS
  'pending → ready → in_progress → finished, or walkover (a side did not show) or bye (there was never an opponent — B−N of these in round 1, chosen by the provably-fair draw) or void (tournament cancelled). A bye and a walkover reach the same outcome from opposite facts and must never be merged.';

COMMENT ON COLUMN public.game_tournaments.bracket_size IS
  'The bracket that ran: the SMALLEST power of two >= confirmed entries, so nobody who paid is ever turned away. bracket_size − confirmed entries = the number of round-1 byes, and that count is provably < bracket_size/2, so every bye gets its own round-1 slot and no two byes can meet. NULL until the draw.';

COMMENT ON COLUMN public.game_tournaments.min_players IS
  'Confirmed entries needed at registration close. Below it the tournament cancels and every entry is refunded in full — the target-based-lottery shape. Above it the field always plays: a non-power-of-two count is filled out with byes, never trimmed by refusing payers.';
