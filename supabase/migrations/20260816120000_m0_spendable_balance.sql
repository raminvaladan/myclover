-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace M0 — Spendable balance: one function answers "how much of this can be spent?"
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- This platform has NO internal balance. A user's money IS the on-chain balance of their custodial
-- wallet, and `transactions` is an audit ledger, not a source of truth. Every claim on that balance
-- is therefore a ROW somebody has to remember to subtract — never a column decrement:
--
--   * an in-flight withdrawal we have already signed for, that the chain has not caught up with yet
--   * `users.frozen_amount`, the admin's freeze
--   * `game_ledger.stake_lock`, coin promised to a match that has not settled
--
-- Until today that subtraction list was hand-copied into five places, and two of them were already
-- wrong: the lottery ticket RESERVE pre-check omitted game holds entirely, and a tournament buy-in
-- checked nothing at all. That is not a style problem. **A hold only some paths respect is not a
-- hold** — the failure mode is a match winner who cannot be paid because the loser spent the stake
-- mid-game, and nobody finds out until somebody is owed money that isn't there.
--
-- So: one function, and every future claim on a balance (auction bid holds land here next) is added
-- in exactly one place instead of five. Nothing about the arithmetic changes — this migration is
-- deliberately behaviour-preserving for `claim_withdrawal` and `claim_game_stakes`, which are
-- rewritten below to CALL the shared function with the formula they already inlined. It is the two
-- app-level gaps, closed in the same commit's C#, that are the actual fix.
--
-- Applied BY HAND on the box (per the deploy runbook):
--   cat supabase/migrations/20260816120000_m0_spendable_balance.sql \
--     | docker exec -i supabase-db psql -U supabase_admin -d postgres
--
-- Following this repo's convention there is no explicit BEGIN/COMMIT, and here that is safe rather
-- than merely conventional: the two new functions are purely additive, and the two rewrites below
-- are behaviour-preserving and independent of each other. Every prefix of this file therefore
-- leaves a correct, self-consistent system — a half-applied run degrades to "some call sites still
-- inline the formula", which is exactly today's production state.
--
-- Marketplace plan: docs/marketplace-plan.md §2.1, §9.

/* ════════════════════════════ the subtraction list, in one place ════════════════════════════ */
-- Returns the PARTS, not just the total, because the callers that matter need to show their work:
-- claim_withdrawal reports in-flight separately and books balance_before/after from it, and the
-- dashboard tells a user WHY their spendable figure is lower than the number on the chain. A caller
-- that had to re-derive a part would be a sixth copy of the formula, which is the thing we are here
-- to delete.
--
-- `available` is returned UNCLAMPED and may be negative: that is a real state (a frozen account with
-- a live game hold) and the honest answer to "how much is spoken for". Clamping is a DISPLAY
-- decision and belongs to the caller — `greatest(available, 0)` — never to the arithmetic.
--
-- The fee reserve is deliberately NOT here. It varies per operation (a TRON transfer burn, a
-- withdrawal buffer, a settlement reserve), so it stays a caller-side subtraction; a function that
-- guessed it would be wrong for whichever caller it did not have in mind.
--
-- Everything is NETWORK-SCOPED. A TRON address is byte-identical on Nile and mainnet, so an
-- unscoped sum would let a testnet match reserve mainnet coin — the same trap claim_withdrawal's
-- in-flight window has always guarded against.

CREATE OR REPLACE FUNCTION public.spendable_balance_parts(
  p_user_id        uuid,
  p_network        text,
  p_chain_balance  bigint,
  p_settle_seconds integer DEFAULT 180   -- must match claim_withdrawal's window; see its header
)
RETURNS TABLE (available bigint, in_flight bigint, frozen bigint, game_hold bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
-- The inner names are v_-prefixed on purpose: a RETURNS TABLE column is an OUT parameter and is in
-- scope inside the body, so an inner column called `in_flight` would make `in_flight` ambiguous.
AS $$
  WITH parts AS (
    SELECT
      -- Withdrawals we have already signed for. `status <> 'failed'` (not `= 'pending'`) because a
      -- confirming one is just as gone, and the window bounds how long we distrust the chain's
      -- number — read claim_withdrawal's original header (20260717130000) before touching either.
      (SELECT coalesce(sum(t.amount), 0) FROM public.transactions t
        WHERE t.user_id = p_user_id
          AND t.type = 'withdrawal'
          AND t.network = p_network
          AND t.status <> 'failed'
          AND t.created_at > now() - make_interval(secs => p_settle_seconds))::bigint AS v_in_flight,
      -- The admin's freeze. Subtracted like any other claim: a frozen user must not be able to put
      -- the frozen coin on a backgammon board, or into a lottery ticket.
      (SELECT coalesce(u.frozen_amount, 0) FROM public.users u WHERE u.id = p_user_id)::bigint AS v_frozen,
      -- Coin promised to a live match. Note this stays held for the LOSER of a settled match until
      -- the collect transfer confirms on-chain — precisely the window in which the chain balance
      -- still shows coin that is already spent.
      public.game_escrow_hold_sun(p_user_id, p_network)::bigint AS v_game_hold
  )
  SELECT (p_chain_balance - parts.v_in_flight - parts.v_frozen - parts.v_game_hold)::bigint,
         parts.v_in_flight, parts.v_frozen, parts.v_game_hold
    FROM parts;
$$;

COMMENT ON FUNCTION public.spendable_balance_parts(uuid, text, bigint, integer) IS
  'The one subtraction list behind every spend decision: chain balance minus in-flight withdrawals, the admin freeze and live game stake holds, returned with its parts so callers can show their work. Unclamped (may be negative). The per-operation fee reserve is the CALLER''s to subtract. Service-role only. Marketplace M0, docs/marketplace-plan.md §2.1.';

REVOKE ALL ON FUNCTION public.spendable_balance_parts(uuid, text, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spendable_balance_parts(uuid, text, bigint, integer) TO service_role;

-- The scalar front door — what almost every caller actually wants.
CREATE OR REPLACE FUNCTION public.spendable_balance_sun(
  p_user_id        uuid,
  p_network        text,
  p_chain_balance  bigint,
  p_settle_seconds integer DEFAULT 180
)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.available FROM public.spendable_balance_parts(p_user_id, p_network, p_chain_balance, p_settle_seconds) p;
$$;

COMMENT ON FUNCTION public.spendable_balance_sun(uuid, text, bigint, integer) IS
  'How much of this user''s on-chain balance is actually theirs to spend on this network, in sun. Every spend path asks it; every new kind of hold is added to spendable_balance_parts and is then respected everywhere at once. Subtract your own fee reserve. Service-role only.';

REVOKE ALL ON FUNCTION public.spendable_balance_sun(uuid, text, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spendable_balance_sun(uuid, text, bigint, integer) TO service_role;

/* ═════════════════════════════════ claim_withdrawal, rewired ═════════════════════════════════ */
-- Repeated in full rather than patched, following the convention this function already set twice
-- (20260717130000 → 20260726120000): a money function should be readable end to end in the file
-- that defines its current behaviour. Everything except the availability block is unchanged; read
-- 20260717130000's header for the reasoning behind the rest.
--
-- BEHAVIOUR-PRESERVING. Before: v_available := (chain − inflight) − frozen − game_hold − fee_buffer.
-- After: the same four terms, sourced from spendable_balance_parts, minus the same fee buffer. The
-- `v_before` figure booked into balance_before/balance_after is still chain − inflight exactly.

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
  v_parts     record;
  v_before    bigint;
  v_available bigint;
  v_claim     uuid;
begin
  select c.family into v_family from public.chains c where c.code = p_network;
  if v_family is distinct from 'tron' then
    return query select null::uuid, 'unsupported_network'::text, 0::bigint, 0::bigint;
    return;
  end if;

  -- The lock is on `users`, not `wallets`: status / withdrawal_disabled / frozen_amount live there,
  -- and those are the values the decision depends on. It is taken BEFORE the availability read so
  -- the parts below are read from the committed, locked row.
  select u.status::text, u.withdrawal_disabled
    into v_status, v_disabled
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

  -- Marketplace M0: the subtraction list is no longer inlined here. In-flight withdrawals, the admin
  -- freeze and live game stake holds all come from the one function, so a hold added for a future
  -- feature is respected by this path without anybody having to remember this file exists.
  select * into v_parts
    from public.spendable_balance_parts(p_user_id, p_network::text, p_chain_balance, p_settle_seconds);

  v_before    := p_chain_balance - v_parts.in_flight;
  v_available := v_parts.available - p_fee_buffer;

  if v_available < p_amount then
    return query select null::uuid, 'insufficient'::text, greatest(v_available, 0::bigint), v_parts.in_flight;
    return;
  end if;

  insert into public.transactions
    (user_id, wallet_id, type, status, amount, currency, network,
     from_address, to_address, tx_hash, balance_before, balance_after, note)
  values
    (p_user_id, p_wallet_id, 'withdrawal', 'pending', p_amount, p_currency, p_network,
     p_from_address, p_to_address, null, v_before, v_before - p_amount, p_note)
  returning id into v_claim;

  return query select v_claim, 'ok'::text, v_available, v_parts.in_flight;
end;
$$;

COMMENT ON FUNCTION public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) IS
  'Wins the right to sign one withdrawal: locks the user row, re-reads the admin controls from the committed row, subtracts everything already committed out of the balance via spendable_balance_parts(), and records the claim — all before any coin moves. Service-role only. See docs/security-phases-post-p0.md Phase 3 (#11), games Phase 5, marketplace M0.';

REVOKE ALL ON FUNCTION public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) TO service_role;

/* ═════════════════════════════════ claim_game_stakes, rewired ═════════════════════════════════ */
-- Same treatment, same promise: the arithmetic is unchanged, it just stopped being a copy. Read the
-- header in 20260726120000 for why the decision is a WRITE, why the lock is on `users`, why both
-- players are locked in a single ORDER BY statement, and why the chain balance is a parameter.
--
-- BEHAVIOUR-PRESERVING. Before, per player: chain − inflight − frozen − held − fee_buffer, with the
-- first loop also selecting `status` and `staked_today` it never used (both are re-read in the
-- second loop, which is the one that judges). After: the same figure from spendable_balance_sun,
-- minus the same fee buffer. This match's own holds do not exist yet at this point — the
-- already_locked guard above ran first — so nothing is counted against itself.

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
           public.spendable_balance_sun(
             u.id, v_network,
             CASE WHEN u.id = v_match.player_a THEN p_balance_a ELSE p_balance_b END,
             p_settle_seconds) AS avail
      FROM public.users u
     WHERE u.id IN (v_match.player_a, v_match.player_b)
  LOOP
    IF r.id = v_match.player_a THEN
      v_avail_a := r.avail - p_fee_buffer;
    ELSE
      v_avail_b := r.avail - p_fee_buffer;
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
  'Wins the right to start a staked match: locks both players'' user rows in id order, asks spendable_balance_sun() what each of them can actually spend, and writes both stake_lock entries — all in one transaction, before a single die is rolled. Service-role only.';

REVOKE ALL ON FUNCTION public.claim_game_stakes(uuid, bigint, bigint, bigint, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_game_stakes(uuid, bigint, bigint, bigint, bigint, bigint, integer) TO service_role;
