# Scale & Execution-Topology Plan (MY CLOVER)

**Goal:** serve maximum traffic from the existing hardware (and any future server) by
changing the *execution topology* — NOT the stack. Decision of 2026-06-10 (Ramin +
Claude): **no migration** to PHP/ASP.NET; NestJS stays. The workload is I/O-bound
(Supabase HTTP, Go wallet service, TronGrid), which Node handles well — the single-core
limit is a *process* property, solved by running N processes. If a specific path ever
becomes CPU-bound, the escape hatch is extracting *that one service* to **Go**
(strangler pattern), never a big-bang rewrite.

**Why this is safe now:** the perf/reliability initiative already made every money path
multi-instance-safe — atomic draw claims (`claim_lottery_for_draw`), idempotent pgmq
handlers (at-least-once + visibility timeout), idempotent publish, alert dedup keys.
Topology change is therefore a *deployment* change, not a logic change.

**Tracker convention:** ✅ done · 🔜 next · ⏳ later · ❓ needs a decision.

---

## Phase 1 — Backend multi-core: PM2 cluster + role split ✅ (2026-06-10)

**Shipped.** One build (`backend/dist/main.js`), three run modes via `APP_ROLE`:

| Role | What runs | Instances |
|---|---|---|
| `api` | HTTP only — queue worker + schedulers disabled | 4 × cluster mode, sharing :3000 |
| `worker` | pgmq QueueWorker + Lottery/Alerts/Treasury schedulers, **no HTTP** (`createApplicationContext`) | 1 × fork mode |
| `all` (default) | everything in one process — pre-Phase-1 behaviour, used by `npm run start:dev` | — |

**Files:**
- `backend/src/common/app-role.ts` — role resolver (`appRole/runsBackgroundJobs/servesHttp`), unknown role fails fast.
- `backend/src/main.ts` — worker branch (no HTTP), `enableShutdownHooks()`, `process.send('ready')` after `listen()` for PM2 `wait_ready` → zero-downtime `pm2 reload`.
- Role gates in the 4 background drivers: `queue/queue.worker.ts`, `lottery/lottery.scheduler.ts`, `alerts/alerts.scheduler.ts`, `admin-finance/treasury.scheduler.ts`. (The `onModuleInit` in draw/lottery/subscription services only *register* queue handlers — intentionally left in all roles; they never fire without the worker poll loop.)
- `ecosystem.config.js` (repo root) — `clover-api` (cluster ×`API_INSTANCES`, default 4) + `clover-worker` (fork ×1). `cwd: backend/` so `backend/.env` keeps loading.

**Runbook (replaces `npm run start:prod`):**
```powershell
cd C:\Ramin\prj\lottery-app\backend ; npm run build
cd C:\Ramin\prj\lottery-app ; pm2 start ecosystem.config.js   # first time
pm2 reload clover-api ; pm2 restart clover-worker              # deploy a new build
pm2 ls ; pm2 logs ; pm2 scale clover-api <N>                   # operate
```

**Verified 2026-06-10:** 4 api + 1 worker online; worker logs show all 4 drivers started
+ "no HTTP"; each api instance logs all 4 drivers `disabled (APP_ROLE=api)`;
`GET /api/v1/follow/search` → HTTP 200 with live Supabase data; ~80 MB RSS per instance
(~400 MB total); `pm2 save` done.

**Sizing note:** default 4 instances on the current 8-core/8 GB host (webapp + Go +
OS need headroom). On a dedicated server raise toward core count (`pm2 scale clover-api 8`).

**Known Phase-1 trade-offs (accepted, fixed later):**
- `@nestjs/throttler` buckets are per-process → effective per-client limit up to 4× 60 req/min until Redis storage (Phase 4).
- Worker is a single process; if it dies PM2 auto-restarts it (pgmq VT + idempotency cover the gap). A worker-down heartbeat alert is a Phase 6 item (AlertsScheduler runs *inside* the worker, so it can't report its own death).
- Windows quirk: PM2 daemon inherits PATH; if started from a shell without `powershell.exe` in PATH, `pm2 ls` mem/cpu read 0 (`pidusage ENOENT`) — harmless; fix by `pm2 kill` + start from a normal terminal.
- On Windows, Node cluster uses OS handle distribution (SCHED_NONE) — connection spread can be uneven; on a Linux prod host it becomes round-robin. Functionally identical.

---

## Phase 2 — Webapp multi-core: Next.js under PM2 ✅ (2026-06-10)

**Shipped.** `clover-web` added to `ecosystem.config.js`: cluster ×2 (`WEB_INSTANCES`)
over `node_modules/next/dist/bin/next start -p 3001` — next's bin is a JS entry, so Node
cluster can wrap it. Confirmed Next **16.2.6** runs its server in-process and shares
:3001 cleanly under cluster mode (no EADDRINUSE, no restart loop).

**Verified 2026-06-10:** both instances online with ↺ 0, each "✓ Ready in ~830ms",
error logs empty; `/` → 200 (56 KB), `/api/stats` → 200, `/api/lotteries` → 200 (live
data); ~140 MB RSS/instance. `pm2 save` re-run (full 4+1+2 topology in dump);
`pm2-logrotate` installed (max_size 20M · retain 14).

- The P4 **process-local TTL cache** (`/api/lotteries`, `/api/stats`) is now per-instance:
  correctness unchanged (TTL-bounded), hit-rate splits across instances until Redis L2 (Phase 4).
- Deploy runbook: `cd webapp && npx next build` → `pm2 reload clover-web` (zero-downtime).
- Boot autostart deliberately deferred to Phase 6 (`pm2-windows-startup` vs Task Scheduler decision).
- Still open from this phase: Ramin's E2E sanity pass (login → buy → draw on testnet) through the clustered web tier.

## Phase 3 — DB hygiene: Supabase advisor fixes ✅ (2026-06-10)

**Shipped** — migration `20260610170000_advisor_perf_fixes.sql` (applied live via MCP,
mirrored in `supabase/migrations/`):
- `auth_rls_initplan` ×4 fixed — `auth.uid()` → `(select auth.uid())` in
  `admin_access_self_read`, `admin_alerts_admin_read`, and the aar policies.
- `aar_requester_read` + `aar_approver_read` **merged into one `aar_read`** policy
  (permissive policies OR together, so the merged OR policy is semantically identical) —
  also clears `multiple_permissive_policies`.
- FK covering indexes added: `idx_admin_alerts_acknowledged_by`,
  `idx_admin_alerts_resolved_by`, `idx_platform_wallets_wallet_id`.

**Verified 2026-06-10:** RLS semantics unchanged — simulated admin JWT sees own
`admin_access` row + all 5 requests + all alerts; simulated non-admin JWT sees 0/0/0.
Advisor re-run: **all 8 perf warnings cleared**; only `unused_index` INFOs remain
(left alone on purpose — usage data is meaningless pre-launch).

**Decisions:**
- `increment_lottery_views` **kept as-is** (SECURITY DEFINER, anon-callable): body is a
  single guarded UPDATE, `search_path` pinned; inflation risk is cosmetic-only. A real
  anti-inflation fix (dedup/rate-limit) is a product decision for later.
- Leaked-password protection stays a launch-day dashboard toggle (tracked in memory).

## Phase 4 — Shared state: Redis layer ✅ (2026-06-10)

**Shipped — server is Microsoft Garnet, not Memurai.** Ramin picked Memurai, but its MSI
fails on this host with 1603 (`SFXCA: Failed to create temp directory. Error code 5`)
in BOTH silent and interactive installs (Windows-Installer custom-action issue; a
pending Windows-Update reboot is the prime suspect). Pivoted to **Garnet v1.1.10**
(Microsoft, MIT, Redis-protocol): single `GarnetServer.exe` in `.runtime/garnet`
(gitignored), framework-dependent → installed the **.NET 10 runtime** via winget
(exe bundle — installs fine where MSI fails). Same `REDIS_URL`, so swapping to real
Redis/Memurai later is a config change only.

- `clover-redis` joined the PM2 topology: `--bind 127.0.0.1` (localhost-only) `--port
  6379 --lua -m 256m -i 16m`. ~50-60 MB RSS.
- **Compat probe passed** (`.runtime/garnet-compat-test.mjs`): the exact
  `@nest-lab/throttler-storage-redis` Lua script (EVAL) + the cache pattern
  (SET PX / pipelined GET+PTTL) behave identically on Garnet.
- Backend: `ThrottlerModule.forRootAsync` + `ThrottlerStorageRedisService` wrapped in
  **`common/resilient-throttler-storage.ts`** — on any Redis error it falls back to the
  in-memory store, so Redis is never a point of failure (worst case = pre-Phase-4
  per-process buckets). Env-gated: no `REDIS_URL` → exactly the old config.
- Webapp: `lib/redis.ts` (best-effort singleton, fail-fast timeouts) + `lib/ttl-cache.ts`
  gained an opt-in `namespace` → L2 in Redis under `cache:<ns>:<key>`; L1 freshness is
  derived from the L2 entry's remaining PTTL so end-to-end staleness stays ≤ ttlMs.
  Opted in: `/api/lotteries` ('lotteries', 20s) + `/api/stats` ('stats', 300s); the
  per-user on-chain caches (balance etc.) deliberately stay L1-only.
- `REDIS_URL=redis://127.0.0.1:6379` appended to `backend/.env` + `webapp/.env.local`.

**Verified 2026-06-10:**
- Shared rate limit: 70 requests against the 4-instance cluster → **exactly 60×200 then
  10×429, first 429 at request #61** (pre-Phase-4 this needed ~240 requests — buckets
  were per-process).
- L2 cache live: `cache:lotteries:public-grid` (pttl ~18.4s) + `cache:stats:landing`
  (pttl ~299.6s) present in Garnet after hitting the routes; both routes 200.
- All 9 PM2 processes online after `pm2 reload` (zero-downtime) + `pm2 save`.

**License note:** Memurai Developer would have been dev/test-only anyway; Garnet is MIT.
The future Linux production host should run real Redis (or keep Garnet) — `REDIS_URL`
makes that a deployment detail.

## Phase 5 — Load test & capacity baseline (k6) ✅ (2026-06-10)

**Shipped.** k6 **v2.0.0** from the release ZIP into `.runtime/k6` (MSI install avoided —
broken on this host, see Phase 4). One parametrized probe: `tests/load/k6-probe.js`
(`TARGET`/`VUS`/`DURATION` via env). New permanent knobs in `app.module.ts`:
`THROTTLE_TTL_MS` / `THROTTLE_LIMIT` (defaults unchanged 60/min) — set high + `pm2 reload
clover-api` for load tests, remove + reload after (verified restored: first 429 at #61).

**Results (2026-06-10, 30s runs, k6 sharing the same 8-core host — read as a capacity
FLOOR and for relative scaling, not a precise ceiling; Supabase reached through a VPN):**

| Test | Target | Instances | VUs | req/s | p95 | errors |
|---|---|---|---|---|---|---|
| A | web `/api/lotteries` (cached grid) | **2× web** | 50 | **352.6** | 262 ms | 0% |
| C | web `/api/lotteries` (cached grid) | **1× web** | 50 | **148.7** | 619 ms | 0% |
| B | web `/` (homepage SSR) | 2× web | 20 | 80.2 | 447 ms | 0% |
| D | api `follow/search` (Supabase round-trip) | **4× api** | 40 | **81.4** | 534 ms | 0% |
| E | api `follow/search` (Supabase round-trip) | **1× api** | 40 | **80.4** | 559 ms | 0% |

**Findings:**
1. **Web tier scales with instances** — 1→2 = **2.37×** throughput and p95 619→262 ms.
   The cluster topology (Phases 1–2) does exactly its job on CPU-bound serving.
2. **API DB paths are upstream-bound, not Node-bound** — min latency 424 ms ≈ the
   Supabase REST round-trip (cloud + VPN); 4× instances ≈ same ~81 req/s as 1×.
   Throughput here is concurrency ÷ RTT (Little's law): the SAME 40-concurrency from a
   production host near the Supabase region (10–50 ms RTT) is ~800–4000 req/s. The fix
   at scale is locality + caching + fewer round-trips — never more Node instances.
   This confirms the original migration-decision analysis: the bottleneck was never the
   runtime, so PHP/.NET would have bought nothing.
3. **Zero errors across ~22k requests; no process restarts under load.**
4. Ballpark for launch: ~350 req/s on the public grid ≈ 30M hits/day from THIS dev box —
   web capacity is not a launch risk; watch the DB tier instead.

**Go-live inputs (feeds network plan P4):** deploy web+api near the Supabase region;
keep the L2 cache; the dev-box VPN inflates RTT ~10×.

## Phase 6 — Scale-out playbook + ops hardening ⏳

- Boot autostart (`pm2-windows-startup` now; systemd `pm2 startup` on a future Linux host), `pm2-logrotate`.
- Worker heartbeat: tiny external check (or api-role-side alert) that fires an `admin_alerts` row if pgmq backlog grows / worker stops ticking.
- **Documented triggers** (measure → act):
  - DB CPU/latency sustained high → upgrade Supabase compute tier; read-heavy → read replica.
  - Web tier > 1 *machine* → Redis becomes mandatory (Phase 4), plus a real LB (nginx/Caddy) in front.
  - A specific endpoint CPU-bound at scale → extract that service to **Go** (strangler), keep the rest.
  - pgmq throughput ceiling → move queue to Redis/BullMQ or RabbitMQ (keep idempotent handler contracts).
- Revisit `API_INSTANCES` sizing on real hardware.

---

## Decision log

- **2026-06-10** — Migration to PHP/ASP.NET rejected (PHP = no perf upgrade; .NET = real but unjustified rewrite cost/risk vs battle-tested money paths). Strategy = topology scaling on NestJS + Go-extraction escape hatch. Phase 1 executed the same day.
