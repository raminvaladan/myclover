-- Phase 3 — the exit path (finding #11): reserve before signing.
--
-- /api/withdraw was check-then-act with nothing in between. It read the chain balance over HTTP,
-- compared it to the requested amount, and then asked the signer to move the money. Ten parallel
-- requests all read the SAME balance — the chain cannot have caught up in the milliseconds between
-- them — so all ten passed the check and all ten were signed. Three things break at once:
--
--   * the balance check is bypassed entirely (N × the balance leaves the wallet);
--   * an admin's freeze / withdrawal lock is bypassed, because it was read in the same stale pass;
--   * the ledger records a balance history that never happened — every row claims the same
--     balance_before, so balance_after is wrong on all but the first.
--
-- The fix is the one already written and proven in this codebase for payments (P0.6, 331949e):
-- WIN THE RIGHT TO MOVE THE MONEY WITH ONE CONDITIONAL WRITE, BEFORE MOVING IT. This is a port of
-- that shape onto the withdrawal path, not a new invention.
--
-- ── Why a lock alone would NOT have fixed it ────────────────────────────────
-- Serialising the requests is necessary but nowhere near sufficient. The loser blocks, wakes up, and
-- re-reads... the same stale chain balance, because a TRON transfer takes ~3s to reach a block and
-- longer to surface in TronGrid's account view. It would pass the check on identical evidence and
-- sign too. What has to change is not the ORDER of the reads but the QUESTION: the balance we can
-- spend is the chain's balance MINUS what we have already signed for and not yet seen deducted.
-- That number lives here, not on the chain, so this function both computes it and records the
-- reservation in the same transaction.
--
-- ── Why the reservation may be released on a timer (and why that is not a guess) ──
-- A reservation must last exactly as long as the chain balance might not reflect the transfer.
-- After that it must be dropped, or a user's own in-flight withdrawal would count against them
-- forever and strand the rest of their balance.
--
-- TRON answers this precisely: a transaction carries an `expiration` and CANNOT be included in a
-- block after it passes — this is a consensus rule, not a heuristic. Probed against Nile rather than
-- recalled (wallet/createtransaction, 2026-07-17): expiration - timestamp = 59.3s, i.e. the standard
-- 60s window. So for any withdrawal older than (how long we might take to reach the signer) + 60s +
-- (inclusion + TronGrid propagation), exactly one of two things is true:
--
--   * it was mined, and the balance we just read ALREADY has it deducted — reserving it again would
--     double-count the same coin; or
--   * it was never mined, and it never can be — reserving it would strand the money for nothing.
--
-- Either way the reservation has done its job and must go. p_settle_seconds defaults to 180s, and
-- that is the three terms above rather than two-plus-slack: **60s** to reach the signer (the route now
-- sets that timeout explicitly — an unbounded fetch there would invalidate this arithmetic), **60s**
-- of expiration once the node builds the transaction, and **60s** for inclusion plus TronGrid's view
-- catching up. So it is a budget, not a budget with headroom; be honest about that before shaving it.
-- The slack that does exist is elsewhere and is large: a transfer takes seconds, not the full 60,
-- and pkg/tron caps createtransaction and broadcast at 15s each — so in practice the tx is built
-- within ~15s of the claim and expires by ~T+75, less than half the window.
--
-- Inside the window we over-reserve, which is the safe direction and self-corrects: over-reserving
-- delays a user's own next withdrawal, under-reserving pays it with someone else's money (the same
-- asymmetry P0.7 settled for the treasury sweep).
--
-- ── Why the filter is `status <> 'failed'` and not `status in ('pending','confirming')` ──
-- Status is the LEDGER's truth, and for a withdrawal it is written 'completed' the moment the
-- broadcast returns — unchanged by this migration, and worth stating precisely: that convention is
-- the TICKET-PURCHASE and REFUND paths', NOT the platform's. The payout paths deliberately do the
-- opposite ('confirming' first, reconciled against the chain later — "a payout is recorded in TWO
-- steps, never one"). Giving withdrawals that lifecycle is its own phase and a product decision.
--
-- Either way, a broadcast is exactly the state where the coin has left and the balance does not show
-- it yet, so keying the reservation off a non-terminal status would release it at the precise moment
-- it is needed. Time is what settles the question; status only tells us about the one case where the
-- coin did not move — 'failed' means the signer ANSWERED AND REFUSED. That releases immediately, and
-- it is the only thing that does.
--
-- A row we are unsure about (an ambiguous broadcast, a timeout, our own shutdown) stays 'pending' and
-- keeps reserving until the window closes. "We did not hear back" is never "it failed" — P0.6 again.
--
-- ⚠️ ── This function is TRON-ONLY, ON PURPOSE, AND IT ENFORCES THAT ITSELF ──────────────────────
-- Everything above is an argument about TRON's expiration rule, and it does not survive a change of
-- chain:
--
--   * EVM has no expiration. A signed transaction sits in the mempool indefinitely, so "older than
--     180s ⇒ mined or dead" is simply false — the reservation would age out while the transfer is
--     still perfectly capable of landing, and #11's freeze bypass reopens through the timer.
--   * The ambiguity contract is TRON-only too: `tron.AmbiguousBroadcastError` exists only in pkg/tron,
--     so a lost EVM broadcast surfaces as a plain 500, which the route reads as "answered and refused"
--     and releases the reservation for — on a transfer that may well be about to mine.
--
-- Both halves fail together, and both fail SILENTLY: nothing in the route or the schema mentions a
-- chain family. TRON is the only active family today (EVM ×9 and Solana ×2 are dormant behind the
-- `is_active` + RPC-env dual gate), but activating one is a single UPDATE, and this function would
-- have gone on answering 'ok' for it.
--
-- So it refuses instead. A rejection is a bug report; a granted claim on a chain whose settlement
-- assumptions were never checked is a loss. Same shape as the 18-decimal gate that must be cleared
-- before EVM/Solana wake up — the correct failure mode, not a fix.

create or replace function public.claim_withdrawal(
  p_user_id        uuid,
  p_wallet_id      uuid,
  p_network        varchar,
  p_currency       varchar,
  p_from_address   varchar,
  p_to_address     varchar,
  p_note           text,
  p_amount         bigint,   -- smallest units (sun)
  p_chain_balance  bigint,   -- smallest units, as just read from the chain
  -- Smallest units held back for a transfer's own on-chain burn. Note what this is NOT: it is a
  -- per-request allowance, subtracted once, while N concurrent transfers each burn their own fee. Two
  -- 49 TRX claims against 100 both pass (98 available, then 49) and together need ~100.2 once the
  -- burns land, so the chain refuses one of them. That is the safe direction and the chain is the
  -- backstop — but "we always leave p_fee_buffer behind" is only true for a single claim in flight,
  -- and someone will otherwise read this as a global reserve.
  p_fee_buffer     bigint,
  p_settle_seconds integer default 180
)
returns table (claim_id uuid, outcome text, available bigint, in_flight bigint)
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_family    text;
  v_status    text;
  v_disabled  boolean;
  v_frozen    bigint;
  v_inflight  bigint;
  v_before    bigint;
  v_available bigint;
  v_claim     uuid;
begin
  -- Refuse any chain whose settlement rules this function's timer argument was not built on — see the
  -- TRON-ONLY note in the header. `is distinct from` rather than `<>` so an unknown network (no row,
  -- v_family NULL) is refused too: `NULL <> 'tron'` is NULL, which is not true, which would have let
  -- exactly the unrecognised chains through the gate meant to stop them.
  select c.family into v_family from public.chains c where c.code = p_network;
  if v_family is distinct from 'tron' then
    return query select null::uuid, 'unsupported_network'::text, 0::bigint, 0::bigint;
    return;
  end if;

  -- The lock AND the re-read in one statement. Every concurrent withdrawal for this user queues
  -- here, and each one that wakes up reads the admin controls from the COMMITTED row — so a freeze
  -- applied while ten requests were in flight is seen by all of them, instead of nine of them acting
  -- on a copy fetched before it landed. Locking `users` (not `wallets`) is deliberate: frozen_amount
  -- and withdrawal_disabled live here, and this is the row whose state the decision depends on.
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

  -- Coin we have already committed to send that p_chain_balance may not know about yet.
  -- Scoped to this network: a user holds one wallet per chain and a TRON address is byte-identical
  -- on Nile and mainnet, so an unscoped sum would let a testnet withdrawal reserve mainnet coin.
  select coalesce(sum(t.amount), 0)
    into v_inflight
  from public.transactions t
  where t.user_id = p_user_id
    and t.type = 'withdrawal'
    and t.network = p_network
    and t.status <> 'failed'
    and t.created_at > now() - make_interval(secs => p_settle_seconds);

  -- The honest balance, and the one the ledger should record: what the chain says, minus what we
  -- have already spent out of it. For sequential withdrawals this makes each row's balance_after
  -- equal the next row's balance_before, which is the property #11 broke.
  v_before    := p_chain_balance - v_inflight;
  v_available := v_before - v_frozen - p_fee_buffer;

  if v_available < p_amount then
    return query select null::uuid, 'insufficient'::text, greatest(v_available, 0::bigint), v_inflight;
    return;
  end if;

  -- The claim. Written BEFORE the signer is called, inside the same transaction as the check, so the
  -- next request through this function counts it. tx_hash is NULL — not '' — because there is no
  -- hash yet and an empty string is a value: idx_transactions_tx_hash_user (UNIQUE (tx_hash,
  -- user_id) WHERE tx_hash IS NOT NULL) would treat '' as a real hash and reject this user's second
  -- claim as a duplicate of their first. NULL is the only correct way to say "not known yet" here.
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

comment on function public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) is
  'Wins the right to sign one withdrawal: locks the user row, re-reads the admin controls from the '
  'committed row, subtracts in-flight withdrawals from the chain balance, and records the claim — '
  'all before any coin moves. Service-role only. See docs/security-phases-post-p0.md Phase 3 (#11).';

-- CREATE FUNCTION grants EXECUTE to PUBLIC by default, which for a SECURITY DEFINER function that
-- writes the money ledger would hand every anonymous visitor a way to insert withdrawal rows. Revoke
-- first, then grant the one role that should have it. This is the same hole that had to be closed
-- retroactively on claim_lottery_for_refund (da41fcf, 20260716150000) — a function is not private
-- just because nothing in the UI calls it. Matches the ACL the other claim_* functions already carry.
revoke all on function public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) from public;
revoke all on function public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) from anon, authenticated;
grant execute on function public.claim_withdrawal(uuid, uuid, varchar, varchar, varchar, varchar, text, bigint, bigint, bigint, integer) to service_role;
