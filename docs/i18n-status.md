# MY CLOVER — i18n Status & Resume Tracker

> **Open this first when resuming i18n.** At-a-glance "what's done / what's left" +
> the exact runbook for the next batch. Canonical plan = [i18n-plan.md](./i18n-plan.md);
> frozen terms = [i18n-glossary.md](./i18n-glossary.md). LTR-only — **never** add
> `dir="rtl"` / `[dir="rtl"]` (RTL layout was dropped; see plan banner).

**Last updated:** 2026-06-07 (session 40) · **Progress: 16 / 25 locales live (64%)** ·
**NEXT = Phase 6 batch 8 = `zh-CN` + `zh-TW`** (CJK → Noto Sans SC/TC, same font pattern as Greek) · `vi` deferred (Geist has no `vietnamese` subset)

---

## Per-locale status (all 25)

| Code | Language | Batch | Script · Font | Status |
|---|---|---|---|---|
| `en` | English | — (source of truth) | Latin · Geist | ✅ live |
| `fa` | Persian/Farsi | Phase 0/1/2 | Arabic · Vazirmatn | ✅ live |
| `ar` | Arabic | 6 · batch 1 | Arabic · Vazirmatn (reused) | ✅ live |
| `he` | Hebrew | 6 · batch 1 | Hebrew · Heebo | ✅ live |
| `de` | German | 6 · batch 2 | Latin · Geist | ✅ live |
| `fr` | French | 6 · batch 2 | Latin · Geist | ✅ live |
| `it` | Italian | 6 · batch 3 | Latin · Geist | ✅ live |
| `ro` | Romanian | 6 · batch 3 | Latin-ext · Geist | ✅ live |
| `tr` | Turkish | 6 · batch 4 | Latin-ext · Geist | ✅ live |
| `es` | Spanish (LatAm, unified) | 6 · batch 4 | Latin · Geist | ✅ live |
| `pt-BR` | Portuguese (Brazil) | 6 · batch 5 | Latin · Geist | ✅ live |
| `pt-PT` | Portuguese (Portugal) | 6 · batch 5 | Latin · Geist | ✅ live |
| `ru` | Russian | 6 · batch 6 | Cyrillic · Geist (`cyrillic` subset) | ✅ live |
| `uk` | Ukrainian | 6 · batch 6 | Cyrillic · Geist (`cyrillic` subset) | ✅ live |
| `bg` | Bulgarian | 6 · batch 7 | Cyrillic · Geist (`cyrillic` subset) | ✅ live |
| `el` | Greek | 6 · batch 7 | Greek · Noto Sans (`greek` subset) | ✅ live |
| `zh-CN` | Chinese (Simplified) | 6 · batch 8 | CJK · Noto Sans SC (load) | ⬜ **NEXT** |
| `zh-TW` | Chinese (Traditional) | 6 · batch 8 | CJK · Noto Sans TC (load) | ⬜ **NEXT** |
| `ja` | Japanese | 6 · batch 9 | CJK · Noto Sans JP (load) | ⬜ pending |
| `ko` | Korean | 6 · batch 9 | CJK · Noto Sans KR (load) | ⬜ pending |
| `th` | Thai | 6 · batch 10 | Thai · Noto Sans Thai (load) | ⬜ pending |
| `hi` | Hindi | 6 · batch 10 | Devanagari · Noto Sans (load) | ⬜ pending |
| `hy` | Armenian | 6 · batch 11 | Armenian · Noto Sans (load) | ⬜ pending |
| `ka` | Georgian | 6 · batch 11 | Georgian · Noto Sans (load) | ⬜ pending |
| `vi` | Vietnamese | 6 · batch 12 (deferred) | Vietnamese · dedicated font (Be Vietnam Pro / Noto) | ⬜ deferred |

Remaining batch order: **`zh-CN+zh-TW`** → `ja+ko` → `th+hi` → `hy+ka`. **`vi` deferred** (needs a dedicated Vietnamese webfont — Geist has no
`vietnamese` subset; fold into a later font-loading batch). (`es` pulled forward into batch 4; `pt-BR+pt-PT` shipped in batch 5; `ru+uk` in batch 6; `bg+el` in batch 7.)

---

## ✅ What's DONE

**Infrastructure (Phase 0/1):** `next-intl` cookie-based (`NEXT_LOCALE`, no URL change);
`webapp/i18n/config.ts` (25-locale meta + `ENABLED_LOCALES`); `webapp/i18n/request.ts`;
`app/layout.tsx` (dynamic `<html lang>`, **`dir="ltr"` hardcoded**, fonts Geist+Vazirmatn+Heebo+Noto-Sans-greek
as CSS vars); `components/LocaleSwitcher.tsx` (auto-grows from `ENABLED_LOCALES`);
`scripts/i18n-check.mjs` (`npm run i18n:check` — key parity + placeholder/tag gate).

**Content (Phase 2 — COMPLETE):** every user-facing page localized — **665 keys** across
namespaces `common`/`nav`/`header`/`status`/`tx`/`login`/`register`/`landing`/`dashboard`/
`lotteryCard`/`filter`/`createLottery`/`pro`/`profile`/`messages`/`account`/`lottery`/
`statsChart`/`comments`. Pages: landing, login, register, dashboard, create, pro,
u/[username], messages+ChatDrawer, AccountTab, lottery/[id]+chart+comments.

**Locales live (16):** `en`, `fa` (Phase 0–2); `ar`+`he` (batch 1, commit `defb1e1`);
`de`+`fr` (batch 2, commit `a90dd4d`); `it`+`ro` (batch 3); `tr`+`es` (batch 4, `vi` swapped out);
`pt-BR`+`pt-PT` (batch 5); `ru`+`uk` (batch 6); `bg`+`el` (batch 7). Committed to `master`
(earlier batches pushed to `origin/master`).

**Key decisions locked:** RTL layout DROPPED → LTR-only, translate-in-place, font keyed on
`lang` not `dir`. Brand/USDT/TRON/TRC-20 stay Latin. Western digits (for now). Arrows not
flipped for new locales (LTR). Per-language tone frozen in the glossary (fa شما / de du /
fr vous). Pro plan name: ar «برو», he «פרו», de/fr/it/ro "Pro". **it tone = informal «tu», ro tone = polite «dumneavoastră».** **ro required `latin-ext` added to Geist subsets** (`ș ț ă î â`); it fine with `latin`. **ro plural = `one/few/other`** (3-form CLDR; `other` uses «de»); it plural = `one/other`.
Batch 4: **tr tone «sen» (informal), es tone «tú» (informal)** — both modern app norm; tr `one/other`
(Turkish noun unchanged after numbers → identical branches), es `one/other`; both covered by existing Geist
(tr `latin-ext`, es `latin`) — no font work. **Geist also ships a `cyrillic` subset** (verified) → ru/uk/bg
reuse Geist later. **`vi` dropped from batch 4** (Geist lacks `vietnamese` subset → deferred).
Batch 6: **ru/uk both formal (вы/ви), 4-form CLDR plural**, `'cyrillic'` added to Geist subsets.
Batch 7: **bg/el both formal (bg «Вие/Ви», el «εσείς/Σας»), 2-form `one/other`**; bg reuses Geist `cyrillic`;
**el loaded its own Noto Sans (`greek`)** — Geist has no greek subset; el keeps «blockchain» Latin, bg «блокчейн».

---

## ⬜ What's REMAINING

**Phase 6 — 9 locales left** (batches 8–11 above + deferred `vi`). Each: copy `en.json` → `<code>.json`,
translate 665 keys per glossary, add to `ENABLED_LOCALES`, wire font only if non-Latin,
run gates, commit + push per batch.

**Later phases (after languages, separate from batches):**
- **Phase 3 — Admin panel** (`app/(admin)/admin/*`): all admin pages. **DEFERRED at Ramin's
  request** until more languages ship.
- **Phase 4 — Server-side & DB strings:** API route messages; **notifications (~428 rows)
  migrated to key+params** so they render per-locale; metadata/SEO; wire Zod `fa` locale.
- ~~**Phase 5 — RTL polish**~~ **OBSOLETE** (RTL dropped). Only the optional native-digit
  decision (fa/ar ۰۱۲۳) may remain.

---

## ✅ batch 6 DONE (ru + uk) — session 39

Shipped `messages/ru.json` + `uk.json` (665 keys each, in sync). **Cyrillic → added `'cyrillic'` to the Geist
`subsets`** in `app/layout.tsx` (now `['latin','latin-ext','cyrillic']`) — no Noto, no `[lang]` rule (Geist is
body default). **Tone (frozen): both formal — ru «вы», uk «ви»** (Ramin's call; 2nd-person-plural imperatives:
ru Войдите/Создайте, uk Увійдіть/Створіть). **Plurals = CLDR 4-form `one/few/many/other`** for all 13 ICU
plural strings (ru: few==other==genitive-singular; uk: few=nominative-plural, other=genitive-singular). The
binary paired keys (`inPlay/total/wins` `One`/`Other`, picked in JS by `===1`) use genitive plural for `Other`.
**uk apostrophe = typographic `’` (U+2019), NOT ASCII `'`** (ASCII `'` is ICU's escape char). on-chain stays
Latin; blockchain→блокчейн. Gates green: `i18n:check` (13×665) + `next build` clean + **formatjs ICU parse of
674 strings × 5 locales = 0 errors**.

---

## ✅ batch 7 DONE (bg + el) — session 40

Shipped `messages/bg.json` + `el.json` (665 keys each, in sync). **Tone (frozen): both formal** — bg «Вие/Ви»
(polite-plural imperatives: Влезте/Създайте/Запазете), el πληθυντικός ευγενείας «εσείς/Σας» (Συνδεθείτε/
Δημιουργήστε; verbal nouns for compact buttons: Αποθήκευση/Διαγραφή/Αντιγραφή). **Plurals = 2-form CLDR
`one/other`** (much simpler than ru/uk's 4-form; every branch starts with `#`). **bg Cyrillic → zero font work**
(reuses the Geist `cyrillic` subset added in batch 6). **el Greek → new webfont:**
`Noto_Sans({ subsets: ['greek'], variable: '--font-noto-greek', display: 'swap' })` added to `app/layout.tsx`
(4th font on `<html>`; **no explicit weight needed — Noto Sans is a variable font**, like Heebo/Geist) + a
`[lang="el"]` body/`.lp` rule in `globals.css` and `.au*`/`em` rules in `auth.css` — exactly the Heebo pattern.
**Loanword: el keeps «blockchain» Latin** (standard in Greek crypto writing); bg → «блокчейн». Greek question
mark «;». Gates green: `i18n:check` (15×665) + `next build` clean (27 pages) + **formatjs ICU-parse 10,784
strings × 16 locales = 0 errors** + **live `next start` :3100 SSR check** — `/login` + landing render Greek &
Bulgarian; `<html lang="el">` carries 4 font classes incl. `noto_sans`; Greek text «Καλώς»/«Κωδικός» confirmed
(not a system fallback); `<html lang="bg">` renders «Вход»/«Добре дошли»/«Парола».

---

## ▶ NEXT SESSION RUNBOOK — add `zh-CN` + `zh-TW` (batch 8)

> **The font pattern is now proven.** Greek (batch 7) wired Noto Sans exactly like Heebo for `he`.
> **zh-CN + zh-TW just repeat that recipe** with two CJK Noto families. Translation is the bulk of the work;
> the font wiring is mechanical (copy the `el` edits). **One CJK gotcha:** CJK Noto fonts are **not variable**,
> so they **require an explicit `weight` array** (unlike Greek/Heebo which omit it).

1. `cd webapp`. Copy `messages/en.json` → `messages/zh-CN.json` and `messages/zh-TW.json`. Translate **all 665
   keys** per the glossary; keep `{vars}` and `<em>/<b>/<accent>/<br></br>` exactly; brand/USDT/TRON/`on-chain`/
   `blockchain` stay Latin (CJK keeps the Latin tech terms). **zh-CN = Simplified, zh-TW = Traditional** —
   genuinely distinct Hanzi **and** vocabulary (e.g. 网络/網路, 钱包/錢包, 用户/使用者, 视频/影片); do NOT just
   convert characters — translate each variant natively.
2. **Plurals:** Chinese has **one CLDR category → `other` only**. Each ICU plural still needs an `other` branch
   (`{count, plural, other {# …}}`), branch starting with `#`. No measure words inside `#`.
3. **Tone:** Chinese UI is register-neutral (no T/V split). Use 您 (formal "you") to match the formal precedent
   (ru/uk/bg/el formal) — or plain 你 if Ramin prefers casual. **Ask Ramin and freeze in `i18n-glossary.md`.**
4. Add `'zh-CN','zh-TW'` to `ENABLED_LOCALES` in `webapp/i18n/config.ts`.
5. **Fonts — two new Noto families (copy the `el`/Heebo recipe exactly):**
   - **a. `app/layout.tsx`** — import + consts + html class vars:
     ```ts
     import { Geist, Vazirmatn, Heebo, Noto_Sans, Noto_Sans_SC, Noto_Sans_TC } from 'next/font/google'
     // CJK Noto fonts are NOT variable → an explicit weight array is REQUIRED.
     const notoSC = Noto_Sans_SC({ subsets: ['latin'], variable: '--font-noto-sc', display: 'swap', weight: ['400','500','700'] })
     const notoTC = Noto_Sans_TC({ subsets: ['latin'], variable: '--font-noto-tc', display: 'swap', weight: ['400','500','700'] })
     // …append ${notoSC.variable} ${notoTC.variable} to the <html className> list
     ```
     (The huge `chinese-simplified`/`chinese-traditional` ranges aren't selectable `subsets`; `['latin']`
     lets `next/font` pull the CJK glyph range automatically. If the build complains about a subset, drop it.)
   - **b. `app/globals.css`** — right after the `[lang="el"]` rules:
     ```css
     [lang="zh-CN"] body { font-family: var(--font-noto-sc), 'Noto Sans SC', system-ui, sans-serif; }
     [lang="zh-CN"] .lp, [lang="zh-CN"] .lp * { font-family: var(--font-noto-sc), 'Noto Sans SC', sans-serif !important; }
     [lang="zh-TW"] body { font-family: var(--font-noto-tc), 'Noto Sans TC', system-ui, sans-serif; }
     [lang="zh-TW"] .lp, [lang="zh-TW"] .lp * { font-family: var(--font-noto-tc), 'Noto Sans TC', sans-serif !important; }
     ```
   - **c. `app/(auth)/auth.css`** — right after the `[lang="el"]` block, the matching
     `[lang="zh-CN"] .au, …` / `[lang="zh-TW"] .au, …` rules (+ `em { font-style:normal }`).
6. Gates: `npm run i18n:check` (green, 17×665) + `npm run build` (clean) + the formatjs ICU-parse one-liner
   (see batch 6/7). **Do a live `next start` SSR check for both** — confirm Hanzi renders in Noto SC/TC (not
   a tofu/□ fallback) on `/login` and the landing page.
7. Update `.lotto_context.md`, this file, `i18n-plan.md`, `i18n-glossary.md` (zh terms),
   memory `i18n-initiative`. Commit per batch (push if Ramin asks).

**Seed terms to freeze while translating (zh-CN ↔ zh-TW, confirm with a native eye):**
| EN | 简体中文 (zh-CN) | 繁體中文 (zh-TW) |
|---|---|---|
| Lottery | 彩票 / 抽奖 | 彩票 / 抽獎 |
| Ticket | 彩票 / 票 | 彩券 / 票 |
| Winner | 中奖者 | 中獎者 |
| Prize / Prize Pool | 奖品 / 奖池 | 獎品 / 獎池 |
| Wallet | 钱包 | 錢包 |
| Balance | 余额 | 餘額 |
| Deposit / Withdrawal | 存款 / 提现 | 存款 / 提領 |
| Host / Creator | 主办方 / 创建者 | 主辦方 / 創建者 |
| Subscription | 订阅 | 訂閱 |
| Account / Dashboard | 账户 / 仪表板 | 帳戶 / 儀表板 |

**After zh-CN/zh-TW:** `ja+ko` → `th+hi` → `hy+ka` (each non-Latin loads its own Noto family, same recipe as
Greek/CJK). **`vi` still pending a dedicated Vietnamese font** (Be Vietnam Pro / Noto Sans `vietnamese`).

---

## ⚠ Carry-forward caveats / open items
- **Romanian (batch 3) — ✅ DONE (session 36):** `latin-ext` added to Geist subsets + `one/few/other` plural shipped.
- **Turkish (batch 4) — ✅ DONE (session 37):** covered by Geist `latin-ext`; `one/other` (Turkish noun
  unchanged after numbers → branches identical; mind dotless `ı` / `İ` casing). Tone informal «sen».
- **Spanish (batch 4) — ✅ DONE (session 37):** `es` pulled forward to replace `vi`; Geist `latin`; tone informal «tú».
- **Portuguese (batch 5) — ✅ DONE (session 38):** pt-BR informal «você» + pt-PT formal/3rd-person «você»
  (Ramin's call); both Geist `latin`, no font work; `one/other`. Two variants kept genuinely distinct by
  **spelling** (Prêmio/Prémio, gênero/género), **vocab** (loteria/lotaria, saque/levantamento,
  usuário/utilizador, hospedar/alojar, compartilhar/partilhar, senha/palavra-passe, recursos/funcionalidades,
  baixar/transferir…), and **grammar** (BR gerund «Carregando…» vs PT «a+inf» «A carregar…»; PT
  article+possessive «a sua conta», «para si/lhe»).
- **Russian + Ukrainian (batch 6) — ✅ DONE (session 39):** both formal (ru «вы», uk «ви»); **`'cyrillic'`
  added to Geist `subsets`** (no Noto); **4-form CLDR plural `one/few/many/other`** on all 13 ICU plural strings;
  binary paired keys use genitive plural for `Other`; **uk uses typographic apostrophe `’` not ASCII `'`** (ICU
  escape char). ICU-parse verified (0 errors).
- **Bulgarian + Greek (batch 7) — ✅ DONE (session 40):** both formal (bg «Вие/Ви», el «εσείς/Σας»); both 2-form
  `one/other`. **bg reused the Geist `cyrillic` subset → zero font work.** **el loaded its own
  `Noto_Sans({subsets:['greek']})`** + `--font-noto-greek` var + `[lang="el"]` rules (globals.css + auth.css),
  the Heebo pattern (variable font → no weight). el keeps «blockchain» Latin; bg «блокчейн». Greek `;` question
  mark. ICU-parse 10,784 strings × 16 locales = 0 errors; live SSR el/bg verified.
- **Vietnamese — ⛔ DEFERRED (session 37):** confirmed Geist has **no `vietnamese` subset** (only
  cyrillic/latin/latin-ext via next font-data), so stacked tone marks fall back to a system font. Needs a
  dedicated vi font (Be Vietnam Pro / Noto Sans `vietnamese`) keyed by `[lang="vi"]` before shipping.
- **Cyrillic + Greek DONE:** `'cyrillic'` is in the Geist `subsets` (ru/uk/bg, zero font work). **Greek loaded
  Noto Sans (greek)** with a `[lang="el"]` rule — the proven template for every remaining non-Latin script.
- **CJK/Thai/Devanagari/Armenian/Georgian (batches 8–11):** each needs its **Noto family**
  loaded in `layout.tsx` (`next/font` import + CSS var + `[lang]` rule) — same pattern as Heebo/Greek.
  **CJK (zh/ja/ko) Noto fonts need an explicit `weight` array** (not variable, unlike Greek/Heebo).
- **Ordinals:** `placeLabel` (lottery place 1st/2nd/…) is implemented only for `en`+`fa`; other
  locales fall back to the English-style ordinal in `placeN`/`wonPlace`. Minor; revisit if needed.
- **Native digits** for fa/ar (۰۱۲۳) still deferred.
- **`i18n-check.mjs` plural pitfall:** its var-regex counts the first word after `{` in a plural
  branch as a variable — start branches with `#` or a non-Latin word (Latin letters are `\w`).
