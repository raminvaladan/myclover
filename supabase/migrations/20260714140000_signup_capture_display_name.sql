-- Extend the auth-signup trigger to persist an optional display name (the new
-- "Name" field on the register form) from auth user metadata into public.users.
-- Additive + backward-compatible: existing signups (no display_name in metadata)
-- are unaffected; the column is nullable and simply stays NULL.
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

  -- Optional display name: trim, drop when empty, cap length defensively.
  v_display_name := nullif(trim(NEW.raw_user_meta_data->>'display_name'), '');
  IF v_display_name IS NOT NULL THEN
    v_display_name := left(v_display_name, 60);
  END IF;

  INSERT INTO public.users (
    id, email, username, role, status, referral_code, social_followers, country, display_name
  ) VALUES (
    NEW.id,
    NEW.email,
    v_username,
    'user'::user_role,
    'active'::user_status,
    v_referral_code,
    0,
    v_country,
    v_display_name
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$function$;
