-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- MY CLOVER — Backgammon TOURNAMENTS, Phase 3: the engine's shapes.
--
-- Phases 0–2 produce a drawn bracket that then sits there. Phase 3 is the part that PLAYS it: a
-- TournamentSweeper seals at the deadline, draws once the beacon block is final, creates a
-- `game_matches` row per pairing, walks over whoever does not turn up inside their window, advances
-- the winners, and finishes the tournament with a champion.
--
-- Almost all of that is code. This migration adds only what the engine cannot express in C#:
-- two operator-visible clocks, the invariants the round-advance depends on, and one replication
-- setting that Phase 5's live bracket page will otherwise silently need.
--
-- ── The presence window, and why it opens with the ROUND ────────────────────────────────────────
--
-- `scheduled_at` and `window_ends_at` were added in Phase 0 with "Type B" in their comments, on the
-- assumption that only a deadline tournament has a window. It turns out the LIVE type has exactly
-- the same shape with a much shorter hand: a pairing gets N minutes to show up, and a no-show is a
-- walkover. So the live type uses the same two columns rather than growing two more that mean the
-- same thing — the comments below are updated to say so.
--
-- The window opens when the ROUND opens, the same instant for both players, and NOT when the board
-- happens to get created. That distinction is the whole of Phase 3's one real design question:
--
--   🩸 One seat per player is PLATFORM-WIDE. `GameMatchService` refuses to seat anyone who is
--      already at a table — so a player sitting in a casual game when their round opens cannot be
--      given their tournament board. The rule the engine settles on, in three parts:
--
--      1. PREVENTION. A player holding a live bracket node cannot sit down at a casual table. A
--         tournament pairing is a table you have already agreed to sit at.
--      2. NEVER EVICT. The sweeper seats a node through the same locks and the same one-seat check
--         as every other entry point; if a player is still finishing a casual match from before
--         their round opened, the node stays `pending` and is retried. A tournament does not throw
--         somebody out of a game they are in the middle of.
--      3. THE BOUND. The window is what stops (2) being unbounded. Being at another table is not a
--         server refusal — it is the player's own doing, and it is what a no-show IS. If the window
--         closes with the node unseated, the blocked player walks over. If BOTH are blocked, the
--         better seed advances: the seed comes from the published provably-fair draw, so even the
--         tie-break is something a stranger can recompute and nobody can steer.
--
-- ── A bye is still not a walkover ──────────────────────────────────────────────────────────────
-- Phase 0b's distinction survives untouched here: `bye` = there was never an opponent; `walkover` =
-- both were known and one did not show. The engine only ever writes the second.
--
-- Idempotent, and proven by running it twice. Applied by hand to the SELF-HOSTED stack.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. the two clocks, as SETTINGS not constants ═══════════════════════ */
--
-- Same posture as every other knob in this section: a duration an operator can see and change is one
-- somebody tunes deliberately after watching a real event; one compiled into a sweeper is one nobody
-- knows exists. Both are read per request, so changing them needs no restart.
--
-- ⚠️ Neither is a safety switch. `max_buy_in_sun` and `tournaments.enabled` still are, and this
-- migration deliberately does not touch either: Phase 3 makes a bracket playable, not payable, so
-- the surface stays dark and the money gate stays at 0.

DO $$
DECLARE cfg jsonb;
BEGIN
  SELECT COALESCE(value, '{}'::jsonb) INTO cfg
    FROM public.platform_settings WHERE key = 'games_settings';

  IF cfg IS NULL THEN
    RAISE NOTICE 'games_settings row absent — nothing to extend (TournamentSettings.Defaults already carry these values)';
    RETURN;
  END IF;

  -- The parent must exist before jsonb_set can write into it. Phase 1 created it; this is the
  -- replay-safety belt, not an expectation that it is missing.
  IF cfg -> 'tournaments' IS NULL THEN
    cfg = jsonb_set(cfg, '{tournaments}', '{}'::jsonb, true);
  END IF;

  -- How long a live pairing has to turn up before it walks over. Five minutes: long enough to
  -- finish a coffee, short enough that a one-sitting event does not stall on one absent player per
  -- round. TournamentSettings clamps a configured value to 30 s … 1 h — a window of one second
  -- forfeits a field that is sitting right there, and one of a week is not a live tournament.
  IF cfg #> '{tournaments,presence_window_seconds}' IS NULL THEN
    cfg = jsonb_set(cfg, '{tournaments,presence_window_seconds}', '300'::jsonb, true);
  END IF;

  -- The pause between a round finishing and the next one's window opening, so a player who has just
  -- won is not immediately on the clock again in a match they have not seen. Clamped 0 … 15 min.
  IF cfg #> '{tournaments,round_break_seconds}' IS NULL THEN
    cfg = jsonb_set(cfg, '{tournaments,round_break_seconds}', '60'::jsonb, true);
  END IF;

  UPDATE public.platform_settings SET value = cfg, updated_at = now() WHERE key = 'games_settings';
END $$;


/* ═══════════════════════ 2. the invariants the round-advance depends on ═══════════════════════ */
--
-- Round advance is "when every node in round r is terminal, write each winner into round r+1". Both
-- halves of that sentence are assumptions about rows, and an assumption a schema does not enforce is
-- one that eventually is not true at 3am with a field of 64 people waiting.

-- A terminal node HAS a winner. Without this, one node finishing with a NULL winner does not stall
-- loudly — it advances a NULL into the next round, where the node quietly never becomes ready and
-- the tournament stops with no error anywhere. `void` is excluded: it means the tournament was
-- cancelled under this node, and nobody won anything.
ALTER TABLE public.game_tournament_matches DROP CONSTRAINT IF EXISTS game_tournament_matches_terminal_has_winner;
ALTER TABLE public.game_tournament_matches ADD CONSTRAINT game_tournament_matches_terminal_has_winner
  CHECK (status NOT IN ('finished','walkover','bye') OR winner IS NOT NULL);

-- ...and it is stamped. One direction only, deliberately: a `void` node may carry a timestamp from
-- whatever it was before it was voided, and forbidding that would make cancelling a running
-- tournament fail on rows that are merely honest about their history.
ALTER TABLE public.game_tournament_matches DROP CONSTRAINT IF EXISTS game_tournament_matches_terminal_stamped;
ALTER TABLE public.game_tournament_matches ADD CONSTRAINT game_tournament_matches_terminal_stamped
  CHECK (status NOT IN ('finished','walkover','bye') OR finished_at IS NOT NULL);

-- A node that says a board exists must point at one. `ready` is defined as "both players known, the
-- game_matches row is created, not started" — so a `ready` node with no match_id is a player being
-- told to go and play at a table that does not exist.
ALTER TABLE public.game_tournament_matches DROP CONSTRAINT IF EXISTS game_tournament_matches_seated_has_match;
ALTER TABLE public.game_tournament_matches ADD CONSTRAINT game_tournament_matches_seated_has_match
  CHECK (status NOT IN ('ready','in_progress') OR match_id IS NOT NULL);

-- And the mirror image, which is Phase 0's own comment turned into a rule: a walkover points at no
-- game, because no game was played. The engine cancels the unplayed `game_matches` row and clears
-- the pointer in the same statement that writes the walkover, so the two can never disagree.
ALTER TABLE public.game_tournament_matches DROP CONSTRAINT IF EXISTS game_tournament_matches_walkover_has_no_match;
ALTER TABLE public.game_tournament_matches ADD CONSTRAINT game_tournament_matches_walkover_has_no_match
  CHECK (status <> 'walkover' OR match_id IS NULL);


/* ═══════════════════════ 3. the columns the live type now shares ═══════════════════════ */

COMMENT ON COLUMN public.game_tournament_matches.scheduled_at IS
  'When this pairing''s window OPENED — set for both tournament types. Live: the moment its round opened (the same instant for every node in the round, so nobody''s clock starts before their opponent''s). Scheduled (Type B): the pairing''s default start time inside the round window, which the two players may bring forward by agreement.';
COMMENT ON COLUMN public.game_tournament_matches.window_ends_at IS
  'When this pairing''s window shuts. Live: scheduled_at + games_settings.tournaments.presence_window_seconds. Scheduled (Type B): the end of the round window. Past it a node that never started becomes a walkover — decided by who was present, and by the provably-fair SEED when neither was.';
COMMENT ON COLUMN public.game_tournament_matches.match_id IS
  'The game_matches row played in this node — always with stake_sun = 0, because a tournament match carries no money. NULL until the pairing is seated and NULL FOREVER on a walkover: no game was played, so there is nothing to point at (enforced by game_tournament_matches_walkover_has_no_match).';

COMMENT ON COLUMN public.game_tournament_entries.placement IS
  'Where the player finished (1 = champion). A BAND, not a strict order: everyone knocked out in round r shares bracket_size / 2^r + 1, so both semifinal losers are 3rd. 🚨 Phase 4 must therefore POOL a prize split''s tied slices and divide them equally — "the player whose placement = 4" is nobody, and paying that way strands the money. Deliberately NOT part of `status`: an eliminated player''s row must still say whether their buy-in was taken and refunded.';


/* ═══════════════════════ 4. REPLICA IDENTITY, before anything subscribes ═══════════════════════ */
--
-- 🩸 A `postgres_changes` subscription FILTERED by a non-primary-key column (here: tournament_id)
-- silently drops every UPDATE and DELETE unless the table replicates its full old row — Postgres
-- sends only the key columns otherwise, so the filter never matches and the client sees nothing.
-- The tell is always the same and always misread: "it only updates after a refresh".
--
-- Phase 5's live bracket page is the consumer, not Phase 3. It is here anyway because the cost is a
-- few extra bytes of WAL per update on a table that holds at most 1023 rows per tournament, and the
-- alternative is a phase that ships a page which looks finished and is not.
ALTER TABLE public.game_tournament_matches REPLICA IDENTITY FULL;
