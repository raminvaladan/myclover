-- Chat safety: user blocking + per-user "delete for me" message hiding.
--
-- Two backend-only tables. All access goes through the NestJS service role,
-- which bypasses RLS, so RLS is enabled with deny-all client policies: anon /
-- authenticated cannot reach them through PostgREST. This mirrors the pattern
-- used for platform_wallets / platform_settings and satisfies the
-- rls_enabled_no_policy advisor lint. FK columns are indexed to satisfy the
-- unindexed_foreign_keys advisor.

-- ── user_blocks ──────────────────────────────────────────────────────────────
-- blocker_id blocked blocked_id. A block in either direction between two users
-- closes their conversation (enforced in MessageService).
create table if not exists public.user_blocks (
  id          uuid primary key default gen_random_uuid(),
  blocker_id  uuid not null references public.users(id) on delete cascade,
  blocked_id  uuid not null references public.users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  constraint user_blocks_unique  unique (blocker_id, blocked_id),
  constraint user_blocks_no_self check (blocker_id <> blocked_id)
);
-- blocker_id is covered by user_blocks_unique (leftmost); index the reverse FK.
create index if not exists idx_user_blocks_blocked on public.user_blocks(blocked_id);

alter table public.user_blocks enable row level security;
drop policy if exists "no_client_access" on public.user_blocks;
create policy "no_client_access" on public.user_blocks
  for all to anon, authenticated using (false) with check (false);

-- ── message_hidden ───────────────────────────────────────────────────────────
-- Per-user "delete for me": a row hides one message from one user's own view
-- only. The message itself is untouched for the other participant.
create table if not exists public.message_hidden (
  user_id     uuid not null references public.users(id)    on delete cascade,
  message_id  uuid not null references public.messages(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, message_id)
);
-- user_id is covered by the PK (leftmost); index the message_id FK.
create index if not exists idx_message_hidden_message on public.message_hidden(message_id);

alter table public.message_hidden enable row level security;
drop policy if exists "no_client_access" on public.message_hidden;
create policy "no_client_access" on public.message_hidden
  for all to anon, authenticated using (false) with check (false);
