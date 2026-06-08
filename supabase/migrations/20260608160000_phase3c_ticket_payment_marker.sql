-- Phase 3c — ticket purchase via the async queue.
-- Idempotency marker, set right BEFORE the buyer's USDT transfer is attempted by the worker.
-- On a retry, a 'reserved' ticket with payment_attempted_at set but not yet finalized means
-- the transfer may have gone through — the worker must NOT re-pay (→ reconcile), matching the
-- Phase 1 rule "a paid-but-unfinalized ticket is reconcilable, never re-charged or dropped".
alter table public.lottery_tickets
  add column if not exists payment_attempted_at timestamptz;
