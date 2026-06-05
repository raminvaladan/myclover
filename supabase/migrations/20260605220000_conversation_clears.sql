-- Per-user "delete chat" for the inbox.
--
-- A row marks that one user cleared one conversation at cleared_at. The
-- conversation itself is untouched for the other participant. Semantics
-- (enforced in MessageService):
--   • inbox  → hide the conversation unless a newer message arrives after
--              cleared_at (a new message brings the chat back),
--   • thread → only show messages created after cleared_at.
--
-- Backend-only table: all access via the NestJS service role (bypasses RLS).
-- RLS is enabled with a deny-all client policy, matching user_blocks /
-- message_hidden / platform_wallets and satisfying the rls_enabled_no_policy
-- advisor lint. The conversation_id FK is indexed (unindexed_foreign_keys).

create table if not exists public.conversation_clears (
  user_id          uuid not null references public.users(id)         on delete cascade,
  conversation_id  uuid not null references public.conversations(id) on delete cascade,
  cleared_at       timestamptz not null default now(),
  primary key (user_id, conversation_id)
);
-- user_id is covered by the PK (leftmost); index the conversation_id FK.
create index if not exists idx_conversation_clears_conv on public.conversation_clears(conversation_id);

alter table public.conversation_clears enable row level security;
drop policy if exists "no_client_access" on public.conversation_clears;
create policy "no_client_access" on public.conversation_clears
  for all to anon, authenticated using (false) with check (false);
