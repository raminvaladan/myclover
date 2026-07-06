# MY CLOVER 🍀

> **Host Lotteries. Build Fortune.**

MY CLOVER is a crypto‑native, creator‑hosted lottery platform. Any user can launch a
transparent, provably‑fair lottery in minutes — entries and prizes settle **on‑chain in each
network's native coin** (TRX on TRON today), with the blockchain (not a database) as the source
of truth. Ticket prices are set in USD and charged in the native coin at the live rate at purchase.

![Next.js](https://img.shields.io/badge/Web-Next.js-000?logo=nextdotjs&logoColor=white)
![.NET](https://img.shields.io/badge/API-ASP.NET_Core-512BD4?logo=dotnet&logoColor=white)
![Go](https://img.shields.io/badge/Wallet-Go-00ADD8?logo=go&logoColor=white)
![Supabase](https://img.shields.io/badge/DB-Supabase-3FCF8E?logo=supabase&logoColor=white)
![TRON](https://img.shields.io/badge/Chain-TRON%20native-EF0027?logo=tron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)

> **Backend note.** The API has been migrated from NestJS to **ASP.NET Core (.NET 10)** and validated
> end‑to‑end on the TRON testnet — accounts, lottery creation, ticket purchases, Pro subscriptions,
> provably‑fair draws with on‑chain payouts, treasury automation, and the full admin panel. The .NET
> backend (`backend-dotnet/` — `Clover.Api` + `Clover.Worker`) is the going‑forward API; the original
> NestJS backend (`backend/`) is retained in the repository as a reference/fallback.

> **Legal notice.** Paid‑entry lotteries and raffles are regulated in many jurisdictions.
> Operating with real funds may require licensing and compliance review. Ensure you meet
> local regulatory requirements before enabling paid entry in production.

---

## Why MY CLOVER

- **Creator‑hosted** — every user can host their own lottery. The platform provides the
  rails; it is not the operator.
- **Crypto‑native** — deposits, entries, and payouts in each network's native coin (TRX on
  TRON), through internal custodial wallets with on‑chain settlement. A native transfer pays its
  own gas from the same balance — no separate token to acquire or fund.
- **Provably fair** — winners are drawn from a verifiable seed; the draw and every payout
  are recorded on‑chain and independently auditable.
- **Transparency‑first** — public per‑lottery wallet, on‑chain transaction history, and
  live platform statistics. No hidden mechanics, no fabricated numbers.

---

## Features

### Lottery hosting
- Guided three‑step creation (basic info → prize configuration → cover image)
- Time‑based draws executed automatically at the scheduled moment
- Up to 50 winners with fully customizable prize‑split percentages
- Optional ticket caps, categories, cover images, and shareable referral codes
- `draft → active → drawing → completed` lifecycle

### Provably‑fair draws & payouts
- Seed‑based winner selection (merit + random pools) stored with each lottery
- Automatic on‑chain payouts to winners
- Transparent fee split — **80% winners · 10% creator · 10% platform**
- Unpaid winners fall back to claimable prize records, so funds are never stranded

### Wallets & payments
- Settles in each network's native coin (TRX on TRON), with a dedicated wallet per lottery
- Custodial HD wallets managed by an isolated Go service — **private keys never leave it**
- Deposits, balances, and withdrawals verified directly against the chain

### Accounts & social
- Profiles with avatars, bios, and follower/following graphs
- Real‑time notifications, direct messaging (with user blocking, plus bulk message and chat deletion), and per‑lottery comments
- Points and referral rewards

### Subscriptions
- **Free** — up to 5 lotteries per month
- **Pro** — unlimited hosting for $20 / 30 days

### Admin control panel (`/admin`)
- Dashboard analytics — users, volume, fees, prizes, trends
- User management & moderation — roles, ban/suspend, fund freeze, withdrawal locks, session control
- Lottery management — edit, pin, hide, force‑draw, cancel
- Comment moderation — global feed, single & bulk delete, timed comment‑mutes, content filter (links, domains, words)
- Finance & treasury — platform wallet registry, on‑chain sweeps, gas top‑ups, P&L accounting, automation
- Broadcast announcements
- **Alerts** — system‑generated alert feed (system health, low gas, treasury, failed payouts/withdrawals, on‑chain & network mismatch) with severity, de‑duplication, and acknowledge/resolve
- **Audit log** — append‑only record of every administrative action

### Native mobile app
- iOS / Android client built with Expo (React Native), sharing the same backend and auth

### Languages (i18n)
- **22 languages live**, selectable from the in‑app switcher (cookie‑based — no URL change, no reload):
  English · فارسی (Persian) · العربية (Arabic) · עברית (Hebrew) · Deutsch · Français · Italiano ·
  Română · Türkçe · Español · Português (BR) · Português (PT) · Русский · Українська · Български (Bulgarian) ·
  Ελληνικά (Greek) · 简体中文 (Chinese · China) · 华语 (Chinese · Singapore) · 日本語 (Japanese) · 한국어 (Korean) ·
  ไทย (Thai) · हिन्दी (Hindi).
- Built on **next‑intl** with ICU MessageFormat (grammatically correct plurals per language) and a
  frozen per‑language glossary + tone guide. Every locale carries the full **665‑key** UI, kept in
  sync with English by an automated key‑parity gate (`npm run i18n:check`).
- LTR layout throughout; non‑Latin scripts render in their own webfont — Vazirmatn (Persian / Arabic),
  Heebo (Hebrew), Noto Sans (Greek), Noto Sans SC (Simplified Chinese), Noto Sans JP (Japanese),
  Noto Sans KR (Korean), Noto Sans Thai (Thai), Noto Sans Devanagari (Hindi), with Cyrillic and
  Latin‑Extended covered by the base typeface. Right‑to‑left languages are translated in place (no layout mirroring).
  More locales are rolling out toward a **26‑language** target.

---

## Architecture

Four independent services backed by a managed Postgres database:

```
        Web (Next.js · :3001)          Mobile (Expo · React Native)
                  │                                 │
                  └──────────────┬──────────────────┘
                                 │  Supabase JWT (ES256)
                                 ▼
                   ┌───────────────────────────┐        ┌──────────────────────────┐
                   │     API — ASP.NET Core     │        │   Supabase (Postgres)    │
                   │          /api/v1           │ ─────▶ │  Auth · RLS · Storage    │
                   └──────────────┬─────────────┘        └──────────────────────────┘
                                  │  internal key
                                  ▼
                   ┌───────────────────────────┐
                   │ Wallet service — Go (:8080)│ ─────▶  TRON network (native TRX)
                   │   custodial HD wallets     │
                   └───────────────────────────┘
```

| Service | Path | Stack | Port |
|---------|------|-------|------|
| Web app | `webapp/` | Next.js (App Router), React, TypeScript | `3001` |
| API | `backend-dotnet/` | ASP.NET Core (.NET 10), C# — `Clover.Api` + `Clover.Worker` | `5080` |
| API (legacy) | `backend/` | NestJS, TypeScript — retained as reference/fallback | `3000` |
| Wallet service | `crypto-wallet-service/` | Go, TronGrid | `8080` |
| Mobile | `apps/mobile/` | Expo, React Native | — |
| Database | `supabase/` | Supabase / Postgres — Auth, RLS, Storage | — |

- **Auth** — Supabase Auth issues JWTs; the API verifies them via Supabase OIDC/JWKS discovery.
- **Money** — the Go wallet service is the only component that holds private keys; the API
  reaches it over an internal key, and on‑chain balances are treated as the source of truth.
- **Security** — Row‑Level Security on every table; admin routes are guarded server‑side and
  service‑role access is strictly server‑only.

---

## Repository layout

```
lottery-app/
├─ webapp/                 # Next.js web app — public site, creator dashboard, admin panel
├─ backend-dotnet/         # ASP.NET Core API (.NET 10) — Clover.Api (HTTP) + Clover.Worker (on-chain queue + schedulers)
├─ backend/                # NestJS API — original backend, retained in git as a reference/fallback
├─ crypto-wallet-service/  # Go service — TRON custodial wallets & on-chain transfers
├─ apps/mobile/            # Expo (React Native) iOS/Android app
├─ supabase/migrations/    # Versioned Postgres schema migrations
└─ tests/                  # Test suites
```

---

## Getting started

### Prerequisites
- Node.js 18+ and npm
- Go 1.21+ (wallet service)
- A Supabase project (Postgres + Auth + Storage)
- TRON access — Nile **testnet** for development

### Configuration
Each service reads its own configuration. **Never commit secrets.**

| Service | File | Key values |
|---------|------|-----------|
| Web app | `webapp/.env.local` | Supabase URL & keys, `NEXT_PUBLIC_API_URL`, wallet‑service URL & internal key, optional `REDIS_URL` (shared cache L2) |
| API | `backend/.env` | Supabase service‑role key, JWKS, wallet‑service URL & internal key, `ALLOWED_ORIGINS`, optional `REDIS_URL` (shared rate‑limit) |
| Wallet service | `crypto-wallet-service/config.yaml` | database (pooler) URL, TRON network, internal key |
| Mobile | `apps/mobile/.env` | `EXPO_PUBLIC_*` (built from the web app's env) |

### Run (development)
```bash
# 1) Wallet service (Go) — http://localhost:8080
cd crypto-wallet-service
go build -o wallet_service.exe ./cmd/server
./wallet_service.exe

# 2) API (ASP.NET Core · .NET 10) — http://localhost:5080
#    Clover.Api serves HTTP; Clover.Worker runs the on-chain queue + schedulers (separate terminal).
cd backend-dotnet
ASPNETCORE_ENVIRONMENT=Development dotnet run --no-launch-profile --project src/Clover.Api
DOTNET_ENVIRONMENT=Development  dotnet run --no-launch-profile --project src/Clover.Worker
#    (Legacy NestJS API, retained for reference: cd backend && npm run start:dev)

# 3) Web app (Next.js) — http://localhost:3001
cd webapp
npm install
npm run dev

# 4) Mobile (Expo) — optional
cd apps/mobile
npm install
npm start
```

### Production build
```bash
# Wallet service
cd crypto-wallet-service && go build -o wallet_service.exe ./cmd/server

# API — multi-core PM2 topology. NOTE: the ecosystem currently launches the NestJS backend on :3000;
# the cutover to the ASP.NET Core backend (backend-dotnet/) is being finalized — see
# docs/backend-migration-status.md. N clustered HTTP instances + 1 worker (on-chain queue + schedulers).
cd backend && npm run build
pm2 start ecosystem.config.js   # from the repo root (first time)
pm2 reload clover-api           # zero-downtime deploy of a new build
pm2 restart clover-worker

# Web app — clustered under the same PM2 topology (rebuild, then zero-downtime reload)
cd webapp && npx next build
pm2 reload clover-web
```

---

## Database

The schema is managed through versioned SQL migrations in `supabase/migrations/`. Core
tables include `users`, `wallets`, `transactions`, `lotteries`, `lottery_tickets`,
`lottery_winners`, `subscriptions`, `notifications`, `follows`, `conversations`,
`messages`, `user_blocks`, `lottery_comments`, `platform_wallets`, `platform_settings`, and `audit_logs`.
**Row‑Level Security is enabled on every table.**

---

## Security & fairness

- Custodial keys are isolated inside the Go wallet service and are never exposed to the API
  or to clients.
- Every database table enforces Row‑Level Security; privileged operations run through a
  server‑only service role.
- Draws are seed‑based and verifiable; payouts and fees are recorded on‑chain.
- Every administrative action is written to an append‑only audit log.

---

## Project status

Active development. The web platform, API, wallet service, and admin control panel are
implemented; the native mobile app is in progress. The system runs against the TRON
**testnet** during development.

---

## License

Proprietary — all rights reserved. © MY CLOVER.
