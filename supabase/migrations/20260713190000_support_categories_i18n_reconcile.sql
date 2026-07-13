-- Phase 5: reconcile the 3 seeded support-category localizations so their
-- "lottery" and "creator" terms match the live app's actual terminology.
--
-- The Phase-2 seed (20260713170000) used best-effort drafts for the 20
-- non-en/fa locales; five drifted from the terms the app itself uses:
--   fa : لاتاری  -> قرعه‌کشی   and  کریتور -> سازنده   (glossary explicitly
--        freezes قرعه‌کشی/سازنده; the app uses لاتاری/کریتور 0x)
--   ko : 복권 -> 추첨            (nav + app use 추첨 for "lottery")
--   ru : креатор -> Создатель   (creatorAccess uses «Создатель»)
--   tr : İçerik Üretici -> Yaratıcı  (creatorAccess.title = «Yaratıcı ol»)
--   uk : креатор -> Творець     (creatorAccess uses «Творець»)
-- All other 15 locales already match the app and are left untouched. Each fix
-- is a surgical jsonb_set on just the affected language key.

-- fa — Lottery = قرعه‌کشی (NOT لاتاری); "draws" stays قرعه‌کشی
update public.support_categories
set name_i18n        = jsonb_set(name_i18n,        '{fa}', '"قرعه‌کشی‌ها و مشارکت"'),
    description_i18n = jsonb_set(description_i18n, '{fa}', '"خرید بلیت، شرکت در قرعه‌کشی‌ها، قرعه‌کشی و جوایز"')
where slug = 'lotteries';

-- fa — Creator = سازنده (NOT کریتور); Host lotteries = میزبانی قرعه‌کشی
update public.support_categories
set name_i18n        = jsonb_set(name_i18n,        '{fa}', '"دعوت‌نامه‌ها و سازندگان"'),
    description_i18n = jsonb_set(description_i18n, '{fa}', '"دسترسی سازنده، دعوت‌نامه‌ها و میزبانی قرعه‌کشی"')
where slug = 'creators';

-- ko — Lottery = 추첨 (NOT 복권), in both the lotteries category and the
-- creators-category description ("hosting lotteries" = 추첨 개최)
update public.support_categories
set name_i18n        = jsonb_set(name_i18n,        '{ko}', '"추첨 및 참여"'),
    description_i18n = jsonb_set(description_i18n, '{ko}', '"티켓 구매, 추첨 참여, 추첨 및 상품"')
where slug = 'lotteries';

update public.support_categories
set description_i18n = jsonb_set(description_i18n, '{ko}', '"크리에이터 액세스, 초대, 추첨 개최"')
where slug = 'creators';

-- ru — Creator = Создатель (NOT креатор)
update public.support_categories
set name_i18n        = jsonb_set(name_i18n,        '{ru}', '"Приглашения и создатели"'),
    description_i18n = jsonb_set(description_i18n, '{ru}', '"Доступ создателя, приглашения и проведение лотерей"')
where slug = 'creators';

-- tr — Creator = Yaratıcı (matches creatorAccess) (NOT İçerik Üretici)
update public.support_categories
set name_i18n        = jsonb_set(name_i18n,        '{tr}', '"Davetler ve Yaratıcılar"'),
    description_i18n = jsonb_set(description_i18n, '{tr}', '"Yaratıcı erişimi, davetler ve çekiliş düzenleme"')
where slug = 'creators';

-- uk — Creator = Творець (NOT креатор)
update public.support_categories
set name_i18n        = jsonb_set(name_i18n,        '{uk}', '"Запрошення та творці"'),
    description_i18n = jsonb_set(description_i18n, '{uk}', '"Доступ творця, запрошення та проведення лотерей"')
where slug = 'creators';
