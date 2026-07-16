-- Creator lottery grants — BONUS lotteries that stack on top of a creator's monthly plan cap.
--
-- Why this exists: a creator's allowance came only from their active creator_subscriptions plan
-- (falling back to the free `starter` cap in creator_plans; NULL = unlimited). There was no way to
-- hand someone extra lotteries — the admin panel's "Pro" button wrote to the parked legacy
-- `subscriptions` table, which nothing reads, so it granted exactly nothing.
--
-- Model: a grant is "N extra lotteries, usable until expires_at", with a USED counter. The publish
-- gate spends the plan cap first and only then consumes a bonus unit (see SubscriptionService).
-- Deliberately NOT a cap boost: the base counter resets every calendar month, so a boost with a
-- rolling day window would be re-spendable at each month boundary. A used-counter can't double-spend,
-- survives the boundary, and is auditable ("gifted 25, used 12, expires 15 Aug").
--
-- Two sources:
--   admin_manual  — an admin gifting a package from /admin/users/[id]; stacks freely.
--   welcome_bonus — the automatic promo fired the first time someone becomes a creator, on any of the
--                   four paths (application approved / free invite / paid invite / admin role change).
--                   One per user ever, enforced by a partial unique index so two paths can't
--                   double-gift and a re-grant after a demote+repromote can't farm it.
--
-- Service-served like the rest of the creator_* family: RLS on + a no_client_access policy; reads go
-- through the .NET API and the admin panel's service-role client.

create table if not exists public.creator_lottery_grants (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.users(id) on delete cascade,
  extra_lotteries  integer not null check (extra_lotteries >= 1 and extra_lotteries <= 10000),
  used_lotteries   integer not null default 0 check (used_lotteries >= 0),
  source           text not null check (source in ('admin_manual', 'welcome_bonus')),
  note             text,
  granted_by       uuid references public.users(id) on delete set null,
  expires_at       timestamptz not null,
  revoked_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint creator_lottery_grants_used_within_grant check (used_lotteries <= extra_lotteries)
);

comment on table public.creator_lottery_grants is
  'Bonus lotteries granted to a creator on top of their monthly plan cap. Spent only after the plan cap is exhausted; used_lotteries is the consumption counter. source=welcome_bonus is the automatic one-per-user promo, admin_manual is an admin gift.';
comment on column public.creator_lottery_grants.used_lotteries is
  'How many of extra_lotteries have been spent. Incremented at publish by SubscriptionService.EnsureCanCreateLotteryAsync once the base monthly cap is used up. Never decremented — a cancelled lottery does not refund a bonus unit.';
comment on column public.creator_lottery_grants.granted_by is
  'The admin who gifted it; NULL for the automatic welcome bonus (granted by the system).';

-- the hot path: "does this creator have a live grant with anything left?" (bonus read + consume)
create index if not exists creator_lottery_grants_live_idx
  on public.creator_lottery_grants (user_id, expires_at)
  where revoked_at is null;

-- one automatic welcome bonus per user, ever — the idempotency backstop shared by all four
-- creator-grant paths. Covers revoked/expired rows too: the promo is a one-time gift.
create unique index if not exists creator_lottery_grants_one_welcome_idx
  on public.creator_lottery_grants (user_id)
  where source = 'welcome_bonus';

alter table public.creator_lottery_grants enable row level security;

drop policy if exists no_client_access on public.creator_lottery_grants;
create policy no_client_access on public.creator_lottery_grants
  for all to anon, authenticated using (false) with check (false);

-- ── the automatic welcome bonus ──────────────────────────────────────────────
-- One shared implementation because four call sites in three languages fire it: the admin panel's
-- application-approve + role-change executors (webapp, service_role), the free-invite path
-- (.NET/Npgsql) and finalize_creator_invite_payment (SQL, paid invite).
--
-- Reads its own config from platform_settings.creator_welcome_bonus at call time, so an admin
-- toggling the promo off in /admin/creators takes effect immediately with no redeploy. Always
-- returns a reason instead of raising — a promo must never be able to fail a creator grant.
--
-- SECURITY INVOKER (the default): every caller is already service_role, postgres, or the owner of a
-- security-definer function, all of which bypass the no_client_access policy. Execute is revoked from
-- anon/authenticated below so it is not reachable over /rest/v1/rpc.

create or replace function public.grant_creator_welcome_bonus(p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_cfg     jsonb;
  v_extra   integer;
  v_days    integer;
  v_id      uuid;
  v_expires timestamptz;
begin
  select value into v_cfg from public.platform_settings where key = 'creator_welcome_bonus';

  if not coalesce((v_cfg->>'enabled')::boolean, false) then
    return jsonb_build_object('granted', false, 'reason', 'disabled');
  end if;

  v_extra := coalesce((v_cfg->>'extra_lotteries')::integer, 25);
  v_days  := coalesce((v_cfg->>'window_days')::integer, 30);
  if v_extra < 1 or v_days < 1 then
    return jsonb_build_object('granted', false, 'reason', 'misconfigured');
  end if;

  -- only ever gift lottery quota to someone who can actually host (mirrors the admin-panel rule)
  if not exists (
    select 1 from public.users
    where id = p_user_id and role in ('creator'::public.user_role, 'admin'::public.user_role)
  ) then
    return jsonb_build_object('granted', false, 'reason', 'not_creator');
  end if;

  v_expires := now() + make_interval(days => v_days);

  -- the partial unique index is the authority on "already had one" — no read-then-write race
  insert into public.creator_lottery_grants (user_id, extra_lotteries, source, note, expires_at)
  values (p_user_id, v_extra, 'welcome_bonus', 'Automatic new-creator welcome bonus', v_expires)
  on conflict do nothing
  returning id into v_id;

  if v_id is null then
    return jsonb_build_object('granted', false, 'reason', 'already_granted');
  end if;

  insert into public.notifications (user_id, type, title, body, data)
  values (
    p_user_id,
    'creator_bonus_granted'::public.notification_type,
    '🎁 Welcome gift: ' || v_extra || ' extra lotteries',
    'To celebrate you becoming a creator, we have added ' || v_extra ||
      ' bonus lotteries on top of your monthly plan. They are yours to use within the next ' || v_days || ' days.',
    jsonb_build_object(
      'grant_id', v_id, 'extra_lotteries', v_extra, 'expires_at', v_expires, 'source', 'welcome_bonus')
  );

  return jsonb_build_object('granted', true, 'grant_id', v_id, 'extra_lotteries', v_extra, 'expires_at', v_expires);
end;
$$;

comment on function public.grant_creator_welcome_bonus(uuid) is
  'Fires the automatic new-creator welcome bonus if platform_settings.creator_welcome_bonus is enabled. One per user ever. Returns {granted, reason|grant_id,...}; never raises, so a promo failure can never break a creator grant.';

revoke all on function public.grant_creator_welcome_bonus(uuid) from public;
revoke all on function public.grant_creator_welcome_bonus(uuid) from anon;
revoke all on function public.grant_creator_welcome_bonus(uuid) from authenticated;
grant execute on function public.grant_creator_welcome_bonus(uuid) to service_role;
