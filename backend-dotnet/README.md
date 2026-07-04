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
│  ├─ Clover.Api/      — HTTP host: /api/v1, Supabase-JWT auth, CORS, YARP strangler, controllers
│  └─ Clover.Worker/   — background host (pgmq worker + schedulers) — skeleton, filled in Phase 1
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
dotnet run --no-launch-profile --project src/Clover.Api

# quick checks
curl http://localhost:5080/health
curl http://localhost:5080/api/v1/lottery/categories   # served natively by ASP.NET
curl http://localhost:5080/api/v1/lottery              # proxied to NestJS (not yet migrated)
```

## Contract tests (parity gate)

With both backends running:

```powershell
$env:NEST_BASE='http://localhost:3000'; $env:NET_BASE='http://localhost:5080'
dotnet test tests/Clover.ContractTests
```

Add each newly-migrated endpoint to `PublicGetParityTests` before flipping its YARP route.

## Migration phases

0. **Skeleton + safety net** ✅ — solution, Npgsql data layer, Supabase-JWT auth, `/api/v1`, first
   endpoint (`lottery/categories`), YARP strangler, contract tests.
1. Port modules behind the proxy (low → high risk; worker/schedulers last).
2. Full cutover + soak + testnet E2E.
3. Delete NestJS `backend/`.
