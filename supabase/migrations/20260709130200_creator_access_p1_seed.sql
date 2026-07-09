-- Creator Access (Phase 1) — config + plan catalog seed + grandfathering.
-- All values are tunable from the admin panel later (P6). Idempotent.
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.

-- ── tunable config in platform_settings (jsonb) ──────────────────────────────
insert into public.platform_settings (key, value) values
  ('creator_intake',
   '{"mode":"open","weekly_approval_cap":50,"min_followers":50000}'::jsonb),
  ('creator_invites',
   '{"monthly_quota":5,"established_min_days":7,"established_min_lotteries":1,"paid_platform_fee_percent":0,"invite_expiry_days":7}'::jsonb),
  ('creator_application',
   '{"code_ttl_days":14,"must_stay_posted_days":7}'::jsonb)
on conflict (key) do nothing;

-- ── plan catalog (USD sticker; charged in live-rate TRX at purchase) ─────────
-- starter = the free base every creator gets (not purchasable). unlimited cap = NULL.
insert into public.creator_plans
  (code, name, monthly_lottery_cap, price_usd_monthly, yearly_discount_percent, sort_order, is_active, is_purchasable)
values
  ('starter',   'Starter',   5,    0,  0,  0, true, false),
  ('p50',       'Growth',    50,   20, 20, 1, true, true),
  ('p200',      'Pro',       200,  35, 20, 2, true, true),
  ('p500',      'Elite',     500,  50, 20, 3, true, true),
  ('unlimited', 'Unlimited', null, 85, 30, 4, true, true)
on conflict (code) do nothing;

-- ── grandfather existing creators ────────────────────────────────────────────
-- Everyone who is already role='creator' (many were auto-promoted for free under the
-- old open policy) keeps their access on the free starter cap. Only NEW users must go
-- through the gate. Non-destructive; stamps provenance only.
update public.users
  set creator_source = 'legacy'
  where role = 'creator' and creator_source is null;
