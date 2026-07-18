-- Ticket confirming-lifecycle — Phase 1 (docs/ticket-confirming-lifecycle.md).
--
-- Widen the lottery_tickets status CHECK to ALSO allow 'confirming'. Purely additive and
-- INERT: no code writes 'confirming' yet (that is Phase 5), and every existing row is
-- 'reserved' or 'active', so this is a zero-behaviour-change migration. It only makes the
-- world safe for the confirming state that Phases 3–5 introduce.
--
-- Verified against the LIVE DB 2026-07-18 (never the migrations dir — see the
-- rls-column-grants lesson): the constraint's real name is lottery_tickets_status_check,
-- its current def is CHECK (status = ANY (ARRAY['reserved','active'])), and `status` is
-- TEXT (not an enum), so this is a plain DROP + re-ADD with no ALTER TYPE gotchas.
--
-- Applied to the live DB via apply_migration and proven inert: a rolled-back probe INSERT
-- with status='confirming' was accepted, the 48 existing rows were untouched, and
-- get_advisors was unchanged from baseline.

alter table public.lottery_tickets
  drop constraint if exists lottery_tickets_status_check;

alter table public.lottery_tickets
  add constraint lottery_tickets_status_check
  check (status = any (array['reserved'::text, 'active'::text, 'confirming'::text]));
