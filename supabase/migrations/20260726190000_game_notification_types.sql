-- MY CLOVER — notification types for the Games section.
--
-- The section shipped with no notifications at all: a player who was challenged by name, whose
-- challenge was taken while they were on another page, or whose staked match settled on-chain, was
-- told none of it. Every one of those is something that happened TO them while they were not looking,
-- which is the whole definition of what a notification is for.
--
-- Five types, one per moment that is genuinely news:
--   game_challenge_received — somebody named you. You are not on the page; you cannot see it.
--   game_match_started      — your open challenge was taken. The clock is running.
--   game_match_won          — a result, and for a staked match, money you are owed.
--   game_match_lost         — the other side of the same event; a stake left your wallet.
--   game_payout_paid        — the chain confirmed. This is the only one that means "the coin is yours",
--                             and it is deliberately separate from game_match_won, because booking a
--                             result and moving coin are two different facts and this codebase has
--                             already paid once for conflating them on the deposit path.
--
-- ⚠️ `alter type ... add value` cannot run inside a transaction block in Postgres, and Supabase wraps
-- a migration in one — `if not exists` plus one statement per value is the form that survives both a
-- re-run and the wrapper.

alter type notification_type add value if not exists 'game_challenge_received';
alter type notification_type add value if not exists 'game_match_started';
alter type notification_type add value if not exists 'game_match_won';
alter type notification_type add value if not exists 'game_match_lost';
alter type notification_type add value if not exists 'game_payout_paid';
