-- Restore the platform system user, and write down what its absence cost.
--
-- ══ WHAT HAPPENED ══
--
-- `20260713120100_permanent_system_user.sql` created the system user 000…001 and ended with a warning:
--
--     Any future clean-slate that TRUNCATEs `users` must call
--         select public.ensure_system_user();
--     immediately after the wipe — add that line to the wipe runbook.
--
-- The self-host migration on 2026-07-22 moved the data without it. Nine days later two creator fees
-- were still unpaid and a platform fee had been sent twice.
--
-- ══ THE CHAIN, BECAUSE EVERY LINK IS REUSABLE ══
--
--  1. `transactions.user_id` has a FOREIGN KEY to `users`. Every platform-owned ledger row — platform
--     fee, creator fee's sibling, residual sweep, treasury sweep — is booked against 000…001.
--  2. `DrawService.PayRecipientAsync` broadcast the fee transfer FIRST and inserted the ledger row
--     AFTER. With the system-user row gone, the insert failed its FK — *after* the coin had moved.
--  3. `PayFeeWithRetryAsync` caught that, waited 2.5s, and retried. Its idempotency gate looks for the
--     ledger row to decide "already paid" — and the row that would have stopped it is precisely the row
--     that failed to write. **So it broadcast again. The platform fee was paid twice, on-chain, on two
--     lotteries** (Hermes 1 + Hermes 2, 2026-07-22, ~14.72 TRX each duplicate, Nile testnet).
--  4. The duplicates drained the lottery wallet. The creator fee, paid last, then had nothing to draw
--     on — java-tron refused to build the transaction for insufficient balance.
--  5. java-tron reports that refusal as **HTTP 200 with an "Error" field**. The Go client did not check
--     for it, so the caller passed a bodiless reply to the signer, which refused with
--     "unsigned transaction has no raw_data object — nothing to verify" — a true sentence about the
--     wrong component. Five days of the log accusing our own signer of building a bad transaction.
--  6. `RecordUnpaidFeeAsync` could not even record the platform fee's failure: `fee_claims`
--     .recipient_user_id has the same FK. The platform fee left no trace at all. Only the creator fees
--     produced claims — which then retried every 60 seconds, unbounded, **6,400+ times**.
--
-- ══ WHAT IS FIXED WHERE ══
--
--   • here                          — the system user exists again;
--   • Program.cs (startup)          — `ensure_system_user()` runs at every API boot, so a wipe cannot
--                                     silently take it away again. A comment aimed at a human was not
--                                     enough; the process that spends the money now checks that it can
--                                     book what it spends;
--   • DrawService.PayRecipientAsync — a fee's ledger row is written BEFORE the transfer and IS the
--                                     retry gate. A gate that reads a row written after the side effect
--                                     cannot guard the side effect;
--   • pkg/tron/client.go            — a 200 carrying "Error" is an error, with the node's own words;
--   • LotteryDrawScheduler          — automatic fee retries stop at 20 and raise an alert. An unbounded
--                                     retry looks exactly like a working one from outside, which is how
--                                     this stayed invisible for five days.
--
-- Idempotent. Applied to the SELF-HOSTED stack (/opt/supabase on the OVH box).

select public.ensure_system_user();

-- Fail loudly if it did not take: a migration that "succeeds" while leaving the money path broken is the
-- same class of quiet that caused the incident.
do $$
begin
  if not exists (select 1 from public.users where id = '00000000-0000-0000-0000-000000000001') then
    raise exception 'system user 000...001 is STILL missing — platform fee/sweep ledger writes will fail their FK and a mid-payout failure can double-send. Do not deploy until this is resolved.';
  end if;
end $$;

comment on function public.ensure_system_user() is
  'Idempotently (re)creates the platform system user 000...001 that platform fee/sweep ledger rows are booked against. Called at every clover-api startup (Program.cs) — it went missing in the 2026-07-22 self-host migration and a platform fee was paid twice as a result, so this is no longer left to a runbook line.';
