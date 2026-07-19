-- Phase 7 (ticket confirming lifecycle) — retire the now-dead ticket finalize / reserve / release functions.
--
-- After Phase 5 flipped TicketPaymentHandler to the confirming flow, `finalize_lottery_tickets` (the old
-- one-shot finalize that activated tickets + credited total_collected at broadcast) has ZERO callers: the
-- handler now calls `record_confirming_ticket_purchase`, and the reconciler settles via
-- `finalize_confirmed_ticket_purchase` / `release_reverted_ticket_purchase`. The singular `*_lottery_ticket`
-- trio are pre-batch legacy that never had a caller in the .NET / webapp code.
--
-- Verified callerless before dropping (2026-07-19): a grep of .cs/.ts/.tsx/.go found only two *comments*
-- naming `finalize_lottery_tickets` (now updated to the current fn), and a live-DB scan of every pg_proc
-- body found NO function calling any of the four. The plural `reserve_lottery_tickets` /
-- `release_lottery_tickets` are STILL in use (LotteryWriteService / TicketPaymentHandler) and are KEPT.
--
-- No CASCADE: nothing depends on these (dependency scan returned empty). `if exists` for idempotency.

drop function if exists public.finalize_lottery_tickets(uuid[], uuid, text, bigint, text, text, text, bigint, bigint);
drop function if exists public.finalize_lottery_ticket(uuid, uuid, text, bigint, text, text, text, bigint, bigint);
drop function if exists public.release_lottery_ticket(uuid);
drop function if exists public.reserve_lottery_ticket(uuid, uuid);
