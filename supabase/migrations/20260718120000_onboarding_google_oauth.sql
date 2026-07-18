-- Post-signup onboarding for OAuth (Google) users.
--
-- Google sign-in never collects a username / real name / country the way our
-- register form does — handle_new_auth_user falls back to an email-derived
-- username, the Google display name, and a NULL country. We now route those
-- users through a one-time /onboarding flow, gated by a single nullable column:
--   users.onboarded_at NULL      -> still owes name/username/country
--   users.onboarded_at timestamp -> done (or never needed it)

-- 1) The gate column.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS onboarded_at timestamptz;

-- 2) Let the browser roles read it. Column privileges on public.users are
--    enumerated per-column (a deliberate tightening — a blanket grant would make
--    every column readable), so a new column is invisible until granted. The
--    middleware reads onboarded_at for the signed-in user; RLS users_select_own
--    still restricts it to the caller's own row. anon is included only to keep
--    the per-column grant list uniform with every other users column.
GRANT SELECT (onboarded_at) ON public.users TO anon, authenticated;

-- 3) Backfill: everyone who already exists has effectively finished onboarding —
--    do NOT drag current users into the new flow. Stamp them with their join date.
UPDATE public.users
  SET onboarded_at = created_at
  WHERE onboarded_at IS NULL;

-- 4) Teach the signup trigger the gate. Only the onboarded_at branch is new; the
--    username / referral / country / display_name logic is byte-for-byte the
--    previous version (20260715120000_oauth_capture_google_name.sql).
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

  -- Onboarding gate: a register-form signup carries a chosen `username` in its
  -- metadata and is already complete; an OAuth signup does not, so leave
  -- onboarded_at NULL and let /onboarding collect name/username/country.
  IF NEW.raw_user_meta_data ? 'username' THEN
    v_onboarded_at := now();
  ELSE
    v_onboarded_at := NULL;
  END IF;

  INSERT INTO public.users (
    id, email, username, role, status, referral_code, social_followers, country, display_name, onboarded_at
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
    v_onboarded_at
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$function$;
