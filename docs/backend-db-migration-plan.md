# سند مهاجرتِ بک‌اند — NestJS → ASP.NET Core

> **وضعیت:** v2 (محدوده با تصمیمِ رامین در ۲۰۲۶-۰۷-۰۴ کوچک شد). سندِ مرجعِ زنده؛ در طول کار به‌روز می‌شود.
> **دامنهٔ قطعی‌شده:** **فقط بازنویسیِ پوشهٔ `backend/` (NestJS) به ASP.NET Core.** دیتابیس، Auth، Storage، Realtime، Vault، سرویس Go، webapp و موبایل **همه روی Supabase و دست‌نخورده می‌مانند.** مهاجرتِ دیتابیس به Postgres لوکال **معوق** است (شاید ماه‌ها بعد، شاید هرگز — پیوست ب برای آن روز آماده است).
> **هدفِ نهایی:** حذف کاملِ NestJS از git و لوکال بعد از اثباتِ ۱۰۰٪ parity، تا سورس تمیز بماند.

---

## ۱) خلاصهٔ مدیریتی

رامین می‌خواهد کیفیت/نگه‌داری‌پذیریِ بک‌اند بالا برود (تجربهٔ خوبش با ASP.NET در پروژهٔ بازاریان). با تصمیمِ «فعلاً فقط بک‌اند، دیتابیس روی Supabase بماند»، این کار از یک مهاجرتِ پرریسکِ سه‌گانه به **یک بازنویسیِ تمیز و محصور** تبدیل شد.

**چرا این تصمیم امن است — سه ریسکِ بحرانی حذف شدند:**

| ریسکِ حذف‌شده | چون DB روی Supabase می‌ماند |
|---|---|
| ~~cutover ِ Auth (GoTrue)~~ | ASP.NET همان JWTهای Supabase را با **JWKS** اعتبارسنجی می‌کند — دقیقاً مثل امروزِ NestJS. **صفر تغییر در وب و موبایل.** |
| ~~بازنویسیِ ۱۷۶ مسیرِ مستقیمِ Supabase ِ webapp~~ | webapp همچنان مستقیم با Supabase (PostgREST/Realtime/Storage/Auth) حرف می‌زند. **دست‌نخورده.** |
| ~~جابه‌جاییِ کلید خصوصی / Vault~~ | کلیدها همان‌جا (Supabase Vault + `wallets.encrypted_seed`) می‌مانند. سرویس **Go دست‌نخورده.** |

**تنها کاری که انجام می‌شود:** ماژول‌های NestJS در `backend/` را در ASP.NET Core بازنویسی می‌کنیم، **قراردادِ `/api/v1/*` را byte-for-byte حفظ می‌کنیم**، و ASP.NET همچنان به همان Supabase وصل می‌شود (Auth + Postgres + pgmq + Storage-از-طریق-Go/webapp).

---

## ۲) محدوده — دقیقاً چه چیزی عوض می‌شود و چه چیزی نه

### ✅ در دامنه (بازنویسی می‌شود)
- کلِ `backend/` (NestJS 11) → ASP.NET Core (C#).
- ۱۵ ماژول، ~۶۴ فایل، همهٔ controllerها/serviceها/guardها، worker ِ pgmq، ۵ scheduler، throttler، bootstrap.
- تفکیکِ نقشِ `api`/`worker` (که الان با `APP_ROLE` است) → دو host ِ ASP.NET.

### ❌ خارج از دامنه (دست‌نخورده روی Supabase می‌ماند)
- **دیتابیس** (Supabase Postgres) — همان جداول، توابع، RLS، pgmq، viewها.
- **Auth** (Supabase GoTrue) — همان JWKS/JWT؛ ASP.NET فقط verify می‌کند.
- **Storage** (bucketهای `lottery-images`/`avatars`)، **Realtime**، **Vault** (کلید خصوصی).
- **webapp** (Next.js) — همهٔ مسیرهای مستقیمِ Supabase‌اش، ۱۹ route handler، Realtime، Auth، Storage.
- **موبایل** (Expo) — کاملاً دست‌نخورده (باینریِ منتشرشده امن است).
- **سرویس Go** (`crypto-wallet-service`) — دست‌نخورده.

> **پیامدِ کلیدی:** چون DB و Auth روی Supabase می‌مانند، هیچ کلاینتی (وب یا موبایل) نمی‌فهمد بک‌اند عوض شده — فقط باید `/api/v1/*` عیناً همان پاسخ‌ها را بدهد.

---

## ۳) تصمیمِ معماریِ باقی‌مانده (تنها تصمیمِ مهم برای این محدوده)

**ASP.NET چطور با Postgres ِ Supabase حرف بزند؟**

- **(الف) Npgsql/EF Core + Dapper — اتصال مستقیمِ SQL (پیشنهاد).** ASP.NET مستقیم به Postgres ِ Supabase وصل می‌شود (دقیقاً مثل سرویس Go که با pooler وصل است). `.from()`‌ها → کوئریِ EF/Dapper؛ `.rpc()`‌ها → `SELECT fn(...)` (توابعِ پول در DB می‌مانند). **مزایا:** C# تمیز و اصطلاحی (همان هدفِ کیفیت)؛ اگر روزی DB لوکال شد، فقط connection string عوض می‌شود؛ strongly-typed. **هزینه:** ~۱۵۱ نقطهٔ `.from()` به SQL بازنویسی می‌شود (بیشترین کار، ولی همین کار همان کیفیتی است که می‌خواهی).
- **(ب) کلاینتِ PostgREST در C# (`supabase-csharp`).** پورتِ تقریباً ۱:۱ از فراخوانی‌های `supabase-js`. **مزایا:** سریع‌ترین و کم‌ریسک‌ترین ترجمه (همان معناشناسی، همان دور زدنِ RLS با service-role). **هزینه:** hop ِ HTTP می‌ماند؛ کتابخانه کم‌بالغ‌تر از supabase-js؛ C# ِ کمتر تمیز؛ و برای مهاجرتِ آیندهٔ DB باز باید بازنویسی شود.

> **پیشنهادِ من: (الف) با یک هیبرید هوشمند** — EF Core برای CRUD ِ ساده + نگه‌داشتنِ توابعِ اتمیکِ پول (`reserve_/finalize_ticket`، `claim_lottery_for_draw`، `finalize_subscription_payment`، wrapperهای pgmq) به‌صورتِ فراخوانیِ تابعِ خام DB. این هم بالاترین کیفیت را می‌دهد، هم منطقِ حساسِ پول را دست نمی‌زند. **این تصمیم را وقتی خواستی شروع کنی قطعی می‌کنیم؛ الان فقط سند را مرور کن.**
>
> **نکتهٔ صادقانه دربارهٔ پرفورمنس:** تا وقتی DB روی Supabase است، بردِ بزرگِ تأخیر (حذفِ ۴۲۴ms) رخ **نمی‌دهد** — چون RTT به ریجنِ Supabase ثابت است، چه PostgREST چه Npgsql. بردِ اصلی روزی می‌آید که DB لوکال شود؛ گزینهٔ (الف) صرفاً آن روز را به «تعویضِ connection string» تقلیل می‌دهد.

---

## ۴) اصولِ راهنما (چطور امن می‌مانیم)

1. **Strangler.** یک reverse proxy جلوی `/api/v1/*`؛ هر ماژول که در ASP.NET سبز شد، routeِ آن از NestJS به ASP.NET می‌چرخد. NestJS تا آخرین لحظه زنده و آمادهٔ rollback است.
2. **قراردادِ کلاینت مقدس است.** هر path/method/شکلِ پاسخ/کدِ وضعیت/rate-limit، و به‌خصوص قراردادِ async ِ `{status:'processing'|'active'|'gone'}` که فرانت‌ها روی این رشته‌های دقیق poll می‌کنند — **byte-for-byte**.
3. **تور ایمنیِ parity.** قبل از هر چیز، از NestJS ِ زنده request/responseِ هر اندپوینت ضبط می‌شود (**golden contract tests**). ASP.NET تا این‌ها را سبز نکند route نمی‌گیرد.
4. **پول هرگز دوبار حرکت نمی‌کند.** توابعِ تراکنشیِ DB عیناً می‌مانند و از C# صدا زده می‌شوند؛ at-least-once + idempotency ِ worker حفظ می‌شود.
5. **حذف در آخر.** `backend/` فقط وقتی از git+لوکال حذف می‌شود که ۱۰۰٪ endpointها روی ASP.NET سبز و soak شده باشند.

---

## ۵) فازبندی (فقط بک‌اند)

### فاز ۰ — اسکلت + تور ایمنی (صفر اثر روی کاربر)
- **کارها:**
  - solution ِ ASP.NET Core: یک پروژهٔ **API** + یک پروژهٔ **Worker** (جای `APP_ROLE=api`/`worker`).
  - prefix `/api/v1`، **JwtBearer که علیه JWKS ِ Supabase اعتبارسنجی می‌کند** (`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`، ES256/RS256، `sub`→userId، نقش/نام از `user_metadata`) — عیناً مثل NestJS.
  - لایهٔ داده طبق تصمیمِ بخش ۳ (اتصال به همان Supabase Postgres).
  - CORS/امنیت‌هدر، validation با رفتارِ whitelist (رد کردنِ فیلدِ ناشناخته → 400)، mapping ِ استثناها به 400/401/403/409.
  - **golden contract tests:** ضبطِ request/responseِ هر اندپوینتِ NestJS ِ زنده روی testnet.
  - **reverse proxy** جلوی `/api/v1/*` (فعلاً همه → NestJS).
- **خروج:** ASP.NET با ۱–۲ اندپوینتِ public (مثل `GET /api/v1/lottery/categories`) سبز و مطابقِ تستِ طلایی؛ proxy سرِ کار.

### فاز ۱ — پورتِ ماژول‌به‌ماژول پشتِ proxy
- **ترتیبِ کم‌ریسک → پرریسک:** `follow`/`notification`/`comment`/`block` → `wallet`/`users` → `lottery` (خواندن) → `subscription` → `lottery` (خرید) → `draw`/`admin-finance` → **worker ِ pgmq + schedulerها**.
- **نکاتِ حیاتی که نباید از قلم بیفتند:**
  - `CapabilityGuard` (RBAC نامتقارن: ادمینِ approval-level روی صدای مستقیمِ API باید **403** بگیرد — invariant امنیتی).
  - مسیرِ `@Public` که «توکن را اگر بود decode کن، اگر نبود بی‌خیال».
  - worker: `BackgroundService` با poll ِ 2s، سقفِ 4 concurrent، fire-and-forget، VT=90s، MAX_ATTEMPTS=5، backoff نمایی، dead-letter؛ **at-least-once + idempotency عیناً.**
  - schedulerها: `PeriodicTimer` (lottery 60s / alerts 180s / treasury 300s / heartbeat 60s / monitor 180s) با همان تأخیرهای اولیه.
  - جای `NODE_APP_INSTANCE==='0'` برای monitor → **leader-election مبتنی بر DB** (تک‌نمونه).
  - throttler مقاوم با fallback به in-memory (Redis هرگز SPOF نشود)؛ همان Garnet روی 6379.
  - یکی‌کردنِ `WALLET_INTERNAL_KEY`/`INTERNAL_API_KEY` و **حذفِ default ِ hardcode** (`lottery-internal-secret-2026`) در prod.
- **ایمنی/rollback:** هر route جدا سوییچ؛ **rollback = برگرداندنِ route به NestJS.**
- **خروج:** ۱۰۰٪ اندپوینت‌ها روی ASP.NET؛ NestJS پشتِ proxy خاموش ولی حاضر.

### فاز ۲ — cutover ِ کامل + soak
- proxy همهٔ `/api/v1/*` را به ASP.NET می‌فرستد؛ NestJS متوقف (ولی هنوز پاک نشده) برای چند روز soak.
- تستِ E2E ِ کاملِ testnet با **دو اکانت** روی همهٔ مسیرها (خرید بلیت، draw، withdraw مسیرِ Go، Pro، چت، ادمین).
- **خروج:** ASP.NET پایدار زیر بار؛ صفر خطا؛ NestJS بی‌مصرف.

### فاز ۳ — پاکسازی و **حذفِ NestJS**
- حذفِ کاملِ `backend/` از لوکال **و git**.
- به‌روزرسانیِ `ecosystem.config.js` (حذفِ `clover-api`/`clover-worker` ِ Node، افزودنِ سرویس‌های ASP.NET)، `README.md`، `run_cmd.txt`، `.lotto_context.md`.
- حذفِ proxy ِ strangler (یا نگه‌داشتنش به‌عنوان reverse-proxy ِ دائم اگر مفید بود).
- **خروج:** سایتِ کامل روی ASP.NET؛ سورس بدون NestJS؛ build ِ .NET + `next build` سبز؛ E2E ِ testnet پاس.

---

## ۶) ثبتِ ریسک (بسیار کوتاه‌تر از نسخهٔ سه‌مهاجرته)

| ریسک | شدت | کاهش |
|------|-----|------|
| **دوبار-حرکتِ پول** (worker at-least-once + منطق در RPCها) | 🔴 بحرانی | توابعِ DB را عیناً از C# صدا بزن؛ در C# بازننویس؛ idempotency markerها حفظ شوند |
| **شکستنِ قراردادِ کلاینت** (path/شکل/کدِ وضعیت/رشته‌های `processing`) | 🟠 بالا | golden contract tests قبل از هر سوییچ؛ هم موبایل هم وب تست شوند |
| **RBAC/`CapabilityGuard`** (403 ِ عمدی برای ادمینِ approval-level) | 🟠 بالا | به‌عنوان authorization policy بازتولید شود، نه صرفِ «is admin» |
| **مدلِ service-role/بدون-RLS** (authz در کد است نه RLS) | 🟠 متوسط | هر کوئریِ پورت‌شده باید همان فیلترِ user-scoping را داشته باشد (وگرنه IDOR) |
| **تفاوت‌های ظریفِ PostgREST** (ترتیبِ پیش‌فرض، joinهای embedded، count) اگر گزینهٔ الف | 🟡 متوسط | golden tests رفتار را قفل می‌کنند؛ کوئری‌ها با snapshot مقایسه شوند |
| **secretهای hardcode** (`lottery-internal-secret-2026`, TRON key) | 🟡 متوسط | حین پورت rotate + یکی‌کردنِ نام‌ها |
| **lifecycle ِ PM2** (wait_ready/kill_timeout/تک‌نمونه) بدون معادلِ .NET | 🟡 متوسط | health/readiness ِ Kestrel + leader-election ِ DB برای monitor |

---

## ۷) پیوست الف — قراردادِ کاملِ HTTP که باید حفظ شود
مرجعِ کامل در نقشه‌برداریِ recon (session 62) است. سرفصل‌ها: `/api/v1/auth/*` (register/login/refresh/forgot/reset/logout/me)، `/api/v1/wallets/*`، `/api/v1/lottery/*` (مفرد — شاملِ categories/list/detail/tickets/creator step1&2/publish/cancel/draw + admin draw/cancel با `CapabilityGuard`)، `/api/v1/subscription/*`، `/api/v1/follow/*`، `/api/v1/messages/*`، `/api/v1/blocks/*`، `/api/v1/lotteries/:id/comments/*`، `/api/v1/notifications/*`، `/api/v1/admin/finance/*`. هیچ WebSocket/SSE در بک‌اند نیست (Realtime سمتِ کلاینت با Supabase است و دست‌نخورده می‌ماند). قراردادِ سرویس Go (`X-Internal-Key`/`X-User-ID`، `/api/v1/wallets*`، `/transfer/*`) هم عیناً حفظ می‌شود.

## ۸) پیوست ب — مهاجرتِ آیندهٔ دیتابیس (معوق، برای آن روز)
اگر روزی خواستی DB را به Postgres لوکال ببری، چون با گزینهٔ (الف) ASP.NET از قبل SQL-based است، آن مهاجرت عمدتاً = کپیِ داده + تعویضِ connection string، **به‌علاوهٔ** این کارهای بزرگ که آن‌وقت لازم می‌شوند (و امروز خوشبختانه لازم **نیستند**): جایگزینیِ Auth ِ GoTrue (ASP.NET Identity یا self-host GoTrue)، انتقالِ ۱۷۶ مسیرِ مستقیمِ Supabase ِ webapp به بک‌اند، جایگزینیِ Realtime با SignalR، جایگزینیِ Storage با MinIO، و مدیریتِ کلید (KMS envelope — پلنش در حافظهٔ `wallet-kms-migration-plan`). جزئیاتِ کاملِ این فازها در تاریخچهٔ git ِ همین سند (v1) موجود است.

---

## ۹) وضعیتِ اجرا
- **تصمیم‌ها قطعی شد (۲۰۲۶-۰۷-۰۴):** لایهٔ داده = **Npgsql** (هیبرید با Dapper). دیتابیس روی Supabase. کلید روی Supabase.
- **✅ فاز ۰ اجرا و زنده تأیید شد** — `backend-dotnet/` (.NET 10): Core (Npgsql/Dapper) + Api (auth ِ JWKS ِ Supabase + `/api/v1` + CORS + exception-parity + **YARP strangler**) + Worker (اسکلت) + ContractTests. اولین اندپوینتِ native `GET /api/v1/lottery/categories` با **parity ِ JSON کاملِ NestJS**؛ YARP بقیهٔ `/api/v1/*` را به NestJS proxy می‌کند؛ `dotnet test` = ۳/۳. رمزها gitignore. runbook در `backend-dotnet/README.md`.
- **🚧 فاز ۱ در جریان (۲۰۲۶-۰۷-۰۴):** **۶ ماژول پورت و native شدند.** دستهٔ ۱ = `notification`+`block`+`follow` (خوشهٔ اجتماعی)؛ دستهٔ ۲ = `comment` (فیلترِ محتوا/بنِ زمان‌دار + 201 + خطای آرایه‌ایِ ValidationPipe) + `wallet` (اولین HttpClientِ تایپ‌دار به Go) + `lottery`(خواندن) (list/detail/tickets/creator + upgrade-to-creator؛ `CreatorGuard` با claim+DB-fallback؛ routeهای پول/نوشتن proxy می‌مانند). پاسخ‌های خواندنی با توابعِ JSONِ پستگرس ساخته و خام برگردانده می‌شوند (parity ِ فرمت)؛ انکودرِ `UnsafeRelaxedJsonEscaping`؛ `Guid.TryParse`/`ParseUUIDPipe`→404/400 مطابقِ هر route. build سبز (۰/۰) + smoke-test ِ read-only روی DB واقعی پاس؛ SQLهای authed با `execute_sql` تأیید شدند. **باقی برای رامین:** parity harness کامل + E2E ِ testnet شاملِ mutationها. جزئیات در `backend-migration-status.md`.
- **قدمِ بعدی:** `users` (با تورنِ `auth`) → `message` → `subscription` → `lottery`(خرید) → draw/admin-finance → worker/schedulers. بعد از سبز شدنِ تستِ parity هر ماژول، routeِ آن در proxy به ASP.NET می‌چرخد.
