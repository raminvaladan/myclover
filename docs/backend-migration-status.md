# وضعیتِ مهاجرتِ بک‌اند (NestJS → ASP.NET Core) — سندِ resume

> **این را اول بخوان.** ردیابِ تک‌نگاهی: چه شده، چه مانده، و runbookِ ادامه. نقشهٔ کامل: `backend-db-migration-plan.md`. جزئیاتِ حافظه: memory `backend-db-migration-initiative`.
> **آخرین به‌روزرسانی:** ۲۰۲۶-۰۷-۰۴ (پایانِ فاز ۰).

---

## 🔒 تصمیم‌های قطعی‌شده
- **دامنه:** فقط `backend/` (NestJS) → ASP.NET Core. دیتابیس/Auth/Storage/Realtime/Vault/کلید **روی Supabase می‌مانند**. webapp، موبایل، سرویس Go **دست‌نخورده**.
- **لایهٔ داده:** **Npgsql + Dapper** (اتصالِ مستقیم به همان Supabase Postgres via session pooler). RPCها = `select fn(...)`؛ توابعِ پول در DB می‌مانند، در C# بازنوشته **نمی‌شوند**.
- **Auth:** ASP.NET همان JWTهای Supabase GoTrue را verify می‌کند (OIDC discovery). صفر تغییر کلاینت.
- **الگو:** strangler (YARP)، parity-tested (golden contract tests)، برگشت‌پذیر در هر route، **حذفِ NestJS در آخر**.
- مهاجرتِ DB به لوکال = **معوق، شاید هرگز** (پیوست ب در پلن).

---

## ✅ فاز ۰ — انجام و زنده تأیید شد (commit `690a540`)
پوشهٔ **`backend-dotnet/`** (‏.NET 10.0.301، `Clover.slnx`):
- `Clover.Core` — `CloverOptions` (config) + `Db` (Npgsql data source + Dapper).
- `Clover.Api` — `Program.cs`: prefix `/api/v1` (convention)، **auth ِ JWT ِ Supabase** (OIDC discovery `…/auth/v1/.well-known/openid-configuration`، ES256/RS256، `MapInboundClaims=false`، `sub`→id + role/username از `user_metadata`)، CORS، security headers، exception→`{statusCode,message,error}`، JSON `UnmappedMemberHandling=Disallow` (=forbidNonWhitelisted)، auth-by-default (FallbackPolicy) + `[AllowAnonymous]`، **YARP strangler**.
- `Clover.Worker` — اسکلت (فاز ۱).
- `tests/Clover.ContractTests` — تستِ افتراقیِ parity (‏:5080 == :3000).

**اندپوینتِ پورت‌شده:** `GET /api/v1/lottery/categories` (native، Dapper).
**اثبات:** build سبز؛ categories = JSON یکسان با NestJS؛ YARP: `/api/v1/lottery` → proxy به NestJS (total=59)؛ `dotnet test` = **۳/۳**. رمزها در `appsettings.Development.json` (gitignore).

---

## ⏳ فاز ۱ — باقیمانده: پورتِ ماژول‌به‌ماژول (چک‌لیست، کم‌ریسک → پرریسک)

هر ماژول: پورت → افزودن اندپوینت‌هایش به `PublicGetParityTests` (یا تستِ authed) → سبز شدنِ parity → **چرخاندنِ routeِ آن در YARP از NestJS به ASP.NET** (حذف از catch-all یا افزودن routeِ خاص). rollback = برگرداندنِ route.

- [ ] **`follow`** (`FollowController`) — public+JWT؛ `follows`/`users`/`user_public_profiles`/`lotteries`. بدون Go/پول/RPC. **کم‌ریسک، شروع از اینجا.**
  - `POST/DELETE /follow/:userId`، `GET /follow/profile/:username`، `GET /follow/search`، `GET /follow/:userId/followers|following`.
- [ ] **`notification`** (`NotificationController`) — JWT؛ `notifications`. `GET /notifications`, `/unread-count`, `POST /mark-all-read`, `/:id/read`.
- [ ] **`block`** (`BlockController`) — JWT؛ `user_blocks`. `GET /blocks`, `/status/:userId`, `POST/DELETE /blocks/:userId`.
- [ ] **`comment`** (`CommentController`) — JWT؛ `lottery_comments`+`platform_settings` (فیلتر محتوا/بن). `GET/POST /lotteries/:lotteryId/comments`, `DELETE …/:commentId`. *(منطقِ فیلترِ لینک/کلمه + بنِ زمان‌دار را دقیق پورت کن.)*
- [ ] **`message`** (`MessageController`) — JWT؛ `conversations`/`messages`/`message_hidden`/`conversation_clears`/`user_blocks`. ۱۰ route (conversations، bulk hide/unsend/clear، send/edit/delete، unread count). *(گاردِ block در sendMessage.)*
- [ ] **`wallet`** (`WalletController`) — JWT؛ `wallets` + **سرویس Go** (balance). `GET /wallets/me`, `/me/balance`, `/me/transactions`. *(اولین جایی که HttpClient به Go با `X-Internal-Key`+`X-User-ID` لازم است.)*
- [ ] **`users`** — بدون controller؛ سرویسِ مشترک (create/findById/existsByUsername/findIdByReferralCode/getProfile). برای auth+follow لازم.
- [ ] **`lottery` (خواندن)** — `GET /lottery` (لیست با فیلتر/صفحه)، `GET /lottery/:id`، `GET /lottery/me/tickets`، `GET /lottery/ticket/:ticketId/status`، `POST /lottery/upgrade-to-creator`، `GET /lottery/creator/my-lotteries|:id/tickets`. *(joinهای category/creator را در SQL بازتولید کن.)*
- [ ] **`subscription`** (`SubscriptionController`) — JWT؛ `subscriptions` + **RPC** `lottery_count_this_month` + **pgmq enqueue** (purchase-pro) + Go. **پرریسک (پول، قراردادِ async `{status:'processing'}`).**
- [ ] **`lottery` (نوشتن/پول)** — `POST /lottery/:id/tickets` (RPC `reserve_lottery_ticket`+`release_…`، Go check-balance، **pgmq**)، creator step1/step2/publish/cancel، `POST /lottery/:id/draw` + admin draw/cancel (RPC `claim_lottery_for_draw`، Go transfers). **بالاترین ریسک — توابعِ اتمیک را عیناً صدا بزن.**
- [ ] **`admin-finance`** (`AdminFinanceController`) — `AdminGuard`+**`CapabilityGuard('finance.settings')`**؛ `platform_wallets` + Go (sweep/gas-topup/generate). **RBAC + پول.**
- [ ] **`auth`** (`AuthController`) — **GoTrue admin API** (createUser/signIn/refresh/reset via REST با service-role) + Go wallet-create روی register. *(تا پورت‌نشدن، proxy به NestJS؛ توکنِ تست را از login ِ proxy‌شده بگیر.)*
- [ ] **worker + schedulers** (`Clover.Worker`) — **آخر.** pgmq consumer (poll 2s، concurrency 4، VT 90s، MAX_ATTEMPTS 5، backoff، dead-letter، at-least-once + idempotent) + schedulerها با `PeriodicTimer` (lottery 60s / alerts 180s / treasury 300s / heartbeat 60s / monitor 180s) + **leader-election مبتنی بر DB** (جای `NODE_APP_INSTANCE==='0'`).

### کارهای زیرساختیِ فاز ۱ (حین مسیر)
- [ ] گاردها → authorization policies: `CreatorGuard`، `AdminGuard`، **`CapabilityGuard`** (ادمینِ approval-level روی صدای مستقیم = **403**، invariant امنیتی).
- [ ] `HttpClient` تایپ‌دار برای سرویس Go (base URL + `X-Internal-Key`).
- [ ] `AlertsService` (RPCهای raise/resolve/run-checks) برای worker/monitor.
- [ ] throttler/rate-limit (پیش‌فرض 60/min؛ register 5، login 10، forgot 3، buyTicket 10) — با ASP.NET RateLimiter، ترجیحاً Redis-backed با fallback به in-memory.
- [ ] تستِ parity برای اندپوینت‌های authed: harness یک توکن از `POST /api/v1/auth/login` (روی NEST_BASE) بگیرد و به هر دو بک‌اند بفرستد.
- [ ] `throttle`/CORS/validation edge-ccaseها را با golden tests قفل کن.

---

## ▶️ runbookِ ادامه (سشن جدید)
```powershell
# 1) NestJS (upstream برای بخش‌های migrate‌نشده) — فقط HTTP، بدون پردازشِ پولِ پس‌زمینه:
cd C:\Ramin\prj\lottery-app\backend ; $env:APP_ROLE='api' ; node dist/main.js      # :3000

# 2) بک‌اند جدید ASP.NET (content-root حتماً پروژه):
dotnet run --no-launch-profile --project C:\Ramin\prj\lottery-app\backend-dotnet\src\Clover.Api   # :5080

# 3) تستِ parity (هر دو بالا):
$env:NEST_BASE='http://localhost:3000'; $env:NET_BASE='http://localhost:5080'
dotnet test C:\Ramin\prj\lottery-app\backend-dotnet\tests\Clover.ContractTests
```
- بعد از هر ماژول: build → parity سبز → routeِ ماژول را در `appsettings.json` YARP از catch-all جدا کن (native) → دوباره parity.
- **پس از هر تغییر:** `.lotto_context.md` به‌روز، README چک، سپس commit (طبق روالِ ثابت).

## ⚠️ گوتچاهای کشف‌شده (فاز ۰)
- sln در .NET 10 = **`.slnx`** (نه `.sln`).
- **content-root:** اگر با `dotnet <dll>` از cwdِ اشتباه اجرا کنی، `appsettings*.json` لود نمی‌شود (پورت :5000 پیش‌فرض، connection string خالی). همیشه `dotnet run --no-launch-profile --project <proj>`.
- NestJS ِ تستی را با `APP_ROLE=api` اجرا کن (بدون worker → بدون جابه‌جاییِ پول). ولی monitor ِ heartbeatش اگر worker ِ واقعیِ PM2 پایین باشد، alertِ crit «worker not responding» می‌زند → بعد از تست resolve کن (RPC `resolve_admin_alert('worker-heartbeat-stale')`).
- ساعتِ ویندوز اگر از Supabase عقب باشد سنجشِ heartbeat را گمراه می‌کند → `w32tm /resync`.
- YARP: routeِ catch-all با `Order:1000` تا مسیرهای native (controller) اولویت بگیرند؛ `MapReverseProxy().AllowAnonymous()` تا upstream خودش auth کند.

## 🔗 مرجع‌ها
`backend-db-migration-plan.md` (نقشهٔ کامل + پیوست ب برای مهاجرتِ آیندهٔ DB) · `backend-dotnet/README.md` (runbook) · memory `backend-db-migration-initiative` · نقشهٔ recon در بلاکِ Session 62 در `.lotto_context.md`.
