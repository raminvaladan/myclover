# MY CLOVER — i18n Status & Resume Tracker

> **Open this first when resuming i18n.** At-a-glance "what's done / what's left" +
> the exact runbook for the next batch. Canonical plan = [i18n-plan.md](./i18n-plan.md);
> frozen terms = [i18n-glossary.md](./i18n-glossary.md). LTR-only — **never** add
> `dir="rtl"` / `[dir="rtl"]` (RTL layout was dropped; see plan banner).

**Last updated:** 2026-06-07 (session 36) · **Progress: 8 / 25 locales live (32%)** ·
**NEXT = Phase 6 batch 4 = `tr` + `vi`**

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
| `tr` | Turkish | 6 · batch 4 | Latin-ext · Geist | ⬜ **NEXT** |
| `vi` | Vietnamese | 6 · batch 4 | Latin (heavy diacritics) · Geist | ⬜ **NEXT** |
| `pt-BR` | Portuguese (Brazil) | 6 · batch 5 | Latin · Geist | ⬜ pending |
| `pt-PT` | Portuguese (Portugal) | 6 · batch 5 | Latin · Geist | ⬜ pending |
| `es` | Spanish (LatAm, unified) | 6 · batch 6 | Latin · Geist | ⬜ pending |
| `ru` | Russian | 6 · batch 7 | Cyrillic · font TBD ⚠ | ⬜ pending |
| `uk` | Ukrainian | 6 · batch 7 | Cyrillic · font TBD ⚠ | ⬜ pending |
| `bg` | Bulgarian | 6 · batch 8 | Cyrillic · font TBD ⚠ | ⬜ pending |
| `el` | Greek | 6 · batch 8 | Greek · Noto Sans (load) | ⬜ pending |
| `zh-CN` | Chinese (Simplified) | 6 · batch 9 | CJK · Noto Sans SC (load) | ⬜ pending |
| `zh-TW` | Chinese (Traditional) | 6 · batch 9 | CJK · Noto Sans TC (load) | ⬜ pending |
| `ja` | Japanese | 6 · batch 10 | CJK · Noto Sans JP (load) | ⬜ pending |
| `ko` | Korean | 6 · batch 10 | CJK · Noto Sans KR (load) | ⬜ pending |
| `th` | Thai | 6 · batch 11 | Thai · Noto Sans Thai (load) | ⬜ pending |
| `hi` | Hindi | 6 · batch 11 | Devanagari · Noto Sans (load) | ⬜ pending |
| `hy` | Armenian | 6 · batch 12 | Armenian · Noto Sans (load) | ⬜ pending |
| `ka` | Georgian | 6 · batch 12 | Georgian · Noto Sans (load) | ⬜ pending |

Remaining batch order: **`tr+vi`** → `pt-BR+pt-PT` → `es` → `ru+uk` →
`bg+el` → `zh-CN+zh-TW` → `ja+ko` → `th+hi` → `hy+ka`.

---

## ✅ What's DONE

**Infrastructure (Phase 0/1):** `next-intl` cookie-based (`NEXT_LOCALE`, no URL change);
`webapp/i18n/config.ts` (25-locale meta + `ENABLED_LOCALES`); `webapp/i18n/request.ts`;
`app/layout.tsx` (dynamic `<html lang>`, **`dir="ltr"` hardcoded**, fonts Geist+Vazirmatn+Heebo
as CSS vars); `components/LocaleSwitcher.tsx` (auto-grows from `ENABLED_LOCALES`);
`scripts/i18n-check.mjs` (`npm run i18n:check` — key parity + placeholder/tag gate).

**Content (Phase 2 — COMPLETE):** every user-facing page localized — **665 keys** across
namespaces `common`/`nav`/`header`/`status`/`tx`/`login`/`register`/`landing`/`dashboard`/
`lotteryCard`/`filter`/`createLottery`/`pro`/`profile`/`messages`/`account`/`lottery`/
`statsChart`/`comments`. Pages: landing, login, register, dashboard, create, pro,
u/[username], messages+ChatDrawer, AccountTab, lottery/[id]+chart+comments.

**Locales live (8):** `en`, `fa` (Phase 0–2); `ar`+`he` (batch 1, commit `defb1e1`);
`de`+`fr` (batch 2, commit `a90dd4d`); `it`+`ro` (batch 3). All pushed to `origin/master`.

**Key decisions locked:** RTL layout DROPPED → LTR-only, translate-in-place, font keyed on
`lang` not `dir`. Brand/USDT/TRON/TRC-20 stay Latin. Western digits (for now). Arrows not
flipped for new locales (LTR). Per-language tone frozen in the glossary (fa شما / de du /
fr vous). Pro plan name: ar «برو», he «פרו», de/fr/it/ro "Pro". **it tone = informal «tu», ro tone = polite «dumneavoastră».** **ro required `latin-ext` added to Geist subsets** (`ș ț ă î â`); it fine with `latin`. **ro plural = `one/few/other`** (3-form CLDR; `other` uses «de»); it plural = `one/other`.

---

## ⬜ What's REMAINING

**Phase 6 — 17 locales left** (batches 4–12 above). Each: copy `en.json` → `<code>.json`,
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

## ▶ NEXT SESSION RUNBOOK — add `tr` + `vi` (batch 4)

1. `cd webapp`. Copy `messages/en.json` → `messages/tr.json` and `messages/vi.json`
   (use `it.json`/`fr.json` as structural references). Translate **all 665 keys** per the
   glossary; keep `{vars}` and `<em>/<b>/<accent>/<br></br>` exactly; brand/USDT/TRON Latin.
2. **Plurals:** Turkish = simple `one/other` (`one`=1). **Vietnamese = `other` only** (CLDR
   `vi` has a single category — every count uses the `other` form; still write it as
   `{count, plural, other {# …}}`). Branches start with `#` so `i18n:check` doesn't miscount.
3. **Tone:** Turkish → informal **"sen"** (modern Turkish app norm) unless Ramin prefers
   formal "siz"; Vietnamese → standard neutral-polite **"bạn"**. Confirm + freeze in
   `i18n-glossary.md`.
4. Add `'tr','vi'` to `ENABLED_LOCALES` in `webapp/i18n/config.ts`.
5. **Font:** both Latin; Geist already ships `['latin','latin-ext']` (added batch 3 for `ro`),
   which covers Turkish (`ç ğ ı İ ş ö ü`). **⚠ Vietnamese is the risk:** its stacked
   tone+vowel glyphs (`ằ ẵ ự ợ …`) may NOT render in Geist even with `latin-ext` — **verify
   live**; if broken, load a vi-capable font (e.g. Be Vietnam Pro, or Noto Sans `vietnamese`
   subset) and key it with a `[lang="vi"]` rule, exactly like Heebo was added for `he`.
6. Gates: `npm run i18n:check` (green) + `npm run build` (clean). Recommended for `vi`: a live
   `next start` SSR check + screenshot of `/login` to confirm diacritics render.
7. Update `.lotto_context.md`, this file, `i18n-plan.md`, `i18n-glossary.md` (tr/vi terms),
   memory `i18n-initiative`. Commit per batch; push (Ramin keeps git updated).

**Suggested seed terms to freeze (confirm while translating — vi especially: native review recommended):**
| EN | tr | vi |
|---|---|---|
| Lottery | Çekiliş / Piyango | Xổ số |
| Ticket | Bilet | Vé |
| Winner | Kazanan | Người thắng |
| Prize / Prize Pool | Ödül / Ödül havuzu | Giải thưởng / Quỹ giải thưởng |
| Wallet | Cüzdan | Ví |
| Deposit / Withdrawal | Para yatırma / Para çekme | Nạp tiền / Rút tiền |
| Fee | Ücret / Komisyon | Phí |
| Referral | Davet (davet kodu) | Giới thiệu (mã giới thiệu) |
| Subscription | Abonelik | Gói đăng ký |
| Draw / Drawing | Çekiliş / Çekiliş yapılıyor | Quay số / Đang quay số |

---

## ⚠ Carry-forward caveats / open items
- **Romanian (batch 3) — ✅ DONE (session 36):** `latin-ext` added to Geist subsets + `one/few/other` plural shipped.
- **Turkish + Vietnamese (batch 4):** Geist + `latin-ext` covers Turkish; **Vietnamese stacked tone marks
  are UNVERIFIED in Geist** — verify, else load a vi-capable font keyed by `[lang="vi"]`. vi plural = `other`
  only; Turkish = `one/other` (mind dotless `ı` / `İ` casing).
- **Cyrillic + Greek (batches 7–8):** the plan assumes Geist covers Cyrillic/Greek — **UNVERIFIED.**
  Verify `ru/uk/bg/el` glyphs render in Geist; if not, load **Noto Sans** (subsets cyrillic/greek)
  and add `[lang]` rules, exactly like Heebo was added for `he`.
- **CJK/Thai/Devanagari/Armenian/Georgian (batches 9–12):** each needs its **Noto family**
  loaded in `layout.tsx` (`next/font` import + CSS var + `[lang]` rule) — same pattern as Heebo.
- **Ordinals:** `placeLabel` (lottery place 1st/2nd/…) is implemented only for `en`+`fa`; other
  locales fall back to the English-style ordinal in `placeN`/`wonPlace`. Minor; revisit if needed.
- **Native digits** for fa/ar (۰۱۲۳) still deferred.
- **`i18n-check.mjs` plural pitfall:** its var-regex counts the first word after `{` in a plural
  branch as a variable — start branches with `#` or a non-Latin word (Latin letters are `\w`).
