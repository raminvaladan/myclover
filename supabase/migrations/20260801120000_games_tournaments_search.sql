-- MY CLOVER — tournaments: search and country faceting.
--
-- The tournaments room grew a search box, a country filter and server-side paging, because a list
-- that fetches everything and filters in the browser is a page that works right up until the day it
-- matters. Two indexes make the two new predicates answerable without a sequential scan:
--
--   1. `title` is searched with ILIKE '%…%'. A btree cannot serve a leading wildcard at all, so this
--      is a **GIN trigram** index — the only kind that can. pg_trgm is not installed on this database
--      today (checked 2026-08-01: `pg_extension` says NO, `pg_available_extensions` says 1.6), so the
--      extension is created here.
--
--   2. `users.country` is both the filter and the facet source (the dropdown offers only countries
--      that actually host something, rather than 249 mostly-empty options).
--
-- ⚠️ Honest about the size of this: the platform holds ONE tournament today, and at that scale a
-- sequential scan is faster than either index. These are insurance against the growth the room is
-- being redesigned for, not a fix for a measured problem. Said plainly because an index justified by
-- an imagined benchmark is how a schema fills up with things nobody can later argue for removing.
--
-- Replayable: every statement is IF NOT EXISTS. Run it twice — the second run must be a no-op.

-- ── 1. trigram search on the tournament title ────────────────────────────────────────────────────
--
-- `create extension` needs superuser, which is how migrations are applied here anyway (by hand, as
-- `postgres`, inside the supabase-db container — see docs). It installs into `public` alongside the
-- rest of this schema's objects.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- gin_trgm_ops, not the default: this index exists specifically to answer `title ILIKE '%q%'`, and
-- the planner will only use a trigram index for that shape. `lower(title)` is NOT used — ILIKE is
-- already case-insensitive and pg_trgm handles the folding, so indexing the raw column keeps the
-- index usable by any future case-sensitive LIKE as well.
CREATE INDEX IF NOT EXISTS idx_game_tournaments_title_trgm
  ON public.game_tournaments USING gin (title gin_trgm_ops);

-- ── 2. the creator's country ─────────────────────────────────────────────────────────────────────
--
-- Partial, on NOT NULL: a user who never picked a country can never match a country filter and can
-- never appear in the facet list, so those rows are dead weight in the index. One user in fifteen is
-- null today; the ratio matters more as the table grows.
CREATE INDEX IF NOT EXISTS idx_users_country
  ON public.users (country)
  WHERE country IS NOT NULL;

-- ── 3. what the listing actually orders by ───────────────────────────────────────────────────────
--
-- The room's sort is (status bucket, registration_closes_at, created_at desc) inside one game. The
-- existing `idx_game_tournaments_listing` is (game_id, status, starts_at DESC) — it carries the
-- wrong third column for this query, and `starts_at` is not what the room sorts on. This one matches
-- the ORDER BY that the paged `row_number()` window actually computes.
CREATE INDEX IF NOT EXISTS idx_game_tournaments_room
  ON public.game_tournaments (game_id, status, registration_closes_at, created_at DESC);
