-- Fix: signups failed with "Database error saving new user" because the
-- auth.users → public.users trigger (handle_new_auth_user) inserted into a
-- `balance` column that no longer exists on public.users (it was dropped in an
-- earlier schema change). Recreate the function without `balance`; every other
-- referenced column still exists. Idempotent (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_username TEXT;
  v_referral_code TEXT;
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

  INSERT INTO public.users (
    id, email, username, role, status, referral_code, social_followers
  ) VALUES (
    NEW.id,
    NEW.email,
    v_username,
    'user'::user_role,
    'active'::user_status,
    v_referral_code,
    0
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$function$;
