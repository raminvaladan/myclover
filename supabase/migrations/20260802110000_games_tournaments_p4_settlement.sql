-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- MY CLOVER — Backgammon TOURNAMENTS, Phase 4: prize settlement. The arithmetic, in Postgres.
--
-- Phases 0–3 built a tournament that can be hosted, drawn provably fairly, and played to a champion —
-- with `max_buy_in_sun = 0`, because money must not enter a system that cannot yet pay it out. This is
-- the phase that can pay it out, and therefore the phase that lets money in.
--
-- ── Where the money lives, and why here ────────────────────────────────────────────────────────
--
-- A tournament's coin sits in the GAME wallet (`backgammon_wallet`) — the same wallet that already
-- holds match stakes in transit and accrues match rake. Two edges, exactly as the plan's one idea
-- says: a buy-in arrives at registration and prizes leave at the end. Nothing in between touches
-- money, because a tournament match carries no stake.
--
-- ── Why the arithmetic is HERE and not in C# ──────────────────────────────────────────────────
--
-- The same reason `settle_game_match` is: the sums have to be taken under the row lock that stops
-- them changing, and the invariant has to be asserted BEFORE the transaction commits. A ledger that
-- cannot be committed out of balance does not need a job to notice that it is out of balance.
--
--   Σ(tournament_entry) = Σ(tournament_prize + tournament_creator_fee + tournament_rake + tournament_refund)
--
-- ── 🚨 THE DECISION THIS PHASE INHERITED, AND HOW IT IS HONOURED ───────────────────────────────
--
-- Phase 3 made `placement` a BAND: everyone knocked out in round r shares `bracket_size / 2^r + 1`,
-- so **both semifinal losers are 3rd and nobody is ever 4th**. A `top_4` split names places 1, 2, 3
-- and 4 — and place 4 belongs to no one. Paying "the player whose placement = 4" would pay nobody and
-- silently strand a quarter of the prize pool in the game wallet, where it would eventually read as
-- sweepable revenue. That is the bug this migration exists to make impossible.
--
-- The rule, stated once and implemented once: **a band of n players tied at placement p covers places
-- p … p+n−1, and the slices for those places are POOLED and divided equally between them.** Two
-- semifinal losers therefore split the 3rd and 4th prizes. That is the standard convention for single
-- elimination without a third-place playoff, and it is the only one that does not pay somebody more
-- because a random draw seeded them lower.
--
-- ── Rounding ───────────────────────────────────────────────────────────────────────────────────
--
-- Every division floors, and the remainder goes to the CHAMPION — never to the house. It is at most a
-- few sun, but "the leftovers go to the platform" is a sentence nobody should have to read on a
-- transparency-first product, and floor-to-the-player is the same direction `settle_game_match`
-- already rounds.
--
-- Idempotent. Applied by hand to the SELF-HOSTED stack; run it twice.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. settle_game_tournament ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.settle_game_tournament(p_tournament_id uuid)
RETURNS TABLE (outcome text, pool_sun bigint, rake_sun bigint, creator_fee_sun bigint,
               prizes_sun bigint, paid_players integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  t            public.game_tournaments%rowtype;
  v_pool       bigint;
  v_rake       bigint;
  v_fee        bigint;
  v_prize_pool bigint;
  v_paid       integer := 0;
  v_prizes     bigint;
  v_in         bigint;
  v_out        bigint;
BEGIN
  SELECT * INTO t FROM public.game_tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0; RETURN;
  END IF;

  -- Only a FINISHED tournament has placements, and placements are what the split is paid against.
  -- Stated as the rule rather than as a list of statuses that could go stale.
  IF t.status <> 'finished' THEN
    RETURN QUERY SELECT 'not_finished'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0; RETURN;
  END IF;

  -- Idempotent by evidence, not by a flag: if this tournament has already booked an outgoing row, it
  -- is settled. A boolean column could disagree with the ledger; the ledger cannot disagree with
  -- itself.
  IF EXISTS (SELECT 1 FROM public.game_ledger
              WHERE tournament_id = p_tournament_id
                AND kind IN ('tournament_prize','tournament_creator_fee','tournament_rake')) THEN
    RETURN QUERY SELECT 'already_settled'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0; RETURN;
  END IF;

  -- 🚨 The pool is what actually ARRIVED and was booked — the sum of the entry rows the reconciler
  -- wrote when each buy-in reached finality — and never `prize_pool_sun`, which is an advertised
  -- snapshot. Dividing a number nobody paid is how a payout exceeds a balance.
  SELECT coalesce(sum(amount_sun), 0) INTO v_pool
    FROM public.game_ledger
   WHERE tournament_id = p_tournament_id AND kind = 'tournament_entry';

  IF v_pool = 0 THEN
    -- A free tournament. It played for the title; there is nothing to divide, and saying so is not an
    -- error — most tournaments on this platform will land here.
    RETURN QUERY SELECT 'free'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0; RETURN;
  END IF;

  -- Floor both, so the two cuts can never together exceed the pool.
  v_rake       := (v_pool * t.rake_bps)        / 10000;
  v_fee        := (v_pool * t.creator_fee_bps) / 10000;
  v_prize_pool := v_pool - v_rake - v_fee;

  IF v_prize_pool <= 0 THEN
    RAISE EXCEPTION 'tournament % has no prize pool after fees: pool %, rake %, creator fee %',
      p_tournament_id, v_pool, v_rake, v_fee USING ERRCODE = 'check_violation';
  END IF;

  /* ── the prizes, in ONE statement so the formula is stated once ──
   *
   * bands   — the distinct placements that have players, and how many share each.
   * shares  — the band's slices (places p … p+n−1 of the split), pooled and divided by n.
   * dust    — whatever the floors left over, all of it, to the champion.
   *
   * A band whose share floors to 0 is skipped: game_ledger.amount_sun is CHECKed > 0, and a
   * zero-value prize row would be a claim that somebody won nothing.
   */
  WITH bands AS (
    SELECT e.placement AS placement, count(*)::bigint AS n
      FROM public.game_tournament_entries e
     WHERE e.tournament_id = p_tournament_id
       AND e.status = 'confirmed' AND e.placement IS NOT NULL
     GROUP BY e.placement
  ),
  shares AS (
    SELECT b.placement, b.n,
           -- 🩸 THE ::bigint CASTS ARE LOAD-BEARING, and this cost a real bug on the first run.
           -- `sum()` over bigint returns NUMERIC, so `sum(...) / n` is a numeric division that does
           -- NOT floor — and assigning a numeric to a bigint column ROUNDS. A band of two sharing an
           -- odd number of sun therefore gave each of them half a sun that did not exist, and the
           -- tournament booked out one sun more than it collected. Casting the sum back to bigint
           -- (exact: every term is already an integer) restores truncating integer division.
           -- Caught by the invariant assert below, before a single coin could move.
           (
             coalesce((
               SELECT sum((v_prize_pool * (s.value ->> 'bps')::bigint) / 10000)
                 FROM jsonb_array_elements(t.prize_split) s
                WHERE (s.value ->> 'place')::int BETWEEN b.placement AND b.placement + b.n - 1
             ), 0)
           )::bigint / b.n AS share
      FROM bands b
  ),
  dust AS (
    SELECT (v_prize_pool - coalesce(sum(sh.share * sh.n), 0))::bigint AS remainder FROM shares sh
  )
  INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network, note)
  SELECT p_tournament_id, e.user_id, 'tournament_prize',
         sh.share + CASE WHEN e.placement = 1 THEN (SELECT remainder FROM dust) ELSE 0 END,
         t.network::text,
         CASE WHEN sh.n > 1
              THEN format('Tournament prize — joint %s place (shared %s ways)', e.placement, sh.n)
              ELSE format('Tournament prize — %s place', e.placement) END
    FROM public.game_tournament_entries e
    JOIN shares sh ON sh.placement = e.placement
   WHERE e.tournament_id = p_tournament_id
     AND e.status = 'confirmed' AND e.placement IS NOT NULL
     -- amount_sun is CHECKed > 0, and a zero-value prize row would be a claim that somebody won
     -- nothing. Bands outside the paid places land here.
     AND sh.share + CASE WHEN e.placement = 1 THEN (SELECT remainder FROM dust) ELSE 0 END > 0;

  GET DIAGNOSTICS v_paid = ROW_COUNT;

  -- prize_sun is DERIVED from the rows just written, never recomputed, so the entry and the ledger
  -- cannot come to disagree about what somebody was paid.
  UPDATE public.game_tournament_entries e
     SET prize_sun = l.amount_sun
    FROM public.game_ledger l
   WHERE l.tournament_id = p_tournament_id AND l.kind = 'tournament_prize'
     AND e.tournament_id = p_tournament_id AND e.user_id = l.user_id;

  IF v_fee > 0 THEN
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network, note)
    VALUES (p_tournament_id, t.creator_id, 'tournament_creator_fee', v_fee, t.network::text,
            'Host fee, at the rate locked when the tournament was published');
  END IF;

  IF v_rake > 0 THEN
    -- Owed to nobody, so user_id is NULL — game_ledger_rake_has_no_user enforces that. The coin is
    -- already in the game wallet, so unlike a prize it needs no transfer: it is swept as revenue.
    INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network, note)
    VALUES (p_tournament_id, NULL, 'tournament_rake', v_rake, t.network::text, 'Platform rake');
  END IF;

  /* ── the invariant, ASSERTED rather than reported ──
   * Everything that came in must equal everything booked out. If it does not, this transaction does
   * not commit and no transfer is ever built from these rows.
   */
  SELECT coalesce(sum(amount_sun) FILTER (WHERE kind = 'tournament_entry'), 0),
         coalesce(sum(amount_sun) FILTER (WHERE kind IN
           ('tournament_prize','tournament_creator_fee','tournament_rake','tournament_refund')), 0)
    INTO v_in, v_out
    FROM public.game_ledger WHERE tournament_id = p_tournament_id;

  IF v_in <> v_out THEN
    RAISE EXCEPTION 'tournament ledger out of balance for %: collected % <> booked out %',
      p_tournament_id, v_in, v_out USING ERRCODE = 'check_violation';
  END IF;

  SELECT coalesce(sum(amount_sun), 0) INTO v_prizes
    FROM public.game_ledger WHERE tournament_id = p_tournament_id AND kind = 'tournament_prize';

  RETURN QUERY SELECT 'settled'::text, v_pool, v_rake, v_fee, v_prizes, v_paid;
END;
$$;

COMMENT ON FUNCTION public.settle_game_tournament(uuid) IS
  'Books a finished tournament: prize rows (TIED PLACEMENTS POOLED AND SPLIT EQUALLY — see the migration header), creator fee, rake; writes entries.prize_sun from the rows; and ASSERTS Σ(tournament_entry) = Σ(prize+creator_fee+rake+refund) before returning. Idempotent by evidence in the ledger. Rounding remainders go to the champion, never to the platform. Service-role only.';

REVOKE ALL ON FUNCTION public.settle_game_tournament(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_game_tournament(uuid) TO service_role;


/* ═══════════════════════ 2. refund_game_tournament ═══════════════════════ */
--
-- Money that came in and must go back out: a tournament cancelled below `min_players`, one the host
-- called off while entries were paid, or a single buy-in that reached finality after registration had
-- already closed. All three are the same fact — coin arrived at the game wallet for a seat that will
-- not be played — and all three book the same row.
--
-- It refunds against the LEDGER, not against the entry's advertised `buy_in_sun`: the amount that goes
-- back is the amount that actually arrived.

CREATE OR REPLACE FUNCTION public.refund_game_tournament(p_tournament_id uuid, p_reason text DEFAULT NULL)
RETURNS TABLE (outcome text, refunded_sun bigint, refunded_players integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  t       public.game_tournaments%rowtype;
  v_n     integer := 0;
  v_total bigint;
BEGIN
  SELECT * INTO t FROM public.game_tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, 0::bigint, 0; RETURN;
  END IF;

  -- One row per user who paid, is no longer in the field, and has not already been booked a refund.
  -- The NOT EXISTS is the idempotency: the unique index would refuse a second row anyway, but failing
  -- an insert is not the same as declining to write one.
  INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network, note)
  SELECT p_tournament_id, paid.user_id, 'tournament_refund', paid.amount_sun, t.network::text,
         coalesce(nullif(btrim(p_reason), ''), 'Tournament cancelled — entry returned in full')
    FROM (
      SELECT l.user_id, l.amount_sun
        FROM public.game_ledger l
        JOIN public.game_tournament_entries e
          ON e.tournament_id = l.tournament_id AND e.user_id = l.user_id
       WHERE l.tournament_id = p_tournament_id
         AND l.kind = 'tournament_entry'
         AND e.status = 'refunded'
    ) paid
   WHERE NOT EXISTS (
     SELECT 1 FROM public.game_ledger r
      WHERE r.tournament_id = p_tournament_id AND r.kind = 'tournament_refund'
        AND r.user_id = paid.user_id
   );

  GET DIAGNOSTICS v_n = ROW_COUNT;

  SELECT coalesce(sum(amount_sun), 0) INTO v_total
    FROM public.game_ledger
   WHERE tournament_id = p_tournament_id AND kind = 'tournament_refund';

  RETURN QUERY SELECT 'refunded'::text, v_total, v_n;
END;
$$;

COMMENT ON FUNCTION public.refund_game_tournament(uuid, text) IS
  'Books a tournament_refund row for every entry whose buy-in ARRIVED and whose seat will not be played. Refunds the amount the ledger says was collected, not the advertised buy_in_sun. Idempotent. Service-role only.';

REVOKE ALL ON FUNCTION public.refund_game_tournament(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_game_tournament(uuid, text) TO service_role;


/* ═══════════════════════ 3. 🩸 THE DEBT: the sweep gate could not see a tournament ═══════════ */
--
-- `game_wallet_accounting()` is what stops the treasury sweep taking a player's money out of a mixed
-- wallet: the sweep may only move the part of the balance ABOVE `owed_to_winners_sun`. That number was
-- computed exclusively from `game_matches` — so from the moment a tournament prize is booked, the
-- wallet would have owed money the gate could not see, and the sweep would have carried it away as
-- revenue. Phase 0 wrote this warning into its own migration precisely because it is invisible from
-- here.
--
-- Two changes, and note which one is load-bearing:
--   * `owed_to_winners_sun` (THE GATE) now also reserves every booked tournament prize, host fee and
--     refund whose transfer has not provably COMPLETED. Conservative in the safe direction: a row with
--     no transaction yet counts as owed.
--   * `rake_earned_sun` (reporting) now also counts `tournament_rake`, because it is the same wallet's
--     revenue and an operator asking "what has backgammon earned" means both.
--
-- ⚠️ `stakes_collected_sun` / `payouts_sent_sun` deliberately stay MATCH figures, true to their names.
-- The consequence is that a wallet holding tournament money reads as a SURPLUS against them, which is
-- the harmless direction — the obligation is covered by the gate above.
--
-- The signature is unchanged on purpose: adding a column would force a DROP, and every caller reads
-- these by name.

CREATE OR REPLACE FUNCTION public.game_wallet_accounting(p_game_slug text, p_network text)
RETURNS TABLE (owed_to_winners_sun bigint, matches_in_flight integer, live_holds_sun bigint,
               rake_earned_sun bigint, rake_swept_sun bigint, stakes_collected_sun bigint,
               payouts_sent_sun bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  WITH g AS (
    SELECT id FROM public.games WHERE slug = p_game_slug
  ),
  addr AS (
    SELECT address FROM public.platform_wallets
     WHERE role = p_game_slug || '_wallet' AND network = p_network AND is_active
     LIMIT 1
  )
  SELECT
    -- THE GATE. Two obligations, summed:
    --   (a) matches settled and not yet disbursed, at `stake − rake` — the pre-fee figure, so a change
    --       in the fee reserve can never make the sweep more generous;
    --   (b) tournament money booked as owed and not provably sent.
    (
      coalesce((SELECT sum(m.stake_sun - m.rake_sun) FROM public.game_matches m
                 WHERE m.game_id = (SELECT id FROM g) AND m.network::text = p_network
                   AND m.stake_sun > 0 AND m.settled_at IS NOT NULL AND m.disbursed_at IS NULL), 0)
      +
      coalesce((SELECT sum(l.amount_sun)
                  FROM public.game_ledger l
                  JOIN public.game_tournaments tn ON tn.id = l.tournament_id
                 WHERE tn.game_id = (SELECT id FROM g) AND l.network = p_network
                   AND l.kind IN ('tournament_prize','tournament_creator_fee','tournament_refund')
                   -- Not provably paid: no transaction at all, or one that has not completed. A row
                   -- whose transfer is still confirming is still owed.
                   AND NOT EXISTS (
                     SELECT 1 FROM public.transactions t
                      WHERE t.id = l.transaction_id AND t.status = 'completed'::public.tx_status
                   )), 0)
    )::bigint,
    coalesce((SELECT count(*) FROM public.game_matches m
               WHERE m.game_id = (SELECT id FROM g) AND m.network::text = p_network
                 AND m.stake_sun > 0 AND m.settled_at IS NOT NULL AND m.disbursed_at IS NULL), 0)::integer,
    coalesce((SELECT sum(l.amount_sun) FROM public.game_ledger l
               JOIN public.game_matches m ON m.id = l.match_id
              WHERE m.game_id = (SELECT id FROM g) AND l.network = p_network
                AND l.kind = 'stake_lock' AND l.released_at IS NULL), 0)::bigint,
    -- Rake earned by this game's wallet, from matches AND tournaments.
    (
      coalesce((SELECT sum(l.amount_sun) FROM public.game_ledger l
                 JOIN public.game_matches m ON m.id = l.match_id
                WHERE m.game_id = (SELECT id FROM g) AND l.network = p_network
                  AND l.kind = 'rake'), 0)
      +
      coalesce((SELECT sum(l.amount_sun) FROM public.game_ledger l
                 JOIN public.game_tournaments tn ON tn.id = l.tournament_id
                WHERE tn.game_id = (SELECT id FROM g) AND l.network = p_network
                  AND l.kind = 'tournament_rake'), 0)
    )::bigint,
    -- Enum casts are schema-qualified because this function runs with an EMPTY search_path.
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.from_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'sweep'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint,
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.to_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'game_stake'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint,
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.from_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'game_payout'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint;
$function$;

COMMENT ON FUNCTION public.game_wallet_accounting(text, text) IS
  'What a game wallet owes and what it has earned. owed_to_winners_sun is THE SWEEP GATE and covers both settled-undisbursed MATCHES and booked-unsent TOURNAMENT prizes/fees/refunds. rake_earned_sun covers match and tournament rake. stakes_collected_sun / payouts_sent_sun are MATCH figures only, so a wallet holding tournament money reads as a surplus against them — the harmless direction.';


/* ═══════════════════════ 4. game_tournament_audit ═══════════════════════ */
--
-- The sibling of `game_settlement_audit()`, and it exists for the same reason: the invariant is
-- asserted at WRITE time inside settle/refund, so anything this finds got its money some other way —
-- a hand-edited ledger, a half-applied migration, a future path that skipped the functions. None of
-- those would announce themselves.
--
-- Normally returns nothing. That is the point of running it.

CREATE OR REPLACE FUNCTION public.game_tournament_audit()
RETURNS TABLE (tournament_id uuid, title text, status text,
               collected_sun bigint, booked_out_sun bigint, unsent_sun bigint, problem text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH money AS (
    SELECT t.id, t.title, t.status,
           coalesce(sum(l.amount_sun) FILTER (WHERE l.kind = 'tournament_entry'), 0) AS collected,
           coalesce(sum(l.amount_sun) FILTER (WHERE l.kind IN
             ('tournament_prize','tournament_creator_fee','tournament_rake','tournament_refund')), 0) AS booked,
           coalesce(sum(l.amount_sun) FILTER (WHERE l.kind IN
             ('tournament_prize','tournament_creator_fee','tournament_refund')
             AND NOT EXISTS (SELECT 1 FROM public.transactions x
                              WHERE x.id = l.transaction_id AND x.status = 'completed'::public.tx_status)), 0) AS unsent
      FROM public.game_tournaments t
      JOIN public.game_ledger l ON l.tournament_id = t.id
     GROUP BY t.id, t.title, t.status
  )
  SELECT id, title, status, collected, booked, unsent,
         CASE
           WHEN collected <> booked AND status IN ('finished','cancelled')
             THEN format('collected %s but booked out %s', collected, booked)
           WHEN booked > collected
             THEN format('booked out %s against only %s collected', booked, collected)
         END
    FROM money
   WHERE (collected <> booked AND status IN ('finished','cancelled'))
      OR booked > collected;
$$;

COMMENT ON FUNCTION public.game_tournament_audit() IS
  'Tournaments whose money does not add up. Empty is healthy: settle_game_tournament and refund_game_tournament assert the invariant before committing, so anything here did NOT go through them.';

REVOKE ALL ON FUNCTION public.game_tournament_audit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.game_tournament_audit() TO service_role;


/* ═══════════════════════ 5. 🩸 THE DEBT: prize_pool_sun was never written ═══════════════════ */
--
-- Phase 0 specified it as "a snapshot taken ONCE at registration close, from the entries that reached
-- finality by then". Nothing wrote it, so it was 0 on every row — harmless while every tournament was
-- free, and a lie on the public page the moment one is not. `TournamentDrawService.SealAsync` now
-- writes it in the same statement that seals, which is exactly "registration close".
--
-- Backfill for any row that already got past that point, so the column tells the truth about history
-- too. Zero rows today; free to run.

UPDATE public.game_tournaments t
   SET prize_pool_sun = coalesce((
         SELECT sum(e.buy_in_sun) FROM public.game_tournament_entries e
          WHERE e.tournament_id = t.id AND e.status = 'confirmed'), 0)
 WHERE t.status IN ('drawing','running','finished')
   AND t.prize_pool_sun = 0;


/* ═══════════════════════ 6. the money gate opens — to a CEILING ═══════════════════════ */
--
-- `max_buy_in_sun` has been 0 since Phase 1, expressing "money may not enter a system that cannot pay
-- it out". It now can. So the gate opens — but to a NUMBER, not to infinity, because that is what the
-- setting is for: a ceiling an operator can see is one somebody raises deliberately after watching a
-- real event, and "no ceiling" is not a decision anybody made.
--
-- 100 TRX. Large enough for a real event, small enough that the first one that goes wrong is a
-- recoverable amount of somebody's money.
--
-- ⚠️ `tournaments.enabled` is deliberately NOT touched. The surface stays DARK (admins only) — making
-- paid tournaments POSSIBLE and making them PUBLIC are two decisions, and only the first belongs to
-- this migration.

DO $$
DECLARE cfg jsonb;
BEGIN
  SELECT COALESCE(value, '{}'::jsonb) INTO cfg
    FROM public.platform_settings WHERE key = 'games_settings';
  IF cfg IS NULL THEN RETURN; END IF;

  IF cfg -> 'tournaments' IS NULL THEN
    cfg = jsonb_set(cfg, '{tournaments}', '{}'::jsonb, true);
  END IF;

  -- Only raises it from the Phase 1 zero. An operator who has since chosen their own ceiling keeps it.
  IF coalesce((cfg #>> '{tournaments,max_buy_in_sun}')::bigint, 0) = 0 THEN
    cfg = jsonb_set(cfg, '{tournaments,max_buy_in_sun}', '100000000'::jsonb, true);
  END IF;

  UPDATE public.platform_settings SET value = cfg, updated_at = now() WHERE key = 'games_settings';
END $$;


/* ═══════════════════════ 7. the index the payout sweep scans ═══════════════════════ */
-- Rows that owe somebody a transfer. Partial, so it stays O(payouts outstanding) rather than
-- O(every tournament ever run).

CREATE INDEX IF NOT EXISTS idx_game_ledger_tournament_unpaid
  ON public.game_ledger (tournament_id)
  WHERE tournament_id IS NOT NULL AND transaction_id IS NULL
    AND kind IN ('tournament_prize','tournament_creator_fee','tournament_refund');
