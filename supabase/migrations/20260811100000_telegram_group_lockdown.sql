-- Four more per-group house rules, and the one existing rule turned on.
--
-- Ramin's ask, verbatim: bots must not post — not even a bot that has been made an administrator, and
-- whatever they post must be deleted at once; a member must not be able to add a bot; a member must not
-- be able to post a link; a member must not be able to rename the group.
--
-- Telegram has a setting for exactly one of those four. What each column below actually buys:
--
--   guard_links          A member's message carrying a url/text_link entity is deleted. GROUP ADMINS ARE
--                        EXEMPT — moderators post links on purpose, and this platform's own channel link
--                        is the point of the group. Detection reads Telegram's ENTITY TYPES, never the
--                        text and never the URL: the guard can tell a link is there and structurally
--                        cannot tell where it points.
--   guard_bot_adds       A bot a member added is banned the moment the join notice arrives, and the
--                        notice is deleted with it. This is the only mechanism that exists: Telegram has
--                        no "members may invite people but not bots" permission, and it will not show one
--                        bot another bot's messages, so removal is the only lever. There is a window of a
--                        second or two between the add and the removal, and nothing can close it.
--   lock_title           Two halves. Members get can_change_info = false pushed to Telegram (which stops
--                        them outright), and because that permission does NOT bind administrators, a
--                        rename is also watched for: the notice is deleted and locked_title is put back.
--   locked_title         The name the group is held to. Filled in by the poller on the first sighting
--                        after the lock goes on, and never overwritten — otherwise a rename that slipped
--                        through for one minute would quietly become the new baseline.
--   block_member_invites can_invite_users = false. OFF by default, and separate from guard_bot_adds on
--                        purpose: it is the airtight answer to "no member may add a bot", but it works by
--                        stopping members from adding ANYONE, including inviting real people to a group
--                        that wants to grow. That trade is the owner's to make, not a migration's.
--
-- 🩸 The limit that no column here removes, restated so nobody re-reads this file as a promise it is not:
-- THE BOT API DOES NOT SHOW A BOT ANOTHER BOT'S MESSAGES, and being an administrator does not change that.
-- So "delete everything a bot posts" is enforced on what Telegram actually delivers — content a human
-- pushed in through an inline bot (`via_bot`), which is what group ad-spam overwhelmingly is — plus, now,
-- removing the bot itself so it stops being a source at all. guard_bots is switched ON below because it
-- was asked for; it was OFF since it shipped, which is why it had never deleted anything.
--
-- Replayable: ADD COLUMN IF NOT EXISTS, and the UPDATE is idempotent.

alter table public.telegram_groups
  add column if not exists guard_links          boolean not null default true,
  add column if not exists guard_bot_adds       boolean not null default true,
  add column if not exists lock_title           boolean not null default true,
  add column if not exists locked_title         text,
  add column if not exists block_member_invites boolean not null default false;

comment on column public.telegram_groups.guard_links is
  'Delete a member''s message that contains a link. Group admins are exempt. Detected from Telegram''s entity types — never from the message text or the URL.';
comment on column public.telegram_groups.guard_bot_adds is
  'Ban any bot a member adds to the group, and delete the join notice with it. The only mechanism Telegram offers.';
comment on column public.telegram_groups.lock_title is
  'Members get can_change_info = false; an admin rename is undone from locked_title and its notice deleted.';
comment on column public.telegram_groups.locked_title is
  'The name the group is held to. Captured once when the lock goes on; never overwritten by a later rename.';
comment on column public.telegram_groups.block_member_invites is
  'can_invite_users = false — members may add NOBODY, bot or human. OFF by default: airtight, but it also stops ordinary invites.';

-- The guard that was already here, switched on. It shipped defaulted to false and stayed false, so the
-- feature existed and did nothing; "no bot but ours posts here" was the explicit ask.
alter table public.telegram_groups alter column guard_bots set default true;
update public.telegram_groups set guard_bots = true, updated_at = now() where guard_bots = false;

-- Grants are unchanged (service_role only, RLS on with no policy) — these columns inherit the table's
-- posture. Re-asserted anyway, because ALTER DEFAULT PRIVILEGES on this stack has handed tables to anon
-- and authenticated without being asked, and a re-run costs nothing.
revoke all on public.telegram_groups from public, anon, authenticated;
grant  all on public.telegram_groups to service_role;
