-- Redesign P6 introduced the 'pro' treasury wallet role (Pro-income routing) and retired 'gas',
-- but the platform_wallets.role CHECK constraint was never migrated: it still allowed
-- ('platform_fee','gas','cold_external') and REJECTED 'pro'. So the admin "Generate new" Pro wallet
-- action violated the CHECK -> backend 500 -> the /admin/finance/settings page crashed
-- ("This page couldn't load"). Allow 'pro' and drop the obsolete 'gas' (no rows use it; gas fully
-- retired in P6).
alter table platform_wallets drop constraint if exists platform_wallets_role_check;
alter table platform_wallets add constraint platform_wallets_role_check
  check (role = any (array['platform_fee'::text, 'pro'::text, 'cold_external'::text]));
