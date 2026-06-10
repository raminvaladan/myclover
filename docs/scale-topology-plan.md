# Scale & Execution-Topology Plan (MY CLOVER)

> **🏁 STATUS: ALL 6 PHASES COMPLETE (2026-06-10, one session).** PM2 topology of 9
> processes live (4×api + 1×worker + 2×web + wallet + redis), shared rate-limit + cache
> L2, advisor fixes applied, capacity measured (k6), worker heartbeat + boot autostart +
> scale playbook in place. This document stays as the operating reference.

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

## چرا اصلاً این کار را کردیم؟ — شرح فنی کامل (برای یادآوری)

> این بخش عمداً فارسی است: مرجعِ یادآوریِ رامین. تاریخ تصمیم: ۲۰۲۶/۰۶/۱۰.

### ۱. مسئله‌ی اولیه
نگرانی این بود که «NestJS/Node فقط از یک هسته‌ی CPU استفاده می‌کند» و با رشد کاربران کم بیاوریم؛
دو گزینه روی میز بود: (الف) بهینه‌سازی همین ساختار، (ب) مهاجرت به PHP یا ASP.NET.

**حقیقت فنیِ ادعای «یک هسته»:** جاوااسکریپتِ Node روی یک thread اجرا می‌شود (event loop)؛
پس *یک پروسه‌ی* Node عملاً ~یک هسته برای اجرای JS مصرف می‌کند. اما این محدودیتِ «پروسه» است،
نه «پلتفرم» — راه‌حل استانداردش اجرای N پروسه (یکی به ازای هر هسته) با تقسیم اتصال‌ها بین‌شان
است (Node cluster). I/O هم اصلاً روی آن thread نیست (libuv thread pool + async sockets).

### ۲. چرا مهاجرت به PHP/ASP.NET رد شد
- **بار کاریِ این پلتفرم I/O-bound است، نه CPU-bound:** تقریباً تمام وقتِ هر درخواست صرف
  انتظار برای Supabase (REST ابری)، سرویس Go کیف‌پول، و TronGrid می‌شود. Node دقیقاً برای
  همین ساخته شده — event loop هزاران انتظارِ همزمان را با یک هسته نگه می‌دارد.
- **PHP ارتقا نیست:** مدل process-per-request برای این نوع بار، هم‌سطح یا کندتر است.
- **ASP.NET واقعاً سریع‌تر است ولی توجیه ندارد:** بازنویسیِ کاملِ بک‌اند یعنی ۶ تا ۹ ماه کار +
  ریسکِ باگِ مالی روی کدی که الان battle-tested است (خرید atomic، صفِ idempotent ـ pgmq،
  atomic draw-claim، RBAC + approval queue). در سیستمِ پولی، ریسکِ بازنویسی از هر مشکل
  پرفورمنسی گران‌تر است.
- **راه فرارِ آینده Go است، نه PHP/.NET:** اگر روزی مسیرِ مشخصی CPU-bound شد، فقط همان یک
  سرویس به Go منتقل می‌شود (الگوی strangler) — Go از قبل در استک هست (سرویس کیف‌پول).
- **اثبات تجربی (فاز ۵، پایین):** مسیرهای دیتابیسی با ۱ یا ۴ پروسه‌ی Node عدد یکسان دادند
  (~۸۱ req/s؛ کفِ latency = ۴۲۴ms = رفت‌وبرگشت به Supabase). یعنی گلوگاه هرگز runtime نبود؛
  مهاجرت PHP/.NET هیچ چیزی نمی‌خرید.

### ۳. راه‌حل انتخابی: «معماری را عوض نکن؛ توپولوژیِ اجرا را عوض کن»
- **فاز ۱ — چندپروسه‌ای کردن بک‌اند:** PM2 cluster ×۴ روی :3000 (همه‌ی هسته‌ها درگیر) +
  متغیر `APP_ROLE` برای تفکیک نقش: پروسه‌های `api` فقط HTTP؛ یک پروسه‌ی `worker` جدا برای
  صف pgmq و schedulerها (قرعه‌کشی/هشدارها/خزانه). **چرا تفکیک؟** (الف) با ۴ پروسه، صف و
  schedulerها نباید ۴ بار موازی اجرا شوند (هرچند idempotency نجات می‌داد، redundant بود)؛
  (ب) کارِ کندِ زنجیره‌ای (draw/payout چند ده ثانیه‌ای) نباید روی latency درخواست‌های کاربر
  اثر بگذارد — ایزوله شد.
- **فاز ۲ — همان کار برای وب:** Next.js کلاستر ×۲ روی :3001.
- **فاز ۳ — بهداشت DB:** فیکس‌های advisor (initplan ِ RLS و ایندکس‌های FK) که با scale معنا پیدا می‌کنند.
- **فاز ۴ — حالت اشتراکی:** وقتی N پروسه داری، rate-limit و کش باید «مشترک» شوند وگرنه سقفِ
  مؤثرِ rate-limit ×N می‌شود و کش N بار جدا گرم می‌شود → یک سرور Redis-protocol محلی
  (Garnet، چون MSI ِ Memurai روی این سیستم خراب بود) + storage ِ مقاوم با fallback به
  in-memory تا Redis هرگز نقطه‌ی شکست نباشد.
- **فاز ۵ — اندازه‌گیری به‌جای حدس:** k6؛ اعداد و تحلیل ظرفیت پایین سند.

### ۴. نتیجه در یک خط
با ~یک روز کار و **بدون یک خط بازنویسیِ منطق**، ظرفیت وب ۲.۴× شد (و تا ۸ هسته جا برای scale
دارد)، کار زنجیره‌ای از مسیر کاربر ایزوله شد، rate-limit واقعی شد، دیپلوی بدون قطعی شد
(`pm2 reload`)، و با عدد ثابت کردیم گلوگاهِ بعدی DB/شبکه است نه runtime — یعنی تصمیمِ
«مهاجرت نکن» از حدس به دانسته تبدیل شد.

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

### تحلیل ظرفیت — همین سخت‌افزار (۸ هسته / 8GB) چند کاربر را ساپورت می‌کند؟

> فارسی برای یادآوری. همه‌ی اعداد از تست‌های واقعی ۲۰۲۶/۰۶/۱۰ همین صفحه.

**مبنای محاسبه:**
- `۳۵۲.۶ req/s` روی مسیر کش‌شده = `۱۰,۶۱۷ پاسخ ÷ ۳۰ ثانیه` با ۵۰ کاربر همزمان، صفر خطا.
  ضرب در ۸۶,۴۰۰ ثانیه ⇒ ~۳۰.۵M درخواست/روز *اگر یکنواخت باشد* (ترافیک واقعی پیک دارد).
- این عدد **کفِ** ظرفیت است: k6 خودش روی همین ۸ هسته CPU می‌خورد + تست از پشت VPN بود +
  در کل تست هیچ خطا/restart ی رخ نداد (به مرز نرسیدیم).
- مسیر دیتابیسی (`~۸۱ req/s`) سقفِ سیستم نیست — قانون Little است:
  `۴۰ همزمانی ÷ ۰.۴۹s latency = ۸۱`. کفِ latency (۴۲۴ms) تماماً رفت‌وبرگشت به Supabase
  ابری از پشت VPN است؛ Node بیکار است. همزمانیِ بیشتر ⇒ throughput بیشتر، تا اشباعِ خودِ
  DB (که امروز به آن نزدیک هم نشدیم). روی هاستِ نزدیک به ریجن Supabase (RTT ـ ۱۰-۵۰ms)
  همین مسیر با همان ۴۰ همزمانی ⇒ ~۸۰۰-۲۰۰۰ req/s.

**ترجمه به کاربر** (فرض: کاربرِ فعال هر ۳-۴ ثانیه یک درخواست ⇒ ~۰.۳ req/s per user؛
ترکیب ترافیک: ~۷۰٪ کش‌شده، ~۲۰٪ صفحه/SSR، ~۱۰٪ دیتابیسی — تنگ‌ترین مسیر SSR است):

| سنجه | سقف اندازه‌گیری‌شده | «راحت» (با ضریب اطمینان ~۵۰٪) |
|---|---|---|
| درخواست ترکیبی پایدار | ~۳۵۰ req/s | **~۱۵۰-۲۰۰ req/s** |
| کاربر فعالِ همزمان | ~۱,۳۰۰-۱,۷۰۰ | **~۷۰۰-۱,۰۰۰** |
| کاربر فعال روزانه (DAU، پیک ≈ ۵-۱۰٪ همزمان) | ~۲۰-۳۰ هزار | **~۱۰-۲۰ هزار** |

**چه چیزی قبل از CPU می‌شکند؟ (نردبان گلوگاه، به ترتیب):**
1. **آپلودِ اینترنت خانگی** — `۳۵۰ req/s × ~27KB ≈ ۷۸ Mbps` آپلود؛ اگر از خانه سرو شود، خطِ
   اینترنت خیلی قبل از CPU پر می‌شود ⇒ راه‌حل: CDN جلوی استاتیک + هاستِ واقعی (go-live).
2. **Compute tier ِ Supabase** — اولین گلوگاه نرم‌افزاریِ واقعی؛ مانیتور + ارتقای یک‌کلیکی.
3. **Rate-limit ِ TronGrid** — برای عملیات زنجیره‌ای؛ صفِ pgmq و کشِ on-chain دقیقاً برای
   همین ساخته شد (در پیک، خرید صف می‌شود نه fail — پول همیشه امن است).
4. **CPU وب** — تازه اینجا `pm2 scale clover-web/api N` به کار می‌آید و بعد سرور قوی‌تر.

**نکته‌ی دفاعی:** چون هر کلاینت با throttle به ۶۰ درخواست/دقیقه محدود است (و از فاز ۴ این
سقف بین همه‌ی instance ها «واقعی» است)، هیچ کاربرِ منفردی نمی‌تواند بیش از ~۰.۳٪ ظرفیت را
مصرف کند.

**یادآوری ابزارها:** تکرار این اندازه‌گیری‌ها ⇒
`.runtime\k6\k6.exe run -e TARGET=<url> -e VUS=<n> -e DURATION=30s tests\load\k6-probe.js`؛
برای تستِ مسیرهای :3000 اول `THROTTLE_LIMIT` را در `backend/.env` بالا ببر و
`pm2 reload clover-api`، و بعدِ تست حتماً حذف + reload (برگشتِ سقف را با burst ـ ۶۵تایی
چک کن: اولین 429 باید حوالی #61 باشد).

## Phase 6 — Scale-out playbook + ops hardening ✅ (2026-06-10)

### Worker heartbeat (the silent-failure blind spot, closed)
Every periodic check — including AlertsScheduler itself — runs INSIDE the worker process,
so a dead/wedged worker silently stalls the queue (draws/payouts/ticket payments) AND the
alerting that should report it. Now (`backend/src/alerts/worker-heartbeat.ts`):
- **WorkerHeartbeat** (worker role) stamps `platform_settings.worker_heartbeat` every 60s
  (10s abort-timeout + one quick retry per beat — the Supabase link blips occasionally).
- **WorkerHeartbeatMonitor** (api role, cluster instance 0 only — `NODE_APP_INSTANCE`)
  checks the stamp age every 3 min from an independent process: stale > 5 min
  (`WORKER_HEARTBEAT_STALE_MS`) → dedup-coalesced **crit** alert at /admin/alerts; fresh
  again → auto-resolve. Skew-safe: both sides read the same host clock.
- **Verified live 2026-06-10:** stopped clover-worker + staled the stamp → monitor raised
  `⛔ Background worker not responding`; restarted worker → auto-resolved. (Also surfaced
  during testing: the HOST clock was ~87s behind Supabase — `w32tm /resync` recommended;
  monitor unaffected by skew by design.)

### Boot autostart (Windows, this host)
`HKCU\…\Run` → `wscript … pm2-resurrect.vbs` (windowless) → `pm2.cmd resurrect`
(absolute paths — this machine has PATH quirks). Files live in `C:\Users\RAMIN\.pm2\`.
After any topology change run `pm2 save` so the dump matches. On a future Linux host this
becomes `pm2 startup` + systemd. (logrotate was installed in Phase 2: 20M × 14.)

### Playbook ِ مقیاس — «کِی، چی را scale کنیم» (فارسی برای یادآوری)

| علامت (اندازه بگیر، حدس نزن) | اقدام |
|---|---|
| CPU/latency ِ دیتابیس در داشبورد Supabase به‌طور پایدار بالا | ارتقای compute tier (یک کلیک)؛ اگر فقط «خواندن» سنگین است → read replica |
| آپلود اینترنت/سرور اشباع (پهنای باند، نه CPU) | CDN جلوی استاتیک‌ها + هاست نزدیک ریجن Supabase (در گو-لایو) |
| CPU ِ پروسه‌های `clover-web`/`clover-api` پایدار بالای ~۷۰٪ (`pm2 monit`) | `pm2 scale clover-web/api N` به‌سمت تعداد هسته؛ بعد سخت‌افزار بزرگ‌تر |
| وب‌تیر بیش از **یک ماشین** شد | Redis مشترک از قبل هست (فاز ۴ — فقط `REDIS_URL` را به ماشین‌ها بده) + یک LB واقعی (nginx/Caddy) جلوی همه |
| یک endpoint ِ مشخص CPU-bound شد (پروفایل کن!) | همان یک سرویس را به **Go** استخراج کن (strangler) — نه بازنویسی کل |
| صف pgmq به سقف رسید (backlog رشد می‌کند با worker سالم) | اول `MAX_INFLIGHT` ِ worker را بالا ببر؛ بعد صف به Redis/BullMQ یا RabbitMQ با حفظ قرارداد idempotent ِ handlerها |
| `429` های زیاد برای کاربران واقعی | `THROTTLE_LIMIT`/`THROTTLE_TTL_MS` در `backend/.env` + reload |
| ریبوت/کرش ویندوز | autostart خودکار (بالا)؛ دستی: `pm2 resurrect` |

**ثابت‌ها:** `clover-worker` همیشه ×۱ (صف idempotent است ولی ۱ کافی و تمیز است) ·
`clover-wallet` همیشه ×۱ (نگه‌دارنده‌ی کلیدها — هرگز scale نکن) · بعد از هر تغییر توپولوژی
`pm2 save` · مانیتورینگ: `/admin/alerts` (شامل heartbeat ِ worker) + `pm2 monit` ·
`API_INSTANCES`/`WEB_INSTANCES` روی سرور واقعی به‌سمت تعداد هسته بازتنظیم شود.

---

## Decision log

- **2026-06-10** — Migration to PHP/ASP.NET rejected (PHP = no perf upgrade; .NET = real but unjustified rewrite cost/risk vs battle-tested money paths). Strategy = topology scaling on NestJS + Go-extraction escape hatch. Phase 1 executed the same day.
