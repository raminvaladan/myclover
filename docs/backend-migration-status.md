# وضعیتِ مهاجرتِ بک‌اند (NestJS → ASP.NET Core) — سندِ resume

> **این را اول بخوان.** ردیابِ تک‌نگاهی: چه شده، چه مانده، و runbookِ ادامه. نقشهٔ کامل: `backend-db-migration-plan.md`. جزئیاتِ حافظه: memory `backend-db-migration-initiative`.
> **آخرین به‌روزرسانی:** ۲۰۲۶-۰۷-۰۴ (فاز ۱ ادامه — دستهٔ ۲: `comment`+`wallet`+`lottery`(خواندن) هم پورت و native شدند. مجموعاً ۶ ماژول native؛ `users` موکول به auth؛ `message`/پول/worker مانده).

---

## ▶️ ادامه در سشن بعد — «دستهٔ ۳» (رامین آن را «فاز ۳» می‌نامد)

> ⚠️ **دقت در شماره‌گذاری:** «فاز N»ی رامین = **N اُمین دستهٔ کار** (نه فازهای نقشه). «فاز ۲»ی نقشه = **cutover کامل** و «فاز ۳»ی نقشه = **حذف NestJS** — این دو فقط **بعد از پورتِ ۱۰۰٪ ماژول‌ها** می‌آیند. الان هنوز وسطِ **فاز ۱ (پورتِ ماژول‌به‌ماژول)** هستیم.

**📸 وضعیت الان:** **۶ از ~۱۵ ماژول** native شده و پشتِ YARP سرو می‌شوند (بقیه proxy به NestJS). Build `Clover.slnx` = ۰/۰. زیرساختِ آماده: `RawJson`(+`Created` 201)، `Validate.Uuid`، `ValidationException`(آرایه)+`InvalidModelStateResponseFactory`، `WalletServiceClient` (HttpClientِ تایپ‌دار به Go)، `CommentModeration`، `CreatorGuard` (در `LotteryReadService`).
- ✅ دستهٔ ۱ (`4131834`): `follow` · `notification` · `block`
- ✅ دستهٔ ۲ (`fe23b94`): `comment` · `wallet` · `lottery`(خواندن)

**🎯 کارِ دستهٔ ۳ (به‌ترتیب):**
1. **`users`** (سرویسِ مشترک، بدون controller) + **`auth`** (`AuthController`) را **با هم** بزن — `users` تنها مصرف‌کنندهٔ زنده‌اش `auth` است. `auth`: register/login/refresh/forgot/reset/logout/me از طریقِ **GoTrue REST** (کلیدِ anon + service-role)؛ روی register یک **wallet در سرویس Go ساخته می‌شود** (money-adjacent، با احتیاط). *سودِ جانبی:* پورتِ `auth` گرفتنِ توکنِ واقعی برای `AuthedGetParityTests` را باز می‌کند. نکاتِ `users` (از راستی‌آزماییِ workflow): `create` نقش را hard-code `'creator'` می‌کند (override default)، enumها cast لازم دارند (`::user_role`/`::user_status`)، `referral_code` را در INSERT نگذار (DB default)، `findById` را **typed record** برگردان نه raw-JSON (صداکننده‌ها reshape می‌کنند)، `getProfile` مرده است، `findIdByReferralCode` روی نبودِ ردیف null برگرداند (throw نکند).
2. **`message`** (`MessageController`، ۱۰ route: conversations، bulk hide/unsend/clear، send/edit/delete، unread-count) — گاردِ block از قبل آماده است: `BlockService.AreBlockedAsync`.
3. سپس (دسته‌های بعد): `subscription` → `lottery`(نوشتن/پول) → `admin-finance` (نیاز به `AdminGuard`+`CapabilityGuard`) → **worker + schedulers (آخر)**.

**🧰 runbook (سشن جدید):** بخشِ «▶️ runbookِ ادامه» پایینِ همین سند. **حتماً** `$env:ASPNETCORE_ENVIRONMENT='Development'` قبل از `dotnet run --no-launch-profile`.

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

## ⏳ فاز ۱ — باقیمانده: پورتِ ماژول‌به‌ماژول (چک‌لیست، کم‌ریسک → پرریسک)

هر ماژول: پورت → افزودن اندپوینت‌هایش به `PublicGetParityTests` (یا تستِ authed) → سبز شدنِ parity → **چرخاندنِ routeِ آن در YARP از NestJS به ASP.NET** (حذف از catch-all یا افزودن routeِ خاص). rollback = برگرداندنِ route.

- [x] **`follow`** (`FollowController`) — ✅ پورت شد (native). public+JWT؛ `follows`/`users`/`user_public_profiles`/`lotteries`. بدون Go/پول/RPC.
  - `POST/DELETE /follow/:userId`، `GET /follow/profile/:username`، `GET /follow/search`، `GET /follow/:userId/followers|following`.
- [x] **`notification`** (`NotificationController`) — ✅ پورت شد (native). JWT؛ `notifications`. `GET /notifications`, `/unread-count`, `POST /mark-all-read`, `/:id/read`. (فقط `SendAsync`+`MarkAllReadAsync` لازم بود؛ `notify*`های تایپ‌دار با ماژول‌های wallet/lottery/subscription می‌آیند.)
- [x] **`block`** (`BlockController`) — ✅ پورت شد (native). JWT؛ `user_blocks`. `GET /blocks`, `/status/:userId`, `POST/DELETE /blocks/:userId`.
- [x] **`comment`** (`CommentController`) — ✅ پورت شد (native). JWT؛ `lottery_comments`+`platform_settings`. `GET/POST /lotteries/:lotteryId/comments`, `DELETE …/:commentId`. فیلترِ لینک/دامنه/کلمه + بنِ زمان‌دار در `Infrastructure/CommentModeration.cs` (regexها + کشِ ۶۰ثانیهٔ process-local)؛ GET با `json_build_object` تخت (نه `jsonb ||`) به‌ترتیبِ دقیقِ کلیدِ NestJS؛ POST → **201** (`RawJson.Created`)؛ خطای DTO → `ValidationException` (message آرایه، مثل ValidationPipe).
- [ ] **`message`** (`MessageController`) — JWT؛ `conversations`/`messages`/`message_hidden`/`conversation_clears`/`user_blocks`. ۱۰ route (conversations، bulk hide/unsend/clear، send/edit/delete، unread count). *(گاردِ block در sendMessage؛ `BlockService.AreBlockedAsync` از قبل آماده است.)*
- [x] **`wallet`** (`WalletController`) — ✅ پورت شد (native). JWT؛ `wallets` + **سرویس Go**. `GET /wallets/me`, `/me/balance`, `/me/transactions`. اولین `WalletServiceClient` تایپ‌دار (AddHttpClient، `X-Internal-Key` پیش‌فرض + `X-User-ID` هر-درخواست، هر خطا→null→صفر+آدرس).
- [ ] **`users`** — بدون controller؛ سرویسِ مشترک (create/findById/existsByUsername/findIdByReferralCode/getProfile). **موکول به تورنِ `auth`** (چون در این دسته هیچ فراخوانی زنده ندارد → پورتِ الان = dead code؛ با auth که واقعاً استفاده و تست‌پذیر است می‌آید). spec + راستی‌آزمایی آماده در آرشیوِ workflow.
- [x] **`lottery` (خواندن)** — ✅ پورت شد (native). `GET /lottery` (لیست/فیلتر/صفحه + count)، `GET /lottery/:id`، `GET /lottery/me/tickets`، `GET /lottery/ticket/:ticketId/status`، `POST /lottery/upgrade-to-creator` (idempotent write)، `GET /lottery/creator/my-lotteries|:id/tickets`. embedها با `to_jsonb(l) || jsonb_build_object(category CASE-null, creator)`؛ `Guid.TryParse` گارد (بد-uuid → 404/gone/403، نه 400)؛ routeهای پول/نوشتن (buy/step1/step2/publish/cancel/draw/admin) عمداً proxy می‌مانند (بدون تصادمِ 405 — تأییدشده). **`CreatorGuard`** در `LotteryReadService.EnsureCreatorAsync` بازتولید شد (claim ِ JWT، بعد fallback به خواندنِ DB؛ 403 «Only creators can perform this action»).
- [ ] **`subscription`** (`SubscriptionController`) — JWT؛ `subscriptions` + **RPC** `lottery_count_this_month` + **pgmq enqueue** (purchase-pro) + Go. **پرریسک (پول، قراردادِ async `{status:'processing'}`).**
- [ ] **`lottery` (نوشتن/پول)** — `POST /lottery/:id/tickets` (RPC `reserve_lottery_ticket`+`release_…`، Go check-balance، **pgmq**)، creator step1/step2/publish/cancel، `POST /lottery/:id/draw` + admin draw/cancel (RPC `claim_lottery_for_draw`، Go transfers). **بالاترین ریسک — توابعِ اتمیک را عیناً صدا بزن.**
- [ ] **`admin-finance`** (`AdminFinanceController`) — `AdminGuard`+**`CapabilityGuard('finance.settings')`**؛ `platform_wallets` + Go (sweep/gas-topup/generate). **RBAC + پول.**
- [ ] **`auth`** (`AuthController`) — **GoTrue admin API** (createUser/signIn/refresh/reset via REST با service-role) + Go wallet-create روی register. *(تا پورت‌نشدن، proxy به NestJS؛ توکنِ تست را از login ِ proxy‌شده بگیر.)*
- [ ] **worker + schedulers** (`Clover.Worker`) — **آخر.** pgmq consumer (poll 2s، concurrency 4، VT 90s، MAX_ATTEMPTS 5، backoff، dead-letter، at-least-once + idempotent) + schedulerها با `PeriodicTimer` (lottery 60s / alerts 180s / treasury 300s / heartbeat 60s / monitor 180s) + **leader-election مبتنی بر DB** (جای `NODE_APP_INSTANCE==='0'`).

### کارهای زیرساختیِ فاز ۱ (حین مسیر)
- [~] گاردها → authorization policies: **`CreatorGuard` ✅ بازتولید شد** (در `LotteryReadService.EnsureCreatorAsync`، claim+DB-fallback)؛ `AdminGuard` + **`CapabilityGuard`** (ادمینِ approval-level روی صدای مستقیم = **403**) هنوز مانده (با `admin-finance`/`lottery`-write).
- [x] `HttpClient` تایپ‌دار برای سرویس Go (base URL + `X-Internal-Key`) — ✅ `WalletServiceClient` (`AddHttpClient`, timeout 10s).
- [ ] `AlertsService` (RPCهای raise/resolve/run-checks) برای worker/monitor.
- [ ] throttler/rate-limit (پیش‌فرض 60/min؛ register 5، login 10، forgot 3، buyTicket 10) — با ASP.NET RateLimiter، ترجیحاً Redis-backed با fallback به in-memory.
- [x] تستِ parity برای اندپوینت‌های authed: **`AuthedGetParityTests`** توکن از login ِ زندهٔ نِست می‌گیرد و GETهای authed را روی هر دو بک‌اند diff می‌کند (خودـskip بدونِ `TEST_EMAIL`/`TEST_PASSWORD`). حالا شاملِ notifications/blocks/wallets/lottery-tickets.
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
