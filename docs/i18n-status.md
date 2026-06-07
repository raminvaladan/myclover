# MY CLOVER — i18n Status & Resume Tracker

> **Open this first when resuming i18n.** At-a-glance "what's done / what's left" +
> the exact runbook for the next batch. Canonical plan = [i18n-plan.md](./i18n-plan.md);
> frozen terms = [i18n-glossary.md](./i18n-glossary.md). LTR-only — **never** add
> `dir="rtl"` / `[dir="rtl"]` (RTL layout was dropped; see plan banner).

**Last updated:** 2026-06-07 (session 39) · **Progress: 14 / 25 locales live (56%)** ·
**NEXT = Phase 6 batch 7 = `bg` + `el`** (bg Cyrillic via Geist; el Greek needs Noto Sans) · `vi` deferred (Geist has no `vietnamese` subset)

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
| `bg` | Bulgarian | 6 · batch 7 | Cyrillic · Geist (`cyrillic` subset ✓ verified) | ⬜ **NEXT** |
| `el` | Greek | 6 · batch 7 | Greek · Noto Sans (load — Geist has no greek) | ⬜ **NEXT** |
| `zh-CN` | Chinese (Simplified) | 6 · batch 8 | CJK · Noto Sans SC (load) | ⬜ pending |
| `zh-TW` | Chinese (Traditional) | 6 · batch 8 | CJK · Noto Sans TC (load) | ⬜ pending |
| `ja` | Japanese | 6 · batch 9 | CJK · Noto Sans JP (load) | ⬜ pending |
| `ko` | Korean | 6 · batch 9 | CJK · Noto Sans KR (load) | ⬜ pending |
| `th` | Thai | 6 · batch 10 | Thai · Noto Sans Thai (load) | ⬜ pending |
| `hi` | Hindi | 6 · batch 10 | Devanagari · Noto Sans (load) | ⬜ pending |
| `hy` | Armenian | 6 · batch 11 | Armenian · Noto Sans (load) | ⬜ pending |
| `ka` | Georgian | 6 · batch 11 | Georgian · Noto Sans (load) | ⬜ pending |
| `vi` | Vietnamese | 6 · batch 12 (deferred) | Vietnamese · dedicated font (Be Vietnam Pro / Noto) | ⬜ deferred |

Remaining batch order: **`bg+el`** → `zh-CN+zh-TW` →
`ja+ko` → `th+hi` → `hy+ka`. **`vi` deferred** (needs a dedicated Vietnamese webfont — Geist has no
`vietnamese` subset; fold into a later font-loading batch). (`es` pulled forward into batch 4; `pt-BR+pt-PT` shipped in batch 5; `ru+uk` in batch 6.)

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

**Locales live (14):** `en`, `fa` (Phase 0–2); `ar`+`he` (batch 1, commit `defb1e1`);
`de`+`fr` (batch 2, commit `a90dd4d`); `it`+`ro` (batch 3); `tr`+`es` (batch 4, `vi` swapped out);
`pt-BR`+`pt-PT` (batch 5); `ru`+`uk` (batch 6). All pushed to `origin/master`.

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

**Phase 6 — 11 locales left** (batches 7–12 above + deferred `vi`). Each: copy `en.json` → `<code>.json`,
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

## ▶ NEXT SESSION RUNBOOK — add `bg` + `el` (batch 7)

> **`bg` (Bulgarian) is the easy half** — Cyrillic, reuses the Geist `cyrillic` subset (added batch 6), zero
> font work. **`el` (Greek) is the real work of this batch:** Geist has **no `greek` subset**, so Greek needs
> its own webfont wired exactly the way Heebo was wired for `he` (3 files). Do `el` carefully.

1. `cd webapp`. Copy `messages/en.json` → `messages/bg.json` and `messages/el.json`. Translate **all 665
   keys** per the glossary; keep `{vars}` and `<em>/<b>/<accent>/<br></br>` exactly; brand/USDT/TRON/`on-chain`
   stay Latin; `blockchain` → bg «блокчейн», el «blockchain» (Greek keeps the Latin loanword, or «μπλοκτσέιν» — confirm).
2. **Plurals:** both **`one/other`** (Bulgarian + Greek are 2-form CLDR; `one`=1). Every plural branch starts
   with `#` so `i18n:check` doesn't miscount. (Much simpler than ru/uk's 4-form.)
3. **Tone:** **ask Ramin first** and freeze in `i18n-glossary.md` before translating. Precedent so far —
   formal: fr/ro/pt-PT/ru/uk; informal: de/it/tr/es/pt-BR. (el typically uses formal πληθυντικός ευγενείας for
   finance; bg formal «Вие» or informal «ти» both common.) Seed term tables at the bottom of this runbook.
4. Add `'bg','el'` to `ENABLED_LOCALES` in `webapp/i18n/config.ts`.
5. **Font — `bg` = nothing to do** (Geist `cyrillic` already covers it). **`el` = wire Noto Sans (greek),
   mirroring Heebo — 3 edits:**
   - **a. `app/layout.tsx`** — add the import, a font const, and the html class var:
     ```ts
     import { Geist, Vazirmatn, Heebo, Noto_Sans } from 'next/font/google'
     // Noto Sans covers Greek (el) — Geist has no greek subset.
     const notoGreek = Noto_Sans({ subsets: ['greek'], variable: '--font-noto-greek', display: 'swap' })
     // …then append ${notoGreek.variable} inside the <html className={`… ${heebo.variable}`}> list
     ```
     (If `next/font` demands an explicit weight for Noto_Sans, add `weight: ['400','500','600','700']`.)
   - **b. `app/globals.css`** — right after the `[lang="he"] body` / `.lp` rules:
     ```css
     [lang="el"] body { font-family: var(--font-noto-greek), 'Noto Sans', Tahoma, system-ui, sans-serif; }
     [lang="el"] .lp, [lang="el"] .lp * { font-family: var(--font-noto-greek), 'Noto Sans', Tahoma, sans-serif !important; }
     ```
   - **c. `app/(auth)/auth.css`** — right after the `[lang="he"]` block:
     ```css
     [lang="el"] .au, [lang="el"] .au-title, [lang="el"] .au-brand-name { font-family:var(--font-noto-greek),'Noto Sans',Tahoma,sans-serif }
     [lang="el"] .au-title em { font-style:normal }
     ```
6. Gates: `npm run i18n:check` (green, 15×665) + `npm run build` (clean) + the formatjs ICU-parse one-liner
   (see batch 6). **Do a live `next start` SSR check for `el`** — confirm Greek text actually renders in Noto
   Sans (not a system fallback) on `/login` and the landing page.
7. Update `.lotto_context.md`, this file, `i18n-plan.md`, `i18n-glossary.md` (bg/el terms),
   memory `i18n-initiative`. Commit per batch (push if Ramin asks).

**Seed terms to freeze while translating (confirm — `el` especially needs a native eye):**
| EN | Български (bg) | Ελληνικά (el) |
|---|---|---|
| Lottery / Lotteries | Лотария / Лотарии | Λαχείο / Λαχεία (or Λοταρία) |
| Ticket | Билет | Λαχνός (or Εισιτήριο) |
| Winner | Победител | Νικητής |
| Prize / Prize Pool | Награда / Награден фонд | Έπαθλο / Συνολικά έπαθλα |
| Price | Цена | Τιμή |
| Wallet | Портфейл | Πορτοφόλι |
| Balance | Баланс | Υπόλοιπο |
| Deposit / Withdrawal | Депозит / Теглене | Κατάθεση / Ανάληψη |
| Fee | Такса | Προμήθεια |
| Host / Creator | Организатор / Създател | Διοργανωτής / Δημιουργός |
| Referral | Реферал (код) | Παραπομπή (κωδικός) |
| Subscription | Абонамент | Συνδρομή |
| Notification | Известие | Ειδοποίηση |
| Account / Dashboard | Акаунт / Табло | Λογαριασμός / Πίνακας |
| Draw / Drawing (status) | Теглене / Тегли се | Κλήρωση / Σε κλήρωση |

**After bg/el:** `zh-CN+zh-TW` → `ja+ko` → `th+hi` → `hy+ka` (each non-Latin loads its own Noto family, same
3-file pattern as Greek here). **`vi` still pending a dedicated Vietnamese font** (Be Vietnam Pro / Noto Sans
`vietnamese`).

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
- **Russian + Ukrainian (batch 6) — ✅ DONE (session 39):** both formal (ru «вы», uk «ви»); **`'cyrillic'`
  added to Geist `subsets`** (no Noto); **4-form CLDR plural `one/few/many/other`** on all 13 ICU plural strings;
  binary paired keys use genitive plural for `Other`; **uk uses typographic apostrophe `’` not ASCII `'`** (ICU
  escape char). ICU-parse verified (0 errors). See the batch-6 DONE block above.
- **Vietnamese — ⛔ DEFERRED (session 37):** confirmed Geist has **no `vietnamese` subset** (only
  cyrillic/latin/latin-ext via next font-data), so stacked tone marks fall back to a system font. Needs a
  dedicated vi font (Be Vietnam Pro / Noto Sans `vietnamese`) keyed by `[lang="vi"]` before shipping.
- **Cyrillic DONE / Greek still needs Noto:** `'cyrillic'` is now in the Geist `subsets` (added session 39 for
  ru/uk) → **`bg` reuses it with zero font work**. **`el` (Greek) has NO Geist subset** → load **Noto Sans**
  (greek) with a `[lang="el"]` rule, like Heebo for `he`.
- **CJK/Thai/Devanagari/Armenian/Georgian (batches 9–12):** each needs its **Noto family**
  loaded in `layout.tsx` (`next/font` import + CSS var + `[lang]` rule) — same pattern as Heebo.
- **Ordinals:** `placeLabel` (lottery place 1st/2nd/…) is implemented only for `en`+`fa`; other
  locales fall back to the English-style ordinal in `placeN`/`wonPlace`. Minor; revisit if needed.
- **Native digits** for fa/ar (۰۱۲۳) still deferred.
- **`i18n-check.mjs` plural pitfall:** its var-regex counts the first word after `{` in a plural
  branch as a variable — start branches with `#` or a non-Latin word (Latin letters are `\w`).
