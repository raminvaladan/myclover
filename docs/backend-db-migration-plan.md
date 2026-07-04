# سند مهاجرت بک‌اند و دیتابیس — NestJS → ASP.NET Core + Supabase → Postgres لوکال

> **وضعیت:** پیش‌نویس v1 (پس از بررسی اجماعیِ ۶‌عاملیِ کل کدبیس). سه تصمیمِ کلیدی هنوز **باز** است (بخش ۴). این سند نقشهٔ مرجعِ زنده است؛ مثل بقیهٔ پلن‌های `docs/` در طول کار به‌روز می‌شود.
> **تاریخ:** ۲۰۲۶-۰۷-۰۴ · **دامنه:** بازنویسیِ بک‌اند به ASP.NET Core + انتقال دیتابیس به Postgres لوکال؛ Supabase فقط برای نگه‌داری کلید خصوصی می‌ماند. سرویس Go بازنویسی نمی‌شود (Go می‌ماند). هدف نهایی: **حذف کامل NestJS از git و لوکال** بعد از اثباتِ ۱۰۰٪ parity.

---

## ۱) خلاصهٔ مدیریتی — صادقانه

درخواست تو «۲ مهاجرت» است (بک‌اند + دیتابیس)، ولی از نظر فنی این **۳ مهاجرتِ درهم‌تنیده** است. مهم‌ترین حقیقتِ کل بررسی این است:

> **گران‌ترین بخشِ این کار، بازنویسیِ بک‌اند به C# نیست. سه چیزِ پنهان است:**
> ۱. **جدا کردن هویت از Supabase Auth (GoTrue)** — چون با رفتن دیتابیس از Supabase، کل GoTrue می‌میرد.
> ۲. **~۳۲۷ نقطهٔ دسترسیِ مستقیم به داده** (۱۵۱ در بک‌اند + ۱۷۶ در webapp) که همه از طریق PostgREST/supabase-js هستند و باید بازنویسی شوند.
> ۳. **منطق پولِ ساکن در tier ِ Next.js** (withdraw و claim-prize الان در `webapp/app/api/*` اجرا می‌شوند، نه در NestJS) — به‌راحتی از قلم می‌افتد.

| # | مهاجرت | چرا اجباری‌ست | سختی |
|---|--------|---------------|------|
| **A** | NestJS → ASP.NET Core (C#) | خواستهٔ تو (کیفیت/نگه‌داری‌پذیری) | متوسط-بالا |
| **B** | لایهٔ داده: PostgREST/supabase-js → SQL مستقیم (Npgsql) روی Postgres لوکال | با رفتن از Supabase، PostgREST نابود می‌شود | متوسط (حجم بالا: ۳۲۷ call-site) |
| **C** | Auth: Supabase GoTrue → سیستم هویتِ خودی | با رفتن دیتابیس از Supabase، GoTrue می‌میرد | **بالا — محورِ اصلی؛ موبایل باینریِ منتشرشده است** |

### دو خبر خوب که تصمیمت را تأیید می‌کنند
1. **بردِ پرفورمنسِ واقعی و اندازه‌گیری‌شده:** در فاز ۵ scale، کف تأخیرِ مسیرهای DB برابر **۴۲۴ms = RTT ِ Supabase از پشت VPN** بود (PostgREST روی HTTP). با ASP.NET + Npgsqlِ مستقیم روی Postgres لوکال، آن hop ِ HTTP+VPN **کاملاً حذف** می‌شود. یعنی نیمهٔ دیتابیسِ این کار منطق فنی محکمی دارد.
2. **تناقضی با تصمیم قبلی نیست:** رد شدن PHP/.NET در ۲۰۲۶-۰۶-۱۰ روی محورِ **پرفورمنس** بود. درخواست الانِ تو روی محورِ **کیفیت/نگه‌داری‌پذیری** است — محورِ کاملاً متفاوت و موجه.

---

## ۲) معماریِ فعلی (آنچه پیدا شد)

```
┌─────────────┐     ┌─────────────┐        امروز همه‌چیز روی Supabase است:
│  webapp     │     │ mobile      │        Auth(GoTrue) · Postgres(PostgREST) ·
│ (Next 16)   │     │ (Expo، باینری│        Realtime · Storage · pgmq · Vault
└──────┬──────┘     │  منتشرشده)  │
       │            └──────┬──────┘
       │  (الف) axios مستقیم به /api/v1
       │  (ب) ۱۹ route handler ِ Next — ۱۳تا service-role مستقیمِ Supabase (!)
       │  (ج) کوئریِ مرورگر + Realtime + Auth مستقیمِ Supabase (176 .from)
       ▼
┌──────────────────────────┐     ┌───────────────────────────────────────────┐
│  NestJS backend          │────▶│  Supabase                                  │
│  api ×4  +  worker ×1     │     │  · Auth/GoTrue  (JWKS ES256 → JWT)          │
│  (PM2؛ prefix /api/v1)    │     │  · Postgres via PostgREST (151 .from/.rpc)  │
│  همه‌جا service-role      │     │  · pgmq  onchain_ops                        │
│  → RLS دور زده می‌شود     │     │  · Storage: lottery-images, avatars         │
└──────────┬───────────────┘     │  · Realtime publication                     │
           │ HTTP (X-Internal-Key)│  · Vault: wallet_encryption_key + passphrase│
           ▼                      └───────────────▲───────────────────────────┘
┌──────────────────────────┐                      │ pooler + Vault
│  Go wallet service (:8080)│──────────────────────┘  (کلیدها را از اینجا می‌خواند)
│  تنها جایی که کلید خصوصی  │
│  را لمس می‌کند — Go می‌ماند│
└──────────────────────────┘
```

### واقعیت‌های کلیدیِ استخراج‌شده (پایهٔ هر تصمیم)

- **دسترسی داده = ۱۰۰٪ PostgREST.** هیچ اتصال مستقیم Postgres در بک‌اند نیست (نه pg/Pool/TypeORM/Prisma). همه‌چیز از `supabase-js` با service-role → RLS دور زده می‌شود؛ authorization در کدِ اپلیکیشن است (نه RLS).
- **Auth = ۱۰۰٪ GoTrue.** بک‌اند فقط JWT را با **JWKS** (`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`، ES256/RS256) اعتبارسنجی می‌کند؛ خودش توکن صادر نمی‌کند. `sub`=user id، نقش/نام از `user_metadata`.
- **دو مسیرِ ثبت‌نامِ واگرا:** (۱) مرورگر `supabase.auth.signUp` → trigger ِ `handle_new_auth_user` روی `auth.users` ردیف `public.users` را می‌سازد؛ (۲) بک‌اند `admin.createUser` + `usersService.create`. یک ارجاعِ **مرده** به `/auth/register-profile` هم در `lib/api` هست. **قبل از مهاجرت باید یکی شوند.**
- **منطقِ تراکنشیِ حیاتیِ پول در DB است:** ۴۵ تابع SECURITY DEFINER، از جمله `reserve_/finalize_/release_lottery_ticket`، `claim_lottery_for_draw`، `finalize_subscription_payment` (با partial-unique index ضدِ دوبار-شارژ). **این‌ها را در C# بازنمی‌نویسیم — به‌عنوان توابع DB نگه می‌داریم و صدا می‌زنیم.**
- **صف = pgmq `onchain_ops`** با تحویلِ at-least-once؛ همهٔ handlerها باید idempotent بمانند. pgmq روی Postgres معمولی هم نصب می‌شود → قابل حمل.
- **webapp مصرف‌کنندهٔ درجه‌یکِ Supabase است، نه کلاینت نازک:** ۱۷۶ `.from` مستقیم، ۲۶ نقطهٔ auth، **۷ اشتراک Realtime**، و **۱۳ از ۱۹** route handler با service-role مستقیم. مسیرهای پولِ `withdraw` و `claim-prize` **در tier ِ Next اجرا می‌شوند** نه NestJS.
- **موبایل باینریِ منتشرشده است:** مستقیم supabase-js می‌زند (Auth، خواندن `notifications`، Realtime، آپلود Storage با anon key). مسیر `/api/v1/lottery` **مفرد** (وب: **جمع** `/api/v1/lotteries`). **هر تغییرِ ناسازگار = build جدید موبایل قبل از شکستنِ کلاینت‌های قدیمی.**
- **کلید خصوصی — دو قطعهٔ جدایی‌ناپذیر:** (۱) ciphertext در `public.wallets.encrypted_seed` (mnemonic ِ BIP39، رمزِ AES-256-GCM/Argon2id) + (۲) master key + passphrase در **Supabase Vault** (`vault.decrypted_secrets`). سرویس Go در استارتاپ اگر Vault در دسترس نباشد **Fatal** می‌کند. **این دو با هم و بدون تغییر باید بمانند وگرنه هر ۹۰ کیف پول برای همیشه غیرقابل‌رمزگشایی → پولِ روی آن آدرس‌ها گم می‌شود.** مسیرِ rotation در کد وجود ندارد.
- **DDL پایه در git نیست:** ۳۳ migration در `supabase/migrations` فقط دلتا هستند؛ جداول اصلی از طریق داشبورد ساخته شده‌اند. **باید اسکیمای زنده را dump کرد** (backup هست: `backup/2026-06-07_2323/schema.sql`).
- **زمان‌بندی pg_cron نیست:** `setInterval` در کدِ NestJS است (lottery 60s / alerts 180s / treasury 300s / heartbeat 60s / monitor 180s). → به `BackgroundService` + `PeriodicTimer` پورت می‌شود.

---

## ۳) اصولِ راهنما (چطور امن می‌مانیم)

1. **Strangler (نه big-bang).** یک reverse proxy جلوی هر دو بک‌اند؛ هر ماژول که در ASP.NET سبز شد، routeِ آن از NestJS به ASP.NET می‌چرخد. NestJS تا آخرین لحظه زنده و آمادهٔ rollback است.
2. **قراردادِ کلاینت مقدس است.** `/api/v1/*` (هم مفردِ موبایل هم جمعِ وب)، شکل JWT (Bearer، `sub`)، شکلِ پاسخ‌ها، کدهای وضعیت، rate-limitها، و به‌خصوص قراردادِ async ِ `{status:'processing'|'active'|'gone'}` — **byte-for-byte** حفظ می‌شود.
3. **تور ایمنیِ parity.** قبل از هر چیز، از بک‌اندِ NestJS ِ زنده، request/responseِ هر اندپوینت ضبط می‌شود (golden contract tests). ASP.NET تا وقتی این تست‌ها را سبز نکند route نمی‌گیرد.
4. **پول هرگز دوبار حرکت نمی‌کند.** توابعِ تراکنشیِ DB عیناً می‌مانند؛ at-least-once + idempotency حفظ می‌شود؛ قبل/بعدِ هر جابه‌جاییِ کلید، رمزگشاییِ یک کیف پولِ معلوم تست می‌شود.
5. **حذف در آخر.** `backend/` فقط وقتی از git+لوکال حذف می‌شود که همهٔ endpointها + همهٔ مسیرهای مستقیمِ webapp + Auth + Realtime + Storage روی معماریِ جدید سبز و soak شده باشند.
6. **در هر فاز rollback هست.** تعویضِ routeِ proxy، تعویضِ connection string، feature flag — هیچ فازی یک‌طرفه نیست تا قبل از فاز ۶.

---

## ۴) سه تصمیمِ باز (مالِ رامین — شکلِ پلن را عوض می‌کنند)

### تصمیم ۱ — استراتژیِ Auth (محورِ اصلی)
- **(الف) ASP.NET Identity + صادرکنندهٔ JWT خودی.** تمیزترین و کاملاً خودی. اما: بازنویسیِ همهٔ `supabase.auth.*` در وب **و موبایل**، + **build جدید موبایل** با پنجرهٔ سازگاریِ توکن. سنگین ولی هم‌راستا با هدفِ «سورس تمیز».
- **(ب) self-host GoTrue روی Postgres لوکال (بریج).** GoTrue متن‌باز (Go) روی زیرساختِ خودت؛ JWTها **دقیقاً مثل قبل** (JWKS)، **صفر تغییر کلاینت/موبایل**. کم‌ریسک‌ترین برای نشکستنِ موبایل. عیب: یک سرویسِ auth ِ جدا می‌ماند (هرچند self-hosted و مستقل از Supabase).
- **(ج) Auth روی Supabase بماند (مثل کلید).** کمترین کار. عیب: «Supabase فقط برای کلید» را نقض می‌کند.

> **پیشنهاد:** اگر هدفِ نهایی «سورس کاملاً تمیز روی ASP.NET» است → **(الف)**، ولی به‌صورت فازِ آخر و با build هماهنگِ موبایل. اگر می‌خواهی کمترین ریسک و بدون دستکاریِ موبایل جلو بروی → **(ب)** به‌عنوان بریج، بعداً به (الف) ارتقا.

### تصمیم ۲ — سرنوشتِ نهاییِ کلید خصوصی
- **(الف) طبق گفتهٔ تو:** کلِ جدولِ `wallets` + Vault روی Supabase بماند؛ بقیه لوکال. سرویس Go دو connection می‌گیرد (Supabase برای wallets/vault، لوکال برای transactions/settings). دو-دیتابیسی، ولی مطابق خواستهٔ صریحت.
- **(ب) پلن KMS را کامل کن:** master key به **AWS KMS envelope** برود (طبق `wallet-kms-migration-plan` که از قبل داری) → کلیدها روی Postgres لوکال با master key در KMS؛ **Supabase کاملاً حذف**. تمیزتر و تک-دیتابیسی.

> **پیشنهاد:** اگر می‌خواهی سریع لانچ کنی → **(الف)**. اگر می‌خواهی معماریِ نهایی تمیز و بدون Supabase باشد و وقت داری → **(ب)** (پلنش را داری).

### تصمیم ۳ — نقطهٔ شروع
- **(الف)** همین حالا فاز ۰ (پایه‌ها، صفر اثر روی کاربر) را شروع کنم.
- **(ب)** فعلاً فقط همین سند برای مرور؛ اجرا بعد از تأیید تو.

> **پیشنهاد:** ترتیبِ **backend-first سپس DB-cutover** (بخش ۵) قطعی‌ترین مسیرِ امن است؛ فاز ۰ هیچ ریسکی برای سایتِ زنده ندارد.

---

## ۵) چرا «اول بک‌اند، بعد دیتابیس»؟

- **اگر اول DB را جابه‌جا کنیم:** NestJS با PostgREST حرف می‌زند که مخصوص Supabase است. برای وصلِ NestJS به Postgres لوکال باید PostgREST + GoTrue را هم لوکال بالا بیاوریم — یعنی شبیه‌سازیِ کلِ Supabase، آن‌هم برای چیزی که قرار است حذف شود. اتلافِ محض.
- **اگر اول بک‌اند را بازنویسی کنیم (پیشنهاد):** ASP.NET از روز اول با **Npgsql مستقیم** به Postgres حرف می‌زند. در ابتدا مستقیم به **Postgres ِ خودِ Supabase** وصل می‌شود (دقیقاً مثل سرویس Go که همین‌کار را می‌کند). وقتی همه‌چیز روی ASP.NET سبز شد، جابه‌جاییِ دیتابیس به لوکال فقط = **کپیِ داده + تعویضِ connection string** (چون لایهٔ SQL از قبل آماده است). این ترتیب هم بردِ پرفورمنس را زودتر می‌گیرد، هم دو cutover ِ کوچک به‌جای یک big-bang.

---

## ۶) فازبندی

هر فاز: **هدف · کارها · ایمنی/rollback · معیارِ خروج.** هیچ فازی سایت را نمی‌شکند.

### فاز ۰ — پایه‌ها و تور ایمنی (صفر اثر روی کاربر)
- **هدف:** زیرساختِ لوکال + اسکلتِ ASP.NET + تور ایمنیِ parity، بدون لمسِ سایتِ زنده.
- **کارها:**
  - Postgres لوکال (نسخهٔ مطابق Supabase، ۱۷) + extensionها: `pgmq`, `pgcrypto`, `pg_stat_statements`, `uuid-ossp`, `citext`.
  - **Dump اسکیمای زنده** (project `hqgpmgdfwzajmsgdoxab`) → بازتولیدِ کامل روی لوکال: جداول، ۹ enum، ۴ view، ۴۵ تابع SECURITY DEFINER، triggerهای غیر-auth، pgmq `onchain_ops`. (DDL پایه در git نیست — از backup/live بگیر.)
  - اسکلتِ **ASP.NET Core** (پروژهٔ API + پروژهٔ Worker از یک solution): prefix `/api/v1`، JwtBearer که فعلاً علیه **JWKS ِ Supabase** اعتبارسنجی می‌کند (→ صفر تغییر کلاینت)، health/readiness، CORS/helmet-معادل، ValidationِDataAnnotations/FluentValidation با رفتارِ whitelist.
  - **مجموعه تستِ قراردادِ طلایی:** ضبطِ request/responseِ هر اندپوینتِ NestJS ِ زنده (روی testnet با داده‌های واقعی) → snapshot. این تور ایمنیِ کلِ مهاجرت است.
  - **reverse proxy** (Nginx/YARP) جلوی `/api/v1/*` که فعلاً همه‌چیز را به NestJS می‌فرستد.
- **ایمنی:** هیچ‌چیزِ زنده تغییر نمی‌کند؛ ASP.NET هنوز ترافیک نمی‌گیرد.
- **خروج:** Postgres لوکال آماده و اسکیما بازتولیدشده؛ ASP.NET با ۱–۲ اندپوینتِ public (مثل `GET /api/v1/lottery`) سبز و مطابقِ تستِ طلایی؛ proxy سرِ کار.

### فاز ۱ — بازنویسیِ بک‌اند ماژول‌به‌ماژول (ASP.NET روی همان دیتابیسِ Supabase از طریق Npgsql)
- **هدف:** همهٔ `/api/v1/*` را ASP.NET سرو کند، **بدون** تغییرِ محلِ دیتابیس.
- **کارها:**
  - ASP.NET با **Npgsql مستقیم** به Postgres ِ Supabase وصل می‌شود (مثل سرویس Go). RPCها با `SELECT fn(...)` صدا زده می‌شوند — **توابعِ پول در DB می‌مانند.**
  - پورت به‌ترتیبِ کم‌ریسک → پرریسک: `follow`/`notification`/`comment`/`block` → `lottery` (خواندن) → `wallet` → `subscription` → `lottery` (خرید/نوشتن) → `draw`/`admin-finance` → **worker ِ pgmq + schedulerها**.
  - guardها → authorization policies: `JwtAuthGuard` سراسری، `CreatorGuard`/`AdminGuard`، و مهم‌تر **`CapabilityGuard`** (نامتقارنِ RBAC: ادمینِ approval-level روی صدای مستقیم API باید 403 بگیرد — این یک invariant امنیتی است نه آرایشی).
  - worker: `BackgroundService` با poll ِ 2s، سقفِ 4 concurrent، fire-and-forget، VT=90s، MAX_ATTEMPTS=5، backoff نمایی، dead-letter؛ **at-least-once + idempotency عیناً.** جای `NODE_APP_INSTANCE==='0'` برای monitor → **leader-election مبتنی بر DB**.
  - رفتارهای ظریف که نباید از قلم بیفتند: مسیرِ `@Public` که «توکن را اگر بود decode کن، اگر نبود بی‌خیال»؛ throttler مقاوم با fallback به in-memory؛ تفکیک نقشِ api/worker از یک build.
  - بعد از سبز شدنِ تستِ طلاییِ هر ماژول → چرخاندنِ routeِ آن در proxy به ASP.NET.
- **ایمنی/rollback:** هر route مستقل سوییچ می‌شود؛ **rollback = برگرداندنِ همان route به NestJS.**
- **خروج:** ۱۰۰٪ اندپوینت‌ها روی ASP.NET؛ NestJS پشت proxy خاموش (ولی حاضر). دیتابیس هنوز روی Supabase.

### فاز ۲ — انتقالِ مسیرهای مستقیمِ Supabase ِ webapp به ASP.NET (بخشِ پنهانِ گران)
- **هدف:** webapp دیگر برای **داده** مستقیم با Supabase حرف نزند (Auth/Realtime/Storage در فازهای بعد).
- **کارها:**
  - **۱۳ route handler ِ service-role** (`avatar`, `lottery-cover`, `withdraw`, `claim-prize`, `stats`, `lotteries`, `lottery-detail`, `lottery-view`, `lottery-wallet`, `notifications`, `profile`, `active-network`, `wallet`) → اندپوینتِ ASP.NET. **مسیرهای پولِ `withdraw` و `claim-prize`** (که الان در tier ِ Next با orchestration ِ Go + نوشتنِ `transactions`/`notifications` اجرا می‌شوند) با دقتِ byte-faithful منتقل شوند: مقیاسِ SUN (×۱e۶)، stampِ شبکه، sleepِ ۲ثانیه‌ایِ تسویه، idempotency.
  - کوئری‌های مستقیمِ مرورگر (dashboard, Header, create, `lib/pro`, admin panel) → اندپوینتِ ASP.NET.
  - `proxy.ts` (ban-check روی `users.status`) → اندپوینت.
- **ایمنی:** هر مسیر جدا سوییچ می‌شود؛ نسخهٔ قبلیِ route تا تأیید می‌ماند.
- **خروج:** صفر `.from(` ِ داده در webapp (به‌جز Auth/Realtime/Storage). حالا دیتابیس آمادهٔ جابه‌جایی است.

### فاز ۳ — cutover ِ دیتابیس به Postgres لوکال
- **هدف:** انتقالِ کلِ داده (به‌جز کلید خصوصی) به لوکال؛ حذفِ گلوگاهِ ۴۲۴ms.
- **کارها:**
  - چون ASP.NET از قبل SQL-based است: **کپیِ داده (pg_dump/restore) + تعویضِ connection string.**
  - **کلید خصوصی طبق تصمیم ۲:** یا `wallets` کامل + Vault روی Supabase می‌ماند و سرویس Go **دو connection** می‌گیرد (Supabase: wallets/vault؛ لوکال: transactions/platform_settings)، یا مسیرِ KMS.
  - RLS را می‌توان کم/حذف کرد (دیگر کلاینت مستقیم نمی‌خواند)؛ توابع و triggerهای غیر-auth می‌مانند. `admin_system_metrics` که internalهای Supabase را می‌خواند برای self-hosted تنظیم شود (`pg_stat_statements` را صریح فعال کن).
  - cutover با پنجرهٔ کوتاهِ نگه‌داری: freeze نوشتن → dump → restore لوکال → سوییچ → دودِ E2E روی testnet.
- **ایمنی/rollback:** connection string برمی‌گردد به Supabase؛ داده در Supabase تا soak دست‌نخورده می‌ماند.
- **خروج:** کلِ داده (به‌جز wallets/vault) روی لوکال؛ p95 مسیرهای DB افت محسوس.

### فاز ۴ — cutover ِ Auth (محور)
- **هدف:** هویت مستقل از GoTrue ِ مدیریت‌شدهٔ Supabase.
- **کارها (طبق تصمیم ۱):**
  - مهاجرتِ کاربران با **حفظِ همان UUIDها** (چون `sub` و کلِ FKها به آن بسته‌اند). GoTrue پسوردها را bcrypt می‌کند → قابلِ حمل به ASP.NET Identity.
  - بازتولیدِ آنچه GoTrue مجانی می‌داد: تأییدِ ایمیل، reset password، rotation ِ refresh token، و مهم‌تر: provisioning ِ ثبت‌نام (جایِ trigger ِ `handle_new_auth_user` با dedup ِ username/referral_code)، login-tracking (جای trigger روی `auth.sessions`)، و مدیریت session ِ ادمین (force-logout/list/terminate).
  - **یکی‌کردنِ دو مسیرِ ثبت‌نامِ واگرا** + حذفِ ارجاعِ مردهٔ `/auth/register-profile`.
  - کلاینت: اگر گزینهٔ (ب/GoTrue) → صفر تغییر. اگر (الف/Identity) → بازنویسیِ auth ِ وب + **build جدید موبایل** + پنجرهٔ سازگاریِ توکن (کلاینت‌های قدیمی تا انقضای توکن کار کنند).
- **ایمنی:** dual-validation ِ موقت (هم JWTهای قدیمی هم جدید پذیرفته شوند تا سشن‌های فعال منقضی شوند).
- **خروج:** صدور و اعتبارسنجیِ توکن مستقلِ Supabase.

### فاز ۵ — Realtime + Storage
- **هدف:** حذفِ دو وابستگیِ باقی‌ماندهٔ Supabase در کلاینت.
- **کارها:**
  - **Realtime → SignalR** از مسیرِ نوشتنِ ASP.NET. ۷ فید بازتولید شود: `notifications` (per-user)، `messages` (چت)، `transactions` (per-user)، `admin_alerts`، `admin_action_requests`. **همهٔ producerها audit شوند** (از جمله `admin_alerts` که سرویس Go هم می‌نویسد) — چون امروز نوشتن‌ها هیچ hook ِ اعلانی ندارند (Supabase از logical replication پوش می‌کرد).
  - **Storage → دیسکِ لوکال/MinIO (S3-compatible).** حفظِ conventionِ مسیر (`{uid}/{lotteryId}.ext`، `{uid}/avatar.ext`) **یا** rewrite ِ URLهای ذخیره‌شده در `lotteries.cover_image`/`users.avatar_url`؛ حفظِ سقف‌ها (۵MB/۲MB) و MIME؛ اندپوینتِ آپلود برای **موبایل** (که الان مستقیم با anon key آپلود می‌کند و بدون Supabase Storage می‌میرد).
- **خروج:** صفر وابستگیِ Realtime/Storage به Supabase.

### فاز ۶ — پاکسازی و **حذفِ NestJS**
- **هدف:** سورسِ تمیز؛ صفر NestJS در git و لوکال.
- **کارها:**
  - حذفِ کاملِ `backend/` از لوکال **و git**.
  - حذفِ `@supabase/*` از webapp + موبایل (به‌جز مسیرِ کلید اگر تصمیم ۲=الف)؛ حذفِ سه کلاینتِ Supabase؛ حذفِ proxy ِ strangler.
  - به‌روزرسانیِ `ecosystem.config.js` (حذفِ `clover-api`/`clover-worker` ِ NestJS، افزودنِ سرویس‌های ASP.NET)، `README.md`، `run_cmd.txt`، `.lotto_context.md`.
  - Supabase فقط: `wallets` + Vault (کلید خصوصی) — یا هیچ، اگر KMS.
- **خروج:** سایت کامل روی ASP.NET + Postgres لوکال؛ سورس بدون NestJS؛ `next build` + build ِ .NET سبز؛ E2E ِ کاملِ testnet پاس.

---

## ۷) ثبتِ ریسک (Risk Register)

| ریسک | شدت | کاهش |
|------|-----|------|
| **گم‌شدنِ پول با جابه‌جاییِ کلید** (ciphertext ⟂ Vault key باید با هم و بدون تغییر بمانند) | 🔴 بحرانی | قبل/بعدِ هر حرکت، رمزگشاییِ یک کیف پولِ معلوم تست شود؛ کلید هرگز تغییر نکند؛ wallets در **یک** authoritative store بماند |
| **دوبار-حرکتِ پول** (at-least-once + منطق در RPCها) | 🔴 بحرانی | توابعِ DB را عیناً نگه دار؛ در C# بازننویس؛ idempotency markerها (`payment_attempted_at` و…) حفظ شوند |
| **شکستنِ موبایلِ منتشرشده** (باینری، auth/realtime/storage مستقیم) | 🔴 بالا | Auth را (ب/GoTrue) یا با پنجرهٔ سازگاری؛ سطوحِ Supabase را تا release ِ جدیدِ موبایل زنده نگه دار |
| **مسیرهای مستقیمِ Supabase ِ نامرئی** (۱۷۶ webapp + منطقِ پول در tier ِ Next) | 🟠 بالا | فاز ۲ اختصاصی؛ گرپِ صفرِ `.from(`/`supabase.` قبل از cutover ِ DB |
| **HD-index counter مسابقه‌ای** (`MAX(hd_index)+1` بدون قفل) | 🟠 متوسط | wallets در یک store؛ در صورت لزوم unique constraint/قفل اضافه شود |
| **DDL پایه در git نیست** | 🟠 متوسط | dump ِ اسکیمای زنده مبنا باشد، نه صرفِ migrationها |
| **URLهای Storage ذخیره‌شده در DB** | 🟡 متوسط | حفظِ conventionِ مسیر یا data-migration ِ rewrite |
| **قراردادِ مفرد/جمعِ وب‌↔موبایل** (`/lottery` vs `/lotteries`) | 🟡 متوسط | ASP.NET **هر دو** را سرو کند؛ تستِ طلایی از هر دو کلاینت |
| **secretهای hardcode** (`lottery-internal-secret-2026`, TRON key, service-role) | 🟡 متوسط | حین مهاجرت rotate + یکی‌کردنِ `WALLET_INTERNAL_KEY`/`INTERNAL_API_KEY` |
| **پرچمِ `current_network`** (اگر منتقل نشود، پیش‌فرض به testnet) | 🟡 متوسط | `platform_settings` را با guardِ Go هماهنگ منتقل کن |

---

## ۸) آنچه بازنویسی **نمی‌شود** (تا خیالت راحت باشد)
- **سرویس Go** (`crypto-wallet-service`) — Go می‌ماند؛ فقط اتصالِ DB و مرزِ کلید تنظیم می‌شود.
- **توابع/RPCهای DB** — عیناً به Postgres لوکال منتقل می‌شوند (منطقِ پول در C# بازنوشته نمی‌شود).
- **اسکیمای جداول، enumها، viewها** — همان‌ها می‌مانند (نام‌ها ثابت؛ کلاینت‌ها و Go به آن‌ها بسته‌اند).
- **قراردادِ HTTP کلاینت** — همان `/api/v1/*` و همان شکل‌ها.

---

## ۹) قدمِ بعدی
منتظرِ سه تصمیمِ بخش ۴ (Auth، سرنوشتِ کلید، نقطهٔ شروع). با تأیید، از **فاز ۰** (صفر ریسک برای سایتِ زنده) آغاز می‌کنم.
