-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- MY CLOVER — Backgammon TOURNAMENTS, Phase 0: the persistent shapes. INERT.
--
-- Plan: docs/games-tournaments-plan.md. A creator hosts a tournament the way a creator hosts a
-- lottery: a buy-in, a prize pool, a provably-fair draw, and a public page where a stranger can
-- watch the field narrow and verify that nothing was rigged.
--
-- This migration ships TABLES ONLY. No route, no UI, no engine, no money. Nothing reads these
-- tables after it applies, and nothing a user can see changes.
--
-- ── The one idea, restated here because every column below follows from it ──────────────────────
--
-- A tournament match carries NO stake (`game_matches.stake_sun = 0`). Money lives only at the two
-- edges: the buy-in at registration (on-chain, counted on CONFIRMATION FINALITY, never on
-- broadcast) and the prizes at the end (pending + retry, like the draw-fee payouts). Everything in
-- between is the existing match engine, untouched — no per-match escrow, no holds spanning days,
-- no new settlement maths inside a match. That is why this file adds three tables and extends the
-- ledger, and touches NOTHING in game_matches / game_moves.
--
-- ── What is deliberately NOT here, and where it went instead ────────────────────────────────────
--
--   * No `entry_count` on game_tournaments. A capacity gate backed by a denormalised counter is a
--     double-spend shape, and this platform has already paid for one of those. The field is ≤ 1024
--     rows behind an index, so "how many confirmed entries" is a COUNT(*) that cannot drift.
--     `prize_pool_sun` IS a column because it is a SNAPSHOT taken once at registration close, not a
--     running total — a different animal with a different failure mode.
--   * No transaction TYPES. `tx_type` today ends at game_stake / game_payout; the tournament labels
--     belong to the phase that actually moves coin (P1 entry, P4 prize), not to a schema phase.
--   * No "creator may not play their own tournament" trigger. It is default #1 of the plan and
--     Ramin may still override it before P1, so it is an engine rule stated in a comment, not a
--     constraint that would have to be migrated away.
--
-- Idempotent. Applied to the SELF-HOSTED stack (/opt/supabase on the OVH box) — the Supabase cloud
-- project has been rollback-only since the 2026-07-22 cutover. Tracked here for git parity.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════════════ game_tournaments ═══════════════════════════════ */

CREATE TABLE IF NOT EXISTS public.game_tournaments (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id                uuid NOT NULL REFERENCES public.games(id) ON DELETE RESTRICT,
  creator_id             uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,

  title                  text NOT NULL,
  description            text,
  cover_image_url        text,
  -- Same shape as lotteries.share_code: a short, guessable-resistant handle for a share link that
  -- is not the primary key.
  share_code             text NOT NULL UNIQUE DEFAULT substr(md5(random()::text), 1, 10),

  tournament_type        text NOT NULL DEFAULT 'live'
                           CHECK (tournament_type IN ('live','scheduled')),
  status                 text NOT NULL DEFAULT 'draft'
                           CHECK (status IN (
                             'draft',        -- the creator is still building it; nobody can enter
                             'registration', -- open for entries
                             'drawing',      -- registration closed, the provably-fair bracket draw is running
                             'running',      -- rounds in flight
                             'finished',     -- a champion exists and prizes are settled
                             'cancelled'     -- called off; every confirmed entry is refunded in full
                           )),

  /* ── money. Every one of these is LOCKED the moment status leaves 'draft' (see the guard trigger
     at the bottom — the word "locked" in the plan is enforced there, not just written here). ── */
  buy_in_sun             bigint NOT NULL DEFAULT 0 CHECK (buy_in_sun >= 0),
  network                wallet_network NOT NULL DEFAULT active_network_dbvalue()::wallet_network,
  -- Snapshot written ONCE at registration close, from the entries that reached finality by then.
  -- Never incremented per entry: see the header note on why there is no running counter here.
  prize_pool_sun         bigint NOT NULL DEFAULT 0 CHECK (prize_pool_sun >= 0),
  -- [{"place":1,"bps":6000},{"place":2,"bps":3000},{"place":3,"bps":1000}] — of the pool AFTER the
  -- creator fee and the rake are taken. Must sum to exactly 10000 bps; the guard trigger enforces
  -- that, because a split that does not sum to 100% is money that silently belongs to nobody.
  prize_split            jsonb NOT NULL DEFAULT '[]'::jsonb
                           CHECK (jsonb_typeof(prize_split) = 'array'),
  creator_fee_bps        integer NOT NULL DEFAULT 0
                           CHECK (creator_fee_bps >= 0 AND creator_fee_bps <= 2000),
  rake_bps               integer NOT NULL DEFAULT 0
                           CHECK (rake_bps >= 0 AND rake_bps <= 2000),

  /* ── the field ── */
  -- A SANITY bound, deliberately not the product's list — the same discipline `game_matches.match_to`
  -- already follows. The offered capacities (8/16/32/64 live, up to 1024 scheduled) are an allow-list
  -- the API resolves against; hard-coding them here would mean a migration to offer 2048 and a raw
  -- constraint violation instead of a clean refusal.
  -- Power of two, because single elimination has no other shape: `n & (n-1) = 0`.
  capacity               integer NOT NULL
                           CHECK (capacity >= 4 AND capacity <= 1024 AND (capacity & (capacity - 1)) = 0),
  -- The cancel bar. Below this many CONFIRMED entries at registration close, the tournament is
  -- cancelled and every entry refunded in full — exactly the target-based-lottery shape.
  min_players            integer NOT NULL CHECK (min_players >= 4),
  -- The bracket that actually ran. NULL until the draw. Also a power of two, and ≤ capacity.
  --
  -- ⚠️ OPEN PRODUCT QUESTION, deliberately left to P1/P3 rather than frozen in a CHECK here.
  -- The plan says "undersubscribed → cancel + refund (NO BYES)". With no byes, a field that is not
  -- a power of two cannot fill a bracket, so exactly one of these has to be true and Ramin picks:
  --   (a) a tournament runs only on a FULL field  ⇒ min_players = capacity, bracket_size = capacity;
  --   (b) the bracket shrinks to the largest power of two ≤ confirmed entries, and the entries the
  --       provably-fair permutation places last are refunded in full (verifiable, but it does cut
  --       paying players); or
  --   (c) byes after all, assigned by the same fair draw.
  -- The schema supports all three. That is the point of storing bracket_size instead of deriving it.
  bracket_size           integer
                           CHECK (bracket_size IS NULL OR
                                  (bracket_size >= 2 AND (bracket_size & (bracket_size - 1)) = 0)),

  /* ── play knobs, snapshotted at creation (same discipline as game_matches.settings: a tournament
     is played on the terms it was announced with, never on whatever games_settings holds later) ── */
  -- Resolution order for a given round r of R: exact key "r" → the named key for that round
  -- ("final" at r = R, "semi" at r = R-1, "quarter" at r = R-2) → "default" → 1.
  -- e.g. {"final":11,"semi":7,"default":5}. Mirrors the worldwide "longer as you go deeper" custom.
  match_lengths          jsonb NOT NULL DEFAULT '{}'::jsonb
                           CHECK (jsonb_typeof(match_lengths) = 'object'),
  cube_enabled           boolean NOT NULL DEFAULT true,
  -- 🩸 A speed is a NAME, resolved against games_settings.clock.presets — never a number of seconds.
  -- The clock decides when a match times out, so a client-supplied clock would be a client-supplied
  -- term of the bet. `standard` is the reserved name for "the platform's own clock" and is stored as
  -- NULL, so the CHECK makes it structurally impossible to keep a second copy of it that can drift.
  speed                  text CHECK (speed IS NULL OR speed <> 'standard'),

  /* ── schedule ── */
  registration_opens_at  timestamptz,
  registration_closes_at timestamptz,
  starts_at              timestamptz,
  -- Type B only: how long each ROUND stays open before an unplayed pairing goes to walkover.
  -- 12 / 24 / 48 h in the product; 1..168 is the sanity bound. A live tournament can never carry one.
  round_window_hours     smallint
                           CHECK (round_window_hours IS NULL OR
                                  (round_window_hours >= 1 AND round_window_hours <= 168)),
  drawn_at               timestamptz,
  finished_at            timestamptz,
  cancelled_at           timestamptz,
  cancel_reason          text,

  /* ── the provably-fair bracket draw. Same commit-reveal + future-TRON-block mechanism as the dice
     and the lottery draw, so neither the creator nor the platform can steer the pairings. ── */
  fairness_version       integer,
  draw_commitment        text,   -- SHA256(server_seed), published AT REGISTRATION CLOSE
  server_seed            text,   -- 🚨 SECRET until the draw. Never granted to anon/authenticated.
  master_seed            text,   -- SHA256(server_seed | block_hash | entries_hash) — drives the seeding
  entries_hash           text,   -- SHA256 of the frozen, canonical entry list: commits WHO was in
  beacon_network         text,
  beacon_block_height    bigint,
  beacon_block_hash      text,

  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT game_tournaments_min_players_fits    CHECK (min_players <= capacity),
  CONSTRAINT game_tournaments_bracket_fits        CHECK (bracket_size IS NULL OR bracket_size <= capacity),
  CONSTRAINT game_tournaments_window_is_scheduled CHECK (round_window_hours IS NULL OR tournament_type = 'scheduled'),
  -- A half-written state transition is the bug these two catch: a row that says 'cancelled' while
  -- carrying no cancellation timestamp is a row the refund machine will read twice, or not at all.
  CONSTRAINT game_tournaments_cancelled_stamped   CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT game_tournaments_finished_stamped    CHECK ((status = 'finished')  = (finished_at  IS NOT NULL))
);

COMMENT ON TABLE public.game_tournaments IS
  'MY CLOVER creator-hosted game tournaments. Matches inside carry NO stake — money enters at the buy-in (on finality) and leaves as prizes (pending+retry). Writes service_role only; the browser reads non-draft rows through a column-scoped SELECT that deliberately excludes server_seed.';
COMMENT ON COLUMN public.game_tournaments.status IS
  'draft → registration → drawing → running → finished | cancelled. Code that reads this must state RULES ("not draft"), never allow-lists of statuses — an enumerated list is how sealed/refunding lotteries once fell off the public grid.';
COMMENT ON COLUMN public.game_tournaments.capacity IS
  'Bracket capacity. Power of two by structure (single elimination). 4..1024 is a sanity bound, NOT the product list — the offered sizes live in the API allow-list so adding one needs no migration.';
COMMENT ON COLUMN public.game_tournaments.min_players IS
  'Confirmed entries needed at registration close. Below it the tournament cancels and every entry is refunded in full — the target-based-lottery shape. See the bracket_size comment for the open question about a field that is neither empty nor a power of two.';
COMMENT ON COLUMN public.game_tournaments.prize_pool_sun IS
  'Snapshot of the pool taken ONCE at registration close from entries that reached finality. Not a running counter: a counter on a money gate is a drift shape, and the confirmed entries are the source of truth.';
COMMENT ON COLUMN public.game_tournaments.prize_split IS
  'Locked at creation. Array of {place,bps} over the pool AFTER creator fee and rake. Must sum to exactly 10000 bps — enforced by game_tournaments_guard(), because a split that does not sum to 100% is money that belongs to nobody.';
COMMENT ON COLUMN public.game_tournaments.speed IS
  'Clock preset NAME resolved against games_settings.clock.presets, never a number. NULL = the platform standard clock; the literal ''standard'' is refused so there can never be a second copy of it to drift.';
COMMENT ON COLUMN public.game_tournaments.match_lengths IS
  'Locked at creation. Round → points ladder, e.g. {"final":11,"semi":7,"default":5}. Resolution for round r of R: exact "r" → final/semi/quarter by depth → "default" → 1.';
COMMENT ON COLUMN public.game_tournaments.server_seed IS
  '🚨 SECRET UNTIL THE DRAW. Never granted to anon/authenticated — see the grants below. draw_commitment = SHA256(this) is published at registration close, before the beacon block exists, which is what binds the platform to one seeding it cannot shop for.';
COMMENT ON COLUMN public.game_tournaments.beacon_block_height IS
  'A TRON block height chosen at registration close and NOT YET PRODUCED. Committing to a future height is what makes bracket-shopping impossible: you cannot simulate what nobody has mined.';
COMMENT ON COLUMN public.game_tournaments.round_window_hours IS
  'Type B (scheduled) only: how long a round stays open before an unplayed pairing walks over. A live tournament can never carry one — enforced by game_tournaments_window_is_scheduled.';

-- The public listing, the creator's own list, and the sweeper's scan. The sweeper index is partial so
-- it stays O(tournaments in flight) rather than O(tournaments ever run).
CREATE INDEX IF NOT EXISTS idx_game_tournaments_listing ON public.game_tournaments (game_id, status, starts_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_tournaments_creator ON public.game_tournaments (creator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_tournaments_active  ON public.game_tournaments (status, registration_closes_at)
  WHERE status IN ('registration','drawing','running');


/* ═══════════════════════════════ game_tournament_entries ═══════════════════════════════ */
--
-- ── Why payment state and tournament PROGRESS are two columns, not one ─────────────────────────
-- The plan sketched a single status running `pending_payment → confirmed → eliminated | winner`.
-- Written that way, the moment a paid player is knocked out the row stops recording that they paid —
-- and "was this eliminated player's buy-in ever taken, and was it refunded?" becomes unanswerable
-- from the entry alone, on a money path, months later. They are orthogonal facts, so they get
-- orthogonal columns: `status` is the money lifecycle and only the money lifecycle; `placement` and
-- `eliminated_in_round` are where the player finished.

CREATE TABLE IF NOT EXISTS public.game_tournament_entries (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id         uuid NOT NULL REFERENCES public.game_tournaments(id) ON DELETE RESTRICT,
  user_id               uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,

  -- The lottery ticket lifecycle, name for name (docs/ticket-confirming-lifecycle.md):
  --   pending_payment — a seat held, nothing paid. Not a participant.
  --   confirming      — the buy-in is broadcast and seen, NOT yet final. Still not a participant:
  --                     it is not counted toward min_players, it does not enter the draw, and it is
  --                     never released as if unpaid.
  --   confirmed       — finality reached. THIS is the only status that is in the tournament.
  --   refunded        — cancelled or cut; the buy-in went back in full.
  --   withdrawn       — the player left before paying. Nothing to give back.
  status                text NOT NULL DEFAULT 'pending_payment'
                          CHECK (status IN ('pending_payment','confirming','confirmed','refunded','withdrawn')),

  buy_in_sun            bigint NOT NULL DEFAULT 0 CHECK (buy_in_sun >= 0),  -- snapshot of the terms entered under
  transaction_id        uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  refund_transaction_id uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  payment_attempted_at  timestamptz,
  confirmed_at          timestamptz,
  refunded_at           timestamptz,

  -- Written by the provably-fair draw: the entry's position in the bracket, 1-based. A stranger with
  -- the revealed seed, the beacon hash and entries_hash must be able to recompute every one of these.
  seed                  integer CHECK (seed IS NULL OR seed >= 1),
  -- Progress, not money. 1 = champion, 2 = runner-up, and so on. NULL while still alive.
  placement             integer CHECK (placement IS NULL OR placement >= 1),
  eliminated_in_round   smallint CHECK (eliminated_in_round IS NULL OR eliminated_in_round >= 1),
  prize_sun             bigint NOT NULL DEFAULT 0 CHECK (prize_sun >= 0),
  prize_transaction_id  uuid REFERENCES public.transactions(id) ON DELETE SET NULL,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),

  -- Anti-cheat layer 5: one entry per user per tournament, enforced by the database rather than by
  -- the API remembering. The platform-wide one-seat rule already stops one account playing two
  -- boards; this stops one account holding two slots in one bracket.
  CONSTRAINT game_tournament_entries_one_per_user UNIQUE (tournament_id, user_id),
  CONSTRAINT game_tournament_entries_refund_stamped CHECK ((status = 'refunded') = (refunded_at IS NOT NULL))
);

COMMENT ON TABLE public.game_tournament_entries IS
  'One row per player per tournament. `status` is the MONEY lifecycle only (pending_payment → confirming → confirmed | refunded | withdrawn); placement/eliminated_in_round carry progress. Only `confirmed` counts toward min_players, the pool and the draw. Writes service_role only.';
COMMENT ON COLUMN public.game_tournament_entries.status IS
  'Money lifecycle, mirroring the lottery ticket: a `confirming` entry is money not yet proven — never counted as real, never released as if unpaid. Only `confirmed` is in the tournament.';
COMMENT ON COLUMN public.game_tournament_entries.seed IS
  'Bracket position, 1-based, written by the provably-fair draw. Recomputable by anyone from server_seed + beacon_block_hash + entries_hash.';
COMMENT ON COLUMN public.game_tournament_entries.placement IS
  'Where the player finished (1 = champion). Deliberately NOT part of `status`: an eliminated player''s row must still say whether their buy-in was taken and refunded.';

CREATE INDEX IF NOT EXISTS idx_game_tournament_entries_field ON public.game_tournament_entries (tournament_id, status);
CREATE INDEX IF NOT EXISTS idx_game_tournament_entries_user  ON public.game_tournament_entries (user_id, created_at DESC);
-- The finality sweep: entries whose money is in flight. Partial, so it stays O(payments pending).
CREATE INDEX IF NOT EXISTS idx_game_tournament_entries_settling ON public.game_tournament_entries (status, payment_attempted_at)
  WHERE status IN ('pending_payment','confirming');
-- The bracket page reads the field in seed order.
CREATE INDEX IF NOT EXISTS idx_game_tournament_entries_seed ON public.game_tournament_entries (tournament_id, seed)
  WHERE seed IS NOT NULL;


/* ═══════════════════════════════ game_tournament_matches ═══════════════════════════════ */
--
-- The bracket, as nodes. One row per (round, slot) for the WHOLE tree, created at draw time — not
-- lazily per round — because the public bracket page (P5) draws the tree from first round to final
-- on day one, and a tree with missing branches is not a tree.
--
-- ── Topology is derivable, so it is not stored ──
-- Slots are 0-based within a round. Node (r, s) is fed by (r-1, 2s) and (r-1, 2s+1); its winner goes
-- to (r+1, s/2). Round 1 has bracket_size/2 slots, and each round halves. No parent/child columns:
-- an index that can disagree with arithmetic is a bug waiting to be written.
--
-- ── Why player_a/player_b live here as well as on game_matches ──
-- A bracket node exists BEFORE its game does: round 2 slot 0 is real and renderable while the two
-- round-1 matches that feed it are still being played. It has no game_matches row and no players
-- yet. The node is the bracket's truth; the game_matches row is the game that was played in it, and
-- for a walkover there is no game at all.

CREATE TABLE IF NOT EXISTS public.game_tournament_matches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id   uuid NOT NULL REFERENCES public.game_tournaments(id) ON DELETE RESTRICT,
  round           smallint NOT NULL CHECK (round >= 1),
  slot            smallint NOT NULL CHECK (slot >= 0),

  -- The game that was played in this node. NULL while the pairing is unknown, and NULL FOREVER on a
  -- walkover — which is exactly why the bracket page reads this table and not game_matches.
  match_id        uuid REFERENCES public.game_matches(id) ON DELETE RESTRICT,
  player_a        uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  player_b        uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  winner          uuid REFERENCES public.users(id) ON DELETE RESTRICT,

  -- Resolved from game_tournaments.match_lengths at draw time and frozen here, so the bracket page
  -- and the created match agree about the terms even if the ladder is ever re-read differently.
  match_to        smallint NOT NULL DEFAULT 1 CHECK (match_to >= 1 AND match_to <= 99),

  status          text NOT NULL DEFAULT 'pending'
                    CHECK (status IN (
                      'pending',     -- the slot exists; at least one player is still undecided
                      'ready',       -- both players known, the game_matches row is created, not started
                      'in_progress',
                      'finished',    -- played to a result
                      'walkover',    -- a side did not show inside its window; the other advances, no game played
                      'void'         -- the tournament was cancelled while this node was live
                    )),
  walkover_reason text,

  -- Type B: the pairing's default start time inside the round window, and the moment the window
  -- shuts. The two players may agree on an earlier start; neither may push past window_ends_at.
  scheduled_at    timestamptz,
  window_ends_at  timestamptz,
  started_at      timestamptz,
  finished_at     timestamptz,

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT game_tournament_matches_node UNIQUE (tournament_id, round, slot),
  CONSTRAINT game_tournament_matches_distinct_players CHECK (
    player_a IS NULL OR player_b IS NULL OR player_a <> player_b
  ),
  CONSTRAINT game_tournament_matches_winner_is_a_player CHECK (
    winner IS NULL OR winner = player_a OR winner = player_b
  ),
  CONSTRAINT game_tournament_matches_walkover_reason CHECK (
    walkover_reason IS NULL OR status = 'walkover'
  )
);

COMMENT ON TABLE public.game_tournament_matches IS
  'The bracket, one row per (round, slot), created whole at draw time. Topology is derivable — node (r,s) is fed by (r-1,2s) and (r-1,2s+1) — so no parent/child columns exist. match_id is NULL until the pairing is known and NULL forever on a walkover. Writes service_role only.';
COMMENT ON COLUMN public.game_tournament_matches.slot IS
  '0-based position within the round. Node (r,s) is fed by (r-1,2s) and (r-1,2s+1); its winner advances to (r+1, s/2). Stored topology would be an index that can disagree with arithmetic.';
COMMENT ON COLUMN public.game_tournament_matches.match_id IS
  'The game_matches row played in this node — always with stake_sun = 0, because a tournament match carries no money. NULL on a walkover: no game was played, so there is nothing to point at.';
COMMENT ON COLUMN public.game_tournament_matches.match_to IS
  'Points that win this node, resolved from the tournament''s match_lengths ladder at draw time and frozen. Live scores are NOT duplicated here — game_matches.score_a/score_b stay the single source of truth and the bracket page joins for them.';
COMMENT ON COLUMN public.game_tournament_matches.window_ends_at IS
  'Type B: when this pairing''s round window shuts. Past it, the existing clock produces the walkover — no new adjudication logic anywhere.';

CREATE INDEX IF NOT EXISTS idx_game_tournament_matches_tree  ON public.game_tournament_matches (tournament_id, round, slot);
CREATE INDEX IF NOT EXISTS idx_game_tournament_matches_match ON public.game_tournament_matches (match_id) WHERE match_id IS NOT NULL;
-- "Your next match" — one partial index per side, so the lookup stays on live nodes only.
CREATE INDEX IF NOT EXISTS idx_game_tournament_matches_pa ON public.game_tournament_matches (player_a)
  WHERE player_a IS NOT NULL AND status IN ('pending','ready','in_progress');
CREATE INDEX IF NOT EXISTS idx_game_tournament_matches_pb ON public.game_tournament_matches (player_b)
  WHERE player_b IS NOT NULL AND status IN ('pending','ready','in_progress');
-- The TournamentSweeper's scan: nodes whose window is running out.
CREATE INDEX IF NOT EXISTS idx_game_tournament_matches_window ON public.game_tournament_matches (window_ends_at)
  WHERE window_ends_at IS NOT NULL AND status IN ('pending','ready','in_progress');


/* ═══════════════════════════ triggers: updated_at + the terms lock ═══════════════════════════ */

CREATE OR REPLACE FUNCTION public.touch_game_tournaments_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;

DROP TRIGGER IF EXISTS trg_game_tournaments_touch ON public.game_tournaments;
CREATE TRIGGER trg_game_tournaments_touch
  BEFORE UPDATE ON public.game_tournaments
  FOR EACH ROW EXECUTE FUNCTION public.touch_game_tournaments_updated_at();

DROP TRIGGER IF EXISTS trg_game_tournament_entries_touch ON public.game_tournament_entries;
CREATE TRIGGER trg_game_tournament_entries_touch
  BEFORE UPDATE ON public.game_tournament_entries
  FOR EACH ROW EXECUTE FUNCTION public.touch_game_tournaments_updated_at();

DROP TRIGGER IF EXISTS trg_game_tournament_matches_touch ON public.game_tournament_matches;
CREATE TRIGGER trg_game_tournament_matches_touch
  BEFORE UPDATE ON public.game_tournament_matches
  FOR EACH ROW EXECUTE FUNCTION public.touch_game_tournaments_updated_at();

-- ── The terms lock ────────────────────────────────────────────────────────────────────────────
-- The plan says the prize split and the fees are "locked at creation". A column described as locked
-- that nothing locks is a comment pretending to be a constraint, so here is the thing that locks it:
-- once a tournament has left `draft` — the moment a stranger can read its terms and decide to pay —
-- the terms it was advertised under cannot change. A creator cannot raise the rake after the field
-- has entered, and neither can a bug.
--
-- This is a trigger and not a CHECK because a CHECK cannot see OLD, and it validates prize_split
-- here rather than in a function-backed CHECK because a CHECK that calls a function is not
-- re-validated when the function changes, and it complicates pg_dump ordering — this project's
-- backups are pg_dump (docs: db-backup-howto).
CREATE OR REPLACE FUNCTION public.game_tournaments_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_sum      numeric;
  v_places   bigint;
  v_len      integer;
  v_bad      boolean;
BEGIN
  /* 1. The prize split must be a real split, or not yet decided. */
  -- The shape CHECK on the column would catch a non-array too, but it fires AFTER this BEFORE
  -- trigger — and jsonb_array_length() on a non-array raises a raw "cannot get array length"
  -- with an unrelated SQLSTATE. Checking it here keeps every bad split a check_violation.
  IF jsonb_typeof(NEW.prize_split) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'game_tournaments.prize_split must be a jsonb array, got %', NEW.prize_split
      USING ERRCODE = 'check_violation';
  END IF;

  v_len := jsonb_array_length(NEW.prize_split);

  IF v_len > 0 THEN
    SELECT EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.prize_split) e
       WHERE jsonb_typeof(e.value)            IS DISTINCT FROM 'object'
          OR jsonb_typeof(e.value -> 'place') IS DISTINCT FROM 'number'
          OR jsonb_typeof(e.value -> 'bps')   IS DISTINCT FROM 'number'
    ) INTO v_bad;

    IF v_bad THEN
      RAISE EXCEPTION 'game_tournaments.prize_split must be an array of {place:number, bps:number}, got %', NEW.prize_split
        USING ERRCODE = 'check_violation';
    END IF;

    SELECT sum((e.value ->> 'bps')::numeric), count(DISTINCT (e.value ->> 'place'))
      INTO v_sum, v_places
      FROM jsonb_array_elements(NEW.prize_split) e;

    IF v_places <> v_len THEN
      RAISE EXCEPTION 'game_tournaments.prize_split repeats a place: %', NEW.prize_split
        USING ERRCODE = 'check_violation';
    END IF;

    -- 10000 bps exactly. Not "about 100%": the remainder of a split that does not close is money
    -- with no owner, and it would be discovered by an accountant rather than by a constraint.
    IF v_sum <> 10000 THEN
      RAISE EXCEPTION 'game_tournaments.prize_split must sum to 10000 bps, got %', v_sum
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status <> 'draft' THEN
    -- Not just on UPDATE: a tournament inserted straight into `registration` with no split would
    -- otherwise be advertised to a field with no answer to "what does winning pay?".
    RAISE EXCEPTION 'game_tournaments % cannot be % with an empty prize_split', NEW.id, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  /* 2. Once out of draft, the advertised terms are frozen. */
  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN
    IF NEW.buy_in_sun         IS DISTINCT FROM OLD.buy_in_sun
    OR NEW.network            IS DISTINCT FROM OLD.network
    OR NEW.prize_split        IS DISTINCT FROM OLD.prize_split
    OR NEW.creator_fee_bps    IS DISTINCT FROM OLD.creator_fee_bps
    OR NEW.rake_bps           IS DISTINCT FROM OLD.rake_bps
    OR NEW.capacity           IS DISTINCT FROM OLD.capacity
    OR NEW.min_players        IS DISTINCT FROM OLD.min_players
    OR NEW.tournament_type    IS DISTINCT FROM OLD.tournament_type
    OR NEW.match_lengths      IS DISTINCT FROM OLD.match_lengths
    OR NEW.cube_enabled       IS DISTINCT FROM OLD.cube_enabled
    OR NEW.speed              IS DISTINCT FROM OLD.speed
    OR NEW.round_window_hours IS DISTINCT FROM OLD.round_window_hours
    OR NEW.game_id            IS DISTINCT FROM OLD.game_id
    OR NEW.creator_id         IS DISTINCT FROM OLD.creator_id THEN
      RAISE EXCEPTION 'game_tournaments % has left draft: its advertised terms are locked', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_game_tournaments_guard ON public.game_tournaments;
CREATE TRIGGER trg_game_tournaments_guard
  BEFORE INSERT OR UPDATE ON public.game_tournaments
  FOR EACH ROW EXECUTE FUNCTION public.game_tournaments_guard();


/* ═══════════════════════════ game_ledger — tournament money ═══════════════════════════ */
--
-- Games money stays in the games ledger; it does not leak into the lottery accounting. But every row
-- in game_ledger until today was about a MATCH, and a buy-in is not about a match — it is about a
-- tournament. So the subject becomes one of two, exactly one of which is set.
--
-- 🚨 Two things here are not obvious and both would have been silent bugs:
--
--  1. `game_ledger_one_entry_per_kind` is UNIQUE (match_id, kind, user_id) NULLS NOT DISTINCT. With
--     match_id NULL on every tournament row, that index would treat one user's buy-in in tournament
--     A and their buy-in in tournament B as the SAME entry and reject the second — a player would be
--     unable to enter a second tournament, ever, and the error would look like a duplicate payment.
--     The index has to carry the subject that is actually set, so it is rebuilt over both.
--  2. `game_ledger_rake_has_no_user` says (kind = 'rake') = (user_id IS NULL). `tournament_rake` is
--     also owed to nobody, so it must join that side of the equivalence or every rake row a
--     tournament writes is rejected.
--
-- Neither would have shown up in P0 — no tournament writes a ledger row yet — which is precisely why
-- they are fixed in the migration that creates the shape rather than in the one that first uses it.

ALTER TABLE public.game_ledger
  ADD COLUMN IF NOT EXISTS tournament_id uuid REFERENCES public.game_tournaments(id) ON DELETE RESTRICT;
-- RESTRICT, like match_id and for the same reason: a ledger row is evidence about a USER's money.
-- Deleting a tournament that moved coin must fail loudly.

ALTER TABLE public.game_ledger ALTER COLUMN match_id DROP NOT NULL;

COMMENT ON COLUMN public.game_ledger.tournament_id IS
  'The tournament this entry is about. Exactly one of match_id / tournament_id is set — see game_ledger_one_subject. Tournament entries never hold anything: only stake_lock reserves coin, and a tournament match has no stake.';

ALTER TABLE public.game_ledger DROP CONSTRAINT IF EXISTS game_ledger_kind_check;
ALTER TABLE public.game_ledger ADD CONSTRAINT game_ledger_kind_check CHECK (kind IN (
  -- match kinds (unchanged)
  'stake_lock','payout','rake','refund',
  -- tournament kinds
  'tournament_entry',       -- a buy-in that reached finality
  'tournament_prize',       -- what a placing player is owed
  'tournament_refund',      -- a cancelled tournament, or an entry that could not be seated
  'tournament_creator_fee', -- the host's cut, at the bps locked when the tournament left draft
  'tournament_rake'         -- the platform's cut. Owed to nobody, so user_id is NULL.
));

ALTER TABLE public.game_ledger DROP CONSTRAINT IF EXISTS game_ledger_one_subject;
ALTER TABLE public.game_ledger ADD CONSTRAINT game_ledger_one_subject
  CHECK ((match_id IS NULL) <> (tournament_id IS NULL));

ALTER TABLE public.game_ledger DROP CONSTRAINT IF EXISTS game_ledger_kind_matches_subject;
ALTER TABLE public.game_ledger ADD CONSTRAINT game_ledger_kind_matches_subject CHECK (
  (kind IN ('stake_lock','payout','rake','refund') AND match_id IS NOT NULL)
  OR
  (kind IN ('tournament_entry','tournament_prize','tournament_refund','tournament_creator_fee','tournament_rake')
   AND tournament_id IS NOT NULL)
);

-- See note 2 above: rake is owed to nobody, whichever rake it is.
ALTER TABLE public.game_ledger DROP CONSTRAINT IF EXISTS game_ledger_rake_has_no_user;
ALTER TABLE public.game_ledger ADD CONSTRAINT game_ledger_rake_has_no_user
  CHECK ((kind IN ('rake','tournament_rake')) = (user_id IS NULL));

-- `game_ledger_only_locks_release` is left exactly as it was: released_at still belongs to
-- stake_lock alone, and no tournament kind reserves anything, so nothing about it needed to change.

-- See note 1 above. Existing rows all have tournament_id NULL, so for matches this index is
-- byte-for-byte the uniqueness it already enforced.
DROP INDEX IF EXISTS public.game_ledger_one_entry_per_kind;
CREATE UNIQUE INDEX IF NOT EXISTS game_ledger_one_entry_per_kind
  ON public.game_ledger (match_id, tournament_id, kind, user_id) NULLS NOT DISTINCT;

CREATE INDEX IF NOT EXISTS idx_game_ledger_tournament ON public.game_ledger (tournament_id)
  WHERE tournament_id IS NOT NULL;

-- The append-only guard has to freeze the new subject too, or a tournament's money could be moved to
-- another tournament by an UPDATE — the one thing this trigger exists to make impossible.
CREATE OR REPLACE FUNCTION public.game_ledger_block_rewrite()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.match_id      IS DISTINCT FROM OLD.match_id
  OR NEW.tournament_id IS DISTINCT FROM OLD.tournament_id
  OR NEW.user_id       IS DISTINCT FROM OLD.user_id
  OR NEW.kind          IS DISTINCT FROM OLD.kind
  OR NEW.amount_sun    IS DISTINCT FROM OLD.amount_sun
  OR NEW.network       IS DISTINCT FROM OLD.network
  OR NEW.created_at    IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'game_ledger entry % is append-only: only released_at, transaction_id and note may change', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END; $$;

-- ⚠️ FOR P4, WRITTEN DOWN HERE BECAUSE IT IS INVISIBLE FROM THERE:
--   * `game_wallet_accounting()` sums the ledger through an INNER JOIN on game_matches, so every
--     tournament row is silently dropped from it. That is correct today (there are none) and WRONG
--     the moment prizes are paid from the games wallet — P4 must extend that function or the wallet
--     will look like it is holding coin nobody is owed.
--   * `game_escrow_hold_sun()` filters kind = 'stake_lock', so tournaments never affect a player's
--     spendable balance. That is deliberate and should stay true: a buy-in is SPENT, not held.
--   * webapp/lib/admin/games.ts reads the whole ledger and links each row to a match; rows with a
--     NULL match_id need a tournament link there before P4 ships.


/* ═════════════════════════════════ grants ═════════════════════════════════ */
--
-- 🚨 REVOKE FIRST. This stack carries ALTER DEFAULT PRIVILEGES … GRANT ALL ON TABLES TO anon,
-- authenticated, service_role, so each CREATE TABLE above arrived with anon and authenticated
-- already holding INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES and a table-wide SELECT — leaving RLS as
-- the only thing between a logged-in browser and a money table. That was measured on this platform,
-- not assumed: the games Phase 0 apply came back with 30 unwanted table-level write grants and 252
-- column-level ones despite granting only column-scoped SELECT.
--
-- Without the revoke, `server_seed` above would be world-readable the instant it existed — and the
-- bracket draw would be predictable by anyone who could read it before the beacon block landed.

REVOKE ALL ON public.game_tournaments         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.game_tournament_entries  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.game_tournament_matches  FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.game_tournaments        TO service_role;
GRANT ALL ON public.game_tournament_entries TO service_role;
GRANT ALL ON public.game_tournament_matches TO service_role;

-- A tournament is a PUBLIC listing by design — the same animal as a lottery, which the browser reads
-- directly. So the browser gets a column-scoped SELECT on the tournament itself, listing today's
-- columns by name, and `server_seed` is deliberately absent from it and must stay absent.
GRANT SELECT (
  id, game_id, creator_id, title, description, cover_image_url, share_code,
  tournament_type, status, buy_in_sun, network, prize_pool_sun, prize_split,
  creator_fee_bps, rake_bps, capacity, min_players, bracket_size,
  match_lengths, cube_enabled, speed,
  registration_opens_at, registration_closes_at, starts_at, round_window_hours,
  drawn_at, finished_at, cancelled_at, cancel_reason,
  fairness_version, draw_commitment, master_seed, entries_hash,
  beacon_network, beacon_block_height, beacon_block_hash,
  created_at, updated_at
) ON public.game_tournaments TO anon, authenticated;

-- Belt and braces, and a no-op if it was never granted: take the seed back even if a future
-- migration or an operator ever grants this table wholesale.
REVOKE SELECT (server_seed) ON public.game_tournaments FROM anon, authenticated;

-- Entries and bracket nodes: logged-in reads only, for now. The PUBLIC bracket page is Phase 5 and
-- it decides then whether it is served from the browser or server-side — publishing the field and
-- the tree to the world is a decision made in the phase that ships it, not a door left ajar here.
GRANT SELECT (
  id, tournament_id, user_id, status, buy_in_sun, transaction_id, refund_transaction_id,
  payment_attempted_at, confirmed_at, refunded_at, seed, placement, eliminated_in_round,
  prize_sun, prize_transaction_id, created_at, updated_at
) ON public.game_tournament_entries TO authenticated;

GRANT SELECT (
  id, tournament_id, round, slot, match_id, player_a, player_b, winner, match_to,
  status, walkover_reason, scheduled_at, window_ends_at, started_at, finished_at,
  created_at, updated_at
) ON public.game_tournament_matches TO authenticated;

GRANT SELECT (tournament_id) ON public.game_ledger TO authenticated;

-- ⚠️ CONSEQUENCE, and it is the point rather than a side effect: once ANY ungranted column exists on
-- a table, `SELECT *` from the browser fails outright with "permission denied" — it does not quietly
-- return the granted subset. Browser queries against game_tournaments must LIST their columns
-- (`.select('id, title, status, …')`), never `select('*')`. A `select('*')` left anywhere breaks
-- loudly on the first row that carries a server_seed, which is precisely the alarm we want.

-- Functions: the same auto-grant problem, a different object type. pg_default_acl also carries
-- GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, so the trigger functions above are born
-- callable by any browser. Target ACL on this platform is postgres | service_role.
REVOKE ALL ON FUNCTION public.touch_game_tournaments_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.game_tournaments_guard()            FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touch_game_tournaments_updated_at() TO service_role;
GRANT EXECUTE ON FUNCTION public.game_tournaments_guard()            TO service_role;
-- game_ledger_block_rewrite() was replaced above; CREATE OR REPLACE keeps the existing ACL, but this
-- stack's default privileges make "keeps the existing ACL" worth verifying rather than assuming.
REVOKE ALL ON FUNCTION public.game_ledger_block_rewrite() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.game_ledger_block_rewrite() TO service_role;


/* ══════════════════════════════════ RLS ══════════════════════════════════ */

ALTER TABLE public.game_tournaments        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_tournament_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_tournament_matches ENABLE ROW LEVEL SECURITY;

-- ── game_tournaments ──
-- The rule, stated once: a tournament is visible to everyone the moment it stops being a draft; its
-- creator sees their own drafts. Same shape as lotteries_select, which is the established answer to
-- "a creator-owned public object with a private build phase" on this platform.
DROP POLICY IF EXISTS game_tournaments_public_read ON public.game_tournaments;
CREATE POLICY game_tournaments_public_read ON public.game_tournaments
  FOR SELECT TO anon, authenticated
  USING (status <> 'draft' OR creator_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS game_tournaments_admin_read ON public.game_tournaments;
CREATE POLICY game_tournaments_admin_read ON public.game_tournaments
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = (SELECT auth.uid()) AND u.role = 'admin'));

-- ── game_tournament_entries ──
-- A player reads their own entry, and the creator reads their own tournament's field (they have to
-- be able to see who entered the thing they are hosting). Nobody reads anyone else's money columns.
DROP POLICY IF EXISTS game_tournament_entries_own_read ON public.game_tournament_entries;
CREATE POLICY game_tournament_entries_own_read ON public.game_tournament_entries
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.game_tournaments t
      WHERE t.id = tournament_id AND t.creator_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS game_tournament_entries_admin_read ON public.game_tournament_entries;
CREATE POLICY game_tournament_entries_admin_read ON public.game_tournament_entries
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = (SELECT auth.uid()) AND u.role = 'admin'));

-- ── game_tournament_matches ──
-- A bracket node carries no money, so any logged-in viewer of a non-draft tournament may read it.
-- The anon read the public bracket page needs is Phase 5's call, made in Phase 5.
DROP POLICY IF EXISTS game_tournament_matches_read ON public.game_tournament_matches;
CREATE POLICY game_tournament_matches_read ON public.game_tournament_matches
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.game_tournaments t
    WHERE t.id = tournament_id
      AND (t.status <> 'draft' OR t.creator_id = (SELECT auth.uid()))
  ));

DROP POLICY IF EXISTS game_tournament_matches_admin_read ON public.game_tournament_matches;
CREATE POLICY game_tournament_matches_admin_read ON public.game_tournament_matches
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = (SELECT auth.uid()) AND u.role = 'admin'));

-- ── game_ledger: the tournament twin of the existing rake-visibility clause ──
-- A player already sees their own money and the rake row of a match they played, so "where did the
-- other 5% go" is answerable from their own client rather than on trust. The same must hold for a
-- tournament they entered: its rake and its creator fee are readable to the field that funded them.
DROP POLICY IF EXISTS game_ledger_own_read ON public.game_ledger;
CREATE POLICY game_ledger_own_read ON public.game_ledger
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR (kind = 'rake' AND EXISTS (
      SELECT 1 FROM public.game_matches m
      WHERE m.id = match_id AND (m.player_a = (SELECT auth.uid()) OR m.player_b = (SELECT auth.uid()))
    ))
    OR (kind IN ('tournament_rake','tournament_creator_fee') AND EXISTS (
      SELECT 1 FROM public.game_tournament_entries e
      WHERE e.tournament_id = game_ledger.tournament_id
        AND e.user_id = (SELECT auth.uid())
        AND e.status IN ('confirmed','refunded')
    ))
  );
