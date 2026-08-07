-- Per-group switch: delete anything a bot posts, except our own bot.
--
-- Ramin's report was ad-spam in "My Clover Iran" (268 members) carrying "عضویت" join buttons, and the
-- ask was that no bot but ours may post. Two facts shape what this can honestly do:
--
--   1. 🩸 TELEGRAM DOES NOT LET A BOT SEE ANOTHER BOT'S MESSAGES. From the Bot API docs: "bots generally
--      cannot see messages from other bots" — and that holds even for an admin bot, which otherwise
--      receives everything. So a message genuinely sent BY a third-party bot never reaches our poller and
--      cannot be deleted by it. No amount of code changes that; it is a platform rule.
--   2. What CAN be seen and deleted is content a HUMAN puts in the group through an inline bot
--      (`via_bot`) — which is what much of this spam actually is, because a plain user account cannot
--      attach the inline keyboard those "عضویت" buttons live on.
--
-- So this guard covers case 2, plus the case of a bot that is somehow visible (a forwarded bot post, an
-- inline result). It is a real reduction, not the whole promise, and the admin panel says so rather than
-- implying a blanket block the API cannot deliver.
--
-- ⚠️ Not covered here, and deliberately: the group's actual spam is being posted by ADMIN user accounts
-- (getChatAdministrators on 2026-08-07 showed a non-bot admin literally named "تبلیغات بنری" — banner
-- advertising). Removing an admin is a person's decision about their own community, not something a
-- migration should arrange.
--
-- Replayable: ADD COLUMN IF NOT EXISTS.

alter table public.telegram_groups
  add column if not exists guard_bots boolean not null default false;

comment on column public.telegram_groups.guard_bots is
  'Delete messages posted by, or sent via, any bot other than MY CLOVER''s own. OFF by default.';

-- Grants are unchanged (service_role only, RLS on with no policy) — this column inherits the table's
-- posture. Re-asserted anyway, because ALTER DEFAULT PRIVILEGES on this stack has handed tables to anon
-- and authenticated without being asked, and a re-run costs nothing.
revoke all on public.telegram_groups from public, anon, authenticated;
grant  all on public.telegram_groups to service_role;
