-- MY CLOVER — Gift a ticket, Phase 1: the recipient's notification value.
--
-- 🩸 The scar this file exists for, honoured again: `notification_type` is an ENUM and
-- `NotificationService.SendAsync` deliberately SWALLOWS database errors. An unknown value does not fail
-- loudly — the insert is refused, the exception is eaten, and the person who was just given a lottery
-- ticket is told nothing at all. The value goes in BEFORE the code that sends it, in its own file.
--
--   ticket_gifted — somebody bought you a ticket. It is deliberately NOT a flavour of
--                   `ticket_purchased`: that type means "you spent coin and here is your receipt", and
--                   the recipient of a gift spent nothing. Conflating them would put a purchase the
--                   recipient never made in front of them, which is the one thing a money notification
--                   must never do. The payer still gets their own `ticket_purchased` receipt, whose
--                   body now names who it was for.
--
-- ⚠️ `alter type … add value` cannot run inside a transaction block, and a wrapped migration is one.
-- `if not exists` plus one statement per value survives both a re-run and the wrapper. This file
-- must NOT be applied with `--single-transaction`.

alter type notification_type add value if not exists 'ticket_gifted';
