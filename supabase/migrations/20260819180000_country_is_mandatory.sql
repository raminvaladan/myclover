-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- A completed account must name a country. (Ramin, 2026-08-19.)
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Asked for ahead of marketplace P2, whose country gate decides who may buy a ticket for a physical
-- prize at all: the ticket OWNER's country has to be inside the seller's shipping coverage. A member
-- with no country is unanswerable by that rule — every product lottery would either have to refuse
-- them (silently excluding everyone who never filled in a profile) or admit them (defeating the gate
-- and producing winners nobody can post to). Making it mandatory removes the question.
--
-- ── What was already true, checked rather than assumed ──────────────────────────────────────────
-- Both forms already require it: `register/page.tsx` (zod) and `onboarding/page.tsx`, and
-- `POST /api/onboarding` answers 400 without a valid code. The database was the missing layer, in
-- three specific ways:
--
--   1. `handle_new_auth_user()` NORMALISES an invalid country to NULL and carries on — so a signup
--      with a malformed code produced a completed account with no country, silently.
--   2. Nothing stopped `onboarded_at` being stamped while `country` was NULL. The onboarding route
--      runs as SERVICE ROLE, so it is only its own `if` that stands between it and such a row.
--   3. Nothing stopped a country being cleared afterwards.
--
-- ── Why this is a NEW trigger rather than an edit to `handle_new_auth_user()` ───────────────────
-- 🩸 That function is 116 lines, and its LIVE body has already moved on from the migration that last
-- rewrote it — so a `CREATE OR REPLACE` assembled from the file in this repo would silently revert
-- whatever came after. This codebase has been bitten by exactly that, which is why
-- `admin_run_alert_checks()` was left alone by the marketplace phases.
--
-- A `BEFORE INSERT OR UPDATE` trigger on `public.users` is also strictly BROADER: it catches the
-- register-form signup (which stamps `onboarded_at` itself), the service-role onboarding route, any
-- admin path, and anything added later — none of which a change inside the auth trigger would cover.
--
-- ── Nobody is locked out by this ────────────────────────────────────────────────────────────────
-- Read off the live database before writing it: 20 users, 18 with a country, and the 2 without are
-- exactly the 2 whose `onboarded_at` is NULL. `proxy.ts` already holds a non-onboarded member on
-- /onboarding, which requires a country to leave. So there is nothing to backfill and no existing
-- account changes behaviour — the gate closes a door nobody is standing in.
--
-- Applied BY HAND on the box. Idempotent.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ the gate ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.users_require_country()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Normalise first, so every writer stores the same shape and the format CHECK
  -- (`users_country_chk`) sees what was meant rather than what was typed. Whitespace-only becomes
  -- NULL rather than failing the regex, because "  " is an empty answer, not a wrong one.
  IF NEW.country IS NOT NULL THEN
    NEW.country := upper(btrim(NEW.country));
    IF NEW.country = '' THEN NEW.country := NULL; END IF;
  END IF;

  -- 🎯 THE RULE. `onboarded_at` is this platform's definition of a finished account — the proxy holds
  -- anybody without it on /onboarding — so that is the exact moment a country stops being optional.
  -- Stating it against `onboarded_at` rather than against the row's existence is what leaves the
  -- half-finished OAuth accounts alone: they have not answered yet, and /onboarding is where they are
  -- asked.
  IF NEW.onboarded_at IS NOT NULL AND NEW.country IS NULL THEN
    RAISE EXCEPTION 'CLOVER_COUNTRY_GATE: a completed account must have a country'
      USING ERRCODE = '23514';
  END IF;

  -- And once answered, it may not be un-answered. Changing it is fine — people move, and a wrong
  -- code should be correctable — but clearing it would put the account back into a state the rule
  -- above exists to forbid, without going through onboarding again.
  IF TG_OP = 'UPDATE' AND OLD.country IS NOT NULL AND NEW.country IS NULL THEN
    RAISE EXCEPTION 'CLOVER_COUNTRY_GATE: country cannot be cleared once set'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END $$;

COMMENT ON FUNCTION public.users_require_country() IS
  'A completed account (onboarded_at set) must name a country, and cannot later drop it. The third '
  'layer under the register form and POST /api/onboarding — and the only one a service-role writer '
  'cannot skip.';

-- ⚠️ Name it so it sorts AFTER the existing BEFORE triggers on this table. Postgres fires
-- same-timing triggers in NAME order, and `trg_users_updated_at` must keep running; this one only
-- reads and normalises, so the order is not load-bearing today — but stating it costs nothing and
-- the day one of them starts writing `country` it will be.
DROP TRIGGER IF EXISTS trg_users_require_country ON public.users;
CREATE TRIGGER trg_users_require_country
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.users_require_country();


/* ═══════════════════════ prove it ═══════════════════════ */
--
-- 🔬 Every assertion tries the thing and expects a refusal. A gate nobody has watched reject
-- anything is a gate nobody knows is armed — and this one's whole job is to reject.
--
-- Wrapped so the probe rows never survive: each block rolls its own work back through the exception,
-- and the one row that has to be really inserted is deleted at the end.

DO $probe$
DECLARE
  v_id   uuid := gen_random_uuid();
  v_ok   boolean;
  v_cc   text;
  v_left int;
BEGIN
  -- (a) a completed account with NO country is refused
  v_ok := false;
  BEGIN
    INSERT INTO public.users (id, email, username, role, status, referral_code, onboarded_at, country)
    VALUES (v_id, 'country-probe@example.invalid', 'country_probe', 'user', 'active',
            substr(md5(random()::text), 1, 8), now(), NULL);
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'GATE (a) FAIL: a completed account was created with no country'; END IF;
  RAISE NOTICE '(a) PASS: a completed account with no country is refused';

  -- (b) a completed account WITH a country is accepted, and the code is normalised on the way in
  INSERT INTO public.users (id, email, username, role, status, referral_code, onboarded_at, country)
  VALUES (v_id, 'country-probe@example.invalid', 'country_probe', 'user', 'active',
          substr(md5(random()::text), 1, 8), now(), '  ir ');
  SELECT country INTO v_cc FROM public.users WHERE id = v_id;
  IF v_cc <> 'IR' THEN RAISE EXCEPTION 'GATE (b) FAIL: "  ir " was stored as "%"', v_cc; END IF;
  RAISE NOTICE '(b) PASS: a country is accepted and normalised ("  ir " -> IR)';

  -- (c) it cannot be cleared afterwards
  v_ok := false;
  BEGIN
    UPDATE public.users SET country = NULL WHERE id = v_id;
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'GATE (c) FAIL: a country was cleared on a completed account'; END IF;
  RAISE NOTICE '(c) PASS: a country cannot be cleared once set';

  -- (d) …nor blanked, which is the same thing wearing a different hat
  v_ok := false;
  BEGIN
    UPDATE public.users SET country = '   ' WHERE id = v_id;
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'GATE (d) FAIL: a country was blanked to whitespace'; END IF;
  RAISE NOTICE '(d) PASS: blanking is refused too, not silently normalised into a clear';

  -- (e) but CHANGING it is allowed — people move, and a wrong code must stay correctable
  UPDATE public.users SET country = 'TR' WHERE id = v_id;
  SELECT country INTO v_cc FROM public.users WHERE id = v_id;
  IF v_cc <> 'TR' THEN RAISE EXCEPTION 'GATE (e) FAIL: a legitimate change was blocked'; END IF;
  RAISE NOTICE '(e) PASS: changing a country still works';

  -- (f) 🚨 THE CONTROL. A half-finished OAuth account has NOT been asked yet, and must still be
  --     creatable — otherwise this gate would break the very flow that collects the answer.
  DELETE FROM public.users WHERE id = v_id;
  v_id := gen_random_uuid();
  INSERT INTO public.users (id, email, username, role, status, referral_code, onboarded_at, country)
  VALUES (v_id, 'country-probe2@example.invalid', 'country_probe2', 'user', 'active',
          substr(md5(random()::text), 1, 8), NULL, NULL);
  RAISE NOTICE '(f) CONTROL PASS: a not-yet-onboarded account is still allowed to have no country';

  -- …and completing it without one is still refused
  v_ok := false;
  BEGIN
    UPDATE public.users SET onboarded_at = now() WHERE id = v_id;
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'GATE (f) FAIL: onboarding completed with no country'; END IF;
  RAISE NOTICE '(f) PASS: that account cannot finish onboarding without answering';

  DELETE FROM public.users WHERE id = v_id;

  -- the live population is untouched, and nobody is stranded
  SELECT count(*) INTO v_left FROM public.users
   WHERE onboarded_at IS NOT NULL AND (country IS NULL OR btrim(country) = '');
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'GATE FAIL: % completed account(s) have no country — they would be stuck', v_left;
  END IF;

  RAISE NOTICE 'country gate OK: % user(s), % still to answer at /onboarding, 0 completed without one',
    (SELECT count(*) FROM public.users),
    (SELECT count(*) FROM public.users WHERE onboarded_at IS NULL);
END $probe$;
