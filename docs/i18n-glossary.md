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

## Adding a new language
Translate every key in `messages/en.json` into `messages/<code>.json`, follow this
glossary, then run `npm run i18n:check` (must be green) before committing.
