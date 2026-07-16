-- Creator lottery grants — the notification_type enum value, added on its own.
--
-- Postgres refuses to USE a new enum label in the same transaction that ADDs it, so (per the project
-- convention established by the Creator Access P1 migrations) the label lands here and is first used
-- by 20260716120100_creator_grants_schema.sql.
--
-- creator_bonus_granted — "you've been given N extra lotteries", sent both by the automatic welcome
-- bonus and by an admin's manual grant from /admin/users/[id].

alter type public.notification_type add value if not exists 'creator_bonus_granted';
