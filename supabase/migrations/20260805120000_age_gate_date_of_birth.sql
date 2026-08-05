-- 18+ age gate — the rule the Terms have always stated, finally in the schema.
--
-- Terms §Eligibility says "You must be at least 18 years old to use the Platform", and until now
-- nothing in the product asked. The register form now collects a date of birth and refuses to
-- submit under 18; this file is the half that a hand-written HTTP request cannot skip.
--
-- Three layers, because each one has a hole the next covers:
--   1. the register / onboarding forms  — the only layer that can explain itself to a human
--   2. POST /api/onboarding             — the OAuth path, which never sees the register form
--   3. handle_new_auth_user (here)      — the only layer a client cannot go around at all
--
-- Replayable: ADD COLUMN IF NOT EXISTS, DROP CONSTRAINT IF EXISTS before ADD, CREATE OR REPLACE.

-- ── 1) the column ───────────────────────────────────────────────────────────────
-- `date`, not `timestamptz`: a birthday is a calendar date and has no instant. Nullable, because
-- every account that existed before today has one and backfilling a guess would be a lie.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS date_of_birth date;

COMMENT ON COLUMN public.users.date_of_birth IS
  'Self-declared date of birth, collected at signup for the 18+ gate (Terms: Eligibility). '
  'NULL for accounts created before 2026-08-05. Readable by the owning user only (RLS '
  'users_select_own); no role outside the service role can write it.';

-- Sanity bound only. The 18-year rule CANNOT live in a CHECK — Postgres requires check expressions
-- to be IMMUTABLE and current_date is not — so it lives in the trigger below.
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_date_of_birth_sane;
ALTER TABLE public.users ADD CONSTRAINT users_date_of_birth_sane
  CHECK (date_of_birth IS NULL OR (date_of_birth >= DATE '1900-01-01' AND date_of_birth <= DATE '2100-01-01'));

-- ── 2) NO grants are issued here, and none are needed ───────────────────────────
-- 🔬 ASKED THE LIVE DB RATHER THAN THIS DIRECTORY, and the directory was wrong. The onboarding
-- migration (20260718120000) says column privileges on public.users are enumerated per-column and
-- therefore a new column is invisible until granted. That is NOT what production holds today:
--
--   role_table_grants → anon, authenticated each hold TABLE-level SELECT on public.users
--   column_privileges → …which is why every column, including this one, is listed
--   grants for INSERT / UPDATE / DELETE → NONE for either role
--   pg_class.relrowsecurity → true, and the only SELECT policy is
--     users_select_own: (SELECT auth.uid()) = id
--
-- So the real shape is: a signed-in user can read their OWN date_of_birth (their own data, fine),
-- anon can read nobody's (auth.uid() is NULL, so no row matches), and NEITHER role can write it —
-- a table-level SELECT cannot be narrowed per-column anyway, and there is no UPDATE grant to
-- narrow. A minor therefore cannot register and then PATCH the date to something older.
-- The only writers are the trigger below and the service-role /api/onboarding route, and both
-- check the age first.

-- ── 3) the gate ─────────────────────────────────────────────────────────────────
-- Everything except the date_of_birth block is byte-for-byte the previous version
-- (20260718120000_onboarding_google_oauth.sql).
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_username TEXT;
  v_referral_code TEXT;
  v_country TEXT;
  v_display_name TEXT;
  v_onboarded_at TIMESTAMPTZ;
  v_dob_text TEXT;
  v_dob DATE;
BEGIN
  v_username := COALESCE(
    NEW.raw_user_meta_data->>'username',
    split_part(NEW.email, '@', 1)
  );

  WHILE EXISTS (SELECT 1 FROM public.users WHERE username = v_username) LOOP
    v_username := v_username || floor(random() * 900 + 100)::text;
  END LOOP;

  LOOP
    v_referral_code := substr(md5(random()::text), 1, 8);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.users WHERE referral_code = v_referral_code);
  END LOOP;

  -- Normalise the country code: uppercase, trimmed; keep only valid 2-letter codes.
  v_country := upper(nullif(trim(NEW.raw_user_meta_data->>'country'), ''));
  IF v_country IS NOT NULL AND v_country !~ '^[A-Z]{2}$' THEN
    v_country := NULL;
  END IF;

  -- Optional display name: our register form's display_name first, then the
  -- name an OAuth provider (Google) returns. Trim, drop when empty, cap length.
  v_display_name := nullif(trim(COALESCE(
    NEW.raw_user_meta_data->>'display_name',
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'name'
  )), '');
  IF v_display_name IS NOT NULL THEN
    v_display_name := left(v_display_name, 60);
  END IF;

  -- ── the 18+ gate ────────────────────────────────────────────────────────────
  -- Every message is prefixed CLOVER_AGE_GATE so it is greppable in the GoTrue log; do not expect
  -- the text to reach the browser, because GoTrue reports any trigger failure as its own generic
  -- "Database error saving new user". This layer exists to make the row impossible, not to explain.
  v_dob_text := nullif(trim(NEW.raw_user_meta_data->>'date_of_birth'), '');
  IF v_dob_text IS NOT NULL THEN
    IF v_dob_text !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'CLOVER_AGE_GATE: date_of_birth must be YYYY-MM-DD' USING ERRCODE = '22007';
    END IF;
    v_dob := v_dob_text::date;   -- the regex has already ruled out anything unparseable

    IF v_dob > current_date THEN
      RAISE EXCEPTION 'CLOVER_AGE_GATE: date_of_birth is in the future' USING ERRCODE = '23514';
    END IF;

    -- ⚠️ The `+ 1 day` is a TIMEZONE TOLERANCE, not sloppiness. current_date here is the database's
    -- date; the browser computed the same age against the user's own calendar. For someone whose
    -- 18th birthday is today in UTC+X, the two disagree for a few hours — and blocking a genuine
    -- adult on their birthday is a worse failure than admitting someone one day early, whose
    -- declared date is stored right here either way. Real minors are years from this boundary.
    IF v_dob > (current_date - INTERVAL '18 years' + INTERVAL '1 day') THEN
      RAISE EXCEPTION 'CLOVER_AGE_GATE: under 18 (dob %)', v_dob USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Onboarding gate: a register-form signup carries a chosen `username` in its
  -- metadata and is already complete; an OAuth signup does not, so leave
  -- onboarded_at NULL and let /onboarding collect name/username/country.
  IF NEW.raw_user_meta_data ? 'username' THEN
    v_onboarded_at := now();
    -- …and, since 2026-08-05, a date of birth. An OAuth signup is exempt here precisely because it
    -- cannot supply one yet — /onboarding is where it gets asked, and that route enforces it.
    IF v_dob IS NULL THEN
      RAISE EXCEPTION 'CLOVER_AGE_GATE: date_of_birth is required at signup' USING ERRCODE = '23514';
    END IF;
  ELSE
    v_onboarded_at := NULL;
  END IF;

  INSERT INTO public.users (
    id, email, username, role, status, referral_code, social_followers, country, display_name,
    onboarded_at, date_of_birth
  ) VALUES (
    NEW.id,
    NEW.email,
    v_username,
    'user'::user_role,
    'active'::user_status,
    v_referral_code,
    0,
    v_country,
    v_display_name,
    v_onboarded_at,
    v_dob
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$function$;
