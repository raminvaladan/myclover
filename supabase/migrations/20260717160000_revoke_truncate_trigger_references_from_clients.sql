-- Take TRUNCATE, TRIGGER and REFERENCES away from the browser roles — and stop them coming back.
--
-- ── What this closes ────────────────────────────────────────────────────────────────────────────
-- Supabase's stock template grants `arwdDxtm` on public tables to anon + authenticated. The P0.1
-- revoke (20260716160000) took INSERT/UPDATE/DELETE off the money tables, but the rest of that
-- string survived everywhere:
--
--   D = TRUNCATE   — empties a table. **RLS does NOT gate TRUNCATE**: a policy restricts which rows a
--                    statement sees, and TRUNCATE does not look at rows. So no policy on `lotteries`,
--                    `lottery_winners` or anything else stands between this grant and an empty table.
--   t = TRIGGER    — attach a trigger to someone else's table.
--   x = REFERENCES — point a foreign key at it, which can then block deletes.
--
-- Measured 2026-07-17, not recalled: **47 of the 48 tables in `public`** granted all three to BOTH
-- anon and authenticated. (The tracker said "on lotteries" — it was the whole schema.)
--
-- ⚠️ NOT exploitable from a browser today, and this note will not pretend otherwise: PostgREST speaks
-- SELECT/INSERT/UPDATE/DELETE/RPC and has no TRUNCATE verb, so there is no request that reaches it.
-- This is removing a privilege that has no legitimate caller and one catastrophic use — the gap
-- between "nothing can currently express it" and "nothing is allowed to do it".
--
-- ── Why the second half is the important half ───────────────────────────────────────────────────
-- A plain REVOKE would have been undone by the next migration that creates a table. `pg_default_acl`
-- carries `anon=arwdDxtm/postgres` for schema public, object type `r` — so **every new table is
-- granted TRUNCATE again at CREATE time**. Revoking without touching the default is a fix with an
-- expiry date, and the expiry is "whenever someone adds a table".
--
-- ⚠️ Honest limit: `ALTER DEFAULT PRIVILEGES` only edits the defaults of the role running it. There is
-- a second entry owned by `supabase_admin`, and `postgres` is not a member of it, so it cannot be
-- changed from here. It applies only to tables that **supabase_admin itself** creates in `public` —
-- our migrations run as `postgres`, so ours are covered. If Supabase's own tooling ever adds a table
-- to `public`, it will arrive with the old grant. That is why part 1 re-runs safely: it is idempotent.

-- ── 1. Take it off every table that exists today. ───────────────────────────────────────────────
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;

-- ── 2. Take it off every table that does not exist yet. ─────────────────────────────────────────
-- INSERT/SELECT/UPDATE/DELETE deliberately stay in the default: that is how PostgREST works at all,
-- and RLS is what gates them. Only the three that RLS cannot gate, and that no client can use, go.
alter default privileges in schema public
  revoke truncate, trigger, references on tables from anon, authenticated;
