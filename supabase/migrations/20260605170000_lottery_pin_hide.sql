-- Admin lottery controls: pin a lottery to the top of public listings, and hide
-- it from public listings entirely (without cancelling it).
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.
alter table public.lotteries
  add column if not exists pinned    boolean not null default false,
  add column if not exists pinned_at timestamptz,
  add column if not exists hidden    boolean not null default false;

-- speeds up "pinned first" ordering on the public list
create index if not exists idx_lotteries_pinned
  on public.lotteries (pinned_at desc) where pinned;
