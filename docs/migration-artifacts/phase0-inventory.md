# Phase 0 — Live Supabase Inventory & Parity Checklist

Captured **read-only** on **2026-07-22** from the live cloud project `hqgpmgdfwzajmsgdoxab`
(Postgres 17.6) via the Supabase management API (MCP `execute_sql`) — **no server was touched,
no data was modified, no secrets are recorded here** (all values redacted; only names/shapes).

This is the authoritative "source of truth" list the self-host build (Phases 1–2) must reproduce
with **zero omission**. Companion raw dumps live in [`phase0-db-objects.md`](phase0-db-objects.md).

---

## 🚨 Critical findings (these shape the whole migration)

### 1. The repo migrations CANNOT rebuild the database — a `pg_dump` is mandatory
- Live DB migration ledger: **154 applied migrations** (earliest `20260518114448`).
- Repo `supabase/migrations/`: **only 94 files** (earliest `20260602000000`).
- ⇒ **~60 foundational migrations (2026-05-18 → 2026-06-01) exist ONLY in the live DB, not in
  the repo.** These are the ones that created the base schema (users, wallets, lotteries,
  transactions, etc.). Replaying the 94 repo files on a fresh Postgres would produce a
  **broken, incomplete** database.
- ✅ **Decision:** the authoritative build source for Phases 1–2 is a **`pg_dump --schema-only`
  of the live DB** (run from the OVH box, which is not geoblocked), NOT the repo migration files.
  The 94 repo files become a *cross-check*, not the build input. This revises Plan Phase 2.

### 2. Security posture = broad GRANTs neutralised by RLS policies — both must survive intact
- `anon` and `authenticated` hold `SELECT/INSERT/UPDATE/DELETE` on **almost every** public table
  — including sensitive ones (`key_manager`, `platform_wallets`, `platform_settings`,
  `admin_access`, `mfa_recovery_codes`).
- Those tables are protected **only** by RLS policies that evaluate to `USING false` /
  `no_client_access` (row-level deny). **Grants and policies are load-bearing together.**
- ⇒ Reproducing grants but missing one policy (or vice-versa) **opens a real hole**. `pg_dump`
  captures both atomically — do not hand-rebuild these. (This is the `rls-column-grants-critical`
  lesson made concrete.)
- Properly locked tables (service_role only, no anon/auth grant): **`wallets`,
  `deposit_scan_cursors`**.

### 3. The box's PG16 on :5432 belongs to **umami** (analytics) — port strategy resolved
- `\l` on the box shows databases: `postgres`, `template0/1`, **`umami`** (owner `umami`).
- ⇒ The self-hosted Supabase Postgres (PG17, Docker) must **not** take `:5432`. Bind it to
  **`127.0.0.1:5433`** (host-local). Umami's PG16 stays untouched on 5432. No conflict.

---

## 📊 Headline counts (public schema unless noted)

| Object | Count |
|---|---|
| Tables (BASE TABLE) | **48** |
| Views | **4** (`referral_leaderboard`, `transaction_summary`, `user_profiles`, `user_public_profiles`) |
| Functions | **52** (of which **38 are `SECURITY DEFINER`**) |
| RLS policies | **78 public + 3 storage** |
| Triggers (non-internal) | **18** |
| Enums | **8** |
| Storage buckets | **5** |
| Installed extensions | **6** |
| Realtime tables | **12** (3 with `REPLICA IDENTITY FULL`) |
| pgmq queues | **1** (`onchain_ops`) |
| Vault secrets | **2** |
| Applied migrations (live) | **154** ⚠️ (repo has 94) |

---

## 🧩 Extensions to install on the self-host (exact versions)
`pgmq 1.5.1`, `supabase_vault 0.3.1`, `pgcrypto 1.3`, `uuid-ossp 1.1`,
`pg_stat_statements 1.11`, `plpgsql 1.0`.
→ All bundled in the `supabase/postgres:17` image, but verify each is `CREATE EXTENSION`-ed.

## 🗂️ Storage buckets (recreate exactly)
| Bucket | Public | Size limit | MIME allow-list |
|---|---|---|---|
| `avatars` | ✅ | 2 MB | png/jpeg/jpg/webp/gif |
| `lottery-images` | ✅ | 5 MB | png/jpeg/jpg/webp/gif |
| `creator-applications` | ✅ | none | any |
| `creator-media-kit` | ✅ | 50 MB | zip / x-zip / octet-stream |
| `support-attachments` | 🔒 private | 50 MB | images + mp4/mov/webm + pdf/doc/docx/xls/xlsx/csv/txt |

3 storage RLS policies (all on `lottery-images`, owner-folder scoped: insert/update/delete where
`foldername[1] = auth.uid()`). Avatars/others are written server-side via service role.

## ⚡ Realtime (publication `supabase_realtime`)
Members (12): `admin_action_requests, admin_alerts, conversations, lottery_draw_events, messages,
notifications, refund_claims, support_internal_notes, support_messages, support_tickets,
transactions, users`.
`REPLICA IDENTITY FULL` (3, required for filtered UPDATE/DELETE): **`conversations`, `messages`,
`transactions`**.

## 🔐 Vault secrets (re-seed FRESH on self-host — values change with wallet regen)
`wallet_encryption_key`, `wallet_mnemonic_passphrase`.
⚠️ Note: the Go service currently runs `encryption.source: "config"` (local key), NOT vault —
the vault-over-pooler read hangs on the cloud host. On self-host, Postgres is local (127.0.0.1),
so the vault path should work; this migration is the chance to flip back to `vault`.

## 👤 Auth surface to reproduce (GoTrue config — NOT in SQL, needs dashboard/env capture)
- 12 users; providers in use: **email (password)** + **Google OAuth** (2 identities); **no SSO/SAML**.
- **TOTP MFA** in use (1 verified, 1 unverified factor) + hashed recovery codes
  (`public.mfa_recovery_codes`, service-role only).
- Email templates already in repo: `supabase/templates/{confirm-signup,reset-password,magic-link,change-email}.html`.
- 🧑‍💻 Ramin-owned at build time: Google OAuth client id/secret + new redirect URI, an **SMTP**
  provider (self-host GoTrue has no built-in mailer), Site URL + redirect allow-list.

---

## 🔧 App config touchpoints to flip at cutover (Plan Phase 5) — now exact

| Surface | File(s) | Keys to change |
|---|---|---|
| **webapp** | `webapp/.env*` | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` |
| **backend API** | `backend-dotnet/src/Clover.Api/appsettings.json` (+`.Development.json`) | `Database:ConnectionString`, `SupabaseUrl`, `SupabaseAnonKey`, `SupabaseServiceRoleKey` |
| **backend Worker** | `backend-dotnet/src/Clover.Worker/appsettings.json` (+`.Development.json`) | same four keys |
| **Go wallet svc** | `crypto-wallet-service/config.yaml` | `database.*` (currently Supabase **session pooler** `aws-1-eu-central-1.pooler.supabase.com:5432` user `postgres.hqgpmgdfwzajmsgdoxab`), `jwt.secret` (**= Supabase JWT secret → MUST change**), `encryption.source/key`, `internal_api_key` |
| **mobile** | `apps/mobile/src/lib/supabase.ts` + app config | Supabase URL + anon key |

⚠️ The Go service and the .NET services **validate user JWTs with the Supabase JWT secret**. The
self-host generates a **new** JWT secret → anon/service keys AND `jwt.secret` must all be updated
together, or auth breaks. (Also folds in the `internal_api_key` + wallet-key rotation from
`pre-launch-security-todo`.)

---

## ✅ Phase 0 checklist status

- [x] Full object inventory (tables, views, functions, policies, grants, triggers, enums,
      extensions, buckets, realtime, vault, pgmq) — captured via MCP, in `phase0-db-objects.md`.
- [x] Migration-ledger drift analysed → **repo migrations are insufficient; pg_dump is the source**.
- [x] App config touchpoints located (webapp / Clover.Api / Clover.Worker / Go / mobile) + exact keys.
- [x] Box `:5432` PG16 identified = umami → self-host DB goes to `127.0.0.1:5433`.
- [x] Auth providers / MFA / bucket configs captured.
- [ ] **Authoritative `pg_dump --schema-only` (+ roles/ACLs)** — **deferred to Phase 1 start on the
      box** (needs PG17 client installed there; the cloud is unreachable from Iran but reachable
      from OVH). The MCP inventory above defines exactly what that dump must contain, so we can
      verify its completeness.

**Gate result:** Phase 0 complete. The inventory is the checklist; the Phase-1 `pg_dump` is the
build artifact whose completeness we verify against this list.
