# MY CLOVER — Translation Glossary & Tone Guide

Companion to [docs/i18n-plan.md](./i18n-plan.md). This is the **frozen
terminology** + voice reference every translation must follow (Quality Charter,
pillars 1–2). When a term has a canonical translation here, use it everywhere —
never introduce synonyms.

## Tone & register
- **Persian (fa):** respectful-but-warm **formal** — address the user as «شما»;
  verbs in the «…ـید» form (وارد شوید، کلیک کنید). Confident, clear, trustworthy.
  No slang, no machine-literal phrasing.
- **General voice:** plain and direct; short sentences; benefit-first. Matches the
  brand line "Host Lotteries. Build Fortune."
- **Punctuation (fa):** use the Persian comma «،» and question mark «؟».

## Do NOT translate (keep as-is)
Brand & chain terms: `MY CLOVER`, `USDT`, `TRON`, `TRC-20`, `TX hash`, wallet
addresses, `QR`. Amounts stay Western digits for now (native-digit decision is
deferred to Phase 5 — see plan open items).

## Frozen terms
| English | فارسی (fa) | Notes |
|---|---|---|
| Lottery | قرعه‌کشی | the core product noun — **not** «لاتاری» |
| Ticket | بلیت | |
| Winner | برنده | |
| Prize | جایزه | |
| Wallet | کیف پول | |
| Balance | موجودی | |
| Deposit | واریز | |
| Withdraw / Withdrawal | برداشت | |
| Refund | بازپرداخت | |
| Fee | کارمزد | platform fee → کارمزد پلتفرم · network fee → کارمزد شبکه |
| Host / Creator | میزبان / سازنده | the creator role → سازنده |
| Referral | معرفی | referral code → کد معرف |
| On-chain | روی زنجیره | |
| Subscription | اشتراک | |
| Pro / Premium | ویژه | "Get Premium" → تهیه اشتراک ویژه |
| Notification | اعلان | |
| Account | حساب | |
| Dashboard | داشبورد | |

## Shared status & transaction labels
| English | fa | key |
|---|---|---|
| Active | فعال | `status.active` |
| Drawing | در حال قرعه‌کشی | `status.drawing` |
| Completed | تکمیل شده | `status.completed` |
| Cancelled | لغو شده | `status.cancelled` |
| Deposit | واریز | `tx.deposit` |
| Prize Won | جایزه برده‌شده | `tx.prize` |
| Creator Earnings | درآمد سازنده | `tx.creatorFee` |
| Refund | بازپرداخت | `tx.refund` |
| Ticket Purchase | خرید بلیت | `tx.ticketPurchase` |
| Withdrawal | برداشت | `tx.withdrawal` |
| Platform Fee | کارمزد پلتفرم | `tx.platformFee` |
| Network Fee | کارمزد شبکه | `tx.networkFee` |

## Arabic (ar) & Hebrew (he) — frozen terms (added session 34, batch 1)

**Tone — Arabic (ar):** Modern Standard Arabic (فصحى/MSA), clear and professional, no
dialect. Arabic punctuation: comma «،», question mark «؟». **Tone — Hebrew (he):** standard
modern Hebrew, professional; plural imperative where natural (התחברו, צרו), singular where the
English source is singular. Standard Latin punctuation. **Both:** Western digits (0-9) in
static text for now (matches the fa "Western for now" decision); dynamic `#`/`{count}` are
shaped per-locale by next-intl. Brand/chain stay Latin (MY CLOVER, USDT, TRON, TRC-20).
**Arrows are NOT flipped** (app is LTR — `←`/`→` keep their English direction/position).

| English | العربية (ar) | עברית (he) |
|---|---|---|
| Lottery / Lotteries | يانصيب / يانصيبات | הגרלה / הגרלות |
| Ticket | تذكرة | כרטיס |
| Winner | فائز | זוכה |
| Prize | جائزة | פרס |
| Wallet | محفظة | ארנק |
| Balance | الرصيد | יתרה |
| Deposit | إيداع | הפקדה |
| Withdraw / Withdrawal | سحب | משיכה |
| Refund | استرداد | החזר |
| Fee | رسوم | עמלה |
| Platform / Network fee | رسوم المنصة / رسوم الشبكة | עמלת פלטפורמה / עמלת רשת |
| Host / Creator | مضيف / منشئ | מארח / יוצר |
| Referral | إحالة | הפניה |
| On-chain | على السلسلة | על-השרשרת |
| Subscription | اشتراك | מנוי |
| Pro (plan name) | برو | פרו |
| Notification | إشعار | התראה |
| Account | حساب | חשבון |
| Dashboard | لوحة التحكم | לוח בקרה |
| Draw / Drawing (status) | السحب / قيد السحب | הגרלה / בהגרלה |

**Plurals:** Arabic uses the full 6 CLDR categories (`zero/one/two/few/many/other`); Hebrew
uses `one/other` (its `two`/`many` fall back to the `other` plural form). Branches start with
a non-Latin word or `#` so `i18n:check`'s var-regex never miscounts them.

## Adding a new language
Translate every key in `messages/en.json` into `messages/<code>.json`, follow this
glossary, then run `npm run i18n:check` (must be green) before committing.
