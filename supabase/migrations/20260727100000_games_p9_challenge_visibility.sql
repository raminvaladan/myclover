-- MY CLOVER — Games section, Phase 9: who a challenge is FOR.
--
-- Until now every open challenge was the same thing: an offer to the world, taken by whoever pressed
-- "play" next. That is the right default and it stays the default. But three of the things Phase 9 owes
-- are all the same missing idea wearing different clothes:
--
--   • "play my friend"      — a challenge addressed to one named person,
--   • "here is a link"      — a challenge only someone holding the link can take,
--   • "rematch"             — the same thing again, addressed to the person you just played.
--
-- All three are one column: a challenge that is NOT for whoever arrives first.
--
-- ══ WHY THIS IS A COLUMN AND NOT A CONVENTION ══
--
-- The tempting cheap version is "share the match id and let anyone join by id". It is wrong, and the
-- failure is specific: you post a challenge, send the link to a friend, and a stranger's quick-match
-- takes it thirty seconds before your friend opens it. Your friend arrives at a match already in
-- progress between two other people. With a stake on it, that stranger has taken a game your friend
-- was funding themselves to play.
--
-- So the claim path has to be able to ASK whether a challenge is available to the person asking, which
-- means the answer has to be stored. `visibility` is that answer:
--
--   public  — listed in the lobby, claimable by quick-match, joinable by id. The default; unchanged
--             behaviour for every row that already exists.
--   link    — not listed, NOT claimable by quick-match. Joinable only by someone who has the id. The
--             id is a v4 uuid, so "has the link" is 122 bits of not-guessing-it, not a secret we made up.
--   direct  — not listed to anyone but the invitee, and only the invitee may take it.
--
-- ══ WHAT THIS MIGRATION DELIBERATELY DOES NOT DO ══
--
-- It does not grant the new columns to `anon` or `authenticated`. That is not an omission — Phase 0
-- revoked the table-wide grants and replaced them with a column list precisely so that a column added
-- later is private until someone decides otherwise, the same discipline that kept Phase 4's
-- `server_seed` out of every browser. Nothing in the product needs a browser to read these: the lobby
-- is served by the API, which connects as `postgres`.
--
-- It also adds no settlement, no money and no new way to end a match. A directed challenge that nobody
-- takes is swept by the Phase 6 stale-challenge sweep like any other, because it IS any other — the
-- only thing this changes is who is allowed to claim it.
--
-- Idempotent. Applied to the SELF-HOSTED stack. See docs/games-backgammon-plan.md — Phase 9.

/* ═══════════════════════ challenge visibility ═══════════════════════ */

ALTER TABLE public.game_matches
  ADD COLUMN IF NOT EXISTS visibility     text NOT NULL DEFAULT 'public',
  ADD COLUMN IF NOT EXISTS invited_player uuid REFERENCES public.users(id) ON DELETE SET NULL;

-- Added separately from the column so a re-run does not fail on an existing constraint, and so the
-- rule reads as a rule rather than as a column decoration.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.game_matches'::regclass AND conname = 'game_matches_visibility_valid'
  ) THEN
    ALTER TABLE public.game_matches
      ADD CONSTRAINT game_matches_visibility_valid
      CHECK (visibility IN ('public', 'link', 'direct'));
  END IF;

  -- The two columns are one fact and must not be able to disagree. A 'direct' challenge with nobody
  -- invited would be a challenge nobody on earth may take — invisible to the lobby and refused by the
  -- claim guard — i.e. a row that occupies a player's one-match-at-a-time slot forever. And an invitee
  -- on a 'public' row would be a promise the claim path does not keep, since quick-match may take it.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.game_matches'::regclass AND conname = 'game_matches_invite_matches_visibility'
  ) THEN
    ALTER TABLE public.game_matches
      ADD CONSTRAINT game_matches_invite_matches_visibility
      CHECK ((visibility = 'direct') = (invited_player IS NOT NULL));
  END IF;

  -- You cannot challenge yourself. Distinct from game_matches_distinct_players, which guards the seats
  -- AFTER the match is claimed; this guards the invitation before anyone has sat down.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.game_matches'::regclass AND conname = 'game_matches_invite_not_self'
  ) THEN
    ALTER TABLE public.game_matches
      ADD CONSTRAINT game_matches_invite_not_self
      CHECK (invited_player IS NULL OR invited_player <> player_a);
  END IF;
END $$;

COMMENT ON COLUMN public.game_matches.visibility IS
  'Who may claim this challenge: public = anyone (listed in the lobby, taken by quick-match), link = only someone holding the match id, direct = only invited_player. Meaningless once status leaves open_challenge, and never re-read after that.';
COMMENT ON COLUMN public.game_matches.invited_player IS
  'The one person who may take a direct challenge. Set iff visibility = ''direct'' (enforced). ON DELETE SET NULL would break that pairing, so the sweep below closes any challenge whose invitee is gone.';

/* ═══════════════════════ indexes ═══════════════════════ */

-- "Challenges waiting for ME." Tiny by construction and read on every lobby load, so it is worth its
-- own partial index rather than riding idx_game_matches_lobby, which is keyed on game_id first.
CREATE INDEX IF NOT EXISTS idx_game_matches_invited
  ON public.game_matches (invited_player, created_at DESC)
  WHERE status = 'open_challenge' AND invited_player IS NOT NULL;

-- The public lobby list: open, public, newest first, per game. The Phase 0 lobby index leads with
-- (game_id, status) and still serves the counts; this one exists because the list now also filters on
-- visibility, and a lobby that scans withdrawn and private rows to display ten public ones is the kind
-- of query that is fine until the day it is not.
CREATE INDEX IF NOT EXISTS idx_game_matches_open_public
  ON public.game_matches (game_id, created_at DESC)
  WHERE status = 'open_challenge' AND visibility = 'public';

/* ═══════════════════════ RLS — the same rule, where the browser meets it ═══════════════════════ */

-- Phase 0's lobby policy said "any logged-in user may read any open challenge", which was true when
-- every open challenge was public. It no longer is. Leaving it alone would mean a private challenge is
-- hidden by the API and visible to anyone who queries the table directly through PostgREST — the exact
-- divergence the Phase 0 header warns about, where a rule stated in three places is changed in two.
--
-- Note this is the BROWSER's door only. The API connects as `postgres`, owns the table and bypasses RLS
-- entirely; its own filter is in GameMatchService and is what actually serves the lobby.
DROP POLICY IF EXISTS game_matches_lobby_read ON public.game_matches;
CREATE POLICY game_matches_lobby_read ON public.game_matches
  FOR SELECT TO authenticated
  USING (
    status = 'open_challenge'
    AND (visibility = 'public' OR invited_player = auth.uid())
  );

-- A 'link' challenge is deliberately absent from that policy. It is not a secret the database keeps —
-- the player it belongs to reads it under game_matches_player_read, and the invitee reaches it through
-- the API. What it is not is browsable.

/* ═══════════════════════ grants ═══════════════════════ */

-- Stated as an assertion rather than left to inference: the two new columns are NOT added to the
-- browser SELECT list. `authenticated` keeps exactly the columns Phase 0 granted. A browser that tries
-- to read `visibility` gets "permission denied", which is the loud failure this platform prefers over
-- a quiet leak — and `select('*')` on this table has already been failing since Phase 4 for the same
-- reason, so nothing new breaks.
--
-- service_role holds GRANT ALL from Phase 0, which covers columns added later.

/* ═══════════════════════ orphaned invitations ═══════════════════════ */

-- ON DELETE SET NULL on invited_player would leave `visibility = 'direct'` with a NULL invitee, which
-- the CHECK above forbids — so deleting a user would fail, or (worse, if the constraint were ever
-- dropped) leave an unclaimable row holding the challenger's one-match slot. Closing the challenge is
-- the honest answer: the person it was for no longer exists.
--
-- It runs BEFORE the FK's SET NULL because a BEFORE DELETE trigger on users fires ahead of the
-- referential action on the child row.
CREATE OR REPLACE FUNCTION public.cancel_challenges_invited_to_deleted_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.game_matches
     SET status = 'cancelled', visibility = 'public', invited_player = NULL
   WHERE invited_player = OLD.id AND status = 'open_challenge';
  RETURN OLD;
END; $$;

REVOKE ALL ON FUNCTION public.cancel_challenges_invited_to_deleted_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_challenges_invited_to_deleted_user() TO service_role;

DROP TRIGGER IF EXISTS trg_users_cancel_invited_challenges ON public.users;
CREATE TRIGGER trg_users_cancel_invited_challenges
  BEFORE DELETE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.cancel_challenges_invited_to_deleted_user();
