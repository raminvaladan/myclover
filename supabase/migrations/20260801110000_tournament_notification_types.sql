-- MY CLOVER — notification types for tournaments. Tournaments Phase 3.
--
-- 🩸 CAUGHT ON THE LIVE DEPLOY, and it would have been invisible in production. `notification_type`
-- is an ENUM, and `NotificationService.SendAsync` deliberately SWALLOWS database errors — a courtesy
-- that breaks the thing it announces is not one. So an unknown type does not fail loudly: the insert
-- is refused, the exception is eaten, and nobody is ever told anything.
--
-- Which matters more here than anywhere else in the suite, because Phase 3's engine puts a player on
-- a FORFEIT CLOCK they did not start. `tournament_match_ready` is not a courtesy — it is the only
-- thing that stops a five-minute presence window from being a trap. The argument for the message was
-- written into the code; the enum value it needs was not, and only running a real tournament through
-- the deployed sweeper surfaced it.
--
-- Two values, one per moment that is genuinely news:
--   tournament_match_ready — a round opened WITHOUT the player pressing anything, their board exists,
--                            and a clock is now running against them. The one message that can cost
--                            somebody a match if it does not arrive.
--   tournament_finished    — the event is over and they finished somewhere. Sent to everyone who
--                            played, champion included. Deliberately NOT a prize receipt: Phase 4
--                            will add that separately, because booking a result and moving coin are
--                            two different facts and this codebase has already paid once for
--                            conflating them on the deposit path.
--
-- ⚠️ `alter type ... add value` cannot run inside a transaction block in Postgres, and a wrapped
-- migration is one — `if not exists` plus one statement per value is the form that survives both a
-- re-run and the wrapper. (This file must therefore NOT be applied with `--single-transaction`.)

alter type notification_type add value if not exists 'tournament_match_ready';
alter type notification_type add value if not exists 'tournament_finished';
