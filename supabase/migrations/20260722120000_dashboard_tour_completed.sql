-- Dashboard onboarding tour ("Clover Guide") — one-time per user.
--
-- A first-time visitor to /dashboard is walked through a guided tour: first a
-- nudge to enable two-factor auth, then (Phase 1+) a tour of every menu section.
-- Whether the user has seen/finished/dismissed it is tracked by a single nullable
-- timestamp, mirroring the users.onboarded_at gate (20260718120000):
--   users.dashboard_tour_completed_at NULL      -> hasn't finished the tour yet
--   users.dashboard_tour_completed_at timestamp -> done (or never needed it)

-- 1) The gate column. New signups get NULL by default (handle_new_auth_user
--    inserts an explicit column list that doesn't include this one), so genuinely
--    new users see the tour on their first dashboard visit.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS dashboard_tour_completed_at timestamptz;

-- 2) Let the browser roles READ it. Column privileges on public.users are
--    enumerated per-column (a deliberate tightening — a blanket grant would make
--    every column readable), so a new column is invisible until granted. The tour
--    reads this for the signed-in user; RLS users_select_own still restricts it to
--    the caller's own row. anon is included only to keep the per-column grant list
--    uniform with every other users column.
--    NOTE: no UPDATE grant — the completion write goes through the service-role
--    /api/account/tour-complete endpoint, never a client write (matches the
--    money-table client-write lockdown, 20260716160000).
GRANT SELECT (dashboard_tour_completed_at) ON public.users TO anon, authenticated;

-- 3) Backfill: everyone who already exists has been using the dashboard — don't
--    drag current users into a first-time tour. Stamp them so only genuinely new
--    users (inserted after this migration, with NULL) ever see it.
UPDATE public.users
  SET dashboard_tour_completed_at = now()
  WHERE dashboard_tour_completed_at IS NULL;
