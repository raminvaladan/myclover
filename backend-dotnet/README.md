# Clover backend — ASP.NET Core (migration target)

ASP.NET Core port of the NestJS `backend/`. Built with the **strangler** pattern: this app fronts
`/api/v1/*`, serves the routes already migrated, and **proxies everything else to the live NestJS
backend** (via YARP) until each module is ported. The database stays on **Supabase** (Auth, Postgres,
Storage, Realtime, Vault, keys) — this migration replaces only the backend. See
`../docs/backend-db-migration-plan.md`.

## Structure

```
backend-dotnet/
├─ Clover.slnx
├─ src/
│  ├─ Clover.Core/     — config (CloverOptions) + Npgsql/Dapper data layer (Db)
│  ├─ Clover.Api/      — HTTP host: /api/v1, Supabase-JWT auth, CORS, YARP strangler
│  │    ├─ Controllers/  — Lottery(categories+reads), Notification, Block, Follow, Comment, Wallet
│  │    ├─ Services/     — Notification, Block, Follow, Comment, Wallet(+WalletServiceClient→Go), LotteryRead
│  │    └─ Infrastructure/ — exceptions (+ValidationException array-message), RawJson (+Created 201), Validate (ParseUUID→400), CommentModeration
│  └─ Clover.Worker/   — background host: pgmq QueueConsumer + IJobHandlers (draw/ticket/subscription)
│                        + schedulers (draw/alerts/treasury/heartbeat via IntervalService). References
│                        Clover.Api to share the money services (DrawService, AlertsService, handlers).
└─ tests/
   └─ Clover.ContractTests/ — differential parity tests (ASP.NET :5080 must equal NestJS :3000)
```

## Data access

Direct **Npgsql + Dapper** to the (currently Supabase) Postgres — no PostgREST. RPCs are called as
`select fn(...)`; the money/atomic DB functions are kept as-is, never re-derived in C#. When/if the DB
moves local, this is a connection-string change only.

## Auth

Validates **Supabase GoTrue JWTs** (ES256/RS256) via OIDC discovery at
`{SupabaseUrl}/auth/v1/.well-known/openid-configuration` — identical contract to NestJS, so webapp +
mobile need zero change. `sub` → user id; role/username from `user_metadata`.

## Configuration

Non-secret defaults live in `src/Clover.Api/appsettings.json`. **Secrets** (DB connection string,
Supabase keys, wallet internal key) go in `src/Clover.Api/appsettings.Development.json`, which is
**gitignored** (copy from `appsettings.Development.example.json`). Mirrors the
`crypto-wallet-service/config.yaml` pattern.

## Run (dev)

```powershell
# API on http://localhost:5080  (proxies un-migrated /api/v1/* to NestJS on :3000)
# NOTE: set the env explicitly — `--no-launch-profile` skips launchSettings, so the environment
# defaults to Production and appsettings.Development.json (which holds the connection string) is NOT
# loaded → every DB endpoint 500s with "ConnectionString is not configured".
$env:ASPNETCORE_ENVIRONMENT='Development'
dotnet run --no-launch-profile --project src/Clover.Api

# Background worker — SEPARATE process. NOTE: a Worker host reads DOTNET_ENVIRONMENT (NOT
# ASPNETCORE_ENVIRONMENT), so set that one or its appsettings.Development.json won't load. Its
# Development secrets (connection string + wallet key) live in Clover.Worker/appsettings.Development.json
# (gitignored; copy from the .example). Run exactly ONE, and do NOT also run the NestJS PM2 worker —
# both draining the shared pgmq queue is idempotent but redundant.
$env:DOTNET_ENVIRONMENT='Development'
dotnet run --no-launch-profile --project src/Clover.Worker

# quick checks
curl http://localhost:5080/health
curl http://localhost:5080/api/v1/lottery/categories   # served natively by ASP.NET
curl "http://localhost:5080/api/v1/follow/search?q="   # served natively → []
```

## Contract tests (parity gate)

With both backends running:

```powershell
$env:NEST_BASE='http://localhost:3000'; $env:NET_BASE='http://localhost:5080'
# optional: exercise JWT-authed GETs too (self-skips if unset)
$env:TEST_EMAIL='...'; $env:TEST_PASSWORD='...'
dotnet test tests/Clover.ContractTests
```

- `PublicGetParityTests` — anonymous GETs (categories, lottery list, `follow/search`). Add each
  newly-migrated public endpoint here before flipping its YARP route.
- `AuthedGetParityTests` — logs in against the live NestJS backend for a real token, then diffs
  JWT-authed GETs (`notifications`, `unread-count`, `blocks`, `blocks/status/:self`) across both
  backends. Self-skips without `TEST_EMAIL`/`TEST_PASSWORD` so `dotnet test` stays green.

## Migration phases

0. **Skeleton + safety net** ✅ — solution, Npgsql data layer, Supabase-JWT auth, `/api/v1`, first
   endpoint (`lottery/categories`), YARP strangler, contract tests.
1. **Port modules behind the proxy** (low → high risk; worker/schedulers last) — 🏁 **COMPLETE.**
   All ~15 modules native: social cluster, `comment`/`wallet`/`lottery`(read), `users`/`auth`/`message`,
   `subscription`, `lottery`(write + draw), RBAC + `admin-finance`, and `Clover.Worker` (pgmq consumer +
   on-chain draw/ticket/subscription handlers + schedulers + heartbeat). Build 0/0; read-only shapes +
   RPC signatures validated via execute_sql. Remaining before trusting it: full parity-harness run +
   testnet E2E of the mutations (draws, payments, sweeps) — none run vs prod.
2. **Full cutover + soak + testnet E2E** — ✅ **COMPLETE (2026-07-04).** Validated the whole .NET
   stack live on TRON Nile (lottery create / buyTicket / purchase-pro / on-chain draw with payouts /
   auto-sweep / full admin panel). NestJS worker down, `Clover.Worker` draining the queue.
3. **Finalize operational cutover** — ✅ **DONE (2026-07-04).** `ecosystem.config.js` now runs
   `Clover.Api` (:5080) + `Clover.Worker` under PM2 (replacing the NestJS api/worker); webapp
   `NEXT_PUBLIC_API_URL` + code fallbacks point at :5080. **NestJS `backend/` is NOT deleted** — it
   is retained in git as reference/fallback (decision reversed 2026-07-04). Optional pending infra:
   throttler/rate-limit (auth + buyTicket unthrottled); double-notify cleanup.
