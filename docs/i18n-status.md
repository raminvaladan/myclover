# MY CLOVER — i18n Status & Resume Tracker

> **Open this first when resuming i18n.** At-a-glance "what's done / what's left" +
> the exact runbook for the next batch. Canonical plan = [i18n-plan.md](./i18n-plan.md);
> frozen terms = [i18n-glossary.md](./i18n-glossary.md). LTR-only — **never** add
> `dir="rtl"` / `[dir="rtl"]` (RTL layout was dropped; see plan banner).

**Last updated:** 2026-06-07 (session 43) · **Progress: 22 / 26 locales live (85%)** ·
**Phase 6 language rollout WRAPPED at `th`+`hi` (batch 10) per Ramin** — the 4 remaining (`hy`, `ka`, `zh-TW`, `vi`) are deferred; resume runbook below if/when more are wanted.

> **2026-07-09 — Live Glass Draw namespaces fanned out:** the `liveDraw` (36 keys) + `verify` (44 keys)
> namespaces (added by the Live Glass Draw initiative, en+fa real / 20 en-placeholder) were translated into
> all 20 remaining live locales (Phase 7 of that initiative). Gates green: `i18n:check` (now **821 keys** ×
> 21 locales) + formatjs ICU-parse (1,760 strings, 0 errors) + `next build`. Per-glossary tone/terms;
> CJK/Thai/Deva localize blockchain/on-chain, alphabetic locales keep them Latin; SHA-256/TRON/TRC-20/the
> file path stay Latin. The **admin control room stays English** (like the rest of `/admin`). Key count grew
> 665 → 821 (the extra 156 = other namespaces added since session 43 + liveDraw/verify).

---

## Per-locale status (all 26)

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
| `zh-CN` | Chinese (Simplified, China) | 6 · batch 8 | CJK · Noto Sans SC | ✅ live |
| `zh-SG` | Chinese (Simplified, Singapore) | 6 · batch 8 | CJK · Noto Sans SC (reused) | ✅ live |
| `zh-TW` | Chinese (Traditional) | 6 · deferred | CJK · Noto Sans TC (load) | ⬜ deferred (swapped for `zh-SG`) |
| `ja` | Japanese | 6 · batch 9 | CJK · Noto Sans JP | ✅ live |
| `ko` | Korean | 6 · batch 9 | CJK · Noto Sans KR | ✅ live |
| `th` | Thai | 6 · batch 10 | Thai · Noto Sans Thai | ✅ live |
| `hi` | Hindi | 6 · batch 10 | Devanagari · Noto Sans Devanagari | ✅ live |
| `hy` | Armenian | 6 · (deferred) | Armenian · Noto Sans (load) | ⬜ deferred |
| `ka` | Georgian | 6 · (deferred) | Georgian · Noto Sans (load) | ⬜ deferred |
| `vi` | Vietnamese | 6 · (deferred) | Vietnamese · dedicated font (Be Vietnam Pro / Noto) | ⬜ deferred |

Remaining (all deferred — rollout wrapped at `th+hi` per Ramin): `hy+ka` (Armenian + Georgian). **`zh-TW` (Traditional) deferred** — swapped for `zh-SG`
(Singapore) in batch 8 at Ramin's request; fold into a later batch. **`vi` deferred** (Geist has no `vietnamese`
subset). (`es` pulled forward into batch 4; `pt-BR+pt-PT` b5; `ru+uk` b6; `bg+el` b7; `zh-CN+zh-SG` b8.)

---

## ✅ What's DONE

**Infrastructure (Phase 0/1):** `next-intl` cookie-based (`NEXT_LOCALE`, no URL change);
`webapp/i18n/config.ts` (26-locale meta + `ENABLED_LOCALES`); `webapp/i18n/request.ts`;
`app/layout.tsx` (dynamic `<html lang>`, **`dir="ltr"` hardcoded**, fonts Geist+Vazirmatn+Heebo+Noto-Sans-greek+Noto-Sans-SC
as CSS vars); `components/LocaleSwitcher.tsx` (auto-grows from `ENABLED_LOCALES`);
`scripts/i18n-check.mjs` (`npm run i18n:check` — key parity + placeholder/tag gate).

**Content (Phase 2 — COMPLETE):** every user-facing page localized — **665 keys** across
namespaces `common`/`nav`/`header`/`status`/`tx`/`login`/`register`/`landing`/`dashboard`/
`lotteryCard`/`filter`/`createLottery`/`pro`/`profile`/`messages`/`account`/`lottery`/
`statsChart`/`comments`. Pages: landing, login, register, dashboard, create, pro,
u/[username], messages+ChatDrawer, AccountTab, lottery/[id]+chart+comments.

**Locales live (22):** `en`, `fa` (Phase 0–2); `ar`+`he` (batch 1, commit `defb1e1`);
`de`+`fr` (batch 2, commit `a90dd4d`); `it`+`ro` (batch 3); `tr`+`es` (batch 4, `vi` swapped out);
`pt-BR`+`pt-PT` (batch 5); `ru`+`uk` (batch 6); `bg`+`el` (batch 7); `zh-CN`+`zh-SG` (batch 8,
Singapore in place of Taiwan); `ja`+`ko` (batch 9, CJK); `th`+`hi` (batch 10 — **final batch per Ramin**).
Committed to `master` (earlier batches pushed to `origin/master`).

**Key decisions locked:** RTL layout DROPPED → LTR-only, translate-in-place, font keyed on
`lang` not `dir`. Brand/USDT/TRON/TRC-20 stay Latin. Western digits (for now). Arrows not
flipped for new locales (LTR). Per-language tone frozen in the glossary (fa شما / de du /
fr vous). Pro plan name: ar «برو», he «פרו», de/fr/it/ro "Pro". **it tone = informal «tu», ro tone = polite «dumneavoastră».** **ro required `latin-ext` added to Geist subsets** (`ș ț ă î â`); it fine with `latin`. **ro plural = `one/few/other`** (3-form CLDR; `other` uses «de»); it plural = `one/other`.
Batch 4: **tr tone «sen» (informal), es tone «tú» (informal)**; both covered by existing Geist — no font work.
**Geist also ships a `cyrillic` subset** (verified) → ru/uk/bg reuse Geist. **`vi` dropped from batch 4** (Geist lacks `vietnamese` subset → deferred).
Batch 6: **ru/uk both formal (вы/ви), 4-form CLDR plural**, `'cyrillic'` added to Geist subsets.
Batch 7: **bg/el both formal (bg «Вие/Ви», el «εσείς/Σας»), 2-form `one/other`**; bg reuses Geist `cyrillic`;
**el loaded its own Noto Sans (`greek`)** — Geist has no greek subset; el keeps «blockchain» Latin, bg «блокчейн».
Batch 8: **zh-CN + zh-SG both formal (您); plural `other`-only**; **Singapore (`zh-SG`) chosen instead of Taiwan**
(Ramin) — both Simplified → one **Noto Sans SC** (variable, no weight) covers both; zh-SG distinguished by
Singapore-standard vocab (资讯/讯息/设定/预设/搜寻/储存/提款 vs Mainland 信息/消息/设置/默认/搜索/保存/提现) on
Simplified chars (+ Mainland 网络); **blockchain→区块链, on-chain→链上** (Chinese localizes these; USDT/TRON/TRC-20
stay Latin). zh-TW (Traditional) deferred.

---

## ⬜ What's REMAINING

**Phase 6 — rollout WRAPPED at `th`+`hi` per Ramin; 4 locales deferred** (`hy`/`ka` + `zh-TW` & `vi`). If resumed, each: copy
`en.json` → `<code>.json`, translate 665 keys per glossary, add to `ENABLED_LOCALES`, wire font only if
non-Latin, run gates, commit + push per batch.

**Later phases (after languages, separate from batches):**
- **Phase 3 — Admin panel** (`app/(admin)/admin/*`): all admin pages. **DEFERRED at Ramin's
  request** until more languages ship.
- **Phase 4 — Server-side & DB strings:** API route messages; **notifications (~428 rows)
  migrated to key+params** so they render per-locale; metadata/SEO; wire Zod `fa` locale.
- ~~**Phase 5 — RTL polish**~~ **OBSOLETE** (RTL dropped). Only the optional native-digit
  decision (fa/ar ۰۱۲۳) may remain.

---

## ✅ batch 7 DONE (bg + el) — session 40

Shipped `messages/bg.json` + `el.json` (665 keys each). **Both formal** — bg «Вие/Ви», el πληθυντικός ευγενείας
«εσείς/Σας». **Plurals = 2-form `one/other`**. **bg Cyrillic → zero font work** (Geist `cyrillic`). **el Greek →
new `Noto_Sans({ subsets: ['greek'], variable: '--font-noto-greek' })`** in `layout.tsx` + `[lang="el"]` rules in
`globals.css`/`auth.css` (Heebo pattern, variable font → no weight). **el keeps «blockchain» Latin**; bg «блокчейн».
Gates: `i18n:check` (15×665) + clean `next build` + ICU-parse 10,784×16 = 0 errors + live SSR el/bg verified.

---

## ✅ batch 8 DONE (zh-CN + zh-SG) — session 41

Shipped `messages/zh-CN.json` + `zh-SG.json` (665 keys each, in sync). **Singapore (`zh-SG`) chosen instead of
Taiwan** (Ramin's call) — so this batch is **two Simplified-Chinese variants**, not Simplified+Traditional.
**One font for both:** `Noto_Sans_SC({ subsets: ['latin'], variable: '--font-noto-sc', display: 'swap' })` in
`app/layout.tsx` (5th `<html>` font) + `[lang="zh-CN"]`/`[lang="zh-SG"]` rules in `globals.css` (body + `.lp`) and
`auth.css`. **Font finding (verify-fonts-FIRST):** font-data shows Noto Sans SC IS a **variable** font (weights
include `variable`, axis `wght`) → **no explicit `weight` needed** (this corrected the batch-7 runbook's wrong
guess that CJK Noto needs weight); its `subsets` are `cyrillic/latin/latin-ext/vietnamese` (no named CJK subset)
→ `['latin']` + the Hanzi load via unicode-range. **Tone: formal 您** (matches ru/uk/bg/el). **Plural = `other`
only** (Chinese has 1 CLDR category; every branch starts with `#`). **zh-CN = Mainland standard; zh-SG = Singapore
Standard Mandarin** — Simplified chars + Mainland 网络, but TW/SG-aligned vocab where it genuinely differs:
**资讯/讯息/设定/预设/搜寻/储存/提款** (vs CN **信息/消息/设置/默认/搜索/保存/提现**) — ~35 SG-distinct vs ~32
CN-distinct occurrences. **Crypto terms localized for CJK:** blockchain→区块链, on-chain→链上 (unlike alphabetic
locales which keep them Latin); USDT/TRON/TRC-20/Pro/Gas/Tronscan stay Latin. Terms: Lottery→抽奖, Ticket→彩票,
Winner→中奖者, Prize→奖金, Prize Pool→奖池, Wallet→钱包, Deposit→充值. Gates green: `i18n:check` (17×665) +
`next build` clean (27 pages) + **formatjs ICU-parse 12,132 strings × 18 locales = 0 errors** + **live `next start`
:3100 SSR check** — `/login`+landing render Hanzi; `<html lang="zh-CN">` carries **5 font classes incl.
`noto_sans_sc`**; 欢迎/密码/举办/抽奖/区块链 confirmed (not tofu). **`zh-TW` (Traditional) deferred** to a later batch.

---

## ✅ batch 9 DONE (ja + ko) — session 42

Shipped `messages/ja.json` + `ko.json` (665 keys each, in sync). **The CJK Noto recipe held exactly** — each
loaded its own variable Noto family: **`Noto_Sans_JP({subsets:['latin'],variable:'--font-noto-jp'})`** + **`Noto_Sans_KR`
(`--font-noto-kr`)** in `app/layout.tsx` (now **7 `<html>` font classes**) + `[lang="ja"]`/`[lang="ko"]` rules in
`globals.css` (body + `.lp`) and `auth.css` (`.au` + `em{font-style:normal}`). **Font finding (verify-FIRST):**
font-data confirms **both JP + KR are variable** (weights incl. `variable`, axis `wght` 100–900) → **no explicit
`weight`**; `subsets` = `cyrillic/latin/latin-ext/vietnamese` (no named CJK subset) → `['latin']`, Kana/Kanji/Hangul
via unicode-range — identical to Noto Sans SC. **Tone:** ja polite **ですます (teineigo)**, ko formal **합니다체/존댓말**
(matches ru/uk/bg/el/zh formal precedent). **Plural = `other`-only** for both (ja & ko each have 1 CLDR category, like
Chinese; every branch starts with `#` or a non-Latin word). **CJK loanwords localized** (like Chinese, unlike the
alphabetic locales): blockchain → ja ブロックチェーン / ko 블록체인, on-chain → ja オンチェーン / ko 온체인;
USDT/TRON/TRC-20/TRX/Pro/Gas/Tronscan/App Store/Google Play stay Latin. **Host & Creator collapsed to one term**
(ja 主催者 / ko 주최자 = organizer). Core terms: Lottery→抽選/추첨, Ticket→チケット/티켓, Winner→当選者/당첨자,
Prize→賞金/상금, Wallet→ウォレット/지갑, Deposit/Withdrawal→入金·出金/입금·출금. Gates green: `i18n:check` (19×665)
+ `next build` clean + **formatjs ICU-parse 13,480 strings × 20 locales = 0 errors** + **live `next start` :3100 SSR
check** — `/login`+landing render Kana/Kanji + Hangul; `<html lang="ja">`/`"ko"` carry **7 font classes incl.
`noto_sans_jp`/`noto_sans_kr`**; おかえり/サインイン/抽選/ブロックチェーン + 환영합니다/로그인/추첨/블록체인 confirmed (not tofu);
USDT/TRON/TRC-20 verified kept Latin.

---

## ✅ batch 10 DONE (th + hi) — session 43 · **final language batch per Ramin**

Shipped `messages/th.json` + `hi.json` (665 keys each, in sync). **Same Noto recipe — but with NAMED script
subsets** (the new twist vs CJK): **th → `Noto_Sans_Thai({subsets:['thai'],variable:'--font-noto-thai'})`** +
**hi → `Noto_Sans_Devanagari({subsets:['devanagari'],variable:'--font-noto-deva'})`** in `app/layout.tsx` (now
**9 `<html>` font classes**) + `[lang="th"]`/`[lang="hi"]` rules in `globals.css` (body + `.lp`) and `auth.css`
(`.au` + `em{font-style:normal}`). **Font finding (verify-FIRST):** font-data confirms **both are variable**
(weights incl. `variable`, axes `wght` 100–900 + `wdth`) → **no explicit `weight`**; and unlike the CJK fonts they
**do expose named subsets** (`thai`, `devanagari`) → loaded those directly (no `['latin']`+unicode-range trick).
**Tone:** th neutral-polite (no gendered ครับ/ค่ะ particles), hi formal **आप**. **Plurals:** **th = `other`-only**
(1 CLDR category); **hi = `one/other`** (`one`={0,1}; both branches present) — all branches start with `#`/non-Latin.
**Loanwords localized** (like the CJK batches): blockchain → th บล็อกเชน / hi ब्लॉकचेन, on-chain → th ออนเชน /
hi ऑन-चेन; USDT/TRON/TRC-20/TRX/Pro/Gas/Tronscan stay Latin. **Host & Creator collapsed to one term** (th ผู้จัด /
hi आयोजक = organizer). Gates green: `i18n:check` (21×665) + `next build` clean + **formatjs ICU-parse 14,828
strings × 22 locales = 0 errors** + **live `next start` :3100 SSR check** — `/login`+landing render Thai +
Devanagari; `<html lang="th">`/`"hi"` carry the **`noto_sans_thai`/`noto_sans_devanagari`** classes; ยินดีต้อนรับ/
เข้าสู่ระบบ/จัดลอตเตอรี/บล็อกเชน + फिर से स्वागत/साइन इन करें/लॉटरी/ब्लॉकचेन confirmed (not tofu); USDT/TRON/TRC-20 kept Latin.

**🏁 Phase 6 language rollout is WRAPPED here at Ramin's request** — `th`+`hi` was declared the final batch. The
4 remaining locales (`hy`, `ka`, `zh-TW`, `vi`) stay **deferred**; the runbook below is preserved for if/when the
rollout resumes. Later phases (Phase 3 admin, Phase 4 server/DB strings) remain as noted above, independent of this.

---

## ▶ RESUME RUNBOOK (if rollout reopens) — `hy` + `ka` (Armenian + Georgian)

> Same proven Noto recipe as Greek/Thai/Devanagari. **Verify `variable` per family FIRST** (carry-forward caveat) —
> check font-data before wiring; if variable, no `weight`. Expect **named subsets** `'armenian'` / `'georgian'`
> (like Thai/Devanagari, not the CJK unicode-range trick). **Plurals:** **hy = `one/other`** (Armenian `one`={0,1});
> **ka = `one/other`** (Georgian, with a `one` category). Translation is the bulk; font wiring is mechanical.

1. `cd webapp`. Copy `messages/en.json` → `messages/hy.json` and `messages/ka.json`. Translate **all 665 keys**;
   keep `{vars}` and `<em>/<b>/<accent>/<br></br>` exactly; USDT/TRON/TRC-20/Pro/Gas stay Latin; decide
   blockchain/on-chain localization per language while translating (Armenian/Georgian likely transliterate).
2. **Plurals:** hy `one/other`, ka `one/other` — branches start with `#`/non-Latin.
3. **Tone:** both formal (matches the ru/uk/bg/el/zh/ja/ko/hi precedent). Freeze in `i18n-glossary.md`.
4. Add `'hy','ka'` to `ENABLED_LOCALES` in `webapp/i18n/config.ts`.
5. **Fonts — verify variable FIRST, then copy the Thai/Devanagari pattern (named subset):**
   `Noto_Sans_Armenian({ subsets: ['armenian'], variable: '--font-noto-armenian' })` +
   `Noto_Sans_Georgian({ subsets: ['georgian'], variable: '--font-noto-georgian' })` in `app/layout.tsx`; then
   `[lang="hy"]`/`[lang="ka"]` rules in `globals.css` (body + `.lp`) and `auth.css` (`.au` + `em{font-style:normal}`),
   right after the `[lang="hi"]` block.
6. Gates: `npm run i18n:check` (green, 23×665) + `npm run build` (clean) + the formatjs ICU-parse one-liner
   (see batch 6–10). **Do a live `next start` SSR check for both** — confirm Armenian + Georgian render (not tofu/□).
7. Update `.lotto_context.md`, this file, `i18n-plan.md`, `i18n-glossary.md`, memory. Commit per batch (push if asked).

**Still deferred regardless:** `zh-TW` (Traditional Chinese — swapped out of b8 for Singapore; would load Noto Sans
TC) + `vi` (Vietnamese — Geist has no `vietnamese` subset; needs Be Vietnam Pro / Noto Sans `vietnamese`).

---

## ⚠ Carry-forward caveats / open items
- **Romanian (batch 3) — ✅ DONE (session 36):** `latin-ext` added to Geist subsets + `one/few/other` plural shipped.
- **Turkish (batch 4) — ✅ DONE (session 37):** covered by Geist `latin-ext`; `one/other`. Tone informal «sen».
- **Spanish (batch 4) — ✅ DONE (session 37):** `es` pulled forward to replace `vi`; Geist `latin`; tone informal «tú».
- **Portuguese (batch 5) — ✅ DONE (session 38):** pt-BR informal «você» + pt-PT formal/3rd-person «você»;
  both Geist `latin`; `one/other`. Two variants kept distinct by spelling/vocab/grammar (see plan).
- **Russian + Ukrainian (batch 6) — ✅ DONE (session 39):** both formal (ru «вы», uk «ви»); **`'cyrillic'`
  added to Geist `subsets`** (no Noto); **4-form CLDR plural**; **uk uses typographic apostrophe `’` not ASCII `'`**.
- **Bulgarian + Greek (batch 7) — ✅ DONE (session 40):** both formal; 2-form `one/other`. bg reused Geist
  `cyrillic` (no font work); **el loaded its own `Noto_Sans({subsets:['greek']})`** + `[lang="el"]` rules (Heebo
  pattern, variable font → no weight). el keeps «blockchain» Latin; bg «блокчейн». Greek `;` question mark.
- **Chinese zh-CN + zh-SG (batch 8) — ✅ DONE (session 41):** **Singapore variant instead of Taiwan** (Ramin).
  One **Noto Sans SC** (variable → no weight; `subsets:['latin']`, Hanzi via unicode-range) covers both. Formal
  您, `other`-only plural. zh-SG = Singapore Standard Mandarin vocab (资讯/讯息/设定/预设/搜寻/储存/提款) on
  Simplified chars. **blockchain→区块链, on-chain→链上**. **`zh-TW` (Traditional) deferred.**
- **Japanese + Korean (batch 9) — ✅ DONE (session 42):** each loads its own **variable** Noto family — ja
  `Noto_Sans_JP` (`--font-noto-jp`), ko `Noto_Sans_KR` (`--font-noto-kr`); `subsets:['latin']` + Kana/Kanji/Hangul
  via unicode-range (no named CJK subset, like Noto Sans SC) → no `weight`. **7 `<html>` font classes** now. Tone
  ja ですます / ko 합니다체; **`other`-only plural** (both). **blockchain→ブロックチェーン/블록체인,
  on-chain→オンチェーン/온체인** (localized like Chinese). **Host & Creator collapsed to one** (主催者/주최자).
- **Thai + Hindi (batch 10) — ✅ DONE (session 43, FINAL batch per Ramin):** each loads its own **variable** Noto
  family with a **NAMED subset** — th `Noto_Sans_Thai` (`subsets:['thai']`, `--font-noto-thai`), hi
  `Noto_Sans_Devanagari` (`subsets:['devanagari']`, `--font-noto-deva`); **9 `<html>` font classes** now. Unlike
  CJK, these fonts expose named script subsets → no unicode-range trick. **th `other`-only, hi `one/other`** (`one`={0,1}).
  th neutral-polite (no gendered particles), hi formal आप. **blockchain→บล็อกเชน/ब्लॉकचेन, on-chain→ออนเชน/ऑन-चेन**.
  **Host & Creator collapsed** (ผู้จัด/आयोजक). **🏁 language rollout wrapped here**; `hy`/`ka`/`zh-TW`/`vi` deferred.
- **Vietnamese — ⛔ DEFERRED (session 37):** Geist has **no `vietnamese` subset** → needs a dedicated vi font
  (Be Vietnam Pro / Noto Sans `vietnamese`) keyed by `[lang="vi"]`.
- **Non-Latin Noto fonts — verify `variable` per family FIRST:** Noto Sans SC turned out to be a **variable**
  font (no `weight` needed) — do NOT assume CJK needs an explicit weight. **Check font-data** (weights array +
  `axes`) before wiring each Noto family. `subsets` for CJK = `latin`/`latin-ext`/`cyrillic`/`vietnamese` only
  (no named CJK subset) → use `['latin']`; the CJK glyphs load via unicode-range.
- **CJK/Thai/Devanagari/Armenian/Georgian (batches 9–11):** each loads its **Noto family** in `layout.tsx`
  (`next/font` import + CSS var + `[lang]` rule) — same pattern as Heebo/Greek/Noto-Sans-SC.
- **Ordinals:** `placeLabel` (lottery place 1st/2nd/…) is implemented only for `en`+`fa`; other
  locales fall back to the English-style ordinal in `placeN`/`wonPlace`. Minor; revisit if needed.
- **Native digits** for fa/ar (۰۱۲۳) still deferred.
- **`i18n-check.mjs` plural pitfall:** its var-regex counts the first word after `{` in a plural
  branch as a variable — start branches with `#` or a non-Latin word (Latin letters are `\w`).
