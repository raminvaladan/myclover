-- MY CLOVER — Games section, Phase 5: escrow, settlement and rake. THE MONEY PATH.
--
-- Everything before this migration was free play. From here a backgammon match can carry a TRX stake,
-- and that stake has to be safe from the moment the dice are handed out until the coin is in the
-- winner's wallet. This file is the whole accounting side of that: the hold, the settlement, the rake,
-- the refund, and the invariant that proves the four agree.
--
-- ══ THE FACT THAT SHAPES EVERY DECISION BELOW ══
--
-- This platform has no internal balance. A user's money IS the on-chain balance of their own custodial
-- wallet — the dashboard reads it from the chain, the withdrawal path reads it from the chain, and the
-- ticket path reads it from the chain. There is no account to debit.
--
-- So a game's escrow cannot be "move it to our books and back". It is two separate things:
--
--   1. WHILE THE MATCH RUNS — a HOLD. No coin moves. A `stake_lock` row in game_ledger says "this many
--      sun of this user's balance is spoken for", and every path that can spend a user's coin subtracts
--      it. That is why game_escrow_hold_sun() exists and why claim_withdrawal is amended at the bottom
--      of this file. A hold that only some paths respect is not a hold.
--
--   2. WHEN THE MATCH ENDS — a real on-chain transfer, done ONCE, by the loser's wallet. The winner's
--      own stake never left their wallet, so moving it out and back would burn two network fees to
--      achieve nothing. The winner is owed pot − rake; `stake` of that is already theirs. Only
--      (stake − rake) has to arrive.
--
-- The shape that falls out of this is worth stating, because it is unusually good: a staked match costs
-- exactly TWO on-chain transfers (loser → escrow wallet, escrow wallet → winner), the rake is simply
-- what does not leave the escrow wallet, and a VOIDED match costs ZERO transfers — nothing ever moved,
-- so a refund is two ledger rows and two released holds.
--
-- ══ WHY THE MONEY IS NOT ESCROWED ON-CHAIN AT THE START ══
--
-- The obvious build transfers both stakes into a platform wallet before the first roll. It was rejected
-- on three counts: it delays the start of every game by a broadcast (and honestly by ~19 confirmations,
-- because booking on a broadcast is the exact bug docs/ticket-confirming-lifecycle.md exists to undo);
-- it costs three transfers per match instead of two, and four on a void; and on a 10 TRX stake the
-- network burn would rival the rake. The hold gives the same guarantee for the same money PROVIDED
-- every spend path honours it — which is a property of code we own and can test, and is tested.
--
-- ══ WHAT `staking` IS AND WHY IT IS NEVER WRITTEN ══
--
-- Phase 0 defined a `staking` match status for "escrow in flight". Our escrow is one database
-- transaction, so a crash rolls it back whole and no match can ever be observed in that state. The
-- status is deliberately left in the CHECK constraint (an escrow that takes time may come back with
-- another chain) but nothing writes it. A status that can only ever lie is worse than an unused one.
--
-- Idempotent. Applied to the SELF-HOSTED stack (/opt/supabase on the OVH box).
-- See docs/games-backgammon-plan.md — Phase 5.

/* ══════════════════════ transaction types for the two settlement legs ══════════════════════ */
-- Separate from 'prize'/'refund' on purpose: game money is not lottery money, and an accounting query
-- that cannot tell them apart cannot answer "what did the games section earn". ADD VALUE IF NOT EXISTS
-- is idempotent; the values are not USED anywhere in this file, which is what keeps this safe to run in
-- one psql pass (a new enum label cannot be used in the transaction that created it).

ALTER TYPE public.tx_type ADD VALUE IF NOT EXISTS 'game_stake';   -- loser's wallet → games escrow wallet
ALTER TYPE public.tx_type ADD VALUE IF NOT EXISTS 'game_payout';  -- games escrow wallet → winner's wallet

/* ═══════════════════════ the escrow wallet's role has to be allowed ═══════════════════════ */
-- 🩸 Found by running the settlement queries against the real schema, not by reading the table: the
-- role column carries a CHECK allowing only platform_fee / pro / cold_external. Without this, the
-- admin route would mint the wallet in the Go service and then fail to register it — and staked play
-- would refuse forever with "no games escrow wallet", which reads like a missing ops step rather than
-- an impossible one.
--
-- What this wallet is: it holds a loser's stake for the ~minute between the two settlement legs, and
-- keeps the rake afterwards as the residual. It is deliberately NOT in AdminFinanceController's
-- sweepable set — sweeping it could carry away coin owed to a winner who has not been paid yet.

ALTER TABLE public.platform_wallets DROP CONSTRAINT IF EXISTS platform_wallets_role_check;
ALTER TABLE public.platform_wallets ADD CONSTRAINT platform_wallets_role_check
  CHECK (role = ANY (ARRAY['platform_fee','pro','cold_external','games_escrow']));

/* ══════════════════════════════ settlement columns on game_matches ══════════════════════════════ */
-- Deliberately NOT a settlement_state enum. The two tx columns plus their rows in `transactions` ARE
-- the state: no collect tx ⇒ collect; collect completed and no payout tx ⇒ pay; payout completed ⇒
-- done. A parallel enum is a second truth that goes stale the first time a transfer is retried by hand,
-- and "the enumerated status went stale" is the most expensive bug this platform has already paid for.

ALTER TABLE public.game_matches
  ADD COLUMN IF NOT EXISTS rake_sun          bigint NOT NULL DEFAULT 0 CHECK (rake_sun >= 0),
  ADD COLUMN IF NOT EXISTS payout_sun        bigint NOT NULL DEFAULT 0 CHECK (payout_sun >= 0),
  -- The moment the ACCOUNTING was decided. Set inside the same transaction that ends the match, which
  -- is what makes "crashed between finishing and settling" structurally impossible.
  ADD COLUMN IF NOT EXISTS settled_at        timestamptz,
  ADD COLUMN IF NOT EXISTS collect_tx_id     uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payout_tx_id      uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  -- The moment the COIN had provably arrived. Distinct from settled_at because one is a decision and
  -- the other is a chain fact, and conflating them is how a dropped transfer gets booked as delivered.
  ADD COLUMN IF NOT EXISTS disbursed_at      timestamptz;

COMMENT ON COLUMN public.game_matches.rake_sun IS
  'Platform cut, in sun, computed from the SNAPSHOTTED settings.rakeBps at settlement. Never re-read from the live registry — a match settles on the terms it started with.';
COMMENT ON COLUMN public.game_matches.payout_sun IS
  'What the winner is owed in total (pot − rake). Only (stake − rake) of it moves on-chain: the other half is the winner''s own stake, which never left their wallet.';
COMMENT ON COLUMN public.game_matches.disbursed_at IS
  'Set when the on-chain legs have CONFIRMED. settled_at is a decision; this is a chain fact. A finished staked match with settled_at set and disbursed_at null is in flight, not broken.';

-- The settlement sweeper's work queue: staked matches whose accounting is decided but whose coin has
-- not provably landed. Partial, so it stays O(matches settling) rather than O(matches ever played).
CREATE INDEX IF NOT EXISTS idx_game_matches_settling ON public.game_matches (settled_at)
  WHERE stake_sun > 0 AND settled_at IS NOT NULL AND disbursed_at IS NULL;

/* ═══════════════════════════════════ game_ledger ═══════════════════════════════════ */
-- Every sun a match touches, as a row. Four kinds and no more:
--
--   stake_lock — a hold on a player's own coin. The ONLY kind that reserves anything, and the only one
--                that can be released. `released_at IS NULL` is the live hold.
--   payout     — what the winner is owed (pot − rake). Notional in part: half of it is their own stake.
--   rake       — the platform's cut. No user_id, because it is owed to nobody.
--   refund     — a void gave a player their stake back. Costs no transfer; nothing had moved.
--
-- The invariant, per match:  Σ(stake_lock) = Σ(payout + rake + refund)
-- It is not a report that someone remembers to run — settle_game_match() and refund_game_match() both
-- assert it before they return, so an unbalanced ledger cannot be committed in the first place.

CREATE TABLE IF NOT EXISTS public.game_ledger (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id       uuid NOT NULL REFERENCES public.game_matches(id) ON DELETE RESTRICT,
  -- RESTRICT, not CASCADE: game_moves may cascade (a transcript is evidence about a match), but money
  -- entries are evidence about a USER. Deleting a match that moved coin must fail loudly.
  user_id        uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  kind           text NOT NULL CHECK (kind IN ('stake_lock','payout','rake','refund')),
  amount_sun     bigint NOT NULL CHECK (amount_sun > 0),
  network        varchar(32) NOT NULL,
  -- stake_lock only. Set when the hold stops reserving coin: for the WINNER at settlement (their stake
  -- was never going anywhere), for the LOSER only once the collect transfer has confirmed — because
  -- until then the chain balance still shows the coin and dropping the hold would let them spend it
  -- twice. That asymmetry is the whole reason this is a timestamp and not a status.
  released_at    timestamptz,
  transaction_id uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT game_ledger_rake_has_no_user CHECK ((kind = 'rake') = (user_id IS NULL)),
  CONSTRAINT game_ledger_only_locks_release CHECK (released_at IS NULL OR kind = 'stake_lock')
);

COMMENT ON TABLE public.game_ledger IS
  'MY CLOVER games money ledger. Σ(stake_lock) = Σ(payout+rake+refund) per match, asserted by settle_game_match/refund_game_match. Append-only except released_at/transaction_id. Writes service_role only.';

-- Exactly-once, enforced by the database rather than by the caller being careful. A second settlement
-- of the same match cannot insert a second payout row; a second stake lock cannot double-hold a player.
-- NULLS NOT DISTINCT so the single rake row (user_id NULL) is covered too — without it Postgres treats
-- every NULL as unique and a match could accrue rake twice.
CREATE UNIQUE INDEX IF NOT EXISTS game_ledger_one_entry_per_kind
  ON public.game_ledger (match_id, kind, user_id) NULLS NOT DISTINCT;

-- The hold lookup, which runs on every withdrawal and every ticket purchase. Partial on the live holds.
CREATE INDEX IF NOT EXISTS idx_game_ledger_live_holds
  ON public.game_ledger (user_id, network) WHERE kind = 'stake_lock' AND released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_game_ledger_match ON public.game_ledger (match_id);
CREATE INDEX IF NOT EXISTS idx_game_ledger_user_created ON public.game_ledger (user_id, created_at DESC);

-- Append-only, with two named exceptions. A money row's amount, kind, owner and match are settled facts
-- the moment they are written; the only things that legitimately change afterwards are "the hold ended"
-- and "here is the transfer that carried it". Enumerating the mutable columns rather than blocking
-- UPDATE outright means a future bug can still record a transfer — and still cannot rewrite an amount.
CREATE OR REPLACE FUNCTION public.game_ledger_block_rewrite()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.match_id   IS DISTINCT FROM OLD.match_id
  OR NEW.user_id    IS DISTINCT FROM OLD.user_id
  OR NEW.kind       IS DISTINCT FROM OLD.kind
  OR NEW.amount_sun IS DISTINCT FROM OLD.amount_sun
  OR NEW.network    IS DISTINCT FROM OLD.network
  OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'game_ledger entry % is append-only: only released_at, transaction_id and note may change', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_game_ledger_append_only ON public.game_ledger;
CREATE TRIGGER trg_game_ledger_append_only
  BEFORE UPDATE ON public.game_ledger
  FOR EACH ROW EXECUTE FUNCTION public.game_ledger_block_rewrite();

/* ═══════════════════════════════════ grants + RLS ═══════════════════════════════════ */
-- Phase 0's recipe, unchanged and for the same reason: a new table in `public` arrives PRE-GRANTED to
-- anon and authenticated by this stack's ALTER DEFAULT PRIVILEGES. REVOKE first, then grant
-- column-scoped SELECT, so every column a later phase adds is deny-by-default.

REVOKE ALL ON public.game_ledger FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.game_ledger TO service_role;
GRANT SELECT (id, match_id, user_id, kind, amount_sun, network, released_at, transaction_id, note, created_at)
  ON public.game_ledger TO authenticated;

ALTER TABLE public.game_ledger ENABLE ROW LEVEL SECURITY;

-- A player sees their own money, and the rake row of a match they played (so "where did the other 5%
-- go" is answerable from their own client rather than on trust). Nobody sees anyone else's.
DROP POLICY IF EXISTS game_ledger_own_read ON public.game_ledger;
CREATE POLICY game_ledger_own_read ON public.game_ledger
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR (kind = 'rake' AND EXISTS (
      SELECT 1 FROM public.game_matches m
      WHERE m.id = match_id AND (m.player_a = auth.uid() OR m.player_b = auth.uid())
    ))
  );

DROP POLICY IF EXISTS game_ledger_admin_read ON public.game_ledger;
CREATE POLICY game_ledger_admin_read ON public.game_ledger
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

REVOKE ALL ON FUNCTION public.game_ledger_block_rewrite() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.game_ledger_block_rewrite() TO service_role;

/* ════════════════════════════════ the hold, as one question ════════════════════════════════ */
-- "How much of this user's on-chain balance is already spoken for by a game?" Every spend path asks it.
-- Network-scoped because a TRON address is byte-identical on Nile and mainnet, so an unscoped sum would
-- let a testnet match reserve mainnet coin — the same trap claim_withdrawal's in-flight sum already
-- guards against.

CREATE OR REPLACE FUNCTION public.game_escrow_hold_sun(p_user_id uuid, p_network text)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(sum(l.amount_sun), 0)::bigint
    FROM public.game_ledger l
   WHERE l.user_id = p_user_id
     AND l.kind = 'stake_lock'
     AND l.released_at IS NULL
     AND l.network = p_network;
$$;

COMMENT ON FUNCTION public.game_escrow_hold_sun(uuid, text) IS
  'Sun of this user''s balance held by live game stakes on this network. Subtract it from any spendable-balance calculation — see claim_withdrawal and the payment handlers.';

REVOKE ALL ON FUNCTION public.game_escrow_hold_sun(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.game_escrow_hold_sun(uuid, text) TO service_role;

/* ═════════════════════════════════ claim_game_stakes ═════════════════════════════════ */
-- Win the right to start a staked match, or start nothing. The direct descendant of claim_withdrawal
-- (20260717130000) and it is worth being explicit about what is inherited:
--
--   * The decision is a WRITE, not a read. Two matches trying to lock the same player's last 50 TRX
--     serialize on that player's `users` row and the second one sees the first one's hold.
--   * The lock is on `users`, not `wallets`, because status / withdrawal_disabled / frozen_amount live
--     there and those are the values the decision depends on.
--   * Both players are locked in a DETERMINISTIC order (by uuid). Without it, A-then-B in one match and
--     B-then-A in another deadlock the instant the same two people start two games — and the ORDER BY
--     in a single statement is what guarantees it, not the argument order.
--   * The chain balance is passed in, because reading it is an HTTP call and a network hop must never
--     be holding a row lock. It is a floor on what is available, never the whole answer: what we can
--     spend is the chain's balance minus everything already committed out of it.
--
-- Idempotent on the ledger's unique index: a redelivery finds the locks already there and says so.
--
-- Returns outcome ∈ ok | already_locked | match_not_stakeable:<status> | free_play | no_account:<uuid>
--                  | account_blocked:<uuid> | insufficient:<uuid> | daily_cap:<uuid>

CREATE OR REPLACE FUNCTION public.claim_game_stakes(
  p_match_id       uuid,
  p_stake          bigint,
  p_balance_a      bigint,    -- player A's chain balance, in sun, as just read
  p_balance_b      bigint,
  p_fee_buffer     bigint,    -- native held back for the settlement transfer's own burn
  p_daily_cap      bigint DEFAULT 0,   -- 0 = no per-user daily cap
  p_settle_seconds integer DEFAULT 180 -- must match claim_withdrawal's window; see its header
)
RETURNS TABLE (outcome text, blocked_user uuid, available_a bigint, available_b bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  -- The network is the MATCH's, never an argument. One source of truth means the balance query, the
  -- hold query and the ledger row cannot end up scoped to three different chains.
  v_network text;
  v_match   public.game_matches%rowtype;
  v_avail_a bigint := 0;
  v_avail_b bigint := 0;
  r         record;
BEGIN
  SELECT * INTO v_match FROM public.game_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'match_not_stakeable:gone'::text, NULL::uuid, 0::bigint, 0::bigint; RETURN;
  END IF;

  -- Free play never reaches the money layer at all. Answered here rather than by the caller so the
  -- guarantee is a property of the function everyone calls, not of every caller remembering.
  IF v_match.stake_sun = 0 OR p_stake = 0 THEN
    RETURN QUERY SELECT 'free_play'::text, NULL::uuid, 0::bigint, 0::bigint; RETURN;
  END IF;

  -- The stake is the MATCH's, never the caller's. A caller that could name the amount could name a
  -- smaller one than the players agreed to.
  IF v_match.stake_sun <> p_stake OR v_match.player_b IS NULL OR v_match.status <> 'matched' THEN
    RETURN QUERY SELECT ('match_not_stakeable:' || v_match.status)::text, NULL::uuid, 0::bigint, 0::bigint; RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM public.game_ledger WHERE match_id = p_match_id AND kind = 'stake_lock') THEN
    RETURN QUERY SELECT 'already_locked'::text, NULL::uuid, 0::bigint, 0::bigint; RETURN;
  END IF;

  v_network := v_match.network::text;

  -- Deterministic lock order. Both rows, one statement, ordered by id — see the header.
  PERFORM 1 FROM public.users u
   WHERE u.id IN (v_match.player_a, v_match.player_b) ORDER BY u.id FOR UPDATE;

  -- Compute BOTH players' available balance before judging either, so an "insufficient" answer can name
  -- both numbers. Reporting one player's figure as 0 because the loop happened to stop early is the
  -- kind of small dishonesty that turns into a support ticket nobody can reproduce.
  FOR r IN
    SELECT u.id,
           u.status::text        AS status,
           u.frozen_amount       AS frozen,
           CASE WHEN u.id = v_match.player_a THEN p_balance_a ELSE p_balance_b END AS chain_balance,
           -- Withdrawals we have already signed for that the chain balance may not know about yet. Same
           -- window and same `status <> 'failed'` reasoning as claim_withdrawal — read its header
           -- before changing either.
           (SELECT coalesce(sum(t.amount), 0) FROM public.transactions t
             WHERE t.user_id = u.id AND t.type = 'withdrawal' AND t.network = v_network
               AND t.status <> 'failed'
               AND t.created_at > now() - make_interval(secs => p_settle_seconds)) AS inflight,
           public.game_escrow_hold_sun(u.id, v_network) AS held,
           (SELECT coalesce(sum(l.amount_sun), 0) FROM public.game_ledger l
             WHERE l.user_id = u.id AND l.kind = 'stake_lock' AND l.network = v_network
               AND l.created_at > now() - interval '24 hours') AS staked_today
      FROM public.users u
     WHERE u.id IN (v_match.player_a, v_match.player_b)
  LOOP
    -- frozen_amount is the ADMIN's freeze and is subtracted like any other claim on the balance. A
    -- frozen user must not be able to put the frozen coin on a backgammon board.
    IF r.id = v_match.player_a THEN
      v_avail_a := r.chain_balance - r.inflight - coalesce(r.frozen, 0) - r.held - p_fee_buffer;
    ELSE
      v_avail_b := r.chain_balance - r.inflight - coalesce(r.frozen, 0) - r.held - p_fee_buffer;
    END IF;
  END LOOP;

  FOR r IN
    SELECT u.id, u.status::text AS status,
           CASE WHEN u.id = v_match.player_a THEN v_avail_a ELSE v_avail_b END AS avail,
           (SELECT coalesce(sum(l.amount_sun), 0) FROM public.game_ledger l
             WHERE l.user_id = u.id AND l.kind = 'stake_lock' AND l.network = v_network
               AND l.created_at > now() - interval '24 hours') AS staked_today
      FROM public.users u
     WHERE u.id IN (v_match.player_a, v_match.player_b)
     ORDER BY u.id
  LOOP
    IF r.status IN ('banned', 'suspended') THEN
      RETURN QUERY SELECT 'account_blocked'::text, r.id, greatest(v_avail_a, 0), greatest(v_avail_b, 0); RETURN;
    END IF;
    IF r.avail < p_stake THEN
      RETURN QUERY SELECT 'insufficient'::text, r.id, greatest(v_avail_a, 0), greatest(v_avail_b, 0); RETURN;
    END IF;
    IF p_daily_cap > 0 AND r.staked_today + p_stake > p_daily_cap THEN
      RETURN QUERY SELECT 'daily_cap'::text, r.id, greatest(v_avail_a, 0), greatest(v_avail_b, 0); RETURN;
    END IF;
  END LOOP;

  -- Both players can afford it. Take the holds. The unique index is the second guard: if a concurrent
  -- caller got here first despite the row lock, this INSERT is refused rather than doubling the hold.
  INSERT INTO public.game_ledger (match_id, user_id, kind, amount_sun, network, note)
  VALUES (p_match_id, v_match.player_a, 'stake_lock', p_stake, v_network, 'Stake held for the match'),
         (p_match_id, v_match.player_b, 'stake_lock', p_stake, v_network, 'Stake held for the match');

  RETURN QUERY SELECT 'ok'::text, NULL::uuid, greatest(v_avail_a, 0), greatest(v_avail_b, 0);
END;
$$;

COMMENT ON FUNCTION public.claim_game_stakes(uuid, bigint, bigint, bigint, bigint, bigint, integer) IS
  'Wins the right to start a staked match: locks both players'' user rows in id order, subtracts in-flight withdrawals, admin freezes and existing game holds from the chain balance, and writes both stake_lock entries — all in one transaction, before a single die is rolled. Service-role only.';

REVOKE ALL ON FUNCTION public.claim_game_stakes(uuid, bigint, bigint, bigint, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_game_stakes(uuid, bigint, bigint, bigint, bigint, bigint, integer) TO service_role;

/* ═════════════════════════════════ settle_game_match ═════════════════════════════════ */
-- The accounting half of "someone won". Called INSIDE the same transaction that writes the final ply
-- and flips the match to 'finished' — which is the whole answer to "what if we crash between ending
-- the game and settling it": there is no between.
--
-- What moves and what merely unlocks:
--   winner  — payout entry of (pot − rake). Their own stake_lock is released here: it was never going
--             anywhere, and holding it a moment longer than necessary is money they cannot use.
--   loser   — stake_lock stays held until the collect transfer CONFIRMS. Until then the chain balance
--             still shows the coin, and releasing the hold would let them spend it a second time.
--   platform— rake entry, owed to nobody, collected as the residual left in the escrow wallet.
--
-- The rake comes from the match's SNAPSHOTTED settings, never from the live registry. A rake change
-- mid-game is a change to the terms of a bet already placed.

CREATE OR REPLACE FUNCTION public.settle_game_match(p_match_id uuid, p_winner uuid)
RETURNS TABLE (outcome text, pot_sun bigint, rake_sun bigint, payout_sun bigint, transfer_sun bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_match    public.game_matches%rowtype;
  v_loser    uuid;
  v_rake_bps integer;
  v_pot      bigint;
  v_rake     bigint;
  v_payout   bigint;
  v_locked   bigint;
  v_out      bigint;
BEGIN
  SELECT * INTO v_match FROM public.game_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint; RETURN;
  END IF;

  IF v_match.stake_sun = 0 THEN
    RETURN QUERY SELECT 'free_play'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint; RETURN;
  END IF;
  IF v_match.settled_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_settled'::text, 0::bigint, v_match.rake_sun, v_match.payout_sun, 0::bigint; RETURN;
  END IF;
  IF p_winner IS NULL OR p_winner NOT IN (v_match.player_a, v_match.player_b) THEN
    RETURN QUERY SELECT 'winner_not_a_player'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint; RETURN;
  END IF;
  -- A staked match that never locked its stakes has nothing to pay out. Refusing is the only honest
  -- answer: paying a winner out of an escrow that was never funded takes the money from somewhere.
  IF NOT EXISTS (SELECT 1 FROM public.game_ledger WHERE match_id = p_match_id AND kind = 'stake_lock') THEN
    RETURN QUERY SELECT 'never_staked'::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint; RETURN;
  END IF;

  v_loser    := CASE WHEN p_winner = v_match.player_a THEN v_match.player_b ELSE v_match.player_a END;
  v_rake_bps := coalesce((v_match.settings ->> 'rakeBps')::integer, 0);
  v_pot      := v_match.stake_sun * 2;
  -- Floor division: the rounding remainder stays with the PLAYER, not the house. One sun, every match,
  -- and it is still the right direction to round.
  v_rake     := (v_pot * v_rake_bps) / 10000;
  v_payout   := v_pot - v_rake;

  INSERT INTO public.game_ledger (match_id, user_id, kind, amount_sun, network, note)
  VALUES (p_match_id, p_winner, 'payout', v_payout, v_match.network::text, 'Match won');

  IF v_rake > 0 THEN
    INSERT INTO public.game_ledger (match_id, user_id, kind, amount_sun, network, note)
    VALUES (p_match_id, NULL, 'rake', v_rake, v_match.network::text, 'Platform rake');
  END IF;

  UPDATE public.game_ledger
     SET released_at = now(), note = 'Stake returned — match won'
   WHERE match_id = p_match_id AND kind = 'stake_lock' AND user_id = p_winner AND released_at IS NULL;

  UPDATE public.game_matches
     SET rake_sun = v_rake, payout_sun = v_payout, settled_at = now()
   WHERE id = p_match_id;

  -- The invariant, asserted rather than reported. Σ(locks) must equal Σ(payout+rake+refund) for this
  -- match, and if it does not, this transaction — which also contains the final ply — does not commit.
  -- A ledger that can never be committed out of balance does not need a job to notice that it is.
  SELECT coalesce(sum(amount_sun) FILTER (WHERE kind = 'stake_lock'), 0),
         coalesce(sum(amount_sun) FILTER (WHERE kind IN ('payout','rake','refund')), 0)
    INTO v_locked, v_out
    FROM public.game_ledger WHERE match_id = p_match_id;

  IF v_locked <> v_out THEN
    RAISE EXCEPTION 'game ledger out of balance for match %: locked % <> disbursed %', p_match_id, v_locked, v_out
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN QUERY SELECT 'settled'::text, v_pot, v_rake, v_payout, (v_match.stake_sun - v_rake);
END;
$$;

COMMENT ON FUNCTION public.settle_game_match(uuid, uuid) IS
  'Books a finished staked match: payout + rake entries, releases the winner''s hold, stamps settled_at, and ASSERTS Σ(locks)=Σ(payout+rake+refund) before returning. Called inside the transaction that ends the match. Service-role only.';

REVOKE ALL ON FUNCTION public.settle_game_match(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_game_match(uuid, uuid) TO service_role;

/* ═════════════════════════════════ refund_game_match ═════════════════════════════════ */
-- No result stands: server fault, an adjudicated void, a match that could not start. Both stakes go
-- back and — because nothing ever moved — that costs exactly zero on-chain transfers. Two ledger rows
-- and two released holds, and the players' coin has been in their own wallets the entire time.

CREATE OR REPLACE FUNCTION public.refund_game_match(p_match_id uuid, p_reason text DEFAULT NULL)
RETURNS TABLE (outcome text, refunded_sun bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_match  public.game_matches%rowtype;
  v_locked bigint;
  v_out    bigint;
  v_count  integer;
BEGIN
  SELECT * INTO v_match FROM public.game_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, 0::bigint; RETURN;
  END IF;
  IF v_match.stake_sun = 0 THEN
    RETURN QUERY SELECT 'free_play'::text, 0::bigint; RETURN;
  END IF;
  IF v_match.settled_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_settled'::text, 0::bigint; RETURN;
  END IF;

  INSERT INTO public.game_ledger (match_id, user_id, kind, amount_sun, network, note)
  SELECT p_match_id, l.user_id, 'refund', l.amount_sun, l.network,
         coalesce(p_reason, 'Match voided — stake returned')
    FROM public.game_ledger l
   WHERE l.match_id = p_match_id AND l.kind = 'stake_lock';
  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count = 0 THEN
    -- Nothing was ever held, so there is nothing to give back. Still a void, just a free one.
    UPDATE public.game_matches SET settled_at = now(), disbursed_at = now() WHERE id = p_match_id;
    RETURN QUERY SELECT 'nothing_held'::text, 0::bigint; RETURN;
  END IF;

  UPDATE public.game_ledger
     SET released_at = now()
   WHERE match_id = p_match_id AND kind = 'stake_lock' AND released_at IS NULL;

  -- disbursed_at is stamped here, unlike a settlement: a refund has no on-chain leg to wait for.
  UPDATE public.game_matches
     SET settled_at = now(), disbursed_at = now(), rake_sun = 0, payout_sun = 0
   WHERE id = p_match_id;

  SELECT coalesce(sum(amount_sun) FILTER (WHERE kind = 'stake_lock'), 0),
         coalesce(sum(amount_sun) FILTER (WHERE kind IN ('payout','rake','refund')), 0)
    INTO v_locked, v_out
    FROM public.game_ledger WHERE match_id = p_match_id;

  IF v_locked <> v_out THEN
    RAISE EXCEPTION 'game ledger out of balance for match %: locked % <> disbursed %', p_match_id, v_locked, v_out
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN QUERY SELECT 'refunded'::text, v_out;
END;
$$;

COMMENT ON FUNCTION public.refund_game_match(uuid, text) IS
  'Voids a staked match: refund entries for both stakes, both holds released, settled_at and disbursed_at stamped (a refund has no on-chain leg — nothing ever moved). Asserts the ledger invariant. Service-role only.';

REVOKE ALL ON FUNCTION public.refund_game_match(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_game_match(uuid, text) TO service_role;

/* ═══════════════════════════════ the watchdog's question ═══════════════════════════════ */
-- The invariant is asserted at write time, so this cannot normally find anything — and that is exactly
-- why it is worth running: it is the check that would catch a hand-edited row, a partially-applied
-- migration, or a settlement path someone adds later without going through settle_game_match().
-- Returns one row per match that does not balance. An empty result is the healthy answer.

CREATE OR REPLACE FUNCTION public.game_settlement_audit()
RETURNS TABLE (match_id uuid, status text, stake_sun bigint, locked_sun bigint, disbursed_sun bigint, problem text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH sums AS (
    SELECT m.id, m.status, m.stake_sun, m.settled_at, m.disbursed_at, m.finished_at,
           coalesce(sum(l.amount_sun) FILTER (WHERE l.kind = 'stake_lock'), 0) AS locked,
           coalesce(sum(l.amount_sun) FILTER (WHERE l.kind IN ('payout','rake','refund')), 0) AS disbursed
      FROM public.game_matches m
      LEFT JOIN public.game_ledger l ON l.match_id = m.id
     WHERE m.stake_sun > 0
     GROUP BY m.id, m.status, m.stake_sun, m.settled_at, m.disbursed_at, m.finished_at
  )
  SELECT id, status, stake_sun, locked, disbursed,
         CASE
           -- Named as a rule about being FINISHED rather than as a list of live statuses: a terminal
           -- status added later must not quietly stop being audited.
           WHEN settled_at IS NOT NULL AND locked <> disbursed THEN 'ledger out of balance'
           WHEN status NOT IN ('open_challenge','matched','staking','in_progress','adjudicating')
                AND settled_at IS NULL AND locked > 0                THEN 'ended but never settled'
           WHEN status = 'finished' AND settled_at IS NULL           THEN 'finished but never settled'
           WHEN settled_at IS NULL AND disbursed > 0                 THEN 'disbursed without settling'
         END AS problem
    FROM sums
   WHERE (settled_at IS NOT NULL AND locked <> disbursed)
      OR (status NOT IN ('open_challenge','matched','staking','in_progress','adjudicating')
          AND settled_at IS NULL AND locked > 0)
      OR (status = 'finished' AND settled_at IS NULL)
      OR (settled_at IS NULL AND disbursed > 0);
$$;

COMMENT ON FUNCTION public.game_settlement_audit() IS
  'Every staked match whose money does not add up. Empty = healthy. The invariant is asserted at write time, so this exists to catch what did NOT go through settle_game_match/refund_game_match.';

REVOKE ALL ON FUNCTION public.game_settlement_audit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.game_settlement_audit() TO service_role;

/* ══════════════════════ claim_withdrawal now knows about game holds ══════════════════════ */
-- The hold is only a hold if the exit is closed. This is a verbatim re-creation of
-- 20260717130000_claim_withdrawal.sql with ONE change — `- v_game_hold` in the availability line — and
-- it is repeated in full rather than patched because a money function should be readable end to end in
-- the file that defines its current behaviour. Read that migration's header for the reasoning behind
-- everything else here; none of it has changed.

CREATE OR REPLACE FUNCTION public.claim_withdrawal(
  p_user_id        uuid,
  p_wallet_id      uuid,
  p_network        varchar,
  p_currency       varchar,
  p_from_address   varchar,
  p_to_address     varchar,
  p_note           text,
  p_amount         bigint,
  p_chain_balance  bigint,
  p_fee_buffer     bigint,
  p_settle_seconds integer DEFAULT 180
)
RETURNS TABLE (claim_id uuid, outcome text, available bigint, in_flight bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
declare
  v_family    text;
  v_status    text;
  v_disabled  boolean;
  v_frozen    bigint;
  v_inflight  bigint;
  v_game_hold bigint;
  v_before    bigint;
  v_available bigint;
  v_claim     uuid;
begin
  select c.family into v_family from public.chains c where c.code = p_network;
  if v_family is distinct from 'tron' then
    return query select null::uuid, 'unsupported_network'::text, 0::bigint, 0::bigint;
    return;
  end if;

  select u.status::text, u.withdrawal_disabled, u.frozen_amount
    into v_status, v_disabled, v_frozen
  from public.users u
  where u.id = p_user_id
  for update;

  if not found then
    return query select null::uuid, 'no_account'::text, 0::bigint, 0::bigint;
    return;
  end if;

  if v_status in ('banned', 'suspended') then
    return query select null::uuid, 'account_blocked'::text, 0::bigint, 0::bigint;
    return;
  end if;

  if v_disabled then
    return query select null::uuid, 'withdrawals_disabled'::text, 0::bigint, 0::bigint;
    return;
  end if;

  select coalesce(sum(t.amount), 0)
    into v_inflight
  from public.transactions t
  where t.user_id = p_user_id
    and t.type = 'withdrawal'
    and t.network = p_network
    and t.status <> 'failed'
    and t.created_at > now() - make_interval(secs => p_settle_seconds);

  -- Games Phase 5. Coin this user has staked on a match that has not settled — physically still in
  -- their wallet, and therefore in p_chain_balance, but already promised to a game they may lose. It
  -- belongs on the same side of the ledger as frozen_amount and an in-flight withdrawal: all three are
  -- claims on a balance the chain has not yet caught up with.
  --
  -- Note the SAME subtraction happens for the LOSER of a settled match until the collect transfer
  -- confirms (game_ledger releases the hold on confirmation, not on settlement) — which is precisely
  -- the window in which the chain balance still shows coin that is already spent.
  select public.game_escrow_hold_sun(p_user_id, p_network) into v_game_hold;

  v_before    := p_chain_balance - v_inflight;
  v_available := v_before - v_frozen - v_game_hold - p_fee_buffer;

  if v_available < p_amount then
    return query select null::uuid, 'insufficient'::text, greatest(v_available, 0::bigint), v_inflight;
    return;
  end if;

  insert into public.transactions
    (user_id, wallet_id, type, status, amount, currency, network,
     from_address, to_address, tx_hash, balance_before, balance_after, note)
  values
    (p_user_id, p_wallet_id, 'withdrawal', 'pending', p_amount, p_currency, p_network,
     p_from_address, p_to_address, null, v_before, v_before - p_amount, p_note)
  returning id into v_claim;

  return query select v_claim, 'ok'::text, v_available, v_inflight;
end;
$$;

COMMENT ON FUNCTION public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) IS
  'Wins the right to sign one withdrawal: locks the user row, re-reads the admin controls from the committed row, subtracts in-flight withdrawals, the admin freeze AND live game stake holds from the chain balance, and records the claim — all before any coin moves. Service-role only. See docs/security-phases-post-p0.md Phase 3 (#11) and games Phase 5.';

REVOKE ALL ON FUNCTION public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) TO service_role;

/* ═══════════════════════════ stake bounds + the daily cap default ═══════════════════════════ */
-- A floor that is not about greed: every settlement withholds a native fee reserve (0.5 TRX on TRON)
-- from the winner's transfer, so at a 1 TRX stake the network would take a bigger cut than the house.
-- 10 TRX keeps the burn under ~5% of the pot. The ceiling is 1000 TRX until Ramin says otherwise —
-- an unbounded first release of a money feature is a decision nobody made.
-- Operational columns are updated here ONLY because they are still 0 from the Phase 0 seed, which is
-- the "no stake is valid" state; once the Phase 7 panel exists this migration must not touch them.

UPDATE public.games
   SET min_stake_sun = 10000000,      -- 10 TRX
       max_stake_sun = 1000000000     -- 1000 TRX
 WHERE slug = 'backgammon' AND min_stake_sun = 0 AND max_stake_sun = 0;

-- A per-user daily ceiling on how much can be put at risk. 0 = off, and it ships ON at 2000 TRX:
-- a cap an operator has to remember to set is a cap that is not set on the day it matters.
UPDATE public.platform_settings
   SET value = jsonb_set(value, '{daily_stake_cap_sun}', to_jsonb(2000000000::bigint))
 WHERE key = 'games_settings'
   AND coalesce((value ->> 'daily_stake_cap_sun')::bigint, 0) = 0;
