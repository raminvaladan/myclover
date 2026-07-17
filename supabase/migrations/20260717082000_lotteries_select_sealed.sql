-- A participant could not see the lottery they had paid into, for the entire live draw.
--
-- Found by Ramin's testnet E2E, 2026-07-17: a target-based lottery hit its cap, and every participant's
-- ticket card went blank — generic "Lottery", 0.00, no link — until the draw finished. Then it came back.
--
-- The cause is this policy, and the window is exactly `sealed`:
--
--   lotteries_select USING (
--     creator_id = auth.uid()
--     OR status = ANY (ARRAY['active','completed','drawing','refunded','cancelled'])
--   )
--
-- `sealed` is not in that list. Neither is `refunding`. Both are enum values that were added AFTER this
-- policy was written (it is in the repo's very first commit, and `sealed` is enumsortorder 8 — the last
-- label ever added, by the live-draw lifecycle on 2026-07-08). The policy enumerated the statuses that
-- existed the day it was written, and nothing has updated it since. Twice.
--
-- 🩸 Why nobody caught it for nine days: the invisible window is `sealed_at → drawn_at`, which is the
-- 5-minute live-draw countdown. Seeing it requires a real lottery reaching a real seal with real
-- participants — and then it heals itself when the draw completes, so the evidence deletes itself.
-- Measured on Hermes 13 while it sat sealed (asked Postgres as the participant, not by reading the
-- predicate): rows visible = 0, title = <INVISIBLE>, and their ticket's embedded lottery came back NULL.
-- That NULL is what the dashboard renders as "Lottery" / 0.00 — the join is a LEFT join, so RLS does not
-- error, it just quietly hands back nothing.
--
-- 🎯 The fix is to state the rule instead of listing its instances. The rule is: **a lottery is visible
-- once it is published.** `draft` is the only unpublished state — it is the column default, it is what
-- step-1 of creation writes, and it is the one thing that must never leak. Every other status is a
-- lottery that has already taken public money and is already on the landing page, in search, and on a
-- public /verify page.
--
-- ⚠️ The trade, stated rather than hidden: an inverted predicate means a FUTURE status is visible by
-- default, where the old list made it invisible by default. That is deliberate here, and it is not the
-- usual "fail closed" call:
--   * The failure it prevents is the one that actually happened, twice, and it is silent. The failure it
--     risks is a new status leaking — which is loud, because someone adds that status on purpose.
--   * Admin moderation does NOT run through this policy anyway: hiding a lottery is the `hidden` boolean
--     column's job, not the status enum's. Adding `hidden` to this predicate would be a real change in
--     behaviour and is not what this fixes.
--   * `status` is NOT NULL with default 'draft', so there is no NULL trap here: `NULL <> 'draft'` would
--     be NULL → not true → invisible, but the column cannot be NULL. (Checked, because this database has
--     taught that lesson three times.)
--
-- Not a regression from the 2026-07-17 security deploy: P0.1 (`8c57823`) changed column GRANTS on this
-- table, never this policy's status list. Verified with `git log -S`.

drop policy if exists lotteries_select on public.lotteries;

create policy lotteries_select on public.lotteries
  for select
  using (
    -- The creator sees their own work, including drafts.
    creator_id::text = (select auth.uid())::text
    -- Everyone sees every PUBLISHED lottery. Published means "not a draft" — say the rule, do not list
    -- the statuses, because the list is what drifted.
    or status <> 'draft'
  );

comment on policy lotteries_select on public.lotteries is
  'A lottery is visible once published; draft is the only unpublished state. Deliberately NOT an enum list — the previous list omitted sealed and refunding because both were added after it was written, which hid every lottery from its own participants for the whole live-draw countdown. Admin hiding is the `hidden` column, not this.';
