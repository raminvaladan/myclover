-- MY CLOVER — Games Phase 4: provably-fair dice (commit-reveal + TRON block anchor).
--
-- Phase 3 rolled its dice from a CSPRNG. That is unpredictable, but it is not *checkable*: a player
-- who loses a staked match has only our word that the server did not roll until it liked the answer.
-- This migration adds the columns that turn the promise into arithmetic a stranger can redo.
--
-- The chain, and why each link is there:
--
--   server_seed         a 256-bit secret, generated when the two players are matched.
--   server_seed_commit  SHA256(server_seed), published to both players IMMEDIATELY. From that moment
--                       the server is bound: it cannot swap the seed without breaking the hash.
--   beacon_block_*      a TRON block whose height is chosen at commit time but whose HASH does not
--                       exist yet. This is the link that stops the one attack the commit alone does
--                       not: generating a thousand seeds, simulating each, and committing to the one
--                       that wins. You cannot simulate what depends on a block nobody has mined.
--   client_seed_a/b     each player's own contribution. A player who distrusts both the platform and
--                       the chain can still be sure of their own bytes — and an opponent's seed the
--                       server could not predict is a second, independent anti-precomputation input.
--   roll_index          the counter that makes each roll a distinct derivation. Also written into the
--                       transcript ply, so the verifier reads it rather than assuming a position.
--
-- At the end of the match the seed is revealed and anyone can recompute every roll from public data.
--
-- Idempotent. Applied to the SELF-HOSTED stack (/opt/supabase on the OVH box).
-- See docs/games-backgammon-plan.md — Phase 4.

/* ═══════════════════════════ columns ═══════════════════════════ */

ALTER TABLE public.game_matches
  ADD COLUMN IF NOT EXISTS fairness_version    integer,
  ADD COLUMN IF NOT EXISTS server_seed         text,
  ADD COLUMN IF NOT EXISTS server_seed_commit  text,
  ADD COLUMN IF NOT EXISTS client_seed_a       text,
  ADD COLUMN IF NOT EXISTS client_seed_b       text,
  ADD COLUMN IF NOT EXISTS beacon_network      text,
  ADD COLUMN IF NOT EXISTS beacon_block_number bigint,
  ADD COLUMN IF NOT EXISTS beacon_block_hash   text,
  ADD COLUMN IF NOT EXISTS roll_index          integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.game_matches.server_seed IS
  '🚨 SECRET UNTIL THE MATCH ENDS. Never granted to anon/authenticated — see the grants below. Revealed only through the server-side verify endpoint, and only once status is terminal. Publishing it mid-match would let either player compute every future roll.';
COMMENT ON COLUMN public.game_matches.server_seed_commit IS
  'SHA256(server_seed), published to both players at `matched` — before the first roll and before the beacon block exists. This is what binds the server to one seed.';
COMMENT ON COLUMN public.game_matches.beacon_block_number IS
  'A TRON block height chosen at commit time and NOT YET PRODUCED. Its hash (below) is fetched when play starts. Committing to a future height is what makes seed-shopping impossible.';
COMMENT ON COLUMN public.game_matches.beacon_block_hash IS
  'The anchor, filled in when play starts. NULL means the match ran UNANCHORED (the beacon was unreachable) — the verify page reports that honestly rather than hiding it, and a staked match refuses to start without it.';
COMMENT ON COLUMN public.game_matches.roll_index IS
  'Next roll index. Each roll derives from a distinct index, so two identical positions never share dice.';
COMMENT ON COLUMN public.game_matches.fairness_version IS
  'The derivation format this match was played under. NULL ⇒ a Phase 3 match with unverifiable CSPRNG dice — the honest reading of a game played before the scheme existed, not a lenient default.';

/* ═════════════════════════════ grants ═════════════════════════════ */

-- Phase 0 granted the browser a COLUMN-SCOPED `SELECT` on game_matches, which means every column
-- added above is deny-by-default right now. That is the mechanism working exactly as designed: the
-- decision about each new column has to be written down, and here it is.
--
-- 🚨 `server_seed` is deliberately absent from this grant and must stay absent. It is the one value
-- that turns a fair game into a rigged one while the match is running, and a blanket
-- `GRANT SELECT ON public.game_matches` would publish it to every logged-in browser the moment it
-- existed — silently, with no line of code to review. The reveal happens server-side, gated on the
-- match being over.
GRANT SELECT (
  fairness_version, server_seed_commit, client_seed_a, client_seed_b,
  beacon_network, beacon_block_number, beacon_block_hash, roll_index
) ON public.game_matches TO authenticated;

-- Belt and braces: if some future migration or an operator ever grants the table wholesale, take the
-- seed back. REVOKE on a column that was never granted is a no-op, so this is safe to run always.
REVOKE SELECT (server_seed) ON public.game_matches FROM anon, authenticated;
