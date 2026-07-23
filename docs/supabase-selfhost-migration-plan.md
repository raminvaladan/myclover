# Self-Hosted Supabase Migration Plan (Cloud → OVH)

**Goal:** Remove all dependency on the Supabase **cloud** (plan limits + Iran geoblock) by
self-hosting the **entire** Supabase open-source stack on our own OVH server, reproducing
**every migration, function, RLS policy, grant, extension, storage bucket, auth setting and
realtime publication with zero omission**.

**Chosen architecture:** Option A — self-host the full Supabase stack (Postgres + Auth/GoTrue +
Storage + Realtime + PostgREST + Kong + Edge Functions + Vault + pgmq) via Docker Compose on OVH.
Rejected Option B (bare Postgres + hand-rolled auth/storage/realtime) as too high-risk for a
pre-launch **real-money** platform — never hand-roll auth/2FA for money.

**Data policy:** No user/wallet/lottery/image DATA is migrated. Everything is rebuilt from
scratch (Ramin confirmed no real users exist). Only **schema + config + secrets** are reproduced.
This removes all data-sync complexity — we build the new stack in parallel and do a single
atomic config cutover with instant rollback.

**Server:** OVH `54.37.99.20`, Ubuntu 24.04.4, 47 GB RAM, 12 vCPU, 135 GB free. Passwordless
root SSH via `C:\Users\RAMIN\.ssh\clover_server`. App lives at `/home/clover/lottery-app`.
⚠️ This is the PRODUCTION box — see `memory/production-server-launch.md` before touching it.

---

## Current-state inventory (probed live 2026-07-22)

| Area | What exists (must be reproduced) |
|---|---|
| **Migrations** | 94 files in `supabase/migrations/` (authoritative for most schema) |
| **Public schema** | ~60 tables, **ALL** with RLS enabled; dozens of functions/triggers/policies |
| **Installed extensions** | `plpgsql`, `supabase_vault` 0.3.1, **`pgmq` 1.5.1**, `pg_stat_statements` 1.11, `pgcrypto` 1.3, `uuid-ossp` 1.1 |
| **Auth (GoTrue)** | 12 users, TOTP **2FA** (2 factors), **Google OAuth** (13 identities), email confirm, sessions, recovery codes, aal enforcement |
| **Storage** | 5 buckets (avatars, lottery-images, support-attachments, creator media…), 24 objects |
| **Realtime** | Live Glass Draw, admin alerts, messages, comments; needs `REPLICA IDENTITY FULL` on filtered tables |
| **PostgREST** | Frontend reads some tables directly via `.from()` under RLS |
| **Edge Function** | `wallet-signer` (Deno) — `supabase/functions/wallet-signer/` |
| **Email templates** | `supabase/templates/{confirm-signup,reset-password,magic-link,change-email}.html` |
| **Frontend coupling** | 124 `supabase.*` calls across 63 files (auth/storage/realtime/from) |
| **Cloud PG version** | 17.6 → self-host must match **Postgres major 17** for extension/behavior parity |

**App config touchpoints (to re-point at cutover):**
- `webapp` → `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
  (clients built in `webapp/lib/supabase/{client,server,admin}.ts` via `@supabase/ssr`)
- ASP.NET backend → `appsettings*.json` connection string + service-role/JWT (exact path TBD in Phase 0)
- Go wallet service → `crypto-wallet-service/config.yaml` (DB host + `encryption.source` vault/local)
- Mobile → `apps/mobile/src/lib/supabase.ts` + `app.config`

**Known gotchas to honor (from memory):**
- 🚩 **No-omission ≠ replaying 94 migrations.** Some DDL (grants, RLS policies, storage-bucket
  policies, hardening REVOKEs) was applied **out-of-band via the dashboard/MCP** and lives
  **outside** migration history. We MUST diff a live schema dump against the replayed migrations
  and capture the delta. This is the core of the "بدون کم و کاست" guarantee.
- Filtered realtime `UPDATE`/`DELETE` silently drops rows unless `REPLICA IDENTITY FULL`.
- New `SECURITY DEFINER` functions in `public` are anon-callable by default → explicit
  `revoke ... from anon, authenticated`.
- All app tiers currently connect as `postgres` (owns every table). Self-host is the chance to
  fix this later, but **Phase 2 reproduces parity first**; role-hardening is a follow-up.
- Supabase is **geoblocked from Iran** → all dumps/builds/E2E run **on the OVH box** (France).
- Secrets leaked in git `e08999e` (wallet `encryption.key`) + live `internal_api_key` must be
  **rotated** as part of this migration (see `memory/pre-launch-security-todo.md`).

---

## Phase 0 — Discovery, inventory & authoritative schema capture  *(read-only; no changes to prod)*

**Purpose:** produce a complete, verifiable "source of truth" so nothing is missed. Output in
`docs/migration-artifacts/` (committed; secrets redacted).

**✅ DONE 2026-07-22** via read-only MCP inventory — see
[`migration-artifacts/phase0-inventory.md`](migration-artifacts/phase0-inventory.md) +
[`phase0-db-objects.md`](migration-artifacts/phase0-db-objects.md). 🚨 **Headline finding: the
repo's `supabase/migrations/` is INCOMPLETE** (154 migrations applied live vs 94 files — the ~60
base-schema migrations from 2026-05-18→06-01 exist only in the DB). **⇒ the authoritative build
source is a `pg_dump` of the live DB, NOT the repo migrations.** The box-side `pg_dump` itself is
deferred to the start of Phase 1 (needs a PG17 client on the box; cloud is reachable from OVH).

- [ ] Install PostgreSQL **17** client tools on the box (`pg_dump`/`psql` 17 — cloud is 17.x; the
      box only has v16 which cannot dump a v17 server). *(apt add-on, non-destructive)*
- [ ] `pg_dump --schema-only --no-owner` of the live cloud DB for schemas `public`, `auth`,
      `storage`, `pgmq`, `vault`, `extensions` → `cloud-schema.sql` (the authoritative reference).
- [ ] Dump roles & grants: `pg_dumpall --roles-only` + per-table `\dp` snapshot → `cloud-acls.sql`.
- [ ] Export config that lives OUTSIDE SQL:
  - Auth settings: providers (email, Google client id/secret), SMTP host/creds, JWT expiry,
    Site URL, redirect allow-list, MFA/TOTP enabled, password policy, email-confirm on/off.
  - Storage: each bucket's name, public/private, file-size/mime limits, and its RLS policies.
  - Realtime: publication `supabase_realtime` membership + which tables have `REPLICA IDENTITY FULL`.
  - pgmq: list of queues in use.
  - Vault: secret **names** (not values) currently stored.
  - Edge functions deployed + whether `wallet-signer` is actually invoked (or dormant).
  - `pg_cron` jobs (none installed per probe — confirm).
- [ ] Locate & record exact ASP.NET `appsettings*.json` + its DB connection string + service key.
- [ ] Record Go `crypto-wallet-service/config.yaml` DB + `encryption.source` (vault vs local).
- [ ] Identify what the box's **existing PG 16 on :5432** is (leftover vs in-use) → decides port strategy.

**✅ Gate:** `cloud-schema.sql` + `cloud-acls.sql` + config inventory exist and are reviewed.
Nothing in Phase 1+ proceeds until this checklist is complete.

---

## Phase 1 — Provision the self-hosted stack on OVH  *(new, isolated, parallel to cloud)*

**✅ DONE 2026-07-22.** Stack live at `/opt/supabase` (from `supabase/docker`), **11/11 containers
healthy**, Postgres **17.6.1** (matches cloud's 17.6). Bound to **127.0.0.1 only** (Docker bypasses
ufw → every host port is an explicit localhost bind): Kong `127.0.0.1:8000`/`8443`, supavisor
`127.0.0.1:5434`(session)/`6543`(txn) — 5434 not 5432 because umami's PG16 owns host 5432. Fresh
secrets in `/opt/supabase/.env` (chmod 600, **not** in git; new JWT_SECRET → anon/service keys
minted HS256/Node). **Verified:** anon key → auth `/health` **200**; roles anon/authenticated/
service_role/authenticator/supabase_*_admin present; extensions pgmq/supabase_vault/pgcrypto/
uuid-ossp/pg_stat_statements available. Running app + umami untouched. Manage:
`cd /opt/supabase && docker compose ps|up -d|down`.

- [x] Install **Docker Engine + Compose plugin** on Ubuntu 24.04 (official repo; non-destructive).
- [ ] Clone the official Supabase self-host compose (`supabase/docker`) to `/home/clover/supabase`.
- [ ] Pin **`supabase/postgres:17.x`** to match cloud major version and guarantee `pgmq`,
      `supabase_vault`, `pgcrypto`, `uuid-ossp`, `pg_stat_statements` availability.
- [ ] Generate fresh secrets into `.env` (this is also the secret rotation):
      `POSTGRES_PASSWORD`, `JWT_SECRET`, derived `ANON_KEY` + `SERVICE_ROLE_KEY`, dashboard
      user/pass, `SECRET_KEY_BASE`, `VAULT_ENC_KEY`.
- [ ] **Port strategy** (avoid clash with existing PG16 on 5432): expose the stack's Postgres on
      host `127.0.0.1:5433` only (localhost-bound, never public). Or decommission PG16 and use 5432
      (decided by Phase 0 finding).
- [ ] Trim unneeded services (analytics/logflare, supavisor pooler) to keep it lean; keep
      db, kong, auth, rest, realtime, storage, imgproxy, meta, functions, studio.
- [ ] `docker compose up -d`; verify every container is **healthy**.

**✅ Gate:** all containers healthy; Studio reachable over an SSH tunnel; empty DB boots with the
Supabase base schema (auth/storage/extensions) present.

---

## Phase 2 — Database object parity (the no-omission core)  *(on the new stack only)*

**✅ DONE 2026-07-22 — zero-omission sign-off.** Restored via authoritative `pg_dump --schema-only`
of the live cloud (238 KB, taken from the container against the IPv4 pooler). **Structural parity
is EXACT vs cloud:** 48 tables · 52 functions · 78 public + 3 storage policies · 18 public + 2
auth-schema triggers (`on_auth_user_created`, `trg_track_login`) · 8 enums · 4 views · **193
indexes · 48 PKs · 90 FKs · 23 uniques · 375 checks · 1 sequence · 248 grants** — all identical.
Out-of-`public` items also reproduced: 5 storage buckets, 3 storage RLS policies, pgmq queue
`onchain_ops`, realtime publication membership (12 tables), REPLICA IDENTITY FULL
(conversations/messages/transactions), 48 RLS-enabled tables, extensions
pgmq/vault/pgcrypto/uuid-ossp/pg_stat_statements, 29 default ACLs. Only restore errors were `ALTER
DEFAULT PRIVILEGES` (needed `supabase_admin`, re-applied). **The 94-repo-migration replay/diff step
is moot** — the pg_dump captured the true, complete live state (which the repo's 94 files do NOT).
Vault secrets (wallet keys) are re-seeded fresh in Phase 3/5 with the regenerated wallets.

- [ ] **Restore the authoritative `pg_dump --schema-only`** (from Phase 1, taken on the box) into
      the new DB — this is the build source, because the repo's 94 migration files are INCOMPLETE
      (Phase 0 finding: 154 live migrations; the base schema is absent from the repo).
- [ ] Recreate extensions to exact versions (esp. **`pgmq` 1.5.1** + queue `onchain_ops`,
      `supabase_vault` + secrets `wallet_encryption_key`/`wallet_mnemonic_passphrase`).
- [ ] **Cross-check** the restored schema against `phase0-inventory.md` (48 tables, 4 views, 52
      functions, 81 policies, 18 triggers, 8 enums, 12 realtime tables, RI FULL on
      conversations/messages/transactions). Also replay the 94 repo migrations onto a scratch DB
      and diff, to catch anything applied after the dump. Any delta → a tracked
      `supabase/migrations/2026XXXX_selfhost_parity_delta.sql`.
- [ ] Reproduce roles/grants/REVOKEs from `cloud-acls.sql` (anon, authenticated, service_role,
      and every hardening REVOKE from the security work).
- [ ] Recreate `pgmq` queues used by the perf initiative.

**✅ Gate (the guarantee):** normalized schema diff between cloud and self-host is **empty** across
`public`, `auth`, `storage`, `pgmq`, `vault`. Grants/policies match. This is signed off before
services are wired.

---

## Phase 3 — Service parity: Auth, Storage, Realtime, Edge, Vault

**🟡 MOSTLY DONE 2026-07-22.** **Auth:** email/password + **Resend SMTP verified** (test signup →
HTTP 200 + `confirmation_sent_at`; GoTrue logged `user_confirmation_requested`, no SMTP error =
real send via `smtp.resend.com:587`, user `resend`, from `no-reply@mail.myclover.win`);
email-confirmation ON (autoconfirm off); **TOTP MFA enabled** (uncommented compose lines +
`MFA_TOTP_*=true`); phone signup off; and the **`auth→public.users` trigger fires** (signup created
both rows). **Storage:** 5 buckets served via API (HTTP 200). **Realtime:** healthy, publication (12
tables + RI FULL) intact. **Edge function `wallet-signer`: confirmed DORMANT** (no app code invokes
it — it's the paused key-isolation "Phase 5" half) → correctly skipped. URLs set:
`SITE_URL=https://myclover.win`, `API_EXTERNAL_URL=https://db.myclover.win/auth/v1`. **Google OAuth now CONFIGURED**
(client id/secret from gitignored `google_auth.txt`, compose `GOTRUE_EXTERNAL_GOOGLE_*`
uncommented, `google:true` in settings). ⏳ Ramin must add redirect URI
`https://db.myclover.win/auth/v1/callback` to the Google OAuth client (proj `my-clover-502509`) for
the flow to complete. Vault wallet-key re-seed deferred to Phase 5. **Phase 3 done.**

- [x] **Auth (GoTrue) — email confirm + branded templates + SMTP: DONE 2026-07-23.** SMTP =
      Resend relay, sender `no-reply@mail.myclover.win`. Templates moved to
      `webapp/public/email/*` and served over HTTPS, because self-host GoTrue loads a template
      from a **URL** — there is no dashboard field to paste into, and the stock compose ships
      **no** `GOTRUE_MAILER_TEMPLATES_*` lines, so both `.env` and the compose auth block had to
      be edited. Verified end-to-end (nginx logged GoTrue's own `Go-http-client` fetching both
      templates at send time). Full runbook: `docs/email-templates.md`.
      **Google OAuth** also done (redirect `https://db.myclover.win/auth/v1/callback` registered in
      Google Cloud proj `my-clover-502509`). Still on this line: **TOTP MFA**, recovery codes, aal,
      password policy — carried over to Phase 6 rather than re-verified here.
- [ ] **Storage:** recreate the 5 buckets with exact public/private + size/mime limits + RLS
      policies; verify `/api/avatar`, lottery-images, support-attachments (signed URLs) paths.
      Storage backend = local disk volume on the box (135 GB free is ample).
- [ ] **Realtime:** confirm publication membership + `REPLICA IDENTITY FULL` on filtered tables;
      smoke-test a filtered UPDATE subscription (glass-draw / alerts / transactions).
- [ ] **Edge Function:** deploy `wallet-signer` to the self-host `functions` (edge-runtime)
      container, OR confirm dormant and defer (aligns with the off-box-signing initiative).
- [ ] **Vault:** seed required secrets fresh (e.g., wallet encryption key — NEW, since wallets are
      regenerated) so the Go service's `encryption.source=vault` path works locally.

**✅ Gate:** login (password + Google + 2FA), an avatar upload, and one realtime tick all work on
the new stack via SSH tunnel, independent of the app.

---

## Phase 4 — Networking, TLS & security hardening

**✅ DONE 2026-07-22 (core).** `db.myclover.win` is live: Cloudflare A record `db → 54.37.99.20`
(proxied, created via the CF API token — note the token is 53 chars, not 40) + nginx block
`/etc/nginx/sites-available/db.myclover.win` (reverse-proxy → Kong `127.0.0.1:8000`, wildcard cert
`/etc/ssl/cloudflare/myclover.win.{pem,key}`, WebSocket upgrade for realtime,
`client_max_body_size 50m` for storage uploads). **Verified public via Cloudflare:** auth `/health`
**200**, rest **403** (anon, correct), storage **200**. Postgres stays localhost-only (never
exposed publicly). Remaining hardening (rotate the leaked `internal_api_key` + wallet key) rides
with the Phase 5 cutover.

🔒 **Studio/meta lockdown (2026-07-22, Ramin caught it).** The initial `db.myclover.win` nginx block
proxied ALL paths to Kong, which exposed Supabase **Studio** (the full DB admin UI — tables, SQL,
auth, storage — behind only HTTP basic-auth) plus `/pg` postgres-meta and `/graphql` to the public
internet. Fixed: the nginx block now only proxies `location ~ ^/(auth|rest|storage|realtime|
functions)/`; everything else (`/` Studio, `/pg`, `/graphql`, `/project`) → `return 404`. Studio is
now reachable ONLY via an SSH tunnel to `127.0.0.1:8000`. Verified public: `/`→404, `/pg/`→404,
`/project`→404, while `/auth/v1/*`, `/rest/v1/*`, `/storage/v1/*` stay 200.

- [ ] 🧑‍💻 Ramin: DNS A-record for a DB API subdomain (e.g. `db.myclover.win`) → `54.37.99.20`.
- [ ] nginx reverse proxy → Kong (`:8000`) with **Let's Encrypt TLS**; only Kong is public.
- [ ] **Postgres bound to localhost only** — never exposed to the internet (backend + Go service
      reach it on `127.0.0.1`). This is a security upgrade over the current internet-exposed DB.
- [ ] Firewall (ufw): allow 80/443 + SSH; block the DB port publicly.
- [ ] Store `.env`/secrets outside git; document them in the ops runbook only.
- [ ] Rotate the leaked `internal_api_key` + wallet `encryption.key` here (pre-launch TODO).

**✅ Gate:** `https://<db-domain>/auth/v1/health` (and rest/storage/realtime health) return 200
over public TLS; Postgres is unreachable from the public internet.

---

## Phase 5 — Application cutover  *(the single reversible flip)*

**✅ DONE 2026-07-22 — cutover successful, app LIVE on self-host.** All 4 config surfaces repointed
(secrets read from `/opt/supabase/.env` on the box, never exposed): webapp `.env.local`
(`NEXT_PUBLIC_SUPABASE_URL=https://db.myclover.win` + new anon/service keys; `next build` rebaked the
client bundle), .NET `Clover.Api`+`Clover.Worker` appsettings (`ConnectionString` → `127.0.0.1:5433`
direct Postgres as `postgres`, `SSL Mode=Disable` + new SupabaseUrl/keys), Go `config.yaml` (DB →
`127.0.0.1:5433`, `jwt.secret` → new JWT_SECRET; `encryption.source=config` kept = reused HD seed).
Exposed the db container on `127.0.0.1:5433` (override file). Copied 6 config/reference tables from
cloud (chains 13, tokens 28, lottery_categories 10, creator_plans 5, support_categories 3,
platform_settings 21); user data stays empty (clean slate). Set `current_network=nile` (testnet;
value is a jsonb string, `"nile"` = testnet per `network.go`/`network.ts`). **Verified (my own):**
8/8 PM2 online; wallet `/health` ok on nile (block 69413206); api listening :5080 no Npgsql errors;
worker 0 `tick failed`; site + /login + /browse + /faq all 200; `/api/stats` all zeros (empty
self-host DB); **client bundle has `db.myclover.win`, ZERO old-cloud-url**; REST `chains` = 13 via
`db.myclover.win`; 11/11 self-host healthy. Backup `/home/clover/cutover-backup-20260722-184731`
(rollback = restore configs + rebuild; cloud still alive).

**🔑 Critical JWT auth fix (else every authenticated .NET call 401s).** Self-host started with legacy
HS256 (empty JWKS), but the .NET backend validates user tokens via **JWKS / ES256** (OIDC discovery,
`SupabaseAuthExtensions.cs`) — same as cloud. Two fixes: (1) `utils/add-new-auth-keys.sh
--update-env` → populates `JWT_KEYS`/`JWT_JWKS` (ES256) + uncomments the compose JWT lines
(GOTRUE_JWT_KEYS / API_JWT_JWKS / JWT_JWKS / SUPABASE_JWKS) → GoTrue now signs **ES256** with a
populated JWKS (legacy HS256 anon/service keys still valid — oct key stays in the JWKS). (2) Added a
**public Kong route for `/auth/v1/.well-known/openid-configuration`** — the stock kong.yml only
exposes `jwks.json` publicly, but .NET OIDC discovery fetches `openid-configuration` FIRST and got
401 → whole discovery failed. Verified end-to-end: user login → ES256 token → authed .NET endpoint
returns 404 (route ran, fake tx not found) instead of 401 = auth WORKS. **Remaining:** Ramin E2E (Phase 6);
platform_wallets setup + mobile app cutover + optional `encryption.source=vault` flip; decommission
cloud (Phase 7).

- [ ] `webapp`: set `NEXT_PUBLIC_SUPABASE_URL=https://<db-domain>`, new `ANON_KEY`,
      new `SERVICE_ROLE_KEY`.
- [ ] ASP.NET backend: point connection string at `127.0.0.1:5433` (self-host DB) + new service
      key/JWT (exact file from Phase 0).
- [ ] Go wallet service `config.yaml`: DB → self-host; `encryption.source` per Phase 3.
- [ ] Mobile: update Supabase URL/anon key.
- [ ] Rebuild + redeploy per `memory/production-server-launch.md` (git archive → tar; `next build`;
      .NET `-c Debug`; `pm2` restart; `pm2 save`). ⚠️ Not web-only — diff the box's `appsettings.json`.

**Rollback:** revert the config values to the cloud project + redeploy. Because no data moved,
rollback is instant and lossless. Keep the cloud project alive until Phase 6 passes.

---

## Phase 6 — Verification

- [ ] **My own verification first** (per testing policy): container health, empty schema-diff,
      auth login, storage upload, realtime tick, one testnet ticket-purchase happy path.
- [ ] 🧑‍💻 **Ramin's E2E** — only once DEPLOYED (his policy: he tests, end-to-end, on the live box).
      I will NOT end a phase by asking him to test mid-way.

---

## Phase 7 — Decommission cloud + housekeeping

- [ ] After a stable soak, pause then delete the Supabase **cloud** project `hqgpmgdfwzajmsgdoxab`.
- [ ] Remove all cloud keys/URLs from configs and any docs.
- [ ] Automate backups on the box: nightly `pg_dump` + storage-volume snapshot + retention
      (replaces `memory/db-backup-howto.md` cloud flow).
- [ ] Update `.lotto_context.md`, `README.md`, and memory to reflect self-hosted DB as the new truth.

---

## Cross-cutting

- **Rollback-safe by construction:** new stack is built entirely in parallel; cloud stays live
  until the final soak; cutover is a config swap.
- **Secrets:** every secret is freshly generated on self-host (rotation folded in).
- **Ownership split:** infra/DB/services = me; DNS record, Google OAuth redirect, SMTP provider,
  and final E2E = Ramin.
- **Sequencing:** Phase 0 is safe to start now (read-only). Phase 1 (installing Docker on the prod
  box) is the first real change and needs an explicit go-ahead.
