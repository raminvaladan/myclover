# وضعیتِ مهاجرتِ بک‌اند (NestJS → ASP.NET Core) — سندِ resume

> **این را اول بخوان.** ردیابِ تک‌نگاهی: چه شده، چه مانده، و runbookِ ادامه. نقشهٔ کامل: `backend-db-migration-plan.md`. جزئیاتِ حافظه: memory `backend-db-migration-initiative`.
> **آخرین به‌روزرسانی:** ۲۰۲۶-۰۷-۰۴ (**🏁 فاز ۱ = پورتِ ماژول‌به‌ماژول تمام شد** — دستهٔ آخر: **`Clover.Worker` (pgmq consumer + هندلرهای on-chain: draw/ticket/subscription + schedulerها: draw60s/alerts180s/treasury300s/heartbeat60s + monitor ِ api-side) + `DrawService`/`AlertsService` + admin-finance `runAutomations` + creator/admin **draw routes native**. همهٔ ~۱۵ ماژول + worker پورت شدند؛ هیچ چیز به NestJS proxy نمی‌شود جز آنچه هنوز map نشده. بعدی = **فاز ۲ نقشه: cutover + soak + E2E ِ testnet ِ رامین** (+ آیتمِ اختیاری throttler)).

---

## 🏁🏁🏁 فاز ۳ (نهایی‌سازیِ cutover عملیاتی) کامل شد — ۲۰۲۶-۰۷-۰۴ (session 64)

> **این را اول بخوان.** استکِ .NET حالا زیر PM2 دائمی و **reboot-safe** است؛ NestJS **حذف نشد** (reference/fallback در git). مهاجرت عملاً تمام است — باقیمانده‌ها همه اختیاری‌اند.
>
> **چه شد:**
> 1. **`ecosystem.config.js` → .NET:** `clover-api` = `Clover.Api` روی :5080 و `clover-worker` = `Clover.Worker`، هر دو با `interpreter: 'C:\Program Files\dotnet\dotnet.exe'` که `bin/Debug/net10.0/*.dll` را اجرا می‌کند، `exec_mode:'fork'`, `instances:1` (Kestrel هم‌روند است؛ monitorِ heartbeatِ api-side تک‌نمونه). api: `ASPNETCORE_ENVIRONMENT=Development`+`ASPNETCORE_URLS=http://localhost:5080`. worker: `DOTNET_ENVIRONMENT=Development`، kill_timeout 30s. `cwd` = پوشهٔ پروژه (content-root تا appsettings لود شود). `clover-web`/`clover-wallet`/`clover-redis` دست‌نخورده. **NestJS به‌صورت بلاکِ commentِ «LEGACY (reference/fallback)»** در همان فایل ماند + runbookِ برگشت. حذفِ `wait_ready` (سیگنالِ Node) و `API_INSTANCES` (‌.NET تک‌نمونه).
> 2. **defaultِ webapp دائمی به :5080:** ۴ نقطه (`lib/admin/registry.ts`, `app/api/lottery/[...path]/route.ts`, `app/api/subscription/route.ts`, `app/api/subscription/purchase-status/[id]/route.ts`) از `|| 'http://localhost:3000'`→`:5080` + `lib/api/index.ts` fallbackِ `:5080` گرفت. `.env.local` روی دیسک همان :5080 (reboot-safe)؛ حالا حتی بدونِ env هم کد به .NET می‌خورد نه NestJSِ legacy.
> 3. **build + rollout زنده:** `dotnet build Clover.slnx -c Debug`=**۰/۰**؛ `pm2 start --only clover-api` → «Now listening on http://localhost:5080» + «Hosting environment: Development»، restarts=0، `/health`=۲۰۰، `categories`=دادهٔ واقعی، `wallets/me` بی‌توکن=۴۰۱. `pm2 start --only clover-worker` → «on-chain queue worker started» + «Worker heartbeat started»، restarts=0. **healthcheck round-trip:** `queue_send`→msg #50→worker «✓ healthcheck (msg #50)»→remove؛ صف/archive=۰. **web→api chain:** :3001 `/api/lottery/categories` → پروکسی → .NET :5080 → دادهٔ واقعی. **`pm2 save`** → dump شاملِ `clover-api`+`clover-worker` با interpreterِ dotnet → `pm2 resurrect` بوت استک .NET را می‌آورد.
> 4. **pre-flight ِ امن (قبل از worker):** `current_network=nile`، ۰ لاتاریِ active/منقضی/drawing، صف خالی → استارتِ worker هیچ on-chainِ ناخواسته تریگر نکرد.
>
> **یافته‌های باز (خارج از دامنهٔ فاز ۳، برای رامین):**
> - **✅ `prizes_unpaid` (warn) — پاک شد (۲۰۲۶-۰۷-۰۵).** منبعِ واقعیِ alert = تابعِ `admin_run_alert_checks()` روی **`lottery_winners`** بود (نه `prize_claims`): `paid_at IS NULL AND tx_hash='' AND prize_amount>0`. ۱۴ برندهٔ **هرگز-پرداخت‌نشده** (۳۲۶٫۴۰ USDT) در ۹ لاتاریِ **تستنتِ** `completed` (ساختِ ۲۰۲۶-۰۵-۲۰ تا ۰۶-۰۶ — Jambo/Dior/Hermès/test7/20/21/My First…؛ نه صبحِ امروز)، همه `tron_nile`، همه `paid_winners=0`. تمیزکاریِ صادقانه (نه جعلِ `paid_at`/`tx_hash`): با یک workflowِ ۳-عاملهٔ adversarial (alert-raisers · triggers/stats · scope/FK → هر سه `safe`) تأیید و سپس در یک بلاکِ اتمیکِ `DO` با گاردِ شمارشِ دقیق (۱۴ برنده/۱۲ claim) اجرا شد: `DELETE prize_claims (12)` → `DELETE lottery_winners (14)` → `resolve_admin_alert('prizes_unpaid')`. پس: `unpaid_winners=0`، `prize_claims=0`، `total_winners 55→41`، ۰ alertِ باز. آمارِ **پول** (`prizesPaid`/distributed) دست‌نخورد (این‌ها هرگز پرداخت نشده بودند)؛ فقط شمارندهٔ رکوردیِ landing «winners» ۱۴تا کم می‌شود (با تأخیرِ ~۵دق کشِ ۳۰۰ث). خودِ مکانیزمِ alert دست‌نخورده — جایزهٔ واقعیِ آیندهٔ پرداخت‌نشده باز هم raise می‌شود.
> - **skewِ ساعتِ هاست:** ~۳دق از Supabase عقب. monitorِ heartbeatِ api by-design مصون است (هر دو سرِ ساعتِ همین هاست)، ولی سنجشِ سن از دیدِ DB متورم می‌شود → `w32tm /resync`.
>
> **باقیِ اختیاری (مهاجرت عملاً تمام):** throttler/rate-limit (auth+buyTicket)، تمیزکاریِ double-notify (`notify_on_transaction`)، rebuildِ webapp موقعِ دیپلویِ بعدی (رفتارِ الان درست است چون `.env.local`=:5080).

---

## 🏁🏁 فاز ۲ (cutover + E2E) عملاً کامل شد — بعدی: فاز ۳ (نهایی‌سازی، نه حذف) — ۲۰۲۶-۰۷-۰۴

> **این را اول بخوان (به‌روزرسانیِ پایانِ سشنِ E2E).** رامین کلِ استکِ **.NET** را بالا آورد و **همهٔ مسیرها را روی Nile زنده تست کرد — بی‌مشکل:**
> - **پول (زنده + on-chain، از مسیرِ .NET):** ساختِ لاتاری · خرید بلیت (×۴) · خرید Pro (×۲) · **قرعه‌کشی** (۳ برنده، پرداختِ جایزهٔ on-chain + platform/creator fee، حسابداریِ کامل ۴۰=۱۶+۹.۶+۶.۴+۴+۴) · **auto-sweep** (۱۱۶ USDT→cold) · و **همهٔ ابزارهای ادمین**.
> - **استک تست:** webapp:3001 (rebuild با `NEXT_PUBLIC_API_URL=:5080`) + `Clover.Api`:5080 + `Clover.Worker` + Go:8080 (`nile`) + Garnet:6379؛ **NestJS:3000 خاموش**.
> - **۲ باگ حین تست فیکس شد (کامیت `bcfbff1`):** `WorkerHeartbeatMonitor` (خواندنِ `updated_at` timestamptz به‌صورت `DateTimeOffset` → `Invalid cast`؛ اصلاح=`DateTime?`+`DateTime.UtcNow`) · آپلودِ آواتارِ ادمین (Server Action؛ سقفِ ۱MB<UI۲MB؛ اصلاح=`experimental.serverActions.bodySizeLimit='4mb'` در `next.config.ts`، باگِ از-قبل‌موجودِ webapp).
> - **یافتهٔ باز (اختیاری، NOT fixed):** دابل‌اعلانِ `ticket_purchased`/`lottery_won` = trigger ِ DB `notify_on_transaction` + notify ِ اپ‌لِوِل هر دو می‌سازند → **parity، در NestJS هم هست، نه regression**. تمیزکاری = حذفِ یکی از دو منبع (روی DB/هر دو بک‌اند اثر دارد).
>
> **🔑 تصمیمِ جدیدِ رامین (۲۰۲۶-۰۷-۰۴): NestJS حذف نمی‌شود.** از حذفِ قبلی منصرف شد؛ `backend/` به‌عنوان **مرجع/fallback در git می‌ماند** (اگر بعداً باگی مخفی از دیدِ او پیدا شد، مرجع باشد). README به .NET آپدیت شد (backend = ASP.NET Core؛ NestJS = legacy/reference).
>
> **▶️ فاز ۳ (سشنِ جدید) = نهایی‌سازیِ cutover ِ عملیاتی، نه حذف:**
> 1. `Clover.Api` + `Clover.Worker` را به **PM2** ببر (الان فقط با `dotnet run`ِ دستی بالان → با reboot نمی‌مانند). ecosystem را طوری کن که .NET سرو کند (NestJS را به‌عنوان app ِ خاموش/اختیاری نگه دار یا حذف از ecosystem ولی نگه‌داشتن در git).
> 2. `.env.local` وب الان **موقتاً** `NEXT_PUBLIC_API_URL=http://localhost:5080` است (gitignore) — دائمی‌اش کن.
> 3. **⚠️ ناسازگاریِ فعلی:** ecosystem هنوز NestJS(:3000) را تعریف می‌کند ولی وب به :5080 اشاره دارد و .NET با `dotnet run`ِ دستی بالاست؛ **اگر ماشین ری‌استارت شود، `pm2 resurrect` نِست را می‌آورد ولی وب به :5080ِ خالی می‌خورد** تا فاز ۳ درستش کند.
> 4. throttler/rate-limit (اختیاری) · soak · (تمیزکاریِ اختیاریِ دابل‌اعلان).
>
> جزئیاتِ کاملِ E2E پایین در بخشِ «✅ بخشِ امن …» + بلاکِ session 63 در `.lotto_context.md`.

---

## 🏁 پورتِ ماژول‌ها تمام شد — بعدی: فاز ۲ نقشه (cutover)

> ⚠️ **دقت در شماره‌گذاری:** «فاز N»ی رامین = **N اُمین دستهٔ کار**. **حالا هر ~۱۵ ماژول + worker پورت شده‌اند** پس **فاز ۱ نقشه (پورتِ ماژول‌به‌ماژول) کامل است**. بعدی = **فاز ۲ نقشه: cutover کامل + soak + E2E** سپس **فاز ۳: حذفِ NestJS**.

**📸 وضعیت الان:** **همهٔ ماژول‌ها native**؛ `Clover.Worker` هم پورت شد. Build `Clover.slnx` = ۰/۰. زیرساخت: `RawJson`، `ValidationException`+`InvalidModelStateResponseFactory`، `WalletServiceClient` (create/check-balance + treasury `GeneratePlatformWallet`/`GetTreasuryBalance(OrNull/Strict)`/`TreasuryPostAsync`/`WalletCallAsync`)، `GoTrueClient`، `QueueClient` (enqueue **+ read/remove/archive/set-vt**)، `AdminAccessService` (RBAC)، **`AlertsService`**، **`DrawService`+`DrawLock`**، **`IJobHandler` + 4 هندلر**، **`IntervalService`**.
- ✅ دستهٔ ۱ (`4131834`): `follow` · `notification` · `block`
- ✅ دستهٔ ۲ (`fe23b94`): `comment` · `wallet` · `lottery`(خواندن)
- ✅ دستهٔ ۳ (`1786662`): `users` · `auth` · `message`
- ✅ دستهٔ ۴ (`4788350`): `subscription` · (`d2f8708`) `lottery`(نوشتن) · (`5d01b44`) RBAC + `admin-finance` + admin-cancel
- ✅ دستهٔ آخر (این کامیت): **`Clover.Worker` + `DrawService` + on-chain handlers + schedulers + heartbeat + draw routes native**

**🎯 باقیِ کار (فاز ۲ نقشه = رامین):**
1. **cutover + E2E ِ testnet** (mutationها اینجا اجرا نشده‌اند) — به‌ویژه: draw (creator+admin + scheduler→queue→worker)، buyTicket→settle، purchase-pro→settle، sweep/gas-topup/generate، RBAC. **حالا NestJS worker را پایین بیاور و `Clover.Worker` را بالا بیاور** (هر دو نباید هم‌زمان صف را مصرف کنند — idempotent است ولی زائد).
2. **throttler/rate-limit** (اختیاری، آیتمِ زیرساختی — auth/buyTicket هنوز throttle ندارند).
3. **soak** سپس فاز ۳ **(بازتعریف‌شده — ۲۰۲۶-۰۷-۰۴): NestJS حذف نمی‌شود، مرجع/fallback در git می‌ماند.** فاز ۳ = نهایی‌سازیِ cutover ِ عملیاتی (ecosystem→`Clover.Api`/`Clover.Worker` روی PM2، `.env.local` دائمیِ :5080، README ✅ آپدیت‌شده). جزئیات در بلاکِ بالای این سند.

**🧰 runbook (اجرای هر دو نقش):**
```powershell
$env:ASPNETCORE_ENVIRONMENT='Development'
dotnet run --no-launch-profile --project C:\Ramin\prj\lottery-app\backend-dotnet\src\Clover.Api   # :5080 (api + heartbeat-monitor)
# در ترمینالِ دوم — worker (محیطش DOTNET_ENVIRONMENT است نه ASPNETCORE):
$env:DOTNET_ENVIRONMENT='Development'
dotnet run --no-launch-profile --project C:\Ramin\prj\lottery-app\backend-dotnet\src\Clover.Worker  # consumer + schedulers + heartbeat
```
**⚠️ پیش‌نیازها:** `Clover:SupabaseAnonKey`+`SupabaseServiceRoleKey` (auth) + `Clover:WalletInternalKey` == Go `INTERNAL_API_KEY` (transferها وگرنه 401). workerِ dev-settings از api کپی شد (هر دو gitignore). timeoutِ walletِ worker = 60s (transferهای on-chain، نه 10s ِ api). worker `DOTNET_ENVIRONMENT=Development` می‌خواهد (نه ASPNETCORE).

### ▶️ چک‌لیستِ اجرای دستهٔ آخر (فاز ۲ — سشن بعد؛ روی testnet/nile)
**۰) آماده‌سازی:** فلگ `current_network`=`nile` (تأیید شد)، سرویس Go بالا، `Clover.Api`(:5080) + `Clover.Worker` بالا، **و NestJS worker ِ PM2 را STOP کن** (`pm2 stop clover-worker`) تا فقط `Clover.Worker` صف را مصرف کند (دو مصرف‌کننده idempotent ولی زائد).
- سلامتِ اولیه: worker لاگِ «on-chain queue worker started» + «Worker heartbeat started» بدهد؛ `select value,updated_at from platform_settings where key='worker_heartbeat'` تازه شود؛ یک jobِ `healthcheck` enqueue کن (`select queue_send('onchain_ops','{"type":"healthcheck"}'::jsonb,0)`) → worker «✓ healthcheck» لاگ کند.

**✅ بخشِ امن (بدونِ پول) اجرا و زنده تأیید شد — ۲۰۲۶-۰۷-۰۴ (این سشن؛ Go عمداً خاموش = تضمینِ صفر جابه‌جاییِ on-chain):**
- **pre-flight ِ DB:** `current_network=nile`؛ ۰ لاتاریِ منقضی/`drawing`/active (DrawScheduler بی‌کار)؛ صف `onchain_ops` خالی؛ `auto_sweep_enabled=true` که با Go ِ خاموش بی‌خطر است — گاردِ `GetTreasuryBalanceOrNullAsync` در `RunAutomationsAsync` (خط ۲۸۳–۲۸۴) `bal=null` می‌دهد و شرطِ `bal is not null` رد می‌شود ⇒ `SweepCoreAsync` **هرگز** صدا زده نمی‌شود.
- **build:** `Clover.slnx`=۰ warning/۰ error.
- **`Clover.Api`(:5080):** بالا آمد (Development)؛ `GET /lottery/categories`→۲۰۰ دادهٔ واقعی، `GET /lottery?limit=1`→۲۰۰، `GET /wallets/me` بی‌توکن→۴۰۱ (auth-by-default).
- **`Clover.Worker`:** بالا آمد؛ لاگِ «on-chain queue worker started (poll 2000ms · vt 90s · max 4 in-flight)» + «Worker heartbeat started (60s interval)».
- **heartbeat:** `platform_settings.worker_heartbeat` از `2026-07-02` (۲روز کهنه) به `2026-07-04T16:41:52` تازه شد (سنِ زیرِ آستانهٔ ۳۰۰ث مانیتور؛ تورمِ جزئیِ ناشی از skew ِ ساعتِ ویندوز — گوتچای شناخته‌شده، w32tm /resync).
- **healthcheck round-trip:** `queue_send(...)`→`msg_id=42`→worker «✓ healthcheck (msg #42)»→`RemoveAsync`؛ عمقِ صف→۰، archive→۰ (dead-letter نشد) — کلِ pipeline ِ pgmq→read→dispatch→handler→remove سالم.
- **side-effect و تمیزکاری:** تنها alert = `wallet_service_down` (crit، چون Go خاموش) که با `resolve_admin_alert('wallet_service_down')` بسته شد → ۰ alert ِ باز. هر دو پروسه STOP، پورت‌های 5080/3000/8080 آزاد.
- **باقی‌مانده = گیتِ رامین (پول on-chain، Go بالا):** E2E ِ mutationها روی Nile — buyTicket→settle، purchase-pro→settle، draw ِ creator/admin + مسیرِ scheduler→queue→worker، sweep/gas-topup/generate، RBAC، admin-cancel (آیتم‌های ۲–۳ پایین).

**۱) parity ِ read (هر دو بک‌اند بالا):** `TEST_EMAIL`/`TEST_PASSWORD` ست کن، `dotnet test tests/Clover.ContractTests` → سبز.

**۲) E2E ِ mutation (هر کدام: اجرا → poll/DB → تأیید):**
- **buyTicket** `POST /lottery/:id/tickets` → `{status:processing}` → worker → `lottery_tickets.status='active'` + `transactions`(ticket) + notif `ticket_purchased`؛ مسیرهای reserve-RAISE؛ **دابل‌کلیک/redelivery ⇒ دابل‌شارژ نشود** (markerِ `payment_attempted_at`).
- **purchase-pro** `POST /subscription/purchase-pro` → processing → worker → `subscriptions.status='active'`+`expires_at` + notif `subscription_activated`.
- **draw ِ creator** `POST /lottery/creator/:id/draw` (لاتاریِ active با بلیتِ فعال) → `lottery_winners`(tx_hash/paid_at) + `transactions`(prize/platform_fee/creator_fee/network_fee) + `lotteries.status='completed'` + notif `lottery_won`/`creator_earnings`/`lottery_closed`؛ **idempotency:** دوباره بزن ⇒ `skipped:completed`.
- **draw ِ admin** `POST /lottery/admin/:id/draw` + **مسیرِ scheduler:** یک لاتاری را منقضی کن (`ends_at<now`) → `LotteryDrawScheduler` (۶۰s) enqueue کند → worker draw کند. **crash-recovery:** یک لاتاری را دستی `status='drawing'` با `draw_enqueued_at` قدیمی کن → scheduler دوباره enqueue کند → resume بدونِ دابل‌پی (priorWinners بازاستفاده شود).
- **پرداختِ ناموفق:** gas ِ کیفِ برنده را صفر کن یا Go را قطع کن → `prize_claims`(pending) + alert ِ `payout_failed_*` (نه گم‌شدنِ جایزه).
- **admin-finance:** `sweep` (با/بی amount + gas top-up وقتی fee TRX<20)، `gas-topup`، `generate→set-active→delete` (delete با موجودی≥0.01 باید ۴۰۰ بدهد).
- **automations (worker treasury 300s):** `auto_sweep_enabled=true` + موجودیِ fee≥threshold ⇒ auto-sweep + alert؛ gas پایین ⇒ `gas_low` (warn/crit)؛ Go قطع ⇒ `wallet_service_down`.
- **heartbeat monitor (api-side 180s):** `Clover.Worker` را STOP کن → بعد از ۵دق alert ِ crit `worker-heartbeat-stale`؛ دوباره START → auto-resolve.
- **RBAC:** owner/allow → pass؛ approval/block/non-admin روی صدای مستقیمِ finance/draw → **403** (پیامِ curly).
- **admin-cancel:** stateهای terminal → ۴۰۰؛ participant>0 → ۴۰۰؛ draft/active خالی → cancelled.

**۳) بعد از سبز شدن:** throttler (اختیاری) → soak → فاز ۳ (حذفِ NestJS).

**🔎 یافته‌های بازبینیِ adversarial (workflow ِ ۸-عامله + verify، ۲۰۲۶-۰۷-۰۴):** ۸ یافتهٔ تأییدشده — **۷ تا اصلاح شد، ۱ تا عمداً نگه داشته شد** (build ۰/۰). یک یافتهٔ نهم (heartbeat-monitor روی هر instance) درست **رد شد** (api ِ C# تک‌نمونه است).
- **[med] #1 draw:** `NotifyLotteryWonAsync` ِ await شده داخلِ try ِ payout بود → اگر notify پس از پرداختِ موفق throw می‌کرد، برنده اشتباهاً pending-claim + alertِ کاذب می‌شد. **ریشه اصلاح شد:** `NotificationService.SendAsync` حالا `db.OpenAsync` را **داخلِ** try باز می‌کند (کاملاً best-effort، هرگز throw نمی‌کند) — همین #4 و بخشِ notify ِ #5 را هم بست.
- **[med] #2 draw:** lookup ِ کیفِ برنده با `QuerySingleOrDefault` روی >۱ ردیف (کاربر با کیفِ فعال روی هر دو شبکه، post-mainnet) throw و **کلِ draw را ساقط** می‌کرد. **اصلاح:** count-based → «۱ نباشد» = null (مثلِ `.single()` نِست) → مسیرِ graceful ِ pending-claim.
- **[med] #3 ticket + subscription:** حلقهٔ finalize فقط `PostgresException` می‌گرفت → یک blip ِ اتصال (`NpgsqlException`) بلیت/اشتراک را «reserved/pending» با USDT جابه‌جا‌شده رها می‌کرد. **اصلاح:** `catch (Exception) when (not OperationCanceledException)` (retry ِ ۳تاییِ درون‌حلقه‌ای، مثلِ rpc ِ NestJS).
- **[low] #4 draw:** `NotifyCreatorEarningsAsync` ِ await شده «Creator fee failed» ِ کاذب می‌زد — با Fix ِ #1 بسته شد.
- **[low] #5 ticket:** lookup ِ `lotteries` در tail (best-effort) گارد نداشت → throw ِ گذرا باعث retry ِ بی‌مورد + **از دست رفتنِ ۱۰ امتیازِ** خریدار می‌شد. **اصلاح:** بلاک در try/catch پیچیده شد.
- **[low] #6/#8 subscription:** تاریخِ notif ِ `subscription_activated` با UTC رندر می‌شد نه TZ ِ محلی (NestJS محلی) → یک روز اختلاف. **اصلاح:** `LocalDateTime`.
- **[low] #7 admin-finance (نگه داشته شد):** `GetSettingsMap.Num` مثلِ `Number(v)` ِ JS مقدارِ bool/null را coerce نمی‌کند. **عمداً اصلاح نشد** — از UI غیرقابل‌نوشتن است و پیش‌فرضِ C# (threshold=20000 به‌جای 0) **امن‌تر** از NestJS است.
- **سخت‌سازیِ اضافه:** routeهای draw ِ دستی حالا `CancellationToken.None` به draw می‌دهند (گاردها هنوز ct را رعایت می‌کنند) تا قطعِ اتصالِ کلاینت پرداخت را وسطِ کار cancel نکند — مثلِ NestJS.

**⚠️ نکتهٔ باز (تصمیمِ رامین):** timeoutِ walletِ **api** = 10s است؛ برای draw ِ دستی، transferِ کندِ >10s → pending-claim (با re-draw ِ idempotent قابلِ جبران). اگر خواستی draw ِ دستی روی زنجیرهٔ کند مطمئن‌تر باشد، timeoutِ api را بالا ببر (هزینه‌اش: UX ِ /me/balance موقعِ هنگِ Go).

**✅ الگو برای هر ماژولِ جدید:**

**✅ الگو برای هر ماژولِ جدید:** سورسِ NestJS را بخوان → (اختیاری) یک workflowِ analyze+verify مثلِ دستهٔ ۲ → سرویس/کنترلر با همان الگوها بنویس (RawJson برای خواندن، `json_build_object` **تخت** برای ترتیبِ کلید، Guid.TryParse به‌جای Validate.Uuid وقتی NestJS ParseUUID ندارد) → build ۰/۰ → smoke-test read-only روی :5080 → SQLهای authed را با `execute_sql` بسنج → داک/کامیت/پوش.

**⛔ گیتِ رامین (قبل از اعتماد):** parity harness کامل (هر دو بک‌اند بالا + `TEST_EMAIL`/`TEST_PASSWORD`) + E2E ِ testnet شاملِ **mutationها** (این‌ها اینجا علیهِ prod اجرا نشده‌اند) + مطمئن شو `Clover:WalletInternalKey` == `INTERNAL_API_KEY` سرویس Go.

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

## ✅ فاز ۱ — انجام‌شده تا کنون (خوشهٔ اجتماعی، کم‌ریسک)
پورتِ **سه ماژولِ اولِ کم‌ریسک** به ASP.NET (`backend-dotnet/src/Clover.Api`)، بدونِ وابستگی به Go/پول/pgmq:
- **`notification`** → `Services/NotificationService.cs` (`SendAsync`/`MarkAllReadAsync`) + `Controllers/NotificationController.cs` (`GET /notifications`، `/unread-count`، `POST /mark-all-read`، `/:id/read`).
- **`block`** → `Services/BlockService.cs` (`Block`/`Unblock`/`ListBlocked`/`GetStatus`/`AreBlocked`) + `Controllers/BlockController.cs` (`GET /blocks`، `/status/:userId`، `POST`/`DELETE /blocks/:userId`).
- **`follow`** → `Services/FollowService.cs` (`Follow`/`Unfollow`/`GetProfile`/`Search`/`Followers`/`Following`) + `Controllers/FollowController.cs`. وابسته به `NotificationService` (اعلانِ `new_follower`).

**تکنیکِ کلیدیِ parity:** پاسخ‌های خواندنی با توابعِ JSONِ خودِ پستگرس ساخته می‌شوند (`json_build_object`/`json_agg`/`to_jsonb`) و **خام** برگردانده می‌شوند (`Infrastructure/RawJson.cs`) — چون PostgREST هم بدنه را با همان توابع می‌سازد، فرمتِ تاریخ/عدد و کلیدهای snake_case **بدونِ mapping دستی** یکسان می‌شوند. کلیدهای تک‌کلمه‌ای (success/count/…) با آبجکتِ C# و انکودرِ **`UnsafeRelaxedJsonEscaping`** (فارسیِ خام مثل Express، نه `\uXXXX`) برمی‌گردند. `ExceptionHandlingMiddleware` هم به همان انکودر رفت.

**زیرساخت:** `Infrastructure/Validate.cs` (`ParseUUIDPipe` → **400** «Validation failed (uuid is expected)»، نه 404). گاردِ auth: مسیرهای عمومیِ follow با `[AllowAnonymous]` + auth اختیاری (توکنِ معتبر decode می‌شود، نبود/خرابش نادیده) = معادلِ دقیقِ `@Public()` نِست. سه سرویس در `Program.cs` به‌صورت scoped ثبت شدند. کنترلرهای native خودکار بر catch-all ِ YARP اولویت دارند → این سه ماژول همین‌حالا native سرو می‌شوند (بقیه هنوز proxy).

**اثبات (build سبز + smoke-test روی DB واقعی، :5080):** `dotnet build Clover.slnx` = **۰ warning / ۰ error**. اندپوینت‌های read-only زده شد: `search?q=`→`[]`؛ `search?q=a`→دادهٔ واقعی با snake_case + `is_following:false`؛ `profile/<ناموجود>`→**404** با بدنهٔ دقیقِ فارسیِ NestJS؛ `<uuid>/followers`→`{data:[],total:0,page:1,limit:20}`؛ `not-a-uuid`→**400**؛ بدونِ توکن→**401** (auth-by-default). ⚠️ **باقی می‌ماند برای رامین:** اجرای کاملِ parity harness (هر دو بک‌اند بالا) + E2E روی testnet شاملِ mutationها (follow/unfollow/block/unblock، اعلانِ new_follower) — طبقِ نظمِ ثابتِ پروژه، mutationها اینجا علیهِ prod اجرا **نشدند**.

**تستِ parity:** `PublicGetParityTests` دو کیسِ عمومیِ `follow/search` گرفت (خالی/بی‌نتیجه — قطعی). `AuthedGetParityTests` اضافه شد: توکن از login ِ زندهٔ نِست می‌گیرد و GETهای authed (`notifications`، `unread-count`، `blocks`، `blocks/status/:self`) را روی هر دو بک‌اند diff می‌کند؛ بدونِ `TEST_EMAIL`/`TEST_PASSWORD` خودش skip می‌شود تا `dotnet test` سبز بماند.

---

## ✅ فاز ۱ — دستهٔ ۲ (comment + wallet + lottery-read) — ۲۰۲۶-۰۷-۰۴
با یک **workflow ِ ۸-عامله (تحلیل + راستی‌آزماییِ adversarial، هر spec علیه schema/سورسِ زنده verify شد)**، سه ماژولِ بعدی پورت و native شدند:
- **`comment`** — `Services/CommentService.cs` + `Controllers/CommentController.cs` + `Infrastructure/CommentModeration.cs` (پورتِ خالصِ `comment-moderation.ts`: `URL_RE`/`BARE_DOMAIN_RE` با همان لیستِ TLD، `MatchesWord` با مرزِ Unicode، پیام‌های byte-exact شاملِ آپاستروفِ curly U+2019؛ کشِ ۶۰ثانیهٔ process-local). فیکسِ کلیدیِ verify: GET با `json_build_object` **تخت** به‌ترتیبِ ستونِ NestJS (نه `jsonb ||` که کلیدها را hash-sort می‌کند). POST → 201 (`RawJson.Created`)، بنِ زمان‌دار (en-GB UTC)، اعلانِ `comment_posted`/`comment_reply` (best-effort).
- **`wallet`** — `Services/WalletServiceClient.cs` (اولین HttpClientِ تایپ‌دار به Go) + `WalletService.cs` + `WalletController.cs`. `/me` (۶-کلید یا `null`)، `/me/balance` (Go با degrade به صفر+آدرس)، `/me/transactions` (`to_jsonb` limit 100).
- **`lottery` (خواندن)** — `Services/LotteryReadService.cs` + توسعهٔ `LotteryController.cs`. list/detail/me-tickets/ticket-status/upgrade-to-creator/creator-my-lotteries/creator-tickets. `CreatorGuard` (claim+DB-fallback)، گاردهای `Guid.TryParse` (بد-uuid→404/gone/403).

**اثبات:** `dotnet build Clover.slnx` = **۰/۰**. smoke-test ِ read-only روی :5080 (DB واقعی): list→داده با embedها؛ `status=bogusenum`→**400** (پیامِ PostgREST)؛ uuid تصادفی/نامعتبر→**404**؛ همهٔ authed بدونِ توکن→**401**. SQLهای authed (comment-GET تخت، wallet `/me`+transactions، my-tickets) مستقیم با `execute_sql` روی دادهٔ واقعی اجرا و shape/کلید-ترتیب تأیید شد. **باقی برای رامین:** parity harness کامل + E2E ِ testnet شاملِ mutationها (comment POST/DELETE، upgrade-to-creator، wallet balance مسیرِ Go) — اینجا mutation علیهِ prod اجرا نشد.

**نکتهٔ HttpClient (پیش‌نیازِ رامین برای تستِ wallet balance):** `Clover:WalletInternalKey` باید == `INTERNAL_API_KEY` سرویس Go باشد، وگرنه Go با 401 پاسخ می‌دهد و balance همیشه صفر می‌شود (پیش‌فرض‌ها ناهماهنگ‌اند: Go=`dev-internal-key-change-in-production`، Nest=`lottery-internal-secret-2026`).

---

## ✅ فاز ۱ — دستهٔ ۳ (users + auth + message) — ۲۰۲۶-۰۷-۰۴
سه ماژولِ بعدی پورت و native شدند (build `Clover.slnx` = **۰/۰**):
- **`users`** — `Services/UsersService.cs` (بدون controller). `CreateAsync` (INSERT با `'creator'::user_role`/`'active'::user_status`، `referral_code` نگذاشته → DB default)، `FindByIdAsync` → **typed record `AuthUser`** (login reshape می‌کند)، `GetMeJsonAsync` → **raw json_build_object** به‌ترتیبِ NestJS با dropِ `status` (برای parity ِ فرمتِ timestamp)، `ExistsByUsernameAsync`، `FindIdByReferralCodeAsync` (null روی نبودِ ردیف).
- **`auth`** — `Services/AuthService.cs` + `Controllers/AuthController.cs` + **`Services/GoTrueClient.cs`** (HttpClient تایپ‌دار به `{SupabaseUrl}/auth/v1`؛ apikey/Authorization هر-درخواست چون anon vs service-role فرق دارد). ۷ route: register(**201**)/login/refresh/forgot/reset/logout/me. register: `AdminCreateUserAsync` (POST `/admin/users` با service-role) → `UsersService.Create` → `WalletServiceClient.CreateWalletAsync` (best-effort، coin_type 195). خطاهای byte-exact فارسی (409 «نام کاربری/ایمیل»، 401 login/refresh، 400 reset). **اعتبارسنجیِ DTO** معادلِ class-validator (پیام‌ها + ترتیبِ property→decorator، `ValidationException` آرایه‌ای). نکتهٔ `reset-password`: هدرِ `x-reset-token` **عیناً به‌عنوان userId** به `admin.updateUserById` می‌رود (رفتارِ موجودِ NestJS، حفظ شد).
- **`message`** — `Services/MessageService.cs` + `Controllers/MessageController.cs` (۱۰ route). readها با json (conversations با `other_user` تودرتو، unread_count زیرکوئری؛ getMessages = **fetch 40 desc → hide → reverse asc** دقیقاً مثلِ NestJS + side-effectِ mark-read **بعد از** خواندن؛ send **201**). bulk hide/unsend/clear با CTE + `json_array_elements_text(@idsJson::json)` (بدونِ list-expansion ِ Dapper). گاردها: بد-uuid ِ conv/message → **403/404** (نه 400، چون NestJS ِ maybeSingle خطا را می‌بلعد). گاردِ block با `BlockService.AreBlockedAsync` + `GetStatusAsync` (typed، افزوده شد). DTOهای پیام `[JsonUnmappedMemberHandling(Skip)]` (NestJS برای پیام inline-type است، extra fields را رد نمی‌کند).

**اثبات:** build **۰/۰**؛ shapeهای read-only با `execute_sql` روی دادهٔ واقعی تأیید شد — getMe (ترتیب/فرمتِ timestamp)، getMyConversations (ترتیبِ `last_message_at desc nulls last`، `other_user:{id,username}`، فیلترِ clear ِ درست: گفتگوی cleared با last_message قدیمی‌تر → **پنهان**)، getMessages (۸ پیامِ صعودی، `🗑 Deleted message` و فارسی سالم)، block-status typed. `AuthedGetParityTests` حالا `auth/me`+`messages/conversations`+`messages/unread/count` را هم دارد. **باقی برای رامین:** parity harness کامل (هر دو بک‌اند بالا + `TEST_EMAIL`/`TEST_PASSWORD`) + E2E شاملِ mutationها (**register→GoTrue user+wallet**، login/refresh/logout/reset، send/edit/delete/bulk پیام) — mutation علیهِ prod اینجا اجرا نشد.

**⚠️ پیش‌نیازِ رانتایمِ auth:** `Clover:SupabaseAnonKey` و `Clover:SupabaseServiceRoleKey` باید در `appsettings.Development.json` پر باشند (در فایلِ example هست). تا این دسته هیچ ماژولِ native ای به GoTrue REST وصل نمی‌شد؛ حالا register/login/refresh/forgot/reset/logout به آن نیاز دارند.

---

## ✅ فاز ۱ — دستهٔ ۴ آغاز: subscription — ۲۰۲۶-۰۷-۰۴
ماژولِ `subscription` پورت و native شد (build `Clover.slnx`=۰/۰). ۴ route:
- **`GET /subscription/status`** — `SubscriptionService.GetStatusJsonAsync`: در یک کوئری، اشتراکِ فعال (embed با **`row_to_json(s)`** نه `to_jsonb` تا ترتیبِ کلید = ستونِ جدول = PostgREST، چون jsonb کلیدها را بر اساس طول مرتب می‌کند) + RPCِ `lottery_count_this_month`. آستانهٔ انقضا از **ساعتِ اپ** (`DateTimeOffset.UtcNow`) پاس می‌شود نه `now()` DB — چون NestJS از `new Date()` استفاده می‌کند و ساعتِ این ماشین ~۸۷ث از Supabase عقب بود (اجتنابِ واگراییِ parity).
- **`POST /subscription/purchase-pro`** (200) — **پول/async.** آدرسِ platform_fee (رجیستری→env fallback `Clover:PlatformFeeWalletAddress`)، کیف‌پولِ فعالِ کاربر، **پیش‌چکِ موجودیِ USDT** با Go `/transfer/check-balance` (`WalletServiceClient.CheckBalanceAsync` — بر خلافِ balance که degrade می‌کرد، اینجا روی non-2xx **throw** می‌کند: `Wallet service error: …`)، رزروِ ردیفِ `pending` (ایندکسِ partial `uniq_subscription_pending_per_user` → دابل-کلیک = 23505 = «already being processed»)، سپس **enqueue** به pgmq با `QueueClient` (`queue_send('onchain_ops', <job>::jsonb, 0)`). jobِ `subscription_payment` عیناً فرمتِ NestJS (subscription_id/user_id/user_wallet_id/user_wallet_address) تا **workerِ NestJS** (که هنوز بالاست) از pgmqِ مشترک مصرفش کند. enqueue شکست خورد → ردیفِ pending پاک، rethrow. خروجی `{status:'processing', subscription_id, message}`.
- **`GET /subscription/purchase-status/:id`** — poll؛ `gone`/`active`(+expires_at)/`processing`؛ بد-uuid یا ردیفِ کاربرِ دیگر → `gone` (مثلِ NestJS که خطای read را می‌بلعد).
- **`GET /subscription/history`** — همهٔ ردیف‌های کاربر، `json_agg(s order by created_at desc)` (ترتیبِ ستون)، `[]` روی نبود.

**مهم — تفکیکِ request/worker:** فقط سمتِ **enqueue** پورت شد. هندلرِ on-chain (`processSubscriptionPayment`: gas top-up + USDT transfer + RPCِ اتمیکِ `finalize_subscription_payment` + idempotency با markerِ `payment_attempted_at`) **کدِ workerاست و به دستهٔ آخر موکول** — تا آن‌موقع workerِ NestJS جاب را settle می‌کند (طراحیِ strangler). `expireOldSubscriptions` (کران) هم با workerِ .NET می‌آید. `EnsureCanCreateLotteryAsync` هم اضافه شد (مصرف‌کننده‌اش = lottery-write ِ بعدی).

**اثبات:** build ۰/۰؛ ۴ shape ِ read-only با `execute_sql` روی دادهٔ واقعی تأیید — getStatus (pro: embed با ترتیبِ ستونِ درست + `is_pro:true`؛ free: `lottery_limit:5`/`remaining:5`)، getPurchaseStatus (owner→`active`+expires_at؛ کاربرِ اشتباه→`gone`)، getHistory (`json_agg(s)` با ترتیبِ ستون). `AuthedGetParityTests` حالا `subscription/status`+`subscription/history` را هم دارد. **enqueue عمداً علیهِ prod اجرا نشد** (mutation — جاب واقعی می‌سازد که worker پول جابه‌جا می‌کند؛ signatureِ `queue_send` با `pg_proc` تأیید شد). **باقی برای رامین:** parity کامل + E2E ِ testnet ِ purchase-pro (enqueue→settleِ workerِ NestJS→فعال‌سازی Pro، مسیرِ 23505، insufficient-balance).

---

## ✅ فاز ۱ — دستهٔ ۴ ادامه: lottery-write (creator CRUD + buyTicket) — ۲۰۲۶-۰۷-۰۴
بخشِ نوشتن/پولِ `LotteryController` پورت و native شد (`Services/LotteryWriteService.cs` + توسعهٔ `LotteryController`؛ build ۰/۰). **فقط سمتِ request/enqueue** (مثل subscription؛ هندلرِ on-chain = worker):
- **`POST /lottery/creator/step1`** (201) — insertِ draft با enum-castها (`'draft'::lottery_status`/`'time_based'::lottery_type`)، `winners_config='[]'::jsonb`، `tags` با `array(select json_array_elements_text(@tagsJson::json))::text[]` (اجتنابِ list-expansion ِ Dapper)، return `row_to_json(ins)`.
- **`PATCH /lottery/creator/:id/step2`** — assertOwner + **`ValidateAndNormalizeWinnersConfig`** (round با `MidpointRounding.AwayFromZero` = مثلِ JS `Math.round`؛ place پیش‌فرض index+1، percent پیش‌فرض 0؛ count==winner_count، sum==100) + update.
- **`POST /lottery/creator/:id/publish`** (200) — idempotency (active+wallet → return)، `SubscriptionService.EnsureCanCreateLotteryAsync` (سقفِ ماهانه)، validationها (draft_step/ticket_price/ends_at با ساعتِ اپ)، **مینتِ کیف‌پولِ لاتاری** (`WalletServiceClient.CreateLotteryWalletAsync`، هدرِ `X-Entity-Type:lottery`)، updateِ شرطی `where status='draft'` (گاردِ ریسِ دابل-publish → مینتِ اضافه orphan بی‌ضرر)، اعلانِ best-effort.
- **`POST /lottery/creator/:id/cancel`** (200) — assertOwner + گاردِ state (فقط draft/active) + اگر active و participant>0 → 400، update → `{message}`.
- **`POST /lottery/:id/tickets`** (201، **پول**) — RPC `reserve_lottery_ticket` (بد-uuid/RAISE → `MapReserveError` → 400 دقیقِ NestJS)، کیف‌پولِ کاربر، پیش‌چکِ USDT (`Insufficient USDT: you have X, need Y`)، **enqueue** ِ `ticket_payment` (فرمتِ byte-exact با NestJS)، خروجی `{status:'processing', ticket, lottery_wallet, message}`؛ هر خطای پیش‌پرداخت → `release_lottery_ticket` + rethrow.

**گاردها:** `EnsureCreatorAsync` (از LotteryReadService) در کنترلر **قبل از** هندلر صدا زده می‌شود (ترتیبِ NestJS: guard→pipe→handler). `AssertOwnerAsync` (در سرویس) مالکیت را چک می‌کند (بد-uuid/غیرمالک → 403). rowها با `row_to_json` (ترتیبِ ستون). زیرساخت: `WalletServiceClient.CreateLotteryWalletAsync`، DTOهای step1/step2/buyTicket + اعتبارسنجیِ class-validator-معادل.

**اثبات:** build ۰/۰؛ shapeهای read-only با `execute_sql` تأیید (AssertOwner SELECT + ترتیبِ ستونِ `row_to_json(l)`؛ ساختِ `tags` text[] از JSON خالی/غیرخالی؛ round-tripِ `winners_config` jsonb). **همهٔ متدها mutationاند → علیهِ prod اجرا نشدند** (reserve/insert/update/enqueue؛ signatureهای `reserve_lottery_ticket`/`release_lottery_ticket` با pg_proc تأیید شد). **باقی برای رامین:** E2E ِ testnet (buyTicket→enqueue→settleِ NestJS worker؛ step1→step2→publish→خریدِ بلیت→draw؛ مسیرهای RAISE ِ reserve؛ ریسِ publish).

---

## ✅ فاز ۱ — دستهٔ ۴ ادامه: RBAC + admin-finance + admin-cancel — ۲۰۲۶-۰۷-۰۴
RBAC مشترک ساخته شد و بخشِ request-path ِ `admin-finance` + admin `lottery/:id/cancel` پورت و native شدند (build `Clover.slnx`=۰/۰):
- **RBAC — `Services/AdminAccessService.cs`** (الگوی `EnsureCreatorAsync`: helper در سرویس، صدا در کنترلر قبل از هندلر): `EnsureAdminAsync(uid, roleClaim)` (claim=='admin' → pass؛ وگرنه DB-fallback `select role`؛ `!=admin` → 403 «Admin only»؛ uid نبود → 403 «Authentication required») + `EnsureCapabilityAsync(uid, capability)` (`select is_owner, permissions ->> @capability` از `admin_access`؛ owner → pass؛ state=='allow' → pass؛ وگرنه 403 **«You don’t have permission for this action»** با آپاستروفِ curly U+2019). ثبت scoped در `Program.cs`.
- **`admin-finance` — `Controllers/AdminFinanceController.cs` + `Services/AdminFinanceService.cs`** (پایه `/api/v1/admin/finance`، هر ۵ route `POST` با `EnsureAdminAsync`+`EnsureCapabilityAsync('finance.settings')` **قبل از** validation): `wallets/generate`(Go mint با `X-User-ID=platform-{role}`+`X-Entity-Type=lottery` → demote+insert در `platform_wallets`)، `wallets/set-active`، `wallets/delete`(گاردِ role/active + **balance strict** — Go unreachable → 400 تا پول orphan نشود)، `sweep`(**پول USDT out**؛ cold از settings + reserve + پیش‌چکِ gas و top-up ِ ۲۵TRX اگر <۲۰، سپس transfer)، `gas-topup`(**پول TRX out**). خروجی‌ها camelCase/snake_case دقیق (`{ok,role,address,walletId}` / `{ok,tx_hash,amount_usdt,to}` …). `recordTx` علیهِ system-user با `active_network_dbvalue()` (best-effort، هرگز throw نمی‌کند). **`WalletServiceClient` توسعه یافت** (treasury methods). خطاهای Go byte-exact (`Wallet service: …`). DTOها camelCase + validationِ class-validator-معادل (`role must be one of…`, `id must be a UUID`, `amountTrx must not be less than 1`, …).
- **admin `lottery/:id/cancel`** — `LotteryWriteService.AdminCancelLotteryAsync` + route در `LotteryController` (`EnsureAdminAsync`+`EnsureCapabilityAsync('lotteries.lifecycle')`). بد-uuid/ناموجود → 404؛ terminal state (completed/cancelled/refunded/drawing) → 400؛ participant>0 → 400 (force draw)؛ else cancelled. **`admin/:id/draw` عمداً proxy ماند** (attribute-routing ِ literal-distinct → shadow نمی‌شود).

**تفکیکِ request/worker (عمدی):** فقط بخشِ **request-path** ِ admin-finance پورت شد. `runAutomations`+`checkGasAlert`+`checkTreasuryAlert` (driven توسط `TreasuryScheduler`، وابسته به `AlertsService` که هنوز پورت نشده) + کلیدهای settings ِ مخصوصِ آن‌ها (sweep-threshold/gas-low/auto-sweep) **به worker موکول‌اند** (`GetSettingsMapAsync` فعلاً فقط cold+reserve را می‌خواند).

**اثبات:** build ۰/۰؛ shapeهای read-only با `execute_sql` روی دادهٔ واقعی تأیید — CapabilityGuard (`is_owner`+`permissions ->> cap`: owner `2501d315…`=true، admin ِ دیگر state=null → درست denied)، `active_network_dbvalue()`=`tron_nile`، active platform-fee/gas wallet (هر دو wallet_id دارند)، settings (`cold_wallet_address` JSON-string + `sweep_reserve_usdt`=1). **همهٔ متدها mutation/پول‌اند → علیهِ prod اجرا نشدند** (generate/set-active/delete/sweep/gas-topup/admin-cancel؛ enumهای `tx_type`(sweep/gas_topup)+`tx_status`(completed) و ستون‌های transactions تأیید شد). **باقی برای رامین:** E2E ِ testnet — RBAC (admin allow/approval/block/non-admin → pass/403)، generate→set-active→delete، sweep (با/بی amount، gas top-up)، gas-topup، admin-cancel (states/participant).

---

## ✅ دستهٔ آخر — worker + draw + schedulers + heartbeat (`Clover.Worker`) — ۲۰۲۶-۰۷-۰۴
آخرین دسته: کلِ سمتِ پس‌زمینه/on-chain پورت شد (build `Clover.slnx`=۰/۰). `Clover.Worker` به **`Clover.Api` رفرنس می‌دهد** تا سرویس‌های پول را با api به اشتراک بگذارد (routeهای draw ِ دستیِ api هم `DrawService` را هم‌زمان صدا می‌زنند) — معادلِ C# ِ سوییچِ تک‌کدبیسِ `APP_ROLE` ِ NestJS.
- **`QueueClient` توسعه یافت** (پورتِ consume ِ `queue.service.ts`): `ReadAsync`(throws تا read-retry واکنش دهد)/`RemoveAsync`/`ArchiveAsync`/`SetVisibilityAsync` (best-effort) + رکوردِ `QueueMessage` (helperهای `Type`/`Str`/`Num` روی envelope ِ jsonb).
- **`Clover.Worker/QueueConsumer`** (BackgroundService، پورتِ `queue.worker.ts`): `PeriodicTimer` 2s، ظرفیت `MaxInflight=4` **fire-and-forget** (جابِ کند جلوی جابِ سریع را نمی‌گیرد)، read-retry ِ ۳۰۰ms + escalate بعد از ۵ خطای پیاپی، dispatch به `IJobHandler` (per-message scope)، success→remove، خطا→ اگر `read_ct>=5` archive(dead-letter) وگرنه `set_vt` backoff ِ `min(60, 2^read_ct)`. هرگز crash نمی‌کند.
- **هندلرها (`IJobHandler`)**: `DrawJobHandler`(→`DrawService.ExecuteDrawAsync(alreadyClaimed:true)`)، `HealthcheckJobHandler`(no-op)، **`TicketPaymentHandler`** (پورتِ `processTicketPayment`: idempotency gate با `status`/`payment_attempted_at`، check-balance ِ اجرا، gas top-up، markerِ قبل-از-پرداخت، transfer، حلقهٔ finalize ِ `finalize_lottery_ticket` ×۳، referral/notify/award-points؛ pre-payment fail→`release_lottery_ticket`+rethrow؛ post-payment→هرگز release، rethrow برای retry)، **`SubscriptionPaymentHandler`** (پورتِ `processSubscriptionPayment`: مشابه با `finalize_subscription_payment` که jsonb ِ `{status,expires_at}` می‌دهد؛ pre-fail→delete ِ reservation).
- **`DrawService`** (پورتِ ۶۴۲ خطیِ `draw.service.ts`): `fairDraw` (crypto: `SHA256.HashData` thread-safe، `RandomNumberGenerator` big-endian u32، merit/random pools، seed با `DateTimeOffset.UtcNow` ms)، `EnqueueDrawAsync`(claim+enqueue)، `ExecuteDrawAsync` (in-proc lock via **singleton `DrawLock`** + claim)، `RunDrawAsync` (winners upsert ِ `on conflict (lottery_id,place)`، `payRecipient` با idempotency-gate ِ `tx_hash`/`payout_attempted_at`، pending `prize_claims` + alert روی payout ِ ناموفق، platform/creator fee، `network_fee`، completion، bulk `lottery_closed`). transaction inserts با `active_network_dbvalue()` inline.
- **`AlertsService`** (پورتِ `alerts.service.ts`): raise/resolve/runDbChecks/expireStaleRequests via RPC، best-effort.
- **admin-finance `RunAutomationsAsync`** (که در دستهٔ RBAC موکول بود): `checkGasAlert`+`checkTreasuryAlert`+auto-sweep؛ `GetSettingsMapAsync` حالا sweep-threshold/gas-low/auto-sweep را هم می‌خواند؛ `SweepAsync`→`SweepCoreAsync` refactor تا automation مقدارِ typed بگیرد. `AlertsService` به constructor ِ `AdminFinanceService` اضافه شد → api هم `AlertsService` را ثبت می‌کند.
- **schedulerها** (`IntervalService` base، `PeriodicTimer` + firstDelay): `LotteryDrawScheduler` 60s (active منقضی + stuck `drawing` → `EnqueueDrawAsync`)، `AlertsSchedulerService` 180s، `TreasurySchedulerService` 300s، `WorkerHeartbeat` 60s (stamp با app-clock ِ `updated_at` → skew-immune)، **`WorkerHeartbeatMonitor` در api-side** 180s (سن > 300s → crit alert dedup؛ تازه → resolve). leader-election لازم نشد (هر نقش ×۱).
- **routeهای draw native**: `creator/:id/draw` (CreatorGuard؛ NestJS مالکیت را چک نمی‌کند — حفظ شد) + `admin/:id/draw` (AdminAccess `lotteries.lifecycle`) → `DrawService.ExecuteDrawAsync(alreadyClaimed:false)`. **دیگر هیچ چیزِ lottery به NestJS proxy نمی‌شود.**

**config ِ worker:** `appsettings.json` (non-secret: SupabaseUrl/WalletServiceUrl) + `appsettings.Development.json` (gitignore، از api کپی شد: ConnectionString+WalletInternalKey) + `appsettings.Development.example.json` (committed). worker `DOTNET_ENVIRONMENT=Development` می‌خواهد (نه ASPNETCORE). timeoutِ walletِ worker = **60s** (transferهای on-chain).

**اثبات:** build `Clover.slnx`=۰/۰؛ shapeهای read-only با `execute_sql` تأیید — lottery row select (winners_config `[{place,percent}...]`، total_collected int8، همه ستون‌ها)، scheduler candidates (active-منقضی ∪ drawing)، tickets+`coalesce(u.points,0)` join، heartbeat read، همهٔ RPC signature (queue_*, claim_lottery_for_draw, finalize_*, award_points, raise/resolve_admin_alert…) + enum/جدول‌ها (lottery_status `drawing`، subscriptions.status **text نه enum**، lottery_winners/prize_claims unique keys). **همهٔ مسیرها mutation/پول‌اند → علیهِ prod اجرا نشدند.** **باقی برای رامین:** فاز ۲ cutover — draw دستی (creator/admin) + scheduler→queue→worker، ticket/Pro settle، sweep automation؛ **NestJS worker را پایین بیاور تا با `Clover.Worker` تصادم نکند** (idempotent ولی زائد).

---

## 📌 (تاریخچه) نقشهٔ دقیقِ recon-شدهٔ admin-finance — ✅ انجام شد (بالا)
> این نقشهٔ نشست قبل بود؛ کاملاً اجرا شد. برای مرجع نگه داشته شد.

**۱) دو گاردِ RBAC (زیرساختِ مشترک) — الگوی `EnsureCreatorAsync` را دنبال کن (helper در سرویس، صدا در کنترلر قبل از هندلر):**
- **`EnsureAdminAsync(uid, roleClaim, ct)`** (پورتِ `admin.guard.ts`): اگر `roleClaim=='admin'` → pass؛ وگرنه fallback به DB `select role from users where id=@uid` → اگر `!= 'admin'` → **403 «Admin only»**؛ اگر uid نبود → **403 «Authentication required»**.
- **`EnsureCapabilityAsync(uid, capability, ct)`** (پورتِ `capability.guard.ts`): `select is_owner, permissions from admin_access where user_id=@uid` (maybeSingle)؛ `is_owner=true` → pass؛ `permissions->>@capability == 'allow'` → pass؛ وگرنه **403** با پیامِ **«You don’t have permission for this action»** ⚠️ **آپاستروفِ curly `’` (U+2019) نه `'` ساده** (byte-exact مهم). نبودِ ردیف (maybeSingle null) → denied. جدول `admin_access`: `user_id uuid, is_owner bool, permissions jsonb` (map ِ capability→`allow`/`approval`/`block`). *(منطقِ RBAC: ادمینِ approval-level روی صدای مستقیمِ API = 403؛ مسیرِ approval زیرِ سشنِ approver که `allow` دارد اجرا می‌شود — این bypass را می‌بندد.)*

**۲) `AdminFinanceController` — پایه `/api/v1/admin/finance`، هر ۵ route: `POST`، همه با `EnsureAdminAsync` + `EnsureCapabilityAsync('finance.settings')` در ابتدای اکشن:**
- `POST /wallets/generate` → `generateWallet(role, label, me.id)`
- `POST /wallets/set-active` → `setActiveWallet(id, role)`
- `POST /wallets/delete` → `deleteWallet(id, role)`
- `POST /sweep` → `sweep(amountUsdt)` — **پول (USDT out)**
- `POST /gas-topup` → `gasTopup(toAddress, amountTrx)` — **پول (TRX out)**
- سرویس `admin-finance.service.ts` = **۳۴۸ خط** (نشست بعد کامل بخوان): فراخوانی‌های Go (generate/sweep/gas-topup) + CRUD ِ `platform_wallets` (`role`/`wallet_id`/`address`/`is_active`؛ جدول تأییدشده). DTOها در `dto/admin-finance.dto.ts`.

**۳) بعد از ساختِ گاردها، routeهای موکولِ لاتاری را native کن:**
- `POST /lottery/admin/:id/cancel` → `adminCancelLottery` (سرویسِ لاتاری، **request-path، تراکتبل** — همین نشست native می‌شود).
- `POST /lottery/admin/:id/draw` → `executeDraw` (**کدِ worker-style — با batch worker می‌ماند**، نه با admin-finance).

**۴) موکول به worker (آخر):** `treasury.scheduler.ts` (۳۹ خط) + همهٔ هندلرهای on-chain.
**گیت:** sweep/gas-topup/generate = mutation → فقط E2E ِ testnet رامین.

---

## ⏳ فاز ۱ — باقیمانده: پورتِ ماژول‌به‌ماژول (چک‌لیست، کم‌ریسک → پرریسک)

هر ماژول: پورت → افزودن اندپوینت‌هایش به `PublicGetParityTests` (یا تستِ authed) → سبز شدنِ parity → **چرخاندنِ routeِ آن در YARP از NestJS به ASP.NET** (حذف از catch-all یا افزودن routeِ خاص). rollback = برگرداندنِ route.

- [x] **`follow`** (`FollowController`) — ✅ پورت شد (native). public+JWT؛ `follows`/`users`/`user_public_profiles`/`lotteries`. بدون Go/پول/RPC.
  - `POST/DELETE /follow/:userId`، `GET /follow/profile/:username`، `GET /follow/search`، `GET /follow/:userId/followers|following`.
- [x] **`notification`** (`NotificationController`) — ✅ پورت شد (native). JWT؛ `notifications`. `GET /notifications`, `/unread-count`, `POST /mark-all-read`, `/:id/read`. (فقط `SendAsync`+`MarkAllReadAsync` لازم بود؛ `notify*`های تایپ‌دار با ماژول‌های wallet/lottery/subscription می‌آیند.)
- [x] **`block`** (`BlockController`) — ✅ پورت شد (native). JWT؛ `user_blocks`. `GET /blocks`, `/status/:userId`, `POST/DELETE /blocks/:userId`.
- [x] **`comment`** (`CommentController`) — ✅ پورت شد (native). JWT؛ `lottery_comments`+`platform_settings`. `GET/POST /lotteries/:lotteryId/comments`, `DELETE …/:commentId`. فیلترِ لینک/دامنه/کلمه + بنِ زمان‌دار در `Infrastructure/CommentModeration.cs` (regexها + کشِ ۶۰ثانیهٔ process-local)؛ GET با `json_build_object` تخت (نه `jsonb ||`) به‌ترتیبِ دقیقِ کلیدِ NestJS؛ POST → **201** (`RawJson.Created`)؛ خطای DTO → `ValidationException` (message آرایه، مثل ValidationPipe).
- [x] **`message`** (`MessageController`) — ✅ پورت شد (native). JWT؛ `conversations`/`messages`/`message_hidden`/`conversation_clears`/`user_blocks`. ۱۰ route. getMessages = fetch-40-desc→hide→reverse-asc + mark-read بعد از خواندن؛ send **201**؛ bulk با CTE + `json_array_elements_text`؛ بد-uuid → 403/404. گاردِ block با `AreBlockedAsync`/`GetStatusAsync`.
- [x] **`wallet`** (`WalletController`) — ✅ پورت شد (native). JWT؛ `wallets` + **سرویس Go**. `GET /wallets/me`, `/me/balance`, `/me/transactions`. اولین `WalletServiceClient` تایپ‌دار (AddHttpClient، `X-Internal-Key` پیش‌فرض + `X-User-ID` هر-درخواست، هر خطا→null→صفر+آدرس).
- [x] **`users`** — ✅ پورت شد (`Services/UsersService.cs`، بدون controller). `CreateAsync`/`FindByIdAsync`(typed `AuthUser`)/`GetMeJsonAsync`(raw json)/`ExistsByUsernameAsync`/`FindIdByReferralCodeAsync`. `getProfile` مرده بود → پورت نشد.
- [x] **`lottery` (خواندن)** — ✅ پورت شد (native). `GET /lottery` (لیست/فیلتر/صفحه + count)، `GET /lottery/:id`، `GET /lottery/me/tickets`، `GET /lottery/ticket/:ticketId/status`، `POST /lottery/upgrade-to-creator` (idempotent write)، `GET /lottery/creator/my-lotteries|:id/tickets`. embedها با `to_jsonb(l) || jsonb_build_object(category CASE-null, creator)`؛ `Guid.TryParse` گارد (بد-uuid → 404/gone/403، نه 400)؛ routeهای پول/نوشتن (buy/step1/step2/publish/cancel/draw/admin) عمداً proxy می‌مانند (بدون تصادمِ 405 — تأییدشده). **`CreatorGuard`** در `LotteryReadService.EnsureCreatorAsync` بازتولید شد (claim ِ JWT، بعد fallback به خواندنِ DB؛ 403 «Only creators can perform this action»).
- [x] **`subscription`** (`SubscriptionController`) — ✅ پورت شد (native). JWT؛ status/purchase-pro(200)/purchase-status/history. RPC `lottery_count_this_month`، Go check-balance، رزروِ `pending` + **enqueue** به pgmq (`QueueClient.queue_send`)؛ هندلرِ on-chain = worker (موکول). embedها با `row_to_json`/`json_agg(s)` (ترتیبِ ستون)؛ آستانهٔ انقضا از ساعتِ اپ.
- [x] **`lottery` (نوشتن/پول)** — ✅ کامل پورت شد (`LotteryWriteService` + `DrawService`): `POST /lottery/:id/tickets`، creator step1(201)/step2/publish/cancel، admin `:id/cancel`، **creator/admin `:id/draw`** (حالا native — `DrawService.ExecuteDrawAsync` هم‌زمان، مثل NestJS؛ گاردها CreatorGuard / AdminAccess(`lotteries.lifecycle`)).
- [x] **`admin-finance`** (`AdminFinanceController`) — ✅ پورت شد (native). `EnsureAdminAsync`+**`EnsureCapabilityAsync('finance.settings')`**؛ ۵ route: wallets/generate·set-active·delete (`platform_wallets` + Go mint/balance) + sweep + gas-topup (**پول** via Go treasury transfers)؛ `recordTx` با `active_network_dbvalue()`. بخشِ automations (`runAutomations`/gas+treasury alerts) موکول به worker (وابسته به AlertsService).
- [x] **`auth`** (`AuthController`) — ✅ پورت شد (native). ۷ route (register **201**/login/refresh/forgot/reset/logout/me) via **`GoTrueClient`** (REST به Supabase Auth) + `WalletServiceClient.CreateWalletAsync` روی register. اعتبارسنجیِ DTO معادلِ class-validator. **پیش‌نیاز:** anon+service-role key در config.
- [x] **worker + schedulers** (`Clover.Worker`) — ✅ پورت شد. `QueueConsumer` (BackgroundService: poll 2s، concurrency 4 fire-and-forget، VT 90s، MAX_ATTEMPTS 5، backoff min(60,2^n)، dead-letter، read-retry+escalate) + هندلرها (`IJobHandler`: ticket/subscription/draw/healthcheck) + schedulerها با `PeriodicTimer` via `IntervalService` (draw 60s / alerts 180s / treasury 300s / heartbeat 60s) + monitor 180s در **api-side** (`WorkerHeartbeatMonitor`). **leader-election لازم نشد** — هر نقش تک‌نمونه است (worker×1، api×1)؛ nodeِ NestJS ِ instance-0 gate فقط برای cluster ِ PM2 بود. worker به Clover.Api رفرنس می‌دهد (سرویس‌های پول مشترک؛ معادلِ APP_ROLE ِ NestJS). `expireOldSubscriptions` پورت نشد — در NestJS به هیچ scheduler وصل نیست (is_pro زنده ارزیابی می‌شود)، پورتِ کدِ مرده معنا ندارد.

### کارهای زیرساختیِ فاز ۱ (حین مسیر)
- [x] گاردها → authorization policies: **`CreatorGuard` ✅** (در `LotteryReadService.EnsureCreatorAsync`، claim+DB-fallback) + **`AdminGuard`+`CapabilityGuard` ✅** (در `Services/AdminAccessService.cs`: `EnsureAdminAsync`+`EnsureCapabilityAsync`؛ ادمینِ approval-level روی صدای مستقیم = **403** با آپاستروفِ curly).
- [x] `HttpClient` تایپ‌دار برای سرویس Go (base URL + `X-Internal-Key`) — ✅ `WalletServiceClient` (`AddHttpClient`, timeout 10s).
- [x] `AlertsService` (RPCهای raise/resolve/run-checks/expire-stale) — ✅ پورت شد (best-effort، هرگز throw نمی‌کند)؛ مصرف‌کننده‌ها: draw pending-payout، admin-finance automations، AlertsScheduler، heartbeat monitor.
- [ ] throttler/rate-limit (پیش‌فرض 60/min؛ register 5، login 10، forgot 3، buyTicket 10) — با ASP.NET RateLimiter، ترجیحاً Redis-backed با fallback به in-memory. **⚠️ auth بدونِ throttle پورت شد** (register/login/forgot فعلاً بدونِ محدودیتِ نرخ‌اند تا این آیتم انجام شود).
- [x] تستِ parity برای اندپوینت‌های authed: **`AuthedGetParityTests`** توکن از login ِ زندهٔ نِست می‌گیرد و GETهای authed را روی هر دو بک‌اند diff می‌کند (خودـskip بدونِ `TEST_EMAIL`/`TEST_PASSWORD`). حالا شاملِ notifications/blocks/wallets/lottery-tickets **+ auth/me + messages/conversations + messages/unread/count + subscription/status + subscription/history**.
- [x] **`ValidationException`** (message آرایه) + `InvalidModelStateResponseFactory` → خطاهای binding/DTO به شکلِ ValidationPipe (`{statusCode,message:[…],error}`). `RawJson.Created` (201).
- [ ] `throttle`/CORS/validation edge-ccaseها را با golden tests قفل کن.

---

## ▶️ runbookِ ادامه (سشن جدید)
```powershell
# 1) NestJS (upstream برای بخش‌های migrate‌نشده) — فقط HTTP، بدون پردازشِ پولِ پس‌زمینه:
cd C:\Ramin\prj\lottery-app\backend ; $env:APP_ROLE='api' ; node dist/main.js      # :3000

# 2) بک‌اند جدید ASP.NET (محیط حتماً Development وگرنه connection string لود نمی‌شود):
$env:ASPNETCORE_ENVIRONMENT='Development'
dotnet run --no-launch-profile --project C:\Ramin\prj\lottery-app\backend-dotnet\src\Clover.Api   # :5080

# 3) تستِ parity (هر دو بالا):
$env:NEST_BASE='http://localhost:3000'; $env:NET_BASE='http://localhost:5080'
dotnet test C:\Ramin\prj\lottery-app\backend-dotnet\tests\Clover.ContractTests
```
- بعد از هر ماژول: build → parity سبز → routeِ ماژول را در `appsettings.json` YARP از catch-all جدا کن (native) → دوباره parity.
- **پس از هر تغییر:** `.lotto_context.md` به‌روز، README چک، سپس commit (طبق روالِ ثابت).

## ⚠️ گوتچاهای کشف‌شده (فاز ۰ و ۱)
- **(فاز ۱) محیط باید Development باشد وگرنه connection string لود نمی‌شود.** `dotnet run --no-launch-profile` پروفایلِ launch را دور می‌زند و محیط به **Production** می‌افتد → `appsettings.Development.json` (که connection string در آن است) لود نمی‌شود → هر اندپوینتِ DB با خطای «ConnectionString is not configured» **500** می‌دهد (خطا موقعِ ساختِ `NpgsqlDataSource` در DI رخ می‌دهد، حتی قبل از رسیدن به اکشن — برای همین حتی `not-a-uuid` هم 400 نمی‌شود). راه‌حل: `ASPNETCORE_ENVIRONMENT=Development dotnet run --no-launch-profile --project src/Clover.Api`.
- sln در .NET 10 = **`.slnx`** (نه `.sln`).
- **content-root:** اگر با `dotnet <dll>` از cwdِ اشتباه اجرا کنی، `appsettings*.json` لود نمی‌شود (پورت :5000 پیش‌فرض، connection string خالی). همیشه `dotnet run --no-launch-profile --project <proj>`.
- NestJS ِ تستی را با `APP_ROLE=api` اجرا کن (بدون worker → بدون جابه‌جاییِ پول). ولی monitor ِ heartbeatش اگر worker ِ واقعیِ PM2 پایین باشد، alertِ crit «worker not responding» می‌زند → بعد از تست resolve کن (RPC `resolve_admin_alert('worker-heartbeat-stale')`).
- ساعتِ ویندوز اگر از Supabase عقب باشد سنجشِ heartbeat را گمراه می‌کند → `w32tm /resync`.
- YARP: routeِ catch-all با `Order:1000` تا مسیرهای native (controller) اولویت بگیرند؛ `MapReverseProxy().AllowAnonymous()` تا upstream خودش auth کند.

## 🔗 مرجع‌ها
`backend-db-migration-plan.md` (نقشهٔ کامل + پیوست ب برای مهاجرتِ آیندهٔ DB) · `backend-dotnet/README.md` (runbook) · memory `backend-db-migration-initiative` · نقشهٔ recon در بلاکِ Session 62 در `.lotto_context.md`.
