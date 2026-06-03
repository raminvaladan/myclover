-- Account page (session 17): editable profile fields + DB-enforced username cooldown
-- Applied to the remote project (hqgpmgdfwzajmsgdoxab) via the Supabase MCP;
-- tracked here for git history parity.

-- 1) Profile fields for the account page
alter table public.users
  add column if not exists display_name text,
  add column if not exists bio text,
  add column if not exists avatar_url text,
  add column if not exists username_changed_at timestamptz;

-- 2) Enforce a 30-day cooldown on username changes AT THE DATABASE LEVEL.
--    RLS policy users_update_own lets a signed-in client update its own row
--    directly (bypassing any API route), so the rule must live here to be real.
create or replace function public.enforce_username_cooldown()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.username is distinct from old.username then
    if old.username_changed_at is not null
       and old.username_changed_at > now() - interval '30 days' then
      raise exception 'Username can only be changed once every 30 days'
        using errcode = '23514';
    end if;
    new.username_changed_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_username_cooldown on public.users;
create trigger trg_username_cooldown
  before update of username on public.users
  for each row execute function public.enforce_username_cooldown();

-- 3) Public avatars bucket (uploads performed server-side with the service role,
--    mirroring the lottery-images pattern; public read so avatars render anywhere)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152,
        array['image/png','image/jpeg','image/jpg','image/webp','image/gif'])
on conflict (id) do nothing;
