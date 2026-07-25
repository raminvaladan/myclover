-- MY CLOVER — Games section, Phase 6: fair play — disconnects, abandonment, disputes, recovery.
--
-- Phase 5 made a match able to hold money. This one makes sure a match holding money can always REACH
-- AN END. That is the whole subject: every state a staked match can be in must have something that
-- moves it forward, because a hold that nothing releases is indistinguishable from theft.
--
-- ══ THE POLICY, STATED ONCE ══
--
-- **Only the clock takes a game away.** A disconnect pauses nothing — the reserve absorbs it, and a
-- player who comes back inside their reserve plays on with no penalty. Reserve exhausted on your turn
-- is a forfeit, and it is deliberately indistinguishable from stalling: the transcript proves whose
-- clock died, and nothing else needs to be adjudicated. Navigating away is not a special case; it is
-- the same clock. The ONE kindness is the grace floor below, and it is bounded and once per match.
--
-- What this migration adds is everything the clock cannot decide on its own:
--
--   1. A stale-match sweep — challenges nobody took, and matches claimed but never joined. These never
--      locked a stake (the escrow is taken in the transaction that deals the board), so cancelling them
--      is free. Without it they sit at `matched` forever, which is the gap Phase 3 recorded.
--   2. An abuse counter, DERIVED rather than stored — see game_staked_timeout_count.
--   3. Dispute + verdict functions, so an ambiguous match has somewhere to go and exactly two ways out.
--   4. void_game_match / award_game_match: ONE implementation of "end this match and move the money",
--      callable from the .NET services and from the admin panel's approval workflow. Two languages
--      writing settlement by hand is how they end up disagreeing about a person's balance.
--
-- Idempotent. Applied to the SELF-HOSTED stack. See docs/games-backgammon-plan.md — Phase 6.

/* ═══════════════════════ adjudication columns on game_matches ═══════════════════════ */
-- `adjudicating` has been in the status CHECK since Phase 0. Now something can actually write it, and
-- these columns are what make a verdict auditable: who ruled, when, why it was opened at all.

ALTER TABLE public.game_matches
  ADD COLUMN IF NOT EXISTS dispute_reason    text,
  ADD COLUMN IF NOT EXISTS disputed_at       timestamptz,
  ADD COLUMN IF NOT EXISTS adjudicated_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS adjudicated_at    timestamptz,
  ADD COLUMN IF NOT EXISTS adjudication_note text,
  -- Set when the recovery sweep rebuilt this match's position from its own transcript. Kept because
  -- "the state was repaired" is exactly the fact a player disputing the result would want to know.
  ADD COLUMN IF NOT EXISTS recovered_at      timestamptz;

COMMENT ON COLUMN public.game_matches.dispute_reason IS
  'Why this match went to adjudication. Set by open_game_dispute; never cleared, so a resolved dispute still records what it was about.';
COMMENT ON COLUMN public.game_matches.recovered_at IS
  'The recovery sweep rebuilt this position from game_moves and the transcript agreed. A match that could NOT be rebuilt is voided instead, so this column is only ever a success marker.';

-- The adjudication queue. Small by construction, so a partial index keeps it free.
CREATE INDEX IF NOT EXISTS idx_game_matches_disputed ON public.game_matches (disputed_at)
  WHERE status = 'adjudicating';

/* ═══════════════════════ end a match, and move the money, ONCE ═══════════════════════ */
-- Both of these wrap the Phase 5 settlement functions and add the match-level status change, so there
-- is exactly one way to end a match with money on it. The .NET services call them; so does the admin
-- panel's approval workflow. Nothing hand-writes an UPDATE on a settled match.

-- Void: no result stands. Both stakes go back, both holds release, and it costs nothing on-chain
-- because nothing ever moved. Safe to call on a free match (refund_game_match answers `free_play`).
CREATE OR REPLACE FUNCTION public.void_game_match(p_match_id uuid, p_reason text DEFAULT NULL)
RETURNS TABLE (outcome text, refunded_sun bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_out    record;
BEGIN
  SELECT status INTO v_status FROM public.game_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, 0::bigint; RETURN;
  END IF;
  -- Voiding something already ended would either double-refund or contradict a paid-out result. The
  -- refund function guards the money side too; this guards the STATUS side, which it does not own.
  IF v_status IN ('voided', 'cancelled', 'finished') THEN
    RETURN QUERY SELECT ('already_ended:' || v_status)::text, 0::bigint; RETURN;
  END IF;

  SELECT * INTO v_out FROM public.refund_game_match(p_match_id, p_reason);

  UPDATE public.game_matches
     SET status = 'voided', result_kind = 'void', winner = NULL,
         finished_at = coalesce(finished_at, now()),
         dispute_reason = coalesce(dispute_reason, p_reason)
   WHERE id = p_match_id;

  RETURN QUERY SELECT v_out.outcome, v_out.refunded_sun;
END;
$$;

COMMENT ON FUNCTION public.void_game_match(uuid, text) IS
  'The ONE way to void a match: refunds both stakes, releases both holds, and flips the status — in one transaction. Costs no on-chain transfer. Service-role only.';

-- Award: this player won. Used by the adjudication path; ordinary play settles through
-- GameMatchService, which already ends the match and settles inside the same transaction.
CREATE OR REPLACE FUNCTION public.award_game_match(
  p_match_id uuid, p_winner uuid, p_result_kind text DEFAULT 'normal', p_note text DEFAULT NULL)
RETURNS TABLE (outcome text, pot_sun bigint, rake_sun bigint, payout_sun bigint, transfer_sun bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_match public.game_matches%rowtype;
  v_out   record;
BEGIN
  SELECT * INTO v_match FROM public.game_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint; RETURN;
  END IF;
  IF v_match.status IN ('voided', 'cancelled', 'finished') THEN
    RETURN QUERY SELECT ('already_ended:' || v_match.status)::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint; RETURN;
  END IF;
  IF p_winner IS NULL OR p_winner NOT IN (v_match.player_a, v_match.player_b) THEN
    RETURN QUERY SELECT 'winner_not_a_player'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint; RETURN;
  END IF;

  -- The status flip comes FIRST, in the same transaction: settle_game_match reads the row it is
  -- settling, and a settled match that still says `adjudicating` would be picked up by the dispute
  -- queue forever.
  UPDATE public.game_matches
     SET status = 'finished', winner = p_winner, result_kind = p_result_kind,
         finished_at = coalesce(finished_at, now()),
         adjudication_note = coalesce(p_note, adjudication_note)
   WHERE id = p_match_id;

  SELECT * INTO v_out FROM public.settle_game_match(p_match_id, p_winner);
  RETURN QUERY SELECT v_out.outcome, v_out.pot_sun, v_out.rake_sun, v_out.payout_sun, v_out.transfer_sun;
END;
$$;

COMMENT ON FUNCTION public.award_game_match(uuid, uuid, text, text) IS
  'Ends a disputed match in a player''s favour and settles it, in one transaction. The settlement path (and its invariant assertion) is shared with ordinary play. Service-role only.';

/* ═══════════════════════════════ open a dispute ═══════════════════════════════ */
-- Anything ambiguous parks here rather than resolving itself. The stakes STAY held — that is the point
-- of the state: nobody is paid and nobody is refunded until a human rules, and the money cannot drift
-- away meanwhile because the hold is still subtracted from every spend path.

CREATE OR REPLACE FUNCTION public.open_game_dispute(p_match_id uuid, p_reason text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_status text; v_settled timestamptz;
BEGIN
  SELECT status, settled_at INTO v_status, v_settled
    FROM public.game_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_status = 'adjudicating' THEN RETURN 'already_disputed'; END IF;
  -- A settled match's money has already been decided and may already be on the chain. Re-opening it
  -- would be a second verdict on a paid result, which is a refund request, not a dispute.
  IF v_settled IS NOT NULL THEN RETURN 'already_settled'; END IF;
  IF v_status IN ('voided', 'cancelled', 'finished') THEN RETURN 'already_ended:' || v_status; END IF;

  UPDATE public.game_matches
     SET status = 'adjudicating', disputed_at = now(), dispute_reason = p_reason
   WHERE id = p_match_id;
  RETURN 'disputed';
END;
$$;

COMMENT ON FUNCTION public.open_game_dispute(uuid, text) IS
  'Parks a match for an admin verdict. Stakes stay escrowed — that is what the state is for. Service-role only.';

/* ═══════════════════════ the stale-match sweep ═══════════════════════ */
-- Two shapes that would otherwise sit still forever:
--   open_challenge — nobody ever took it.
--   matched        — someone claimed it and never opened the board, so the deal transaction (which is
--                    where the stake is locked) never ran. Phase 3 recorded this as a known gap.
-- NEITHER has a stake locked, which is why this can cancel them outright: the escrow is taken in the
-- same transaction that deals the position, so a match that never dealt never held anything. The
-- `NOT EXISTS` is belt-and-braces on exactly that claim — if one ever DOES hold a lock, this refuses to
-- touch it and the ledger audit will say so, rather than cancelling a match with money in it.

CREATE OR REPLACE FUNCTION public.expire_stale_game_matches(
  p_open_seconds integer DEFAULT 900, p_matched_seconds integer DEFAULT 300)
RETURNS TABLE (cancelled_open integer, cancelled_matched integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_open integer; v_matched integer;
BEGIN
  WITH doomed AS (
    SELECT m.id FROM public.game_matches m
     WHERE m.status = 'open_challenge'
       AND m.created_at < now() - make_interval(secs => p_open_seconds)
       AND NOT EXISTS (SELECT 1 FROM public.game_ledger l WHERE l.match_id = m.id)
     FOR UPDATE
  ), done AS (
    UPDATE public.game_matches SET status = 'cancelled'
     WHERE id IN (SELECT id FROM doomed) RETURNING 1
  ) SELECT count(*)::integer INTO v_open FROM done;

  WITH doomed AS (
    SELECT m.id FROM public.game_matches m
     WHERE m.status = 'matched'
       AND m.updated_at < now() - make_interval(secs => p_matched_seconds)
       AND NOT EXISTS (SELECT 1 FROM public.game_ledger l WHERE l.match_id = m.id)
     FOR UPDATE
  ), done AS (
    UPDATE public.game_matches SET status = 'cancelled'
     WHERE id IN (SELECT id FROM doomed) RETURNING 1
  ) SELECT count(*)::integer INTO v_matched FROM done;

  RETURN QUERY SELECT v_open, v_matched;
END;
$$;

COMMENT ON FUNCTION public.expire_stale_game_matches(integer, integer) IS
  'Cancels challenges nobody took and matches claimed but never joined. Both are provably stake-free (the escrow is locked in the deal transaction), and the NOT EXISTS on game_ledger refuses to touch one that somehow is not. Service-role only.';

/* ═══════════════════════ the abuse counter, DERIVED ═══════════════════════ */
-- "Repeated timeout-forfeits in staked games raise an abuse score."
--
-- Stored as a QUERY rather than as a score column, deliberately. A stored score needs a decay job, and
-- a decay job that stops running silently converts a temporary ban into a permanent one — a punishment
-- nobody chose, applied to a real person, discoverable only by them complaining. Derived from the
-- matches themselves it cannot drift, cannot need resetting, and expires by arithmetic.
--
-- It counts only STAKED losses on time. Losing a free game on time costs nobody anything, and counting
-- it would ban people for closing a tab.

CREATE OR REPLACE FUNCTION public.game_staked_timeout_count(p_user_id uuid, p_hours integer DEFAULT 24)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT count(*)::integer
    FROM public.game_matches m
   WHERE m.stake_sun > 0
     AND m.result_kind = 'timeout'
     AND m.status = 'finished'
     AND m.winner IS NOT NULL
     AND m.winner <> p_user_id
     AND (m.player_a = p_user_id OR m.player_b = p_user_id)
     AND m.finished_at > now() - make_interval(hours => p_hours);
$$;

COMMENT ON FUNCTION public.game_staked_timeout_count(uuid, integer) IS
  'How many STAKED matches this user has lost on time in the last p_hours. Derived, never stored: a stored score needs a decay job, and a decay job that stops silently turns a temporary ban permanent.';

/* ═════════════════════════════════ grants ═════════════════════════════════ */
-- Target ACL is postgres|service_role for every one of these, per the platform's standing rule. The
-- explicit anon/authenticated revoke is not redundant: this stack auto-GRANTs EXECUTE on new public
-- functions to both, and `revoke … from public` does not undo a role-specific grant.

REVOKE ALL ON FUNCTION public.void_game_match(uuid, text)                        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.award_game_match(uuid, uuid, text, text)           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.open_game_dispute(uuid, text)                      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_stale_game_matches(integer, integer)        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.game_staked_timeout_count(uuid, integer)           FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.void_game_match(uuid, text)                     TO service_role;
GRANT EXECUTE ON FUNCTION public.award_game_match(uuid, uuid, text, text)        TO service_role;
GRANT EXECUTE ON FUNCTION public.open_game_dispute(uuid, text)                   TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_stale_game_matches(integer, integer)     TO service_role;
GRANT EXECUTE ON FUNCTION public.game_staked_timeout_count(uuid, integer)        TO service_role;

-- The new columns are deny-by-default for the browser, which is the point of Phase 0's column-scoped
-- SELECT. `dispute_reason` and `adjudication_note` are granted because a player is owed the reason
-- their own match was voided; `adjudicated_by` is NOT — which admin ruled is nobody's business.
GRANT SELECT (dispute_reason, disputed_at, adjudicated_at, adjudication_note, recovered_at)
  ON public.game_matches TO authenticated;

/* ═══════════════════════ fair-play knobs in games_settings ═══════════════════════ */
-- Added only if absent, so re-running never resets an operator's tuning. The clock's grace knobs have
-- been here since Phase 0 (`grace_trigger_seconds` / `grace_floor_seconds`) — Phase 6 is what finally
-- reads them.

UPDATE public.platform_settings
   SET value = value
     || jsonb_build_object('abuse_timeout_limit', COALESCE((value ->> 'abuse_timeout_limit')::integer, 3))
     || jsonb_build_object('abuse_window_hours',  COALESCE((value ->> 'abuse_window_hours')::integer, 24))
     || jsonb_build_object('abandon_matched_seconds', COALESCE((value ->> 'abandon_matched_seconds')::integer, 300))
 WHERE key = 'games_settings';

COMMENT ON TABLE public.game_matches IS
  'MY CLOVER game matches (free and staked). Writes service_role only — stake_sun/winner/settlement are never client-writable. Players read their own matches and the open-challenge lobby via RLS. Ending one with money on it goes through settle_game_match / void_game_match / award_game_match and nothing else.';
