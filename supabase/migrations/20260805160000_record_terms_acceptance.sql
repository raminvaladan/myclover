-- Record WHEN each account accepted the Terms and the Privacy Policy.
--
-- The register form now carries a required consent checkbox. A checkbox that is never written down
-- is decoration: the only thing that makes consent worth collecting is being able to answer, later
-- and for a specific account, "when did they agree?". So the same flag that gates the button is
-- stamped here.
--
-- Same three layers as the age gate (20260805120000): the form explains, /api/onboarding covers the
-- OAuth path that never sees the form, and this trigger is the layer no client can go around.
--
-- Replayable: ADD COLUMN IF NOT EXISTS + CREATE OR REPLACE.

-- ── 1) the column ───────────────────────────────────────────────────────────────
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz;

COMMENT ON COLUMN public.users.terms_accepted_at IS
  'When this account ticked the consent box for the Terms and the Privacy Policy. NULL for the '
  'accounts that existed before 2026-08-05 — they were never shown the checkbox, and the Terms '
  'bind them by use rather than by a recorded click. Written only by handle_new_auth_user and the '
  'service-role /api/onboarding route.';

-- No grants: public.users carries a table-level SELECT for anon/authenticated (verified against the
-- live DB, not against this directory — see the note in 20260805120000), so a signed-in user can
-- read their own stamp under RLS users_select_own, and neither role holds INSERT or UPDATE. Nobody
-- can back-date their own consent.

-- ── 2) the trigger ──────────────────────────────────────────────────────────────
-- Everything except the terms_accepted block is byte-for-byte the age-gate version
-- (20260805120000_age_gate_date_of_birth.sql).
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
  v_terms_at TIMESTAMPTZ;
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

  -- ── consent ─────────────────────────────────────────────────────────────────
  -- Only the JSON boolean `true` counts. `->>` would stringify, and the string 'false' is truthy
  -- in more languages than it has any right to be, so compare against the jsonb literal.
  IF NEW.raw_user_meta_data->'terms_accepted' = 'true'::jsonb THEN
    v_terms_at := now();
  ELSE
    v_terms_at := NULL;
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
    -- Same reasoning for consent: the register form always ticks it, OAuth accepts at /onboarding.
    IF v_terms_at IS NULL THEN
      RAISE EXCEPTION 'CLOVER_CONSENT: terms_accepted is required at signup' USING ERRCODE = '23514';
    END IF;
  ELSE
    v_onboarded_at := NULL;
  END IF;

  INSERT INTO public.users (
    id, email, username, role, status, referral_code, social_followers, country, display_name,
    onboarded_at, date_of_birth, terms_accepted_at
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
    v_dob,
    v_terms_at
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$function$;
