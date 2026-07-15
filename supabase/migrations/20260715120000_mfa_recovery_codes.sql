-- MFA recovery codes — one-time backup codes for TOTP 2FA.
--
-- Supabase MFA (TOTP) has no built-in recovery codes, so we store hashed
-- one-time codes here. Raw codes are shown to the user exactly once, at
-- generation time; only their SHA-256 hash is persisted. A recovery code is
-- consumed to RESET 2FA (i.e. delete the user's TOTP factor) when they have
-- lost access to their authenticator app — after which they sign in with the
-- code and re-enroll a fresh factor.

create table if not exists public.mfa_recovery_codes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  code_hash  text not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);

-- Fast lookup / count of a user's still-usable codes.
create index if not exists idx_mfa_recovery_user_unused
  on public.mfa_recovery_codes (user_id)
  where used_at is null;

-- RLS is ON with INTENTIONALLY no policies: every access path goes through
-- service-role server routes (generate, count, consume). Neither `anon` nor
-- `authenticated` may read the hashes or flip `used_at` directly — a stolen
-- anon/authenticated token cannot enumerate or burn a victim's codes.
alter table public.mfa_recovery_codes enable row level security;

comment on table public.mfa_recovery_codes is
  'Hashed one-time 2FA recovery codes. Service-role access only (RLS enabled, no policies by design).';
