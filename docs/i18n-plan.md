# MY CLOVER — Internationalization (i18n) Plan

> 📍 **At-a-glance status + next-batch runbook → [i18n-status.md](./i18n-status.md)** (open that first when resuming).

**Status:** IN PROGRESS — Phases 0/1/2a/2b/2c done (en+fa). **Phase 2 COMPLETE** — every
user-facing page (public + dashboard + all behind-login: create, pro, profile, messages,
ChatDrawer, AccountTab, lottery detail + chart + comments) is localized (665 keys).
**Phase 6 IN PROGRESS — batch 1 (`ar`+`he`) SHIPPED** (session 34, 2026-06-07): both files
at 665 keys, `ENABLED_LOCALES=['en','fa','ar','he']`, Heebo wired for `he` (ar reuses
Vazirmatn), `[lang]`-keyed fonts in globals.css + auth.css; all gates green + live ar/he
login screenshots. **Batch 2 (`de`+`fr`) SHIPPED** (session 35): both at 665 keys,
`ENABLED_LOCALES` now 6 (en/fa/ar/he/de/fr), Latin → no font work; gates green + live de/fr
SSR check (switcher = 6 options). **Batch 3 (`it`+`ro`) SHIPPED** (session 36): both at 665 keys,
`ENABLED_LOCALES` now **8** (en/fa/ar/he/de/fr/it/ro); `it` tone informal «tu», `ro` polite
«dumneavoastră»; `ro` plural `one/few/other` + **`latin-ext` added to Geist subsets** (`ș ț ă î â`);
gates green (`i18n:check` 8×665 + clean `next build`). **Batch 4 (`tr`+`es`) SHIPPED** (session 37):
`vi` was **swapped out** — Geist has no `vietnamese` subset (verified in next font-data), so `es`
(Spanish, huge reach, pure Latin) was pulled forward in its place. `ENABLED_LOCALES` now **10**
(…/tr/es); `tr` tone «sen», `es` tone «tú»; both `one/other`; no font work (tr `latin-ext`, es `latin`);
gates green (`i18n:check` 9×665 + clean `next build`). **Batch 5 (`pt-BR`+`pt-PT`) SHIPPED** (session 38):
both at 665 keys, `ENABLED_LOCALES` now **12** (…/pt-BR/pt-PT); pt-BR informal «você», pt-PT formal/3rd-person
«você» (Ramin's call); both `one/other`; no font work (Geist `latin`); BR↔PT kept distinct by
spelling/vocab/grammar; gates green (`i18n:check` 11×665 + clean `next build`). **Batch 6 (`ru`+`uk`) SHIPPED**
(session 39): both at 665 keys, `ENABLED_LOCALES` now **14** (…/ru/uk); both formal (ru «вы», uk «ви»); **4-form
CLDR plural `one/few/many/other`**; **`'cyrillic'` added to Geist `subsets`** (no Noto); uk uses typographic
apostrophe `’`; gates green (`i18n:check` 13×665 + clean `next build` + formatjs ICU parse 0 errors).
**Batch 7 (`bg`+`el`) SHIPPED** (session 40): both at 665 keys, `ENABLED_LOCALES` now **16** (…/bg/el);
both formal (bg «Вие/Ви», el «εσείς/Σας»); both plural `one/other`; **bg Cyrillic → no font work** (Geist
`cyrillic`); **el Greek → new `Noto_Sans({subsets:['greek']})` loaded + `[lang="el"]` rules** in
globals.css/auth.css (Heebo pattern); el keeps «blockchain» Latin, bg «блокчейн»; gates green (`i18n:check`
15×665 + clean `next build` + ICU parse 10,784 strings × 16 locales = 0 errors + live `el`/`bg` SSR check).
**Batch 8 (`zh-CN`+`zh-SG`) SHIPPED** (session 41): both at 665 keys, `ENABLED_LOCALES` now **18** (…/zh-CN/zh-SG);
**Singapore (`zh-SG`) instead of Taiwan** (Ramin); both formal 您; plural `other`-only; **one `Noto_Sans_SC` (variable,
no weight, `subsets:['latin']`) covers both** Simplified variants + `[lang="zh-CN"]`/`[lang="zh-SG"]` rules; zh-SG uses
Singapore-standard vocab (资讯/讯息/设定/预设/搜寻/储存/提款); blockchain→区块链, on-chain→链上; gates green
(`i18n:check` 17×665 + clean `next build` + ICU parse 12,132 × 18 = 0 errors + live SSR).
**Batch 9 (`ja`+`ko`) SHIPPED** (session 42): both at 665 keys, `ENABLED_LOCALES` now **20** (…/ja/ko); each loaded its
own **variable** Noto family — `Noto_Sans_JP` (`--font-noto-jp`) + `Noto_Sans_KR` (`--font-noto-kr`), `subsets:['latin']`,
Kana/Kanji/Hangul via unicode-range, no weight (now 7 `<html>` font classes); ja ですます / ko 합니다체; plural `other`-only;
blockchain→ブロックチェーン/블록체인, on-chain→オンチェーン/온체인; Host & Creator collapsed to 主催者/주최자; gates green
(`i18n:check` 19×665 + clean `next build` + ICU parse 13,480 × 20 = 0 errors + live SSR).
**Batch 10 (`th`+`hi`) SHIPPED** (session 43): both at 665 keys, `ENABLED_LOCALES` now **22** (…/th/hi); th →
`Noto_Sans_Thai` (`subsets:['thai']`, `--font-noto-thai`) + hi → `Noto_Sans_Devanagari` (`subsets:['devanagari']`,
`--font-noto-deva`), **both variable with NAMED subsets** (unlike CJK → no unicode-range trick; now 9 `<html>` font
classes); th neutral-polite, hi formal आप; **th plural `other`-only, hi `one/other`**; blockchain→บล็อกเชน/ब्लॉकचेन,
on-chain→ออนเชน/ऑन-चेन; Host & Creator collapsed (ผู้จัด/आयोजक); gates green (`i18n:check` 21×665 + clean `next build`
+ ICU parse 14,828 × 22 = 0 errors + live SSR). **🏁 Phase 6 language rollout WRAPPED at `th`+`hi` per Ramin** —
`hy`/`ka`/`zh-TW`/`vi` deferred. Phase 3 (admin) is **DEFERRED at Ramin's request** (2026-06-07).

### ▶ Phase 6 checklist (per locale)
✅ **Batch 1 `ar`+`he` DONE** (session 34) — `ar` reused Vazirmatn, `he` added Heebo.
✅ **Batch 2 `de`+`fr` DONE** (session 35) — Latin, step 3 was a no-op (Geist).
✅ **Batch 3 `it`+`ro` DONE** (session 36) — Latin; `ro` needed `'latin-ext'` added to Geist `subsets` (`ș ț ă î â`) + `one/few/other` plural; `it` plain `latin`, `one/other`.
✅ **Batch 4 `tr`+`es` DONE** (session 37) — `vi` dropped (Geist has no `vietnamese` subset, confirmed in next font-data) and replaced by `es`; `tr` via `latin-ext`, `es` via `latin`, both `one/other`, no font work. **Discovery: Geist ships a `cyrillic` subset** → `ru`/`uk`/`bg` can reuse Geist later (no Noto).
✅ **Batch 5 `pt-BR`+`pt-PT` DONE** (session 38) — both Latin → Geist `latin`, no font work; `one/other`; pt-BR informal «você», pt-PT formal/3rd-person «você» (Ramin's call); two variants kept distinct by spelling (Prêmio/Prémio) + vocab (loteria/lotaria, saque/levantamento, usuário/utilizador…) + grammar (BR gerund vs PT «a+inf»; PT article+possessive).
✅ **Batch 6 `ru`+`uk` DONE** (session 39) — Cyrillic; **`'cyrillic'` added to Geist `subsets`** (now `['latin','latin-ext','cyrillic']`, no Noto); both formal (ru «вы», uk «ви»); **4-form CLDR plural `one/few/many/other`** on all 13 ICU plural strings (ru few==other; uk few=nom-plural, other=gen-singular); binary paired keys use genitive plural for `Other`; **uk apostrophe = typographic `’` (not ASCII `'`, ICU escape char)**; ICU-parse verified (0 errors).
✅ **Batch 7 `bg`+`el` DONE** (session 40) — bg Cyrillic → Geist `cyrillic` (no font work); **el Greek → `Noto_Sans({subsets:['greek']})` added to `layout.tsx` + `--font-noto-greek` var + `[lang="el"]` rules in globals.css/auth.css** (Heebo pattern, no explicit weight — variable font); both formal (bg «Вие», el «εσείς»); both plural `one/other`; el keeps «blockchain» Latin, bg «блокчейн»; gates green (i18n:check 15×665, build clean, ICU 0 errors, live SSR el/bg verified).
✅ **Batch 8 `zh-CN`+`zh-SG` DONE** (session 41) — **Singapore instead of Taiwan** (Ramin); both Simplified Chinese → one **`Noto_Sans_SC`** added to `layout.tsx` (`subsets:['latin']`, **variable → NO weight** — corrected the earlier "CJK needs weight" guess after checking font-data) + `--font-noto-sc` var + `[lang="zh-CN"]`/`[lang="zh-SG"]` rules in globals.css/auth.css; both formal 您; plural `other`-only; zh-SG = Singapore-standard vocab (资讯/讯息/设定/预设/搜寻/储存/提款) vs CN (信息/消息/设置/默认/搜索/保存/提现); blockchain→区块链, on-chain→链上 (USDT/TRON/TRC-20 stay Latin); gates green (i18n:check 17×665, build clean, ICU 12,132×18 = 0 errors, live SSR verified — html carries `noto_sans_sc`). zh-TW (Traditional) deferred.
✅ **Batch 9 `ja`+`ko` DONE** (session 42) — CJK; each loaded its own **variable** Noto family (`Noto_Sans_JP` → `--font-noto-jp`, `Noto_Sans_KR` → `--font-noto-kr`) in `layout.tsx` + `[lang="ja"]`/`[lang="ko"]` rules in globals.css/auth.css — same recipe as Noto Sans SC (`subsets:['latin']`, Kana/Kanji/Hangul via unicode-range, no weight; font-data confirmed variable); ja polite ですます / ko formal 합니다체; plural `other`-only (both); blockchain→ブロックチェーン/블록체인, on-chain→オンチェーン/온체인 (USDT/TRON/TRC-20 stay Latin); Host & Creator collapsed to one term (主催者/주최자); gates green (i18n:check 19×665, build clean, ICU 13,480×20 = 0 errors, live SSR verified — html carries `noto_sans_jp`/`noto_sans_kr`).
✅ **Batch 10 `th`+`hi` DONE** (session 43, **FINAL batch per Ramin**) — Thai + Hindi; each loaded its own **variable** Noto family with a **NAMED subset** (`Noto_Sans_Thai` `subsets:['thai']` → `--font-noto-thai`; `Noto_Sans_Devanagari` `subsets:['devanagari']` → `--font-noto-deva`) in `layout.tsx` (9 `<html>` font classes) + `[lang="th"]`/`[lang="hi"]` rules in globals.css/auth.css — unlike CJK these expose named subsets (no unicode-range trick; font-data confirmed variable, no weight); th neutral-polite (no gendered particles), hi formal आप; **th plural `other`-only, hi `one/other`** (`one`={0,1}); blockchain→บล็อกเชน/ब्लॉकचेन, on-chain→ออนเชน/ऑन-चेन; Host & Creator collapsed (ผู้จัด/आयोजक); gates green (i18n:check 21×665, build clean, ICU 14,828×22 = 0 errors, live SSR verified — html carries `noto_sans_thai`/`noto_sans_devanagari`).
**🏁 Language rollout WRAPPED at `th`+`hi` per Ramin.** Remaining `hy`+`ka` (Armenian + Georgian) + deferred `zh-TW` (Traditional Chinese) & `vi` (Vietnamese) are **deferred**; resume per the runbook in `docs/i18n-status.md` if reopened.
1. Copy `messages/en.json` → `messages/<code>.json` and translate **all 665 keys** (keep the
   glossary in `docs/i18n-glossary.md`; brand/USDT/TRON/MY CLOVER stay Latin; ICU plural
   branches must start with `#` so `i18n:check` passes — see "plural pitfall" in the memory).
2. Add `<code>` to `ENABLED_LOCALES` in `webapp/i18n/config.ts` (the switcher grows automatically).
3. **Font wiring for non-Latin scripts** (app is LTR-only; font is keyed on `lang`, NOT `dir`):
   add a `[lang="<code>"] body, [lang="<code>"] .lp, …` rule in `globals.css` (+ auth pages in
   `auth.css`). `ar`→Vazirmatn (already loaded for fa — reuse), `he`→**Heebo** (NOT yet loaded —
   add a `next/font` import in `app/layout.tsx` + CSS var like `--font-vazir`). CJK/Thai/etc.
   in later batches each need their Noto family loaded the same way.
4. Gate: `cd webapp && npm run i18n:check` (green) **and** `npm run build` (clean). Commit per batch.
**Created:** 2026-06-06 (session 32)
**Owner:** Ramin + Claude
**Scope:** `webapp/` **and its admin panel only**. The mobile app (`apps/mobile/`) and
backend services are **out of scope** for this initiative.

> ## ⚠️ DECISION (session 33, 2026-06-07): RTL layout DROPPED
> Full RTL **layout mirroring is cancelled** — it required too much UI rework. The app
> now renders **LTR-only** (`<html dir="ltr">` hardcoded in `app/layout.tsx`). RTL-script
> locales (**fa/ar/he**) are still fully **translated** and shown in their proper webfont
> (Vazirmatn, selected by `lang`, not `dir`); the browser's bidi algorithm renders the
> script correctly **inside** an otherwise-LTR layout — i.e. text is translated *in place*,
> with no mirroring. **Phase 5 below (RTL polish) is therefore obsolete** (only the
> optional native-digit decision may remain). **Do NOT reintroduce `dir="rtl"` or
> `[dir="rtl"]` CSS** without an explicit new decision from Ramin.

---

## 1. Goal

Make the webapp (public site + user dashboard + admin panel) fully multilingual with
**professional, safe, and highly readable translations** as the top priority. Quality of
translation matters more than speed.

## 2. Locked decisions

| Decision | Choice | Why |
|---|---|---|
| Library | **`next-intl`** | The de-facto standard for Next.js 16 App Router; works in both Server and Client Components; ICU MessageFormat for plurals/numbers. |
| Routing | **Cookie-based, no URL change** (next-intl *without* i18n routing) | App is mostly auth-gated. Keeps the `app/` folder structure intact — no moving 23 pages under `[locale]`. Lowest risk. |
| Spanish | **One unified `es`** (es-419) | Mexico / Colombia / Argentina collapse to one neutral Latin-American Spanish. Cleaner, fewer errors, simpler maintenance. |
| Source language | `en` (already in code) | Strings are extracted from existing English UI as the source of truth. |
| Build order | **Infra on `en` + `fa` first**, then languages 2-at-a-time | `fa` is the hardest case (RTL + non-Latin font), so proving it proves everything. |

## 3. Locale matrix — 25 locales (3 RTL, ~10 font families)

| Language (country) | Code | Dir | Script · Font |
|---|---|---|---|
| English | `en` | LTR | Latin · Geist |
| Deutsch (Germany) | `de` | LTR | Latin · Geist |
| Français (France) | `fr` | LTR | Latin · Geist |
| Italiano (Italy) | `it` | LTR | Latin · Geist |
| Română (Romania) | `ro` | LTR | Latin-ext · Geist |
| Türkçe (Turkey) | `tr` | LTR | Latin-ext · Geist |
| Tiếng Việt (Vietnam) | `vi` | LTR | Vietnamese · **needs dedicated font** (Geist lacks subset) |
| Português (Brazil) | `pt-BR` | LTR | Latin · Geist |
| Português (Portugal) | `pt-PT` | LTR | Latin · Geist |
| Español (LatAm, unified) | `es` | LTR | Latin · Geist |
| Русский (Russia) | `ru` | LTR | Cyrillic · Geist |
| Українська (Ukraine) | `uk` | LTR | Cyrillic · Geist |
| Български (Bulgaria) | `bg` | LTR | Cyrillic · Geist |
| Ελληνικά (Greece) | `el` | LTR | Greek · Noto Sans |
| العربية (Arabic) | `ar` | **RTL** | Arabic · Vazirmatn |
| فارسی (Persian) | `fa` | **RTL** | Arabic · Vazirmatn |
| עברית (Israel) | `he` | **RTL** | Hebrew · Heebo |
| 简体中文 (China) | `zh-CN` | LTR | CJK · Noto Sans SC |
| 繁體中文 (Taiwan) | `zh-TW` | LTR | CJK · Noto Sans TC |
| 日本語 (Japan) | `ja` | LTR | CJK · Noto Sans JP |
| 한국어 (Korea) | `ko` | LTR | CJK · Noto Sans KR |
| ไทย (Thailand) | `th` | LTR | Thai · Noto Sans Thai |
| हिन्दी (India) | `hi` | LTR | Devanagari · Noto Sans |
| Հայերեն (Armenia) | `hy` | LTR | Armenian · Noto Sans |
| ქართული (Georgia) | `ka` | LTR | Georgian · Noto Sans |

## 4. Translation Quality Charter (the priority — applies to every phase)

1. **Frozen glossary.** Each domain term has exactly ONE translation per language. Build
   before translating. Seed terms: ticket, draw, winner, prize, wallet, deposit,
   withdrawal, host/creator, referral, on-chain, subscription/pro, USDT, TRON.
2. **Tone & register.** Decide once per language. Persian = respectful-but-warm "شما".
   Brand voice: clear, confident, trustworthy.
3. **ICU MessageFormat.** No string concatenation. Proper plural rules per language
   (Arabic has 6 forms, Persian/English differ).
4. **Locale-aware formatting.** Dates / numbers / currency via `useFormatter`. Decision
   pending: native digits for fa/ar (۰۱۲۳) — yes/no.
5. **Meaningful keys + context.** Namespaced keys (`dashboard.wallet.empty`) + a
   description so translation is never blind. Disambiguate vague source strings (e.g.
   bare "Active").
6. **No hardcoding / no concatenation.** Interpolation only, so word order is free per
   language.
7. **Honest review loop.** `fa` reviewed by Ramin. Other languages translated
   professionally; any low-confidence string is flagged for native review — never
   presented as flawless when it isn't.
8. **Validation gates (automated).** Key-parity vs `en.json`, placeholder integrity, no
   English leakage, length/overflow check, RTL visual check.

### Confidence tiers (transparency)
- 🟢 High confidence (light review): de, fr, it, es, pt-BR, pt-PT, ru, uk, ar, fa, tr, ja, ko, zh-CN, zh-TW, el, he
- 🟡 Good, native review recommended: ro, bg, vi, th, hi, hy, ka

## 5. Phases

| Phase | Work | Deliverable |
|---|---|---|
| **0 — Foundation + live proof** | Install next-intl (cookie-based); dynamic `<html lang dir>`; provider; locale switcher; font wiring (Vazirmatn + Geist); key-parity script; pseudo-localization mode | `login` page fully working `en↔fa` with RTL — **Ramin approves before scaling** |
| **1 — Quality foundation** | Build glossary + tone guide; extract shared strings (nav, buttons, statuses like `statusStyle`/`txMeta`, toasts) into namespaces | The standard all later phases follow |
| **2 — User-facing pages** | Public (landing, lottery detail/share, login/register) + app (dashboard, create, lottery, profile, messages, pro) | Each page: extract → key → translate → validate → screenshot |
| **3 — Admin panel** | All `/admin/*` pages (last; internal-only) | Admin fully localized |
| **4 — Server-side & DB strings** | API route messages; **notifications (428 rows) migrated to key+params** so they render in the user's locale; metadata/SEO; wire Zod `fa` locale (free) | Server strings localized |
| **5 — RTL & formatting polish** | Mirror inline styles (`left/right` → logical `start/end`); flip icons/chevrons; ordinals (`placeLabel` 1st→اول); number/date/digit formatting; per-locale visual QA + overflow | Pixel-correct in all directions |
| **6 — Scale languages** | Add remaining languages 2-at-a-time, grouped by script, each through the validation gate + per-locale screenshot | All 25 locales live |

### Phase 6 batch order (paired by writing system)
Done: `ar+he` → `de+fr` → `it+ro` → `tr+es` (b4, `vi` swapped for `es`) → `pt-BR+pt-PT` (b5) → `ru+uk` (b6) → `bg+el` (b7) → `zh-CN+zh-SG` (b8, Singapore instead of Taiwan) → `ja+ko` (b9, CJK) → **`th+hi`** (b10, **final per Ramin**).
Remaining (all deferred — rollout wrapped at `th+hi`): `hy+ka`,
then **`vi`** (deferred — needs a dedicated Vietnamese font; Geist has no `vietnamese` subset).

## 6. Font loading strategy

~10 script families. Do **not** ship all fonts to every visitor. The root layout already
becomes dynamic (reads the locale cookie), so it selects the correct `next/font` per
locale and sets the matching `<body>` class + `<html dir>`. Latin/Cyrillic/Greek can share
Geist subsets; Arabic→Vazirmatn; Hebrew→Heebo; CJK→Noto Sans SC/TC/JP/KR; plus Thai,
Devanagari, Armenian, Georgian Noto families loaded only for their locales.

## 7. Guarantees

- No page ships with a missing key (script blocks it).
- No English leaks into a translated locale.
- Terminology is consistent app-wide (glossary).
- Plurals / dates / numbers are grammatically correct (ICU).
- Every low-confidence translation is flagged for review.
- End of each phase: validation green → update `.lotto_context.md` → commit.

## 8. Open items (decide before the relevant phase)
- Native digits for fa/ar (۰۱۲۳)? — needed by Phase 5.
- Default fallback locale when a key is missing (recommend: `en`).
- Should the admin panel be fully translated or English-only? (Currently: in scope / Phase 3.)
