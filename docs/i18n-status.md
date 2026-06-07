# MY CLOVER — i18n Status & Resume Tracker

> **Open this first when resuming i18n.** At-a-glance "what's done / what's left" +
> the exact runbook for the next batch. Canonical plan = [i18n-plan.md](./i18n-plan.md);
> frozen terms = [i18n-glossary.md](./i18n-glossary.md). LTR-only — **never** add
> `dir="rtl"` / `[dir="rtl"]` (RTL layout was dropped; see plan banner).

**Last updated:** 2026-06-07 (session 35) · **Progress: 6 / 25 locales live (24%)** ·
**NEXT = Phase 6 batch 3 = `it` + `ro`**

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
| `it` | Italian | 6 · batch 3 | Latin · Geist | ⬜ **NEXT** |
| `ro` | Romanian | 6 · batch 3 | Latin-ext · Geist | ⬜ **NEXT** |
| `tr` | Turkish | 6 · batch 4 | Latin-ext · Geist | ⬜ pending |
| `vi` | Vietnamese | 6 · batch 4 | Latin (heavy diacritics) · Geist | ⬜ pending |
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

Remaining batch order: **`it+ro`** → `tr+vi` → `pt-BR+pt-PT` → `es` → `ru+uk` →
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

**Locales live (6):** `en`, `fa` (Phase 0–2); `ar`+`he` (batch 1, commit `defb1e1`);
`de`+`fr` (batch 2, commit `a90dd4d`). All pushed to `origin/master`.

**Key decisions locked:** RTL layout DROPPED → LTR-only, translate-in-place, font keyed on
`lang` not `dir`. Brand/USDT/TRON/TRC-20 stay Latin. Western digits (for now). Arrows not
flipped for new locales (LTR). Per-language tone frozen in the glossary (fa شما / de du /
fr vous). Pro plan name: ar «برو», he «פרו», de/fr "Pro".

---

## ⬜ What's REMAINING

**Phase 6 — 19 locales left** (batches 3–12 above). Each: copy `en.json` → `<code>.json`,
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

## ▶ NEXT SESSION RUNBOOK — add `it` + `ro` (batch 3)

1. `cd webapp`. Copy `messages/en.json` → `messages/it.json` and `messages/ro.json`
   (use `de.json`/`fr.json` as structural references). Translate **all 665 keys** per the
   glossary; keep `{vars}` and `<em>/<b>/<accent>/<br></br>` exactly; brand/USDT/TRON Latin.
2. **Plurals:** Italian = simple `one/other`. **Romanian = `one/few/other`** (CLDR `ro` has 3
   categories — `one`=1, `few`=0 and 2–19/…, `other`=rest). Branches start with `#` (or a
   non-Latin/diacritic word) so `i18n:check` doesn't miscount.
3. **Tone:** Italian → informal **"tu"** (modern app norm) unless Ramin prefers "Lei";
   Romanian → standard polite. Confirm + freeze in `i18n-glossary.md`.
4. Add `'it','ro'` to `ENABLED_LOCALES` in `webapp/i18n/config.ts`.
5. **Font:** both Latin → no new font family. **BUT `ro` needs Latin-Extended glyphs**
   (`ș ț ă î â`): the current `Geist({ subsets: ['latin'] })` in `app/layout.tsx` may not
   cover them → **add `'latin-ext'` to the Geist `subsets`** (`['latin','latin-ext']`). No
   `[lang]` CSS rule needed (Geist is the default body font). `it` is fine with `latin`.
6. Gates: `npm run i18n:check` (green) + `npm run build` (clean). Optional: ICU-parse all
   strings (recreate the temp `@formatjs/icu-messageformat-parser` script — see session 34/35
   notes) and a live `next start` SSR check of `/login` in it/ro.
7. Update `.lotto_context.md`, this file, `i18n-plan.md`, `i18n-glossary.md` (it/ro terms),
   memory `i18n-initiative`. Commit per batch; push (Ramin keeps git updated).

**Suggested seed terms to freeze (confirm while translating):**
| EN | it | ro |
|---|---|---|
| Lottery | Lotteria | Loterie |
| Ticket | Biglietto | Bilet |
| Winner | Vincitore | Câștigător |
| Prize / Prize Pool | Premio / Montepremi | Premiu / Fond de premii |
| Wallet | Portafoglio | Portofel |
| Deposit / Withdrawal | Deposito / Prelievo | Depunere / Retragere |
| Fee | Commissione | Comision |
| Referral | Invito (codice invito) | Recomandare (cod) |
| Subscription | Abbonamento | Abonament |
| Draw / Drawing | Estrazione / In estrazione | Extragere / În extragere |

---

## ⚠ Carry-forward caveats / open items
- **Romanian (batch 3):** add `latin-ext` to Geist subsets (step 5 above) + `one/few/other` plural.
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
