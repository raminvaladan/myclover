-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace A6 — the RLS/grant audit over the auction family, and the one hole it found.
--
-- 🎯 THIS MIGRATION ADDS NO POLICY, AND THAT IS THE POINT. All eight auction tables run with
-- `rls = true` and ZERO policies, and that is the CORRECT posture rather than an unfinished one:
-- the closed door here is the GRANT, not the policy. `service_role` only; the API is the sole
-- reader. Writing a row policy would actively punch a hole — a policy cannot see
-- `platform_settings.marketplace_settings.auctions_enabled`, so a signed-in client could then read
-- an auction straight out of a surface the operator had switched off. A2 refused that trade in
-- writing and A6 is not reopening it.
--
-- ── 🩸 What the audit actually found ───────────────────────────────────────────────────────────
-- Table privileges held by `anon`/`authenticated`/`PUBLIC` across all 19 marketplace tables: 0.
-- Column privileges: 0. Both clean. But the THIRD count was not:
--
--     auction_bids_block_rewrite()    → EXECUTE to PUBLIC, anon, authenticated
--     auction_ledger_block_rewrite()  → EXECUTE to PUBLIC, anon, authenticated
--
-- These are the append-only guards on the two ledger-shaped tables. `pg_default_acl` on this stack
-- grants `EXECUTE ON FUNCTIONS` to `anon, authenticated, service_role`, so **every function in
-- `public` is born executable by the browser** and every REVOKE is load-bearing. A1 revoked the
-- functions it listed and these two were not on the list.
--
-- ⚠️ THE EXPOSURE IS DEFENCE-IN-DEPTH, NOT AN OPEN DOOR — said plainly so nobody over- or
-- under-states it later. Both are `RETURNS trigger`, and PostgreSQL refuses a direct call to a
-- trigger function ("trigger functions can only be called as triggers"), so the grant buys an
-- attacker nothing TODAY. It is fixed anyway for one reason: the posture is what is being audited,
-- and a family where the revoke discipline is nearly-complete is a family where the next function
-- — a callable one — gets missed the same way.
--
-- ── 🩸 The real lesson, which is A1's proof block, not A1's REVOKEs ────────────────────────────
-- A1 asserted "browser roles can EXECUTE 0 of the new functions" over a HARDCODED LIST of six
-- names. The two trigger functions it had just created were not in the list, so the assertion
-- passed while being false about the schema it was guarding. That is the same shape as the
-- `lotteries_select` policy that enumerated status labels and went stale as the enum grew: an
-- assertion that lists instances is an assertion that rots. The block at the bottom of this file
-- states the RULE instead — no function in the auction/marketplace family, whatever it is called
-- and whenever it was added, may be EXECUTEd by a browser role.
--
-- Replayable: REVOKE of an absent privilege is a no-op, so this file is safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════

-- ── The fix ────────────────────────────────────────────────────────────────────────────────────
-- 🩸 `FROM PUBLIC` as well as the two roles. A grant to PUBLIC is not visible by looking at role
-- memberships and is exactly the one nobody goes looking for.
REVOKE ALL ON FUNCTION public.auction_bids_block_rewrite()   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_ledger_block_rewrite() FROM PUBLIC, anon, authenticated;

-- ⚠️ Deliberately NOT granted to `service_role` either. A trigger function is invoked by the
-- executor as part of firing the trigger, which does not consult EXECUTE on the function at all —
-- so the guards keep working with no grant to anybody. Handing `service_role` an EXECUTE it does
-- not use would only make the next reader think the call site is a direct one.


-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- The audit, stated as a rule and asserted. Fails the migration if the door is open anywhere.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
DO $$
DECLARE
  v_bad     text[] := '{}';
  v_n       integer;
  v_names   text;
  -- The eight tables A6 was asked to audit. Named because "the auction family" has to mean
  -- something checkable; the FUNCTION rule below is deliberately a pattern rather than a list.
  v_tables  text[] := ARRAY['auctions','auction_bids','auction_ledger','auction_watchers',
                            'auction_second_chances','marketplace_reviews','auction_questions',
                            'auction_saved_searches'];
BEGIN
  -- ── every one of the eight must exist ────────────────────────────────────────────────────────
  -- 🩸 Without this, every count below is 0 for a table that is simply missing, and the audit
  -- reports a shut door by looking at a wall. (A6's first draft of this probe listed six table
  -- names that do not exist on this database and cheerfully passed.)
  SELECT count(*) INTO v_n
    FROM unnest(v_tables) AS t(name)
   WHERE to_regclass('public.' || t.name) IS NULL;
  IF v_n <> 0 THEN
    SELECT string_agg(t.name, ', ') INTO v_names FROM unnest(v_tables) AS t(name)
     WHERE to_regclass('public.' || t.name) IS NULL;
    v_bad := v_bad || ('these audited tables do not exist: ' || v_names)::text;
  END IF;

  -- ── RLS on, and no policy pretending to be the door ──────────────────────────────────────────
  SELECT count(*) INTO v_n
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relname = ANY(v_tables) AND NOT c.relrowsecurity;
  IF v_n <> 0 THEN v_bad := v_bad || ('RLS is off on ' || v_n || ' auction tables')::text; END IF;

  -- ⚠️ `qual <> 'false'` and not merely "a policy exists": a `no_client_access` policy is
  -- PERMISSIVE with `USING(false)`, so counting existence would score a deliberate deny as a path.
  SELECT count(*) INTO v_n
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relname = ANY(v_tables)
     AND coalesce(pg_get_expr(p.polqual, p.polrelid), 'true') <> 'false';
  IF v_n <> 0 THEN
    v_bad := v_bad || ('an auction table has ' || v_n || ' real row policies — see this file''s header')::text;
  END IF;

  -- ── COUNT ONE: table privileges ──────────────────────────────────────────────────────────────
  SELECT count(*) INTO v_n
    FROM information_schema.table_privileges
   WHERE table_schema = 'public' AND table_name = ANY(v_tables)
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n <> 0 THEN v_bad := v_bad || ('browser roles hold ' || v_n || ' TABLE privileges')::text; END IF;

  -- ── COUNT TWO: column privileges ─────────────────────────────────────────────────────────────
  -- 🩸 RLS scopes ROWS, never COLUMNS. A table-level count of 0 says nothing about this one.
  SELECT count(*) INTO v_n
    FROM information_schema.column_privileges
   WHERE table_schema = 'public' AND table_name = ANY(v_tables)
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n <> 0 THEN v_bad := v_bad || ('browser roles hold ' || v_n || ' COLUMN privileges')::text; END IF;

  -- ── COUNT THREE: function EXECUTE, as a RULE over the family ─────────────────────────────────
  -- 🎯 A PATTERN, not a list of names. This is the whole correction to A1's proof block: a
  -- function added to this family next year is covered by this assertion on the day it is created,
  -- and a REVOKE somebody forgets fails the next migration that runs rather than sitting unnoticed.
  SELECT count(*), string_agg(DISTINCT p.proname, ', ') INTO v_n, v_names
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname ~ '(auction|marketplace)'
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_n <> 0 THEN
    v_bad := v_bad || ('browser roles can EXECUTE ' || v_n || ' auction/marketplace functions: ' || v_names)::text;
  END IF;

  -- ── the guards must still be attached and still be guards ────────────────────────────────────
  -- Revoking EXECUTE must not have detached anything. Asserted rather than assumed, because "the
  -- fix silently disabled the protection" is the failure mode this whole file exists to avoid.
  SELECT count(*) INTO v_n
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE NOT t.tgisinternal AND n.nspname = 'public'
     AND t.tgname IN ('trg_auction_bids_append_only','trg_auction_ledger_append_only')
     AND t.tgenabled <> 'D';
  IF v_n <> 2 THEN
    v_bad := v_bad || ('expected 2 enabled append-only triggers, found ' || v_n)::text;
  END IF;

  -- ── the realtime posture A2 chose ────────────────────────────────────────────────────────────
  -- Not grants, but the same door: a table in the publication with a grant behind it is a live
  -- read the switch cannot see. Zero of the eight are published, and that must stay true.
  SELECT count(*) INTO v_n
    FROM pg_publication_tables
   WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = ANY(v_tables);
  IF v_n <> 0 THEN
    v_bad := v_bad || (v_n || ' auction tables are in the supabase_realtime publication')::text;
  END IF;

  IF array_length(v_bad, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'A6 grant audit FAILED: %', array_to_string(v_bad, ' | ');
  END IF;

  RAISE NOTICE 'A6 grant audit: 8 tables, RLS on, 0 real policies, 0 table grants, 0 column grants, 0 function EXECUTE, 2 guards live, 0 published.';
END $$;
