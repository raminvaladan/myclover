# MY CLOVER — i18n Status & Resume Tracker

> **Open this first when resuming i18n.** At-a-glance "what's done / what's left" +
> the exact runbook for the next batch. Canonical plan = [i18n-plan.md](./i18n-plan.md);
> frozen terms = [i18n-glossary.md](./i18n-glossary.md). LTR-only — **never** add
> `dir="rtl"` / `[dir="rtl"]` (RTL layout was dropped; see plan banner).

**Last updated:** 2026-06-07 (session 38) · **Progress: 12 / 25 locales live (48%)** ·
**NEXT = Phase 6 batch 6 = `ru` + `uk`** (Cyrillic — Geist has `cyrillic` subset) · `vi` deferred (Geist has no `vietnamese` subset)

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
| `ru` | Russian | 6 · batch 6 | Cyrillic · Geist (`cyrillic` subset ✓ verified) | ⬜ **NEXT** |
| `uk` | Ukrainian | 6 · batch 6 | Cyrillic · Geist (`cyrillic` subset ✓ verified) | ⬜ **NEXT** |
| `bg` | Bulgarian | 6 · batch 7 | Cyrillic · Geist (`cyrillic` subset ✓ verified) | ⬜ pending |
| `el` | Greek | 6 · batch 7 | Greek · Noto Sans (load — Geist has no greek) | ⬜ pending |
| `zh-CN` | Chinese (Simplified) | 6 · batch 8 | CJK · Noto Sans SC (load) | ⬜ pending |
| `zh-TW` | Chinese (Traditional) | 6 · batch 8 | CJK · Noto Sans TC (load) | ⬜ pending |
| `ja` | Japanese | 6 · batch 9 | CJK · Noto Sans JP (load) | ⬜ pending |
| `ko` | Korean | 6 · batch 9 | CJK · Noto Sans KR (load) | ⬜ pending |
| `th` | Thai | 6 · batch 10 | Thai · Noto Sans Thai (load) | ⬜ pending |
| `hi` | Hindi | 6 · batch 10 | Devanagari · Noto Sans (load) | ⬜ pending |
| `hy` | Armenian | 6 · batch 11 | Armenian · Noto Sans (load) | ⬜ pending |
| `ka` | Georgian | 6 · batch 11 | Georgian · Noto Sans (load) | ⬜ pending |
| `vi` | Vietnamese | 6 · batch 12 (deferred) | Vietnamese · dedicated font (Be Vietnam Pro / Noto) | ⬜ deferred |

Remaining batch order: **`ru+uk`** → `bg+el` → `zh-CN+zh-TW` →
`ja+ko` → `th+hi` → `hy+ka`. **`vi` deferred** (needs a dedicated Vietnamese webfont — Geist has no
`vietnamese` subset; fold into a later font-loading batch). (`es` was pulled forward into batch 4; `pt-BR+pt-PT` shipped in batch 5.)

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

**Locales live (12):** `en`, `fa` (Phase 0–2); `ar`+`he` (batch 1, commit `defb1e1`);
`de`+`fr` (batch 2, commit `a90dd4d`); `it`+`ro` (batch 3); `tr`+`es` (batch 4, `vi` swapped out);
`pt-BR`+`pt-PT` (batch 5). All pushed to `origin/master`.

**Key decisions locked:** RTL layout DROPPED → LTR-only, translate-in-place, font keyed on
`lang` not `dir`. Brand/USDT/TRON/TRC-20 stay Latin. Western digits (for now). Arrows not
flipped for new locales (LTR). Per-language tone frozen in the glossary (fa شما / de du /
fr vous). Pro plan name: ar «برو», he «פרו», de/fr/it/ro "Pro". **it tone = informal «tu», ro tone = polite «dumneavoastră».** **ro required `latin-ext` added to Geist subsets** (`ș ț ă î â`); it fine with `latin`. **ro plural = `one/few/other`** (3-form CLDR; `other` uses «de»); it plural = `one/other`.
Batch 4: **tr tone «sen» (informal), es tone «tú» (informal)** — both modern app norm; tr `one/other`
(Turkish noun unchanged after numbers → identical branches), es `one/other`; both covered by existing Geist
(tr `latin-ext`, es `latin`) — no font work. **Geist also ships a `cyrillic` subset** (verified) → ru/uk/bg
reuse Geist later. **`vi` dropped from batch 4** (Geist lacks `vietnamese` subset → deferred).

---

## ⬜ What's REMAINING

**Phase 6 — 15 locales left** (batches 5–12 above + deferred `vi`). Each: copy `en.json` → `<code>.json`,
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

## ✅ batch 5 DONE (pt-BR + pt-PT) — session 38

Shipped `messages/pt-BR.json` + `pt-PT.json` (665 keys each, in sync). Both Latin → Geist `latin`,
**no font work**. Plurals both `one/other`. **Tone (frozen): pt-BR informal "você"; pt-PT formal /
3rd-person "você"** (Ramin's call at session start) — same 3rd-person morphology, so the two variants are
distinguished by spelling + vocabulary + grammar register, not conjugation. Gates green:
`i18n:check` (11×665) + `next build` clean.

**Frozen BR ↔ PT contrasts (apply if ever revising pt):**
| EN | pt-BR | pt-PT |
|---|---|---|
| Lottery | Loteria | **Lotaria** |
| Ticket / Winner | Bilhete / **Ganhador** | Bilhete / **Vencedor** |
| Prize / Prize Pool | **Prêmio** / Prêmio acumulado | **Prémio** / Prémio acumulado |
| Withdrawal / withdraw | **Saque / Sacar** | **Levantamento / Levantar** |
| User / Username | **Usuário** | **Utilizador** |
| Password | **Senha** | **Palavra-passe** |
| Host (verb) / hosting | **Hospedar / Hospedagem** | **Alojar / Alojamento** |
| Share / Search | **Compartilhar / Buscar** | **Partilhar / Pesquisar** |
| Save / Delete / Next | **Salvar / Excluir / Avançar** | **Guardar / Eliminar / Seguinte** |
| Features / Support | **Recursos / Suporte** | **Funcionalidades / Apoio** |
| Referral / Subscription | **Indicação / Assinatura** | **Referência / Subscrição** |
| Download / by default | **Baixar / por padrão** | **Transferir / por defeito** |
| live / anywhere | **ao vivo / qualquer lugar** | **em direto / qualquer lado** |
| gerund vs `a`+inf | **Carregando… / Salvando…** | **A carregar… / A guardar…** |
| genre/kind spelling | gênero | género |
| "for you" / article+poss | para você / sua conta | **para si** / **a sua** conta |

---

## ▶ NEXT SESSION RUNBOOK — add `ru` + `uk` (batch 6, Cyrillic)

1. `cd webapp`. Copy `messages/en.json` → `messages/ru.json` and `messages/uk.json`. Translate **all 665
   keys** per the glossary; keep `{vars}` and `<em>/<b>/<accent>/<br></br>` exactly; brand/USDT/TRON Latin.
2. **Plurals:** Russian + Ukrainian use CLDR **`one/few/many/other`** (4 categories) — NOT `one/other`
   (1 / 2–4 / 5–20 / fractional). Fill all four branches per plural string; start each branch with `#`
   so `i18n:check` doesn't miscount.
3. **Tone:** modern consumer app — informal/neutral "ты"/"ти" register is usual; confirm with Ramin and
   freeze in `i18n-glossary.md`.
4. Add `'ru','uk'` to `ENABLED_LOCALES` in `webapp/i18n/config.ts`.
5. **Font:** Cyrillic → **Geist HAS a `cyrillic` subset** (verified). Add `'cyrillic'` to the Geist
   `subsets` array in `app/layout.tsx` (same one-line change as `latin-ext` for ro) — **no Noto needed**.
6. Gates: `npm run i18n:check` (green) + `npm run build` (clean). Optional live `next start` SSR check.
7. Update `.lotto_context.md`, this file, `i18n-plan.md`, `i18n-glossary.md` (ru/uk terms),
   memory `i18n-initiative`. Commit per batch.

**After ru/uk:** `bg+el` (bg Cyrillic via Geist; **el Greek needs Noto Sans** — Geist has no greek subset) →
`zh-CN+zh-TW` → `ja+ko` → `th+hi` → `hy+ka` (each non-Latin loads its Noto family). **`vi` still pending a
dedicated Vietnamese font** (Be Vietnam Pro / Noto Sans `vietnamese`).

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
  article+possessive «a sua conta», «para si/lhe»). Full contrast table in the batch-5 DONE block above.
- **Vietnamese — ⛔ DEFERRED (session 37):** confirmed Geist has **no `vietnamese` subset** (only
  cyrillic/latin/latin-ext via next font-data), so stacked tone marks fall back to a system font. Needs a
  dedicated vi font (Be Vietnam Pro / Noto Sans `vietnamese`) keyed by `[lang="vi"]` before shipping.
- **Cyrillic now VERIFIED / Greek still needs Noto:** Geist **does** ship a `cyrillic` subset (next font-data,
  session 37) → `ru`/`uk`/`bg` can reuse Geist (add `'cyrillic'` to `subsets`, like `latin-ext`). **`el` (Greek)
  has NO Geist subset** → load **Noto Sans** (greek) with a `[lang="el"]` rule, like Heebo for `he`.
- **CJK/Thai/Devanagari/Armenian/Georgian (batches 9–12):** each needs its **Noto family**
  loaded in `layout.tsx` (`next/font` import + CSS var + `[lang]` rule) — same pattern as Heebo.
- **Ordinals:** `placeLabel` (lottery place 1st/2nd/…) is implemented only for `en`+`fa`; other
  locales fall back to the English-style ordinal in `placeN`/`wonPlace`. Minor; revisit if needed.
- **Native digits** for fa/ar (۰۱۲۳) still deferred.
- **`i18n-check.mjs` plural pitfall:** its var-regex counts the first word after `{` in a plural
  branch as a variable — start branches with `#` or a non-Latin word (Latin letters are `\w`).
