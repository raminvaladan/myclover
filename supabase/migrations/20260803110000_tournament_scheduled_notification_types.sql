-- MY CLOVER — notification types for the SCHEDULED tournament type. Tournaments Phase 6.
--
-- 🩸 The Phase 3 scar, honoured: `notification_type` is an ENUM and `NotificationService.SendAsync`
-- deliberately SWALLOWS database errors, so an unknown value does not fail loudly — the insert is
-- refused, the exception is eaten, and nobody is ever told anything. That cost Phase 3 a live run to
-- discover, on the one message standing between a five-minute window and a trap. The values go in
-- BEFORE the code that sends them, in their own file, every time.
--
-- Type B makes this worse rather than better, and that is why there are three of them. A live
-- tournament's window opens while the player is already sitting there watching it; a scheduled one
-- puts somebody on a forfeit clock **up to 48 hours later, at a time they did not choose**. The only
-- thing that makes an automatic appointment fair is that they were told about it, told again before
-- it, and given a way to move it.
--
--   tournament_round_scheduled     — a round opened and this player now has an appointment. Carries
--                                    the time, and is the message that tells them they may agree an
--                                    earlier one with their opponent.
--   tournament_match_reminder      — the appointment is approaching (default: one hour). Sent once
--                                    per node, stamped on the row, because the sweeper has no memory.
--   tournament_reschedule_proposed — their opponent has offered an earlier time and is waiting for an
--                                    answer. Also covers the acceptance, from the other direction:
--                                    a proposal that is accepted sends this to the proposer with the
--                                    agreed time, because "we are now playing at 19:00" is the same
--                                    news arriving the other way round.
--
-- ⚠️ `alter type … add value` cannot run inside a transaction block, and a wrapped migration is one.
-- `if not exists` plus one statement per value survives both a re-run and the wrapper. This file
-- must NOT be applied with `--single-transaction`.

alter type notification_type add value if not exists 'tournament_round_scheduled';
alter type notification_type add value if not exists 'tournament_match_reminder';
alter type notification_type add value if not exists 'tournament_reschedule_proposed';
