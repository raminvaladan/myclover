# 🎯 Lottery App — Monorepo

A fast, clean, and scalable monorepo for a lottery-style product with:
- **Mobile app** (Expo + React Native)
- **Web app** (Next.js 14, App Router)
- **API service** (Fastify, in-memory repos for MVP)
- **Background worker** (jobs for draw scheduling, payouts; stubbed for MVP)
- Shared **schemas**, **SDK**, **UI kit**, and **utils**

> ⚠️ Legal note: Lottery/raffle with paid entry is regulated in many countries (crypto or fiat). This codebase ships with *in-memory mocks* and feature flags so you can prototype safely. Ensure compliance before enabling paid features.

---

## 📂 Repository Layout

```
lottery-app/
├─ apps/
│  ├─ web/                     # Next.js 14 (App Router) — public site + dashboard
│  └─ mobile/                  # Expo React Native app
│
├─ services/
│  ├─ api/                     # Fastify REST/tRPC (MVP uses in-memory repositories)
│  └─ worker/                  # Background jobs (blockchain sync, draw scheduler, payouts)
│
├─ packages/
│  ├─ ui/                      # Cross-app UI kit
│  │  ├─ web/                  # React components for web
│  │  └─ mobile/               # React Native counterparts for mobile
│  ├─ sdk/                     # TypeScript API client (fetch + zod validation)
│  ├─ schemas/                 # Shared domain types & zod schemas (Box, Entry, Wallet, User)
│  ├─ config/                  # Shared configs (eslint, tsconfig base, tailwind preset)
│  └─ utils/                   # Reusable utilities (date, format, validation)
│
├─ infra/
│  ├─ docker/                  # docker-compose files for local stacks
│  ├─ ci/                      # CI/CD pipelines (e.g., GitHub Actions)
│  └─ k8s/                     # Kubernetes manifests (for later scale-out)
│
├─ .cursor/rules/              # Cursor workspace rules (always apply)
├─ .env.example                # Example environment variables (no secrets)
├─ package.json                # pnpm workspaces root + turbo scripts
├─ turbo.json                  # Turborepo pipeline config
└─ README.md
```

---

## 🧭 Responsibilities (short & clear)

### apps/web
- Next.js (App Router) for marketing pages, Terms/FAQ, and **Creator/Customer dashboards**.
- Talks to `services/api` via `packages/sdk`.
- Uses shared types from `packages/schemas` and shared UI from `packages/ui/web`.

### apps/mobile
- Expo + `expo-router` navigation.
- Uses `packages/sdk` to call the API and `packages/schemas` for types.
- Mirrors UX flows from web (Boxes list, Box details, Join, Wallet, Profile).

### services/api
- Fastify server exposing REST endpoints (or tRPC if you prefer).
- MVP uses **in-memory repositories** in `adapters/repo/*.mem.ts`.
- Domain logic (create/list Boxes, join entries, draw, escrow/payout stubs).
- Randomness module: **commit-reveal** now; VRF adapter can be added later.

### services/worker
- Background jobs (cron/queue) for:
  - draw scheduling (at `endAt`)
  - blockchain sync (TRON/USDT listener) — **stub for MVP**
  - payouts (hot-wallet signer) — **stub for MVP**
- Isolated from `api` so web load won’t block critical jobs.

### packages/schemas
- Source of truth for all **domain models** and **validation** (zod).
- Example: `Box`, `Entry`, `Wallet`, `User`, DTOs for API requests/responses.
- Ensures **type parity** across web, mobile, and API.

### packages/sdk
- Thin, typed client for calling API endpoints with runtime validation (zod).
- Eliminates duplicate `fetch` code in web and mobile.

### packages/ui
- Shared design system:
  - `ui/web`: React components for Next.js (e.g., Button, Card, BoxCard)
  - `ui/mobile`: RN components with equivalent API (styling differences abstracted)

### packages/config
- Centralized configs (ESLint rules, base `tsconfig`, Tailwind preset).
- Keeps consistency across all apps/services.

### packages/utils
- Small, framework-agnostic helpers (currency/USDT formatters, ISO date utils, validators).

### infra/*
- **docker/**: Compose files to spin up local services later (e.g., Postgres, Redis).
- **ci/**: CI/CD pipelines (lint/test/build/deploy).
- **k8s/**: Manifests for production when you scale.

---

## ⚙️ Prerequisites

- Node.js 18+  
- **pnpm** (`npm i -g pnpm`)  
- (Optional) Android emulator or Expo Go on your device

---

## 🚀 Getting Started

From repo root:

```bash
pnpm i          # install all workspace deps
pnpm dev        # turbo runs dev scripts across apps/services (if configured)
```

Run individually:

```bash
# API (Fastify)
cd services/api
pnpm i
pnpm dev        # starts on http://localhost:4000

# Mobile (Expo)
cd apps/mobile
pnpm start      # press 'w' for web preview or scan QR with Expo Go

# Web (Next.js)
cd apps/web
pnpm dev        # starts on http://localhost:3000
```

---

## 🔐 Environment Variables

Copy `.env.example` to the relevant `.env` files. Examples:

**root `.env.example` (suggested keys)**
```
NODE_ENV=development
APP_URL=http://localhost:3000
API_URL=http://localhost:4000

# TRON (use testnet in dev)
TRON_NETWORK=nile
TRON_OWNER_PRIVATE_KEY= # test key only
TRON_USDT_CONTRACT=     # testnet contract or stub
```

**apps/mobile/.env** (Expo public var)
```
EXPO_PUBLIC_API_URL=http://localhost:4000
```

> Never commit real secrets. Use `.env` locally and a secrets manager in CI/CD.

---

## 🎲 Draw Transparency (MVP)

**Commit-Reveal** (provable without blockchain):
1. On Box creation the server commits `hash(seed)` and stores the hash publicly.
2. After entries close, the server reveals `seed`.
3. Winner index = `keccak256(seed + entry_index) % total_entries`.
4. Expose a **Proof** page that shows `seed`, `hash(seed)`, and the winner calculation.

> Later you can swap to a **VRF adapter** (e.g., Chainlink) with the same interface.

---

## 🧪 Data & DB Strategy

- MVP: **in-memory repositories** → fastest iteration, zero setup.
- Final step: swap `adapters/repo/*.mem.ts` with real **Postgres/Prisma** implementations.  
  *No changes in controllers/services required if interfaces stay intact.*

---

## 🧱 Project Rules (enforced in Cursor)

- No Persian in code/comments/filenames.
- No hardcoded secrets; use env vars.
- Keep the modular structure: `apps/`, `services/`, `packages/`, `infra/`.
- Use TypeScript `strict` everywhere.
- Gate risky features behind **feature flags** (e.g., `paid-entry`).
- When asking for changes: **file path → search → exact insert/replace**.
- Commands must be copy-pasteable.
- Production-grade patterns; avoid quick hacks.

---

## 🗺️ Roadmap

- [ ] Flesh out `packages/schemas` (Box, Entry, Wallet, User + DTOs)
- [ ] Implement `packages/sdk` and replace mock fetches in apps
- [ ] Build basic UI kit (`packages/ui`) and reuse across web/mobile
- [ ] Add worker job stubs (draw scheduler) + feature flags
- [ ] Replace in-memory repos with Prisma/Postgres
- [ ] Add TRON listener + payout signer (testnet only for dev)
- [ ] Hardening: auth, rate-limit, anti-abuse, audit logs

---

## 📄 License

Proprietary — internal use while validating product concept. Update before public release.
