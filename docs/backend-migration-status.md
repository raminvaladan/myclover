# وضعیتِ مهاجرتِ بک‌اند (NestJS → ASP.NET Core) — سندِ resume

> **این را اول بخوان.** ردیابِ تک‌نگاهی: چه شده، چه مانده، و runbookِ ادامه. نقشهٔ کامل: `backend-db-migration-plan.md`. جزئیاتِ حافظه: memory `backend-db-migration-initiative`.
> **آخرین به‌روزرسانی:** ۲۰۲۶-۰۷-۰۴ (فاز ۱ ادامه — دستهٔ ۴: `subscription` + `lottery`(نوشتن) + **RBAC (`AdminAccessService` = AdminGuard+CapabilityGuard) + `admin-finance` (generate/set-active/delete + sweep + gas-topup) + admin `lottery/:id/cancel` پورت و native شدند**. تنها باقیِ دستهٔ ۴: **admin-draw** (کدِ worker-style، با batch worker). بعدی = **worker (آخر)**).

---

## ▶️ ادامه در سشن بعد — «worker (آخر)»

> ⚠️ **دقت در شماره‌گذاری:** «فاز N»ی رامین = **N اُمین دستهٔ کار** (نه فازهای نقشه). «فاز ۲»ی نقشه = **cutover کامل** و «فاز ۳»ی نقشه = **حذف NestJS** — این دو فقط **بعد از پورتِ ۱۰۰٪ ماژول‌ها** می‌آیند. الان هنوز وسطِ **فاز ۱ (پورتِ ماژول‌به‌ماژول)** هستیم.

**📸 وضعیت الان:** **۱۱ از ~۱۵ ماژول** native شده و پشتِ YARP سرو می‌شوند (بقیه proxy به NestJS). Build `Clover.slnx` = ۰/۰. زیرساختِ آماده: `RawJson`(+`Created` 201)، `Validate.Uuid`، `ValidationException`(آرایه)+`InvalidModelStateResponseFactory`، `WalletServiceClient`(+`CreateWalletAsync`+`CheckBalanceAsync`+**treasury: `GeneratePlatformWalletAsync`/`GetTreasuryBalance(Strict)Async`/`TreasuryPostAsync`**)، **`GoTrueClient`**، **`QueueClient`**، `CommentModeration`، `CreatorGuard`، **`AdminAccessService` (AdminGuard+CapabilityGuard)**، `BlockService.GetStatusAsync` (typed).
- ✅ دستهٔ ۱ (`4131834`): `follow` · `notification` · `block`
- ✅ دستهٔ ۲ (`fe23b94`): `comment` · `wallet` · `lottery`(خواندن)
- ✅ دستهٔ ۳ (`1786662`): `users` · `auth` · `message`
- ✅ دستهٔ ۴ (`4788350`): `subscription`
- ✅ دستهٔ ۴ (`d2f8708`): `lottery`(نوشتن) — creator step1/step2/publish/cancel + buyTicket
- ✅ دستهٔ ۴ (این کامیت): **RBAC (`AdminAccessService`) + `admin-finance` + admin `lottery/:id/cancel`**

**🎯 باقیِ کار (به‌ترتیب):**
1. **admin-draw** — `POST /lottery/creator/:id/draw` + `POST /lottery/admin/:id/draw`. **عمداً proxy ماند:** `DrawService.executeDraw` (~۶۴۲ خط orchestrationِ پرداختِ on-chain: fairDraw ِ crypto + transferهای USDT به هر برنده/فی + idempotency + pending-claims + alerts) **کدِ worker-style است و مشترک با scheduler→worker** → با batch worker می‌آید. گاردِ admin-draw (`CapabilityGuard('lotteries.lifecycle')`) حالا موجود است (`AdminAccessService`)؛ فقط بدنهٔ draw مانده.
2. **worker + schedulers (`Clover.Worker`) — آخر.** *(هندلرهای `processTicketPayment`/`processSubscriptionPayment`/`DrawService.executeDraw` + کران‌های `expireOldSubscriptions`/scheduler ِ draw/treasury + `runAutomations`+`checkGasAlert`+`checkTreasuryAlert` ِ admin-finance (که در دستهٔ RBAC عمداً پورت نشدند چون AlertsService لازم دارند) اینجا می‌آیند؛ تا آن‌موقع workerِ NestJS جاب‌های enqueue‌شدهٔ ASP.NET را از pgmqِ مشترک مصرف می‌کند.)*

**🧰 runbook (سشن جدید):** بخشِ «▶️ runbookِ ادامه» پایینِ همین سند. **حتماً** `$env:ASPNETCORE_ENVIRONMENT='Development'` قبل از `dotnet run --no-launch-profile`. **⚠️ auth (دستهٔ ۳):** `Clover:SupabaseAnonKey`+`Clover:SupabaseServiceRoleKey` باید در `appsettings.Development.json` پر باشند. **⚠️ subscription (دستهٔ ۴):** `Clover:WalletInternalKey` == `INTERNAL_API_KEY` سرویس Go (برای check-balance)؛ **و workerِ NestJS باید بالا باشد** تا خریدِ Pro ِ enqueue‌شده روی pgmq settle شود (workerِ .NET هنوز پورت نشده)؛ اختیاری: `Clover:PlatformFeeWalletAddress` (fallback؛ اگر رجیستریِ `platform_wallets` نقشِ فعالِ `platform_fee` نداشت).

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
- [~] **`lottery` (نوشتن/پول)** — **creator + buyTicket + admin-cancel ✅ پورت شد** (`LotteryWriteService`): `POST /lottery/:id/tickets` (reserve→enqueue `ticket_payment`)، creator step1(201)/step2/publish/cancel، **admin `:id/cancel`** (AdminGuard+CapabilityGuard(`lotteries.lifecycle`)). **موکول (proxy):** `POST /lottery/creator/:id/draw` + admin `:id/draw` — draw = کدِ worker-style (با batch worker).
- [x] **`admin-finance`** (`AdminFinanceController`) — ✅ پورت شد (native). `EnsureAdminAsync`+**`EnsureCapabilityAsync('finance.settings')`**؛ ۵ route: wallets/generate·set-active·delete (`platform_wallets` + Go mint/balance) + sweep + gas-topup (**پول** via Go treasury transfers)؛ `recordTx` با `active_network_dbvalue()`. بخشِ automations (`runAutomations`/gas+treasury alerts) موکول به worker (وابسته به AlertsService).
- [x] **`auth`** (`AuthController`) — ✅ پورت شد (native). ۷ route (register **201**/login/refresh/forgot/reset/logout/me) via **`GoTrueClient`** (REST به Supabase Auth) + `WalletServiceClient.CreateWalletAsync` روی register. اعتبارسنجیِ DTO معادلِ class-validator. **پیش‌نیاز:** anon+service-role key در config.
- [ ] **worker + schedulers** (`Clover.Worker`) — **آخر.** pgmq consumer (poll 2s، concurrency 4، VT 90s، MAX_ATTEMPTS 5، backoff، dead-letter، at-least-once + idempotent) + schedulerها با `PeriodicTimer` (lottery 60s / alerts 180s / treasury 300s / heartbeat 60s / monitor 180s) + **leader-election مبتنی بر DB** (جای `NODE_APP_INSTANCE==='0'`).

### کارهای زیرساختیِ فاز ۱ (حین مسیر)
- [x] گاردها → authorization policies: **`CreatorGuard` ✅** (در `LotteryReadService.EnsureCreatorAsync`، claim+DB-fallback) + **`AdminGuard`+`CapabilityGuard` ✅** (در `Services/AdminAccessService.cs`: `EnsureAdminAsync`+`EnsureCapabilityAsync`؛ ادمینِ approval-level روی صدای مستقیم = **403** با آپاستروفِ curly).
- [x] `HttpClient` تایپ‌دار برای سرویس Go (base URL + `X-Internal-Key`) — ✅ `WalletServiceClient` (`AddHttpClient`, timeout 10s).
- [ ] `AlertsService` (RPCهای raise/resolve/run-checks) برای worker/monitor.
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
