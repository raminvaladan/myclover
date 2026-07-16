# Security phases after P0 — the remediation plan

## 📍 Where things stand — 2026-07-17

| Phase | What it is | Code | Deployed |
|---|---|---|---|
| **P0** (8 items) | the mainnet blockers | ✅ `6542821` | ✅ **live + verified** 2026-07-16 |
| **Phase 0** | headers · cdnjs · Go 1.26.5 · shadcn · ext allow-list | ✅ `09b4260` | ⚠️ **no** |
| **Phase 1** | `#20` — draft-only guard + canonical v2 | ✅ `1b1e822` | ⚠️ **no** |
| **Phase 2** | deposit ledger (`#15`+`#16`+`#25`) | 🎯 **NEXT — start here** | — |
| Phase 3 | withdraw race (`#11`+`#24`+ the `:3001` gap) | ⬜ | — |
| Phase 4 | signer (`#18`+`#19`+ Go backlog) | ⬜ | — |
| Phase 5 | P1 watch-only box — *the actual goal* | ⬜ | — |

### 🚚 The deploy debt — Phases 0 and 1 ship together, **wallet first**

Both are pushed and sitting undeployed. They touch **all three tiers**, so this is not a web-only deploy:

| Tier | Why it's in this deploy |
|---|---|
| **Go wallet** (first) | toolchain → go1.26.5, `x/net`, `x/crypto` |
| **.NET api + worker** | the step-2 guard, canonical v2, the verify bundle |
| **webapp** | security headers, self-hosted lottie, upload allow-list, verifier |

⚠️ **`npm ci` is not optional** — this adds a new dependency (`lottie-web`). `/home/clover/build.sh` runs
all three in the right order and already does `npm ci || npm install`. Runbook + traps:
[[production-server-launch]]. Full checklist: the **Deploy note** at the end of Phase 0 below.

### 📣 Owed by Ramin (not code)

1. **The deploy above**, then verify: `curl -sI https://myclover.win` → four headers, no `X-Powered-By`;
   Lottie still renders with **no cdnjs request**; the 3 existing Nile `/verify/:id` pages still read
   **green** (they are v1 draws — red means the v1 branch broke).
2. **Cloudflare HSTS** on — `max-age=31536000; includeSubDomains`, **no `preload`**. Ramin's call: Cloudflare
   owns HSTS, so `next.config.ts` deliberately does not set it.
3. **Mark the ~36 Aikido false positives resolved, with reasons** — else every future scan re-litigates them.
4. Still outstanding from before: the **internal-key rotation** on the box + a **testnet E2E**.

---

Source of the findings: [`security-audit-2026-07-16.md`](security-audit-2026-07-16.md) (29 findings).
Already closed: #1–#14, #17, **#20**, #21, #22, #23, #26, #27.
Still open: **#11, #15, #16, #18, #19, #24, #25**, the P1–P3 key-isolation roadmap, and 10 findings
from the 2026-07-06 Go wallet review.

**Nothing in this document blocks the testnet E2E or the mainnet test.** The audit's own words for the
P0-adjacent set: *"before you advertise — not before the mainnet test."* The order below is therefore by
**who gets hurt, how often**, not by severity label.

---

## Phase 0 — supply chain + response headers  ·  size **S**  ·  ✅ **DONE 2026-07-17** (code; not yet deployed)

> **Outcome.** Items 1–8 are code-complete and verified. What Phase 0 could *not* close is at the
> bottom of this section: Ramin's two dashboard actions (Aikido, Cloudflare HSTS) and the deploy.
>
> **The item the checklist didn't know about turned out to be the biggest one.** `LottieIcon.tsx`
> — which renders on the wallet, dashboard, draw and receipt screens — was pulling `lottie-web`
> from `https://cdnjs.cloudflare.com` **at runtime, with no SRI hash**. A third party could execute
> arbitrary JavaScript on the signed-in wallet page, and no header would have stopped it. It is now
> bundled from npm (`lottie-web@^5.12.2`, dynamic `import()`, still lazy). Verified: **0**
> occurrences of `cdnjs.cloudflare.com` anywhere in `.next/`, and **0** cdnjs requests in the
> browser. That is the real supply-chain finding of this phase, and Aikido never saw it — it only
> reads manifests, and this was a string in application code.
>
> **The header work landed as designed** — `curl -sI` against the local prod build returns the four
> enforced headers on pages *and* static assets, and no `X-Powered-By`. The Supabase/API origins in
> the CSP are derived from `NEXT_PUBLIC_*` at build time, so the policy cannot drift from what the
> app talks to (prod resolves to same-origin `https://myclover.win`; local to `localhost:5080`).
>
> **The Go bump did what it was supposed to do**, and this is the one measurable security win:
> `govulncheck ./...` on the box now reports **"your code is affected by 0 vulnerabilities"**,
> down from 3. Verified by building the *real* service on the box under go1.26.5.
>
> ⚠️ **Two traps found while doing it:**
> - **`go mod tidy` cannot be run from Iran** — it walks *test* dependencies and 403s on
>   `proxy.golang.org` (`ferranbt/fastssz`). Same geoblock as `govulncheck`/CoinGecko/Supabase.
>   `go get` + `go build` work fine; **tidy must run on the box**. It failed *before* writing, so
>   go.mod/go.sum were left consistent — but do not assume that next time.
> - **Pinning `toolchain` is not fail-closed.** The box is `GOTOOLCHAIN=auto`, so it fetches
>   go1.26.5 itself (verified). But under `GOTOOLCHAIN=local` the toolchain line is *ignored* and
>   the build silently uses the older, vulnerable stdlib — no error. Only bumping the `go` directive
>   itself would hard-fail, and that changes GODEBUG defaults, which is not worth it for a signer.
>   **So `govulncheck` on the box is the check that actually proves this, not the go.mod diff.**

### What Phase 0 could NOT close — 📣 Ramin

| # | Item | Why it isn't code |
|---|---|---|
| 9 | **Mark the ~36 false positives resolved in Aikido, with reasons** | Aikido dashboard. Otherwise every future scan re-litigates them. Include the secret finding (code clean since `94c81c6`, key rotated 2026-07-16). |
| 3 | **Turn HSTS on in Cloudflare** — `max-age=31536000; includeSubDomains`, **no `preload`** | Ramin's call, made 2026-07-17: Cloudflare owns HSTS, not the origin. `next.config.ts` deliberately does **not** set it so the two can never disagree. `preload` stays off — it is effectively irreversible. |
| 10 | **Deploy + re-verify on the live site** | `curl -sI https://myclover.win` must show the four headers and no `X-Powered-By`. **Wallet first** if both ship together. Full runbook: [[production-server-launch]]. |

### The CSP is Report-Only, so it is not yet a control

It reports nothing today: **zero violations** on the landing page and the 404 page against the
local prod build. Before it can be enforced, one question has to be answered — and it is a real
decision, not a formality:

- **`'unsafe-eval'` is deliberately absent, and it *will* report.** lottie-web compiles Lottie
  expressions with `eval()` (`build/player/lottie.js:14422`), and **11 of the 109 files** under
  `public/lottie` use expressions — `analytics_chart`, `clover_404`, `cybersecurity`, `eye`,
  `gender_equality`, `halloween_sale`, `ref_steps`, `search`, `stars`, `startbtn`, `warning`.
  Enforcing as-is degrades those 11. The choice is **allow `'unsafe-eval'`** (cheap, and gives XSS
  most of what a CSP was meant to take away) or **re-export those 11 without expressions and switch
  to the `lottie_light` build** (which has zero `eval` — verified), which would also shrink the
  bundle. The light build is why the full build was chosen deliberately here, not by default.
- **`'unsafe-inline'` in `script-src`/`style-src` cannot simply be dropped.** Next inlines its
  hydration bootstrap; the receipt print popup (`components/wallet/ReceiptModal.tsx:244`) writes an
  inline `<script>` into an `about:blank` window that **inherits this policy**; and the UI styles
  through React `style={{…}}` attributes, which CSP counts as inline styles. Removing it needs a
  per-request nonce from `proxy.ts` — which forces **every page to render dynamically** and would
  cost the static generation the app has today. That is a Phase-3-sized trade, not a tweak.

> Note for whoever writes the enforcing policy: the file is **`proxy.ts`**, not `middleware.ts` —
> Next 16 renamed the convention. Its matcher also *excludes* static assets, which is the second
> reason the headers live in `next.config.ts`: put them in `proxy.ts` and `/_next/static/*` and
> every image would get nothing.

---

## Phase 0 — the original checklist (kept for the reasoning)

Added 2026-07-16 after Ramin brought an **Aikido** scan (~40 findings across three batches). Every one was
checked against the real build/code rather than its label. **The result splits cleanly, and the split is the
point:**

- **Dependency CVEs (~36): ZERO reachable.** Aikido scans `go.mod`/`package-lock.json`, so it reports each
  CVE's *inherent* severity, never *our exposure*. Three separate "Critical"s turned out to be
  module-matched-but-package-not-in-the-build.
- **Domain/header scan (4): 4 for 4 CORRECT.** This is the real work, and Aikido's cheapest finding
  (`X-Powered-By`, "5 min") is genuinely a one-line fix.
- **What Aikido could not see at all: the 3 vulnerabilities our code actually calls** — all in the Go
  **standard library**, which is not in `go.mod`. Fixed by bumping the toolchain.

### What Aikido flagged — and what is actually true

Verified with `go list -deps` (real build graph) and `govulncheck ./...` (symbol-level reachability, run **on
the OVH box** — `vuln.go.dev` 403s from Iran, same geoblock as CoinGecko/Supabase).

| Aikido finding | Rated | Reality |
|---|---|---|
| `x/crypto` CVE-2026-46595 (ssh auth bypass) | Critical | ❌ **Not reachable.** The only `ssh` package in the build is `ssh/terminal` — a TTY helper pulled in by `solana-go` → `streamingfast/logging`. The CVE is in the SSH **server auth-callback** path, which we never import. |
| `x/net` CVE-2026-39821 (idna) | Critical | ❌ Not called. `idna` arrives via `http/httpguts`; the CVE needs a program doing **hostname privilege checks** through idna. We do none. |
| `x/net` CVE-2026-33814 (HTTP/2 DoS) | High | ❌ Not called. Also: the wallet service binds **127.0.0.1 only**, behind nginx — not externally reachable. |
| `x/net/html` XSS ×5 + DoS ×1 | Med/Low | ❌ `html` is pulled in by `gin` → `validator` → `mimetype` → `charset`, for **charset sniffing**. The CVEs require `html.Parse()` + `html.Render()` of untrusted input. We never render HTML. |
| `bytedance/sonic` AIKIDO-2026-10714 | High | ❌ **Zero packages in the build.** gin only uses sonic behind a build tag we don't set. It is an unused `// indirect` line in go.mod. |
| `btcsuite/btcd` CVE-2024-38365 / CVE-2024-34478 | High/Med | ❌ **`txscript` is not in the build.** These are Bitcoin **consensus** bugs (FindAndDelete, BIP68/112). We use only `btcec` (secp256k1), `base58`, `bech32`, `hdkeychain`, `chaincfg` — for TRON key derivation. We do not validate Bitcoin blocks. |
| Secret leaked, `lottery-wallet/route.ts` (`…14d7`) | High | ✅ **Was real — now closed.** The literal was removed in `94c81c6` (the file imports `tronGridKey()` now), and the key itself was **rotated on the box 2026-07-16**. Only git history still holds the dead value. **Mark resolved in Aikido.** |
| CSP header not set | Critical | ✅ **REAL — confirmed against the live site.** |
| HSTS header missing | — | ✅ **REAL** — and it is worse than reported: `X-Frame-Options` and `X-Content-Type-Options` are missing too. `curl -sI https://myclover.win` returns **no security headers at all**. |

> **The lesson worth keeping:** Aikido scans `go.mod`, so it reports the CVE's *inherent* severity, not *our
> exposure*. A "Critical" on a package we compile but never call is not a critical. Always answer
> "is it in the build, and do we call it?" before scheduling work.

### Second batch (2026-07-16, same scan) — also all false positives

| Aikido finding | Rated | Reality |
|---|---|---|
| **Path traversal ×8 (SAST, Supabase Storage w/ service role)** | High | ❌ **All 8 false.** Every key is `{session-derived uid}/{validated id}.{ext}`. The load-bearing detail: `ext = file.name.split('.').pop()` returns everything after the **last** dot, so **`ext` can never contain a dot** — and `../` requires dots. Traversal is arithmetically impossible. Backing checks: `lottery-cover` resolves `lotteryId` through a **uuid-typed** lookup + ownership check (a non-uuid errors out → 404); `creator-screenshot` whitelists `safeId` with `/^[0-9a-f-]{6,64}$/`; `support/attachments` strips `ext` to `[a-z0-9]` and keys by `crypto.randomUUID()`; the `[id]` route signs a **DB-stored** path behind an admin-or-ticket-owner check. **And `apps/mobile/src/lib/storage.ts` uses the ANON client, not service role — Aikido's stated premise for that one is simply wrong.** |
| **axios AIKIDO-2026-291630** (secret headers survive cross-origin redirect) | High | ❌ Our only two axios clients (`webapp/lib/api/index.ts`, `apps/mobile/src/lib/api.ts`) send **just `Authorization: Bearer`** — a *standard* header `follow-redirects` **already strips** cross-origin. The CVE is about **custom** headers (`X-API-Key`-style). Our custom secret, `X-Internal-Key`, is sent from 8 call sites and **every one uses `fetch()`**, never axios. |
| **axios AIKIDO-2026-38469** (malformed `https:host` evades allowlists) | Medium | ❌ `baseURL` is a fixed env value; we run no URL allowlist/WAF logic through axios. |
| **otel CVE-2026-29181** (baggage header DoS) | High | ❌ Never imported by our code — it arrives via `internal/chain` → **`go-ethereum/rpc`**, i.e. the **dormant** EVM adapter. Needs an otel-instrumented server doing baggage extraction. `govulncheck`: not called. |
| **uuid CVE-2026-41907** | High | ❌ Needs `v3()/v5()/v6()` **with a caller-supplied buffer and an attacker-controlled offset**. We call none of the three. `apps/mobile` only — **which is not deployed** (0 PM2 entries). |
| **zod AIKIDO-2026-10707 / -10706** | Medium | ❌ The prototype-pollution one needs `.catchall()` — never used anywhere. `apps/mobile` only, not deployed. The "fix" is a **major** 3→4 bump; not worth it on undeployed code. |
| **form-data CVE-2026-12143** | High | ❌ Needs **attacker-controlled field names/filenames**; ours are fixed literals. Arrives via axios. |
| **hono ×8** | High | ⚠️ Real advisories, but the package is only present because **`shadcn` (a CLI) sits in `dependencies`**. Never imported at runtime. **Already covered by item 4 below.** |

> ⚠️ **`apps/mobile` is not deployed** — the box runs `clover-api`, `clover-worker`, `clover-web`×4 and
> `clover-wallet`, and nothing else. Every mobile-only finding (uuid, zod, and mobile's axios/form-data) is
> against code that runs **nowhere in production** today. Bump them when the app actually ships
> ([[mobile-app-expo]]), not now.

**Two genuine (small) hygiene items this batch did surface:**
- **Whitelist the upload extension.** `ext` can't contain a dot, but it *can* contain `/` — `file.name = "a.b/c"`
  yields `ext = "b/c"` and a key of `{uid}/avatar.b/c`. That stays inside the caller's own folder, so it is
  **not** a boundary crossing — but the safety is accidental, and an allow-list (`png|jpg|jpeg|webp|gif`) is
  a two-line change that makes it intentional. Applies to `avatar`, `lottery-cover`, `creator-screenshot`
  and `lib/admin/actions.ts`.
- **`apps/mobile` deps are stale** (`uuid` 7.0.3, `axios` 1.17.0, `zod` 3.25.76). Harmless while undeployed;
  fold into the mobile release, not into Phase 0.

### What Aikido MISSED — and this is the part that matters

- 🎯 **3 Go standard-library vulns our code genuinely calls** — `govulncheck` traced real call paths:
  - `GO-2026-5856` — `crypto/tls`, Encrypted Client Hello privacy leak (fixed in **go1.26.5**)
  - `GO-2026-5039` — `net/textproto`, unescaped arbitrary input in errors (fixed in go1.26.4)
  - `GO-2026-5037` — `crypto/x509`, inefficient hostname parsing → DoS (fixed in go1.26.4)

  The box runs **go1.26.3**. **Aikido cannot see these at all: the standard library isn't in `go.mod`.**
  The scanner flagged 26 things we don't call and missed the 3 we do.
- **`shadcn` is in `dependencies`, not `devDependencies`** (`webapp/package.json`), and is never imported — it
  is a CLI (`npx shadcn add …`). It drags **`hono`** (a whole web framework, 9 advisories),
  `@babel/core`, `js-yaml` and an MCP SDK into the **production** install. Moving it removes 5 of the 7
  npm findings outright.
- `form-data` (High, via `axios`) is **not exploitable** — the CVE needs attacker-controlled multipart field
  names; our `FormData` hits are the browser's native class, not the npm package.
- `postcss` / `@babel/core` / `js-yaml` are **build-time** only. (npm audit's "fix: downgrade next to 9.3.3"
  is nonsense — ignore it.)
- ✅ **.NET is clean**: `dotnet list package --vulnerable --include-transitive` reports nothing across all
  four projects.

### Third batch — the domain scan. **Aikido is 4 for 4 here. This is the real work.**

Verified against the live site with `curl -sI https://myclover.win` on 2026-07-16:

| Finding | Rated | Verified |
|---|---|---|
| CSP header not set | Critical | ✅ **Correct — missing** |
| HSTS header missing | High | ✅ **Correct — missing** |
| Missing anti-clickjacking header (`X-Frame-Options`) | Medium | ✅ **Correct — missing** |
| Server leaks info via `X-Powered-By` | Medium | ✅ **Correct — `X-Powered-By: Next.js` is being served** |

Root cause found in the repo, not the server: **`webapp/next.config.ts` has neither `poweredByHeader: false`
nor a `headers()` block, and `middleware.ts` sets no security headers.** `X-Content-Type-Options: nosniff` is
missing too (Aikido didn't list it; I did).

### The work — Phase 0 checklist

**Do the header work in `next.config.ts`, NOT in nginx.** The nginx config is **server-only and not in the
repo** — if the box is rebuilt it is silently lost ([[production-server-launch]]). `next.config.ts` is
versioned, reviewable, and ships with the normal deploy.

1. ✅ **`poweredByHeader: false`** in `webapp/next.config.ts`. Closes the `X-Powered-By` finding.
2. ✅ **Static security headers** via `next.config.ts` `async headers()`:
   `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
   `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (deny what we don't use).
   `X-Frame-Options` is the one doing the anti-clickjacking work — `frame-ancestors` sits in a
   Report-Only policy and therefore enforces nothing. No iframes exist anywhere in the app, so
   `DENY` costs nothing.
3. 📣 **HSTS → Cloudflare** (Ramin's call, 2026-07-17). **Not** set in `next.config.ts` — one owner.
   ⚠️ **No `preload`** — effectively irreversible (browser-baked).
4. ✅ **CSP shipped `Report-Only`**, as staged. Origins are derived from `NEXT_PUBLIC_SUPABASE_URL` /
   `NEXT_PUBLIC_API_URL` at build time rather than hardcoded, so the policy tracks the app. Covers
   Supabase storage in `img-src` and Supabase realtime (`wss:`) in `connect-src`. TronGrid is **not**
   in `connect-src` and must not be added: `rpcUrl` is only ever called from the server route
   (`/api/lottery-wallet`, which needs the TronGrid key), and `explorerBase` only builds `<a href>`
   links, which CSP does not govern. The two open questions before enforcing are above.
5. ✅ **Go toolchain pinned to 1.26.5** in `go.mod` (box was on go1.26.3). The *only* change that closes
   a vulnerability we actually call (GO-2026-5856 / -5039 / -5037). No code changes.
   **`govulncheck` on the box: 3 → 0.**
6. ✅ **`golang.org/x/net` 0.49.0 → 0.55.0, `golang.org/x/crypto` 0.47.0 → 0.52.0.** Not because they're
   reachable — they aren't — but reachability is not permanent (activating EVM/Solana changes the graph).
   Pulled `x/sync`, `x/sys`, `x/term`, `x/text` up transitively; the service still builds.
7. ✅ **`shadcn` moved to `devDependencies`.** `npm ls hono --omit=dev` is now **empty** and
   `npm audit --omit=dev` went 7 → 3. The 3 left are the known-unreachable ones: `form-data` (needs
   attacker-controlled field names; ours are literals) and `postcss` twice, inside Next's own tree,
   build-time only.
8. ✅ **Upload extension allow-listed** via a shared `webapp/lib/upload.ts` helper, wired into `avatar`,
   `lottery-cover`, `creator-screenshot` and `lib/admin/actions.ts` — makes today's accidental safety
   intentional. `support/attachments` was already hardened and takes non-images, so it keeps its own
   character-class strip.
9. 📣 **Ramin: mark the false positives resolved in Aikido** — see the table above.
10. 📣 **Ramin: deploy, then verify on the live site** — see the table above.

**Deploy note.** This phase touches **both** tiers, so **wallet first** — [[production-server-launch]] has
the full runbook and its traps.

- **Wallet** (items 5–6) → `/home/clover/gobuild.sh` + `pm2 restart clover-wallet`. The script is on the
  **box**, not in the repo (`/home/clover/gobuild.sh`; `/home/clover/build.sh` does all three tiers). It
  runs `go mod tidy` before building — which is *fine there and only there*, see the Iran 403 trap above —
  and emits `wallet_service` (no extension), which is exactly what `ecosystem.config.js` execs.
- **Webapp** (items 1–4, 7, 8) → `npx next build` + `pm2 reload clover-web`. ⚠️ This deploy adds a **new npm
  dependency** (`lottie-web`), so the install step is not optional. `build.sh` already runs
  `npm ci || npm install`, so the standard path covers it — but a build that skips straight to
  `npx next build` will fail to resolve `lottie-web`.
- **API + worker** (Phase 1 rides along) → `dotnet build Clover.slnx -c Debug` + `pm2 restart clover-api
  clover-worker`. `/home/clover/build.sh` builds all three tiers in the right order.
- **Verify after:** `curl -sI https://myclover.win` → four headers, no `X-Powered-By`; then load any page
  and confirm the Lottie animations still render and the Network tab shows **no cdnjs.cloudflare.com**.
  For Phase 1: the 3 existing Nile `/verify/:id` pages must still read **green** (they are v1 draws — if
  they go red, the v1 branch was broken), and a newly sealed draw's snapshot should carry
  `"canonical_version": 2`.

---

## Phase 1 — `#20`: bound *when*, not just *what*  ·  ✅ **DONE 2026-07-17** (code; not yet deployed)

**Both halves shipped** — the cheap guard *and* the durable commitment. Ramin's call on the "also decide",
made with the numbers in hand: the whole database held **3 completed testnet draws**, and the clean-slate
relaunch wipes them, so changing the verification contract cost nothing today and would have cost a
permanent versioned code path after mainnet. It was now or never, so it was now.

### The finding, confirmed

#21 (shipped) bounds *what* a creator may write into `winners_config`. It did not bound *when*.
`CreateStep2JsonAsync` called only `AssertOwnerAsync` — ownership, no status check — and its UPDATE said
`where id = @lotteryId::uuid` and nothing else. A creator could rewrite `winner_count` 5 → 1 during the
sealed countdown, after 200 people had bought tickets against the advertised 5 prizes.

**Worse than the audit wrote it up.** The audit framed #20 around `winner_count`/`winners_config`, but the
same UPDATE also writes `ticket_price`, `ends_at`, `type`, `max_tickets` and `target_amount` — every one a
term people buy against, all equally unguarded. The guard closes the lot.

**Also confirmed, by reading rather than assuming:** step 2 is only ever called from the create wizard
(`webapp/app/(dashboard)/create/page.tsx`), a linear draft→publish flow. There is no "edit a live lottery"
UI, and the controller comment already said *"configure a draft"* — the contract was right, only the code
disagreed. And `LotteryWriteService.cs` is the **sole writer** of those two columns anywhere in the repo,
so the guard closes the entire API surface, not just the reported route.

### 1. The guard (the cheap half)

`and creator_id = … and status = 'draft'::lottery_status` now sit **inside the UPDATE's own predicate**,
the same shape as `PublishJsonAsync`, so ownership and lifecycle can never drift apart. The status is
pre-checked too — but only for a precise error message; the predicate is what closes the race against a
concurrent publish. A no-match now raises a 400 instead of the old behaviour, which was to return the
**string `"null"` with a 200**.

### 2. The commitment (the durable half)

The terms are now hashed into `participants_hash` — canonical **v2**. Any post-seal restatement, including
one written straight into the database, breaks the hash and the public verifier goes red. This is the
audit's own headline threat (*the DB was the cheapest way to rob this platform*) answered for payout terms.

> **The distinction that makes this work, and that must not be blurred:** `draw_settings` are pinned in
> `draw_settings_snapshot` **because an admin may legitimately retune them** — pinning stops a retune from
> failing an older draw. Terms are the opposite: they may never move at all. So they are deliberately **not**
> snapshotted. The verifier reads them **live** and rebuilds the hash; drift is exactly what we want to
> surface. Snapshotting them would have hidden the very change we are trying to catch — the audit's
> suggestion, taken literally, would have built a worse fix.

Why it bites: `participants_hash` is published **at seal**, during the 300 s countdown (only the seeds are
withheld until completion), so anyone watching can record it. And it chains — `master_seed = SHA256(server_seed
| block_hash | participants_hash)` — so a tamperer cannot quietly recompute one link.

### 3. Versioning — old draws stay green

`canonical_version` is written into the seal snapshot; **absent ⇒ v1**, which is the honest reading of a
draw sealed before the marker existed, not a lenient default. v1 draws verify as v1. Shipping v2
unconditionally would have turned 3 live public `/verify` pages red — on the *transparency* feature — for a
format they never used, and "they're getting wiped anyway" is not a reason to publish a false alarm.

### Verified

- **`dotnet test` — 47/47 green.**
- 🎯 **v1 is provably untouched:** a test recomputes the real production `participants_hash` of Nile draw
  `48c71371…` (`f77e3040…`, written by the *original* engine) and matches it. A golden generated from the
  new code could only prove the code equals itself; this proves the refactor didn't move v1.
- 🎯 **C# and the TypeScript verifier agree byte-for-byte**, both pinned to an **external** arbiter rather
  than to each other: `sha256sum` over the exact 547-byte canonical → `6f7dc09d…`; the C# engine and the
  real `draw-verify.ts` (run under `node --experimental-strip-types`) each land on it independently.
- **A test caught a real drift while writing this**: `DrawTerms.Canonical()` sorted only in `FromJson`,
  while the TS twin sorted inside the canonical — so a jsonb array handed back in a different order would
  have hashed differently on the two sides. Sorting now happens at the point of hashing on both.
- **Pre-existing bad rows: none.** Ran a stronger query than the audit's — negative percents, non-positive
  `winner_count`, and length/`winner_count` mismatch on non-draft rows — and it returned empty.

### Left open, deliberately

- **21 of 22 locales** still describe the participants-hash check as covering "entries and settings". It is
  an understatement now, not a falsehood, and `i18n:check` gates key parity rather than translation
  freshness, so the gate stays green. Machine-translating a *security guarantee* into 21 languages
  unreviewed is worse than a stale-but-true sentence — fold it into the next i18n pass.
- The `/verify` page does not yet **display** the committed terms next to the other inputs. The guarantee
  holds without it; showing it is a UI follow-up.

---

## Phase 2 — the deposit ledger (`#15` + `#16` + `#25`)  ·  size **M**  ·  ~1–2 days  ·  🎯 **START HERE**

**The only open item that hurts a real user on an ordinary day.** The audit is blunt: at ~200 users this is
*"the steady state, not a freak event."* It costs support pain and trust, not funds — which is exactly why it
is easy to keep postponing.

**Line numbers re-verified against the code 2026-07-17** (the audit's had drifted), in
`crypto-wallet-service/internal/service/`:

- **#15 (HIGH)** — `workers.go:348` `continue`s past an address whose scan errored, then **`workers.go:357`
  advances the watermark anyway**, unconditionally, at the end of the loop. One TronGrid 429 ⇒ that
  address's `[since, now]` window is never re-scanned ⇒ the deposit is skipped **forever**. It never
  appears in the books or the user's notifications.
- **#16** — `trx_transactions.go:104` asks TronGrid for `order_by=block_timestamp,desc`, but
  `trx_transactions.go:137` fills `Timestamp` from **`tx.RawData.Timestamp`** — the **sender's** clock —
  and `workers.go:352` then filters `tx.Timestamp <= since` with it. **It orders by one clock and filters by
  another**, so a depositor whose wallet clock runs 2 minutes slow is never credited.
- **#25** — `workers.go:297` (`lastChecked int64`) + `workers.go:305`
  (`time.Now().UnixMilli() - 3_600_000`): the watermark is **in-memory** with a fixed 1-hour lookback on
  start. Any outage longer than an hour silently loses every deposit in the window.

> 🩸 **The audit missed that this is duplicated.** The identical watermark bug exists **twice** in
> `workers.go`: `NativeDepositMonitor` (297/305/340/357) *and* the older USDT `AddressMonitor`
> (147/155/195/207). The USDT one is dormant (TRC-20 was dropped, [[native-coin-only-pivot]]) — so **triage
> it before fixing it**: dead code is deleted, not repaired. Check whether it is still constructed at
> startup.

**Fix as one piece:** per-address watermark · persist it (survives restarts, kills the 1-hour cliff) · use
**block time** · make `tx_hash` the idempotency gate so re-scanning is free and a failed address is simply
retried instead of skipped.

> **The shared root with P0.7's #17 is the whole lesson: an error was being treated as a result.** #15
> advances past a scan that never happened, exactly as Go used to answer `200 {balance: 0}` for a read that
> never happened. Ask **"did we actually look?"**, not "did the loop finish?".

⚠️ **Trap for whoever writes this:** the persisted watermark makes the record path re-runnable, so the
`(tx_hash + user)` dedup stops being an optimisation and becomes load-bearing — it is the only thing keeping
a re-scan from double-crediting. It is also what stops internal inflows (prizes/fees/gas, already written
with their hash by the backend) from being credited a second time as deposits.

---

## Phase 3 — the exit path (`#11` + `#24` + the `:3001` gap)  ·  size **M**  ·  ~1 day

Grouped because they share one root cause: **the Next.js tier at `:3001` has no rate limit at all.** The
ASP.NET `RateLimiter` that shipped earlier protects the .NET API — it does not cover these routes.

- **#11 (HIGH)** — `/api/withdraw` is check-then-act with no lock (`withdraw/route.ts:80`). Ten parallel
  requests all read the same chain balance, all pass, all sign ⇒ an admin's freeze is bypassed, and the
  ledger records a balance history that never happened.
  **Fix: reserve before signing** — the identical lesson to P0.6 (*claim first, then move money*), and
  reusable shape.
- **#24** — unauthenticated `/api/lottery-wallet?address=` accepts **any string** as a key into a `Map` that
  is never pruned (`lib/ttl-cache.ts:24`) ⇒ web-tier OOM, plus ~2 amplified upstream calls per request onto
  **the key-holding signer** — the one process that must stay responsive during a draw.
  **Fix:** bound the cache, and never let an anonymous caller choose the upstream key.
- Add a rate limit at the `:3001` tier (or nginx) while in here.

---

## Phase 4 — signer hardening (`#18` + `#19` + the Go review backlog)  ·  size **M**  ·  ~1–2 days

Neither #18 nor #19 is user-reachable today, which is why they sit here and not higher.

- **#18** — `pkg/tron/usdt.go:155`: the signer signs the **txID the node hands back**, without checking that
  it hashes the `raw_data` being broadcast. Verified empirically in the audit: it signed *"pay 5000 to
  attacker"* while `raw_data` said *"pay 5 to winner"*. This breaks the core custodial rule. Requires a
  TronGrid/TLS/config compromise to exploit — but it is the difference between "we were robbed" and "we
  signed the robbery ourselves."
- **#19** — `/transfer/trx` never validates `to_address`; on EVM `common.HexToAddress` silently coerces
  garbage ⇒ a treasury sweep burned at `0x0` with a real tx hash and a "successful sweep" in the ledger.
  **Dormant** (EVM double-gated off) — but activation is one DB update plus one env var.
- Fold in the **10 findings from the 2026-07-06 Go wallet review (4 HIGH)**, still only flagged, never
  fixed — see [[go-wallet-review-findings]]. Several are already obsolete (the TRC-20 items are dead code and
  `/transfer/usdt` is 410); triage first, then fix what survives.
- Do this **before** EVM/Solana activate, together with the **18dp `long` → BigInteger gate**.

---

## Phase 5 — P1: the watch-only box  ·  size **L**  ·  the actual goal

Everything above is hygiene. **P0 did not touch the key-isolation goal at all: root on the box still drains
everything.** This is Ramin's #1 security objective.

The box holds only an **xpub**, derives deposit addresses from it, and **physically cannot produce a
signature**. Then P2 moves the signer off the box behind a policy engine, and P3 bounds the loss.

⚠️ The trap already recorded in [[wallet-key-isolation-plan]]: **moving the key into Supabase Vault achieves
nothing** — the box holds the service-role key in three files plus the pooler password, so it can simply read
the Vault itself, and it must hold the key in RAM to sign regardless. The watch-only split is the real fix.

Mostly infrastructure, but the code half is ours.

---

## Suggested order, and why

1. ✅ ~~**Phase 0 (headers + Go bump)**~~ — **done 2026-07-17, awaiting deploy.** The estimate held, but the
   value did not land where the checklist expected: the headers were the easy part, and the item worth the
   phase was a cdnjs `<script>` nobody had listed.
2. ✅ ~~**Phase 1 (#20)**~~ — **done 2026-07-17, awaiting the same deploy.** Ran past "half a day" because
   the durable half went in too — correctly, since the 3-draw database made changing the verification
   contract free exactly once.
3. 🎯 **Phase 2 (deposits)** — **START HERE.** The only open item that hurts a real user on an ordinary day.
4. **Phase 3 (withdraw + `:3001`)** — closes the last HIGH and the unauthenticated OOM.
5. **Phase 4 (signer)** — before EVM/Solana wake up.
6. **Phase 5 (P1)** — the architectural goal; start once the platform is quiet.

Phases 0–4 are independent of each other and of the mainnet test. Phase 5 wants a quiet platform.

**How to triage the next scanner report** (this cost real time, so it is written down):
```bash
go list -deps ./... | grep <pkg>          # is the vulnerable PACKAGE (not module) even in the build?
go mod why <pkg>                          # what drags it in?
govulncheck ./...                         # symbol-level: do we CALL it?  ⚠️ run on the OVH box — vuln.go.dev 403s from Iran
dotnet list package --vulnerable --include-transitive
npm audit --omit=dev                      # then `npm ls <pkg>` — a CLI in `dependencies` poisons the prod tree
```
