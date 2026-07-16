-- Creator lottery grants — the welcome-bonus policy blob.
--
-- Joins creator_intake / creator_invites / creator_application as a platform_settings jsonb config,
-- edited from /admin/creators ("Plans & policy" → Welcome bonus) through the creators.config gate.
--
-- Seeded DISABLED on purpose: this hands out real hosting quota to every new creator, so it starts
-- inert and Ramin flips it on from the panel when the promo is meant to run. The numbers below are
-- the defaults the panel shows and the fallbacks grant_creator_welcome_bonus() uses if a key is
-- missing — 25 extra lotteries (on top of the free starter cap of 5) usable within 30 days.

insert into public.platform_settings (key, value)
values (
  'creator_welcome_bonus',
  jsonb_build_object('enabled', false, 'extra_lotteries', 25, 'window_days', 30)
)
on conflict (key) do nothing;
