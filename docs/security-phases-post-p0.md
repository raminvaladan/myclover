# Security phases after P0 — the remediation plan

> ## 🤝 THE HANDOFF — read this first (2026-07-17)
>
> **🏁 The audit is closed — all 27 numbered findings, `#1`–`#27` — and 🚀 EVERY PHASE IS NOW LIVE**
> (deployed 2026-07-17 07:31 UTC, verified green). One phase remains, and it is the only one Ramin
> actually asked for.
>
> ### What is DONE — pushed **and deployed**
>
> | | commit | what it closed | live proof |
> |---|---|---|---|
> | **P0** (8 items) | `6542821` | the mainnet blockers | ✅ 2026-07-16 · `/api/v1/tx-outcome/…` → 401 |
> | **Phase 0** | `09b4260` | headers, the cdnjs `<script>` no scanner could see, Go 1.26.5, upload allow-list | ✅ 5 headers, no `X-Powered-By`; **0 external requests** on the homepage; `govulncheck` on the box: **0 vulnerabilities** (was 3) |
> | **Phase 1** | `1b1e822` | `#20` — draft-only guard + payout terms hashed into the draw (canonical **v2**) | ✅ all **3** Nile `/verify` pages **5/5 green**, and `48c71371` still reproduces `f77e3040…` — the v1 regression golden |
> | **Phase 2** | `a86739a` | `#15`/`#16`/`#25` — the deposit ledger: a persisted per-address cursor | ✅ `deposit_scan_cursors` has **8 rows** written 17s after restart — and 8 == 13 wallets − 5 lottery wallets, so the user filter works too |
> | **Phase 3** | `db93503` | `#11`/`#24`/`:3001` — win the right to move the money, before moving it | ✅ `claim_withdrawal` + `x-real-ip` + `unsupported_network` all in the built webapp |
> | **Phase 4** | `486f730` | `#18`/`#19` + the 2026-07-06 Go backlog — the signer verifies what it signs | ✅ 7/7 markers in the **running** binary (sha matches the build); `buildTRC20TransferData` **gone** |
>
> **Deploy record:** wallet → .NET → web, in that order. Rollback backup:
> `/home/clover/deploy-backup-20260717-072354` (old `wallet_service`, `config.yaml`, `.env`, `.env.local`,
> `ecosystem.config.js`, both `appsettings`, `dump.pm2`). All 8 PM2 processes online, `pm2 save`d, **zero**
> `tick failed` in the worker, **zero** panics/fatals across all four tiers, no console errors.
>
> 🩸 **NEW TRAP, found during this deploy — `git archive | tar -x` NEVER DELETES.** Phase 4 was the first
> phase to delete whole files, and the box kept the old `pkg/tron/usdt.go` + `pkg/crypto/crypto.go`, which
> would have collided with the new code. **Always diff the archive's file list against the box's and remove
> the strays** — and do it with `LC_ALL=C sort`, because a locale mismatch made `comm` report live pages as
> stale, which would have deleted the site. See [[production-server-launch]].
>
> ### What REMAINS
>
> **1. ⏸️ Phase 5 — move signing off the box. The only phase left, and the actual goal. PAUSED mid-phase
> by Ramin (2026-07-17), after the Step 3 audit showed what it really costs.**
> Everything above is hygiene. **P0–P4 never touched key isolation: root on the OVH box still drains
> every wallet.** That is Ramin's #1 security objective, in his own words. Details: Phase 5 below.
>
> > 🚨 **ITS PREMISE WAS WRONG, AND WAS CORRECTED 2026-07-17.** There is **no master mnemonic and no
> > single xpub**: each of the 16 wallets carries its own mnemonic, encrypted in the database under one
> > key that sits on the box. So the "watch-only box" this phase was named after **cannot exist**, and
> > the "P1a" it called independently shippable was a **no-op**. Read the correction box in the Phase 5
> > section before writing a line of it — and note that [[wallet-key-isolation-plan]]'s P0…P7 are
> > written against the same wrong premise.
> >
> > ✅ **Step 1 done:** the derivation is reproduced inside Supabase, **proven 16/16** against the live
> > wallets. ✅ **Step 2's crypto core done:** the signer is ported and graded by the network — **60/60**
> > selftest, and **our signature is byte-identical to the one TRON already accepted**, on 5
> > transactions across 3 wallets. Signing costs **5 ms**, so the Edge Function comfortably fits the
> > ~2 s budget — Step 1's open question is closed with a number.
> >
> > ⏸️ **PAUSED HERE.** The Step 3 audit found that **`postgres` owns every table**, so a REVOKE against
> > the box is theatre — Step 3 must start with a four-process credential migration, and Steps 3+4 are
> > entangled into one cutover. Ramin paused rather than start that. **Read the Step 3 audit in the
> > Phase 5 section before picking this up.**
> >
> > ⬜ Still open: the node I/O (build + broadcast — held for Step 4, a broadcast moves real money), the
> > credential split (Step 3), the cutover (Step 4).
> >
> > All of it deployed **inert**: `sign` returns **501**, on purpose. **Nothing on the box changed; no
> > money path moved.**
>
> **2. 📣 Owed by Ramin, not by code** — none of it blocks Phase 5:
> - ~~**The deploy**~~ ✅ **done 2026-07-17** — see the table above.
> - 🧪 **His end-to-end test on the live testnet is now UNBLOCKED and is the next thing.** Everything the
>   money paths depend on is live: create → buy → draw → payout → withdraw.
> - **The internal-key rotation on the box** — `node scripts/rotate-internal-key.mjs`, then restart all
>   four. A partial restart IS a partial rotation.
> - **Two dashboard rotations** for the key-isolation P0: the DB pooler password and the service-role key
>   ([[wallet-key-isolation-plan]]).
> - **The wallet-service restart** that the key-isolation P0 has been waiting on since `c35b099`.
> - **Cloudflare HSTS**, and marking the ~36 Aikido false positives resolved with reasons.
> - 🧪 **ONE end-to-end test, himself, after every phase is deployed** — [[final-testing-policy]]. Not
>   per-phase. **Do not end a phase by asking him to test it.**
>
> **3. ⬜ The deferred backlog** — everything knowingly open on the money paths, in one table at the end
> of Phase 4 below. It is not anyone's phase; it is written down so it does not survive only in a commit
> message. The two that gate a chain activation: the **`long`→`BigInteger` 18dp rework** and Phase 3's
> **`unsupported_network`** tripwire.
>
> **4. 🔴 At launch, hours before** — rotate the secrets leaked in git history `e08999e` (including the
> wallet `encryption.key`) **and the still-live `internal_api_key`**: [[pre-launch-security-todo]].
> ⚠️ Key rotation orphans wallets — [[clean-slate-relaunch-plan]] wipes first. **Never after mainnet.**
>
> ### The one thing to carry into Phase 5
>
> Three phases in a row, **adversarial review broke code that was finished, green, and mutation-tested** —
> two HIGHs in Phase 3, four defects plus five false comment-claims in Phase 4. The tests being green has
> never once been evidence. Every phase's real bugs were found by **probing reality**: the live DB, the
> live node, a real two-connection race. Phase 5 is infrastructure, where that habit matters more, not
> less — its whole claim ("root cannot reach a key") is worthless unverified, which is exactly why
> [[wallet-key-isolation-plan]] ends at **P7: prove it by simulating root on the box.**


## 📍 Where things stand — 2026-07-17

| Phase | What it is | Code | Deployed |
|---|---|---|---|
| **P0** (8 items) | the mainnet blockers | ✅ `6542821` | ✅ **live + verified** 2026-07-16 |
| **Phase 0** | headers · cdnjs · Go 1.26.5 · shadcn · ext allow-list | ✅ `09b4260` | ⚠️ **no** |
| **Phase 1** | `#20` — draft-only guard + canonical v2 | ✅ `1b1e822` | ⚠️ **no** |
| **Phase 2** | deposit ledger (`#15`+`#16`+`#25`) | ✅ **DONE 2026-07-17** | ⚠️ **no** (DB half ✅ live) |
| **Phase 3** | withdraw race (`#11`+`#24`+ the `:3001` gap) | ✅ **DONE 2026-07-17** | ⚠️ **no** (DB half ✅ live) |
| **Phase 4** | signer (`#18`+`#19`+ Go backlog) | ✅ **DONE 2026-07-17** | ⚠️ **no** (Go only — no DB half) |
| Phase 5 | move signing off the box — *the actual goal* | ⏸️ **PAUSED by Ramin 2026-07-17, mid-phase.** Step 1 (derivation, 16/16) ✅ · Step 2 (the signer: 60/60 + 5/5 signatures the chain accepted) ✅ **crypto core** · Steps 3–4 ⬜ — **audited and stalled on `postgres` owning every table** (see the Step 3 audit). All deployed **inert** | ⚠️ **no** (Edge Function only — nothing on the box changed) |

**Every numbered audit finding is now closed — `#1`–`#27`.** Phase 4 took the last two (`#18`, `#19`).
(The audit's prose says *"~29 survived"* its refutation pass; they were then written up as the 27
numbered rows that everything since has tracked. 27 is the countable number.)

### ✅ The deploy debt — CLEARED 2026-07-17 (kept: the ordering argument is still true, and reusable)

✅ **Shipped 2026-07-17 in exactly this order, and the ordering held.** Kept because the argument is
reusable: any future wallet-touching deploy has the same shape. All five touched **all three tiers**,
so it was never a web-only deploy:

| Tier | Why it's in this deploy |
|---|---|
| **Go wallet** (first) | toolchain → go1.26.5, `x/net`, `x/crypto`; **all of Phase 2**; Phase 3's NULL `tx_hash`; **all of Phase 4** |
| **.NET api + worker** | the step-2 guard, canonical v2, the verify bundle |
| **webapp** | security headers, self-hosted lottie, upload allow-list, verifier; **all of Phase 3's web half** |

⚠️ **`npm ci` is not optional** — this adds a new dependency (`lottie-web`). `/home/clover/build.sh` runs
all three in the right order and already does `npm ci || npm install`. Runbook + traps:
[[production-server-launch]]. Full checklist: the **Deploy note** at the end of Phase 0 below.

⚠️ **Phase 2's DB half is already live** (`deposit_scan_cursors`, applied 2026-07-17) and is
**forward-compatible**: the table is additive and the currently-running wallet build never reads it. But
the new code **will not scan for deposits without it** — the monitor refuses to run rather than invent a
watermark. So the table must exist *before* the wallet binary ships. It already does; do not drop it.

⚠️ **Phase 3's DB half is already live too** (`claim_withdrawal` + the `lotteries(lottery_wallet_address)`
index, applied 2026-07-17) and is likewise **forward-compatible** — a new function nothing calls, and an
index. But the new `/api/withdraw` **cannot serve a single withdrawal without the function** (no claim, no
signature — it fails closed with a 503 rather than move money unreserved), so it must exist before the
webapp ships. It does. **Do not drop either.**

🩸 **Wallet-first matters MORE now than it did for Phase 2, and this is the one ordering trap in the batch.**
Phase 3's webapp writes `transactions` rows with `tx_hash = NULL`, and the **currently running** wallet
binary scans `tx_hash` straight into a Go `string` in `ListPending` (`WHERE status='pending'` — exactly the
rows the new claim creates). Ship the webapp first and `PendingTXChecker` starts failing **every tick** with
`converting NULL to string is unsupported` until the Go binary catches up. The Go build in this batch is what
tolerates NULL. Wallet first, as `build.sh` already does — just do not "save time" by pushing web alone.

### 📣 Owed by Ramin (not code)

1. **The deploy above**, then verify: `curl -sI https://myclover.win` → four headers, no `X-Powered-By`;
   Lottie still renders with **no cdnjs request**; the 3 existing Nile `/verify/:id` pages still read
   **green** (they are v1 draws — red means the v1 branch broke).
2. **Cloudflare HSTS** on — `max-age=31536000; includeSubDomains`, **no `preload`**. Ramin's call: Cloudflare
   owns HSTS, so `next.config.ts` deliberately does not set it.
3. **Mark the ~36 Aikido false positives resolved, with reasons** — else every future scan re-litigates them.
4. Still outstanding from before: the **internal-key rotation** on the box (`node scripts/rotate-internal-key.mjs`,
   then restart all four — a partial restart IS a partial rotation).

### 🧪 The end-to-end test is Ramin's, once, at the end

📣 **Decided by Ramin 2026-07-17: he runs ONE end-to-end test himself, after ALL phases are complete and
deployed — not per-phase.** So no phase in this document is gated on it, and no phase should end by asking
for it. The phases share a single deploy; testing each one alone would mean deploying each one alone,
which is exactly what the deploy debt exists to avoid. It is still the only thing that proves the payout
lifecycle end-to-end — what changed is *when*, not whether.

This does not lower the bar on the code: each phase is still verified as far as it can be without him —
unit and integration tests, live-DB probes inside rolled-back transactions, real API probes, and an
adversarial review pass. **His test is the last line of defence, not the first.**

---

Source of the findings: [`security-audit-2026-07-16.md`](security-audit-2026-07-16.md) (27 numbered findings).
Already closed: #1–#14, **#15**, **#16**, #17, **#20**, #21, #22, #23, **#25**, #26, #27.
Still open: **#11, #18, #19, #24**, the P1–P3 key-isolation roadmap, and 10 findings
from the 2026-07-06 Go wallet review.

**Nothing in this document blocks the mainnet test.** The audit's own words for the P0-adjacent set:
*"before you advertise — not before the mainnet test."* The order below is therefore by **who gets hurt,
how often**, not by severity label. (The testnet E2E is no longer pending *against* these phases — it is
scheduled after all of them, above.)

---

## Phase 0 — supply chain + response headers  ·  size **S**  ·  ✅ **DONE + DEPLOYED 2026-07-17**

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

## Phase 1 — `#20`: bound *when*, not just *what*  ·  ✅ **DONE + DEPLOYED 2026-07-17**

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

## Phase 2 — the deposit ledger (`#15` + `#16` + `#25`)  ·  size **M**  ·  ✅ **DONE + DEPLOYED 2026-07-17**

**Shipped as one piece**, as planned: per-address watermark · persisted · block time · `tx_hash` as the
idempotency gate. What follows is the plan as written, then what actually happened — the two differ in ways
worth keeping.

### What shipped

| | |
|---|---|
| **DB** | `supabase/migrations/20260717120000_deposit_scan_cursors.sql` — **applied live 2026-07-17**. `deposit_scan_cursors(address, network) → last_block_time`, RLS on, zero policies, browser roles revoked. |
| **Go** | `internal/service/workers.go` (monitor rewritten, USDT `AddressMonitor` **deleted**), `trx_transactions.go` (block time + forward reads), `internal/repository/postgres/{wallet,deposit_cursor}_repository.go` (+ `GetByTxHash` **deleted**), `internal/domain/wallet.go` (`ErrDuplicateTransaction`). |
| **Tests** | `deposit_monitor_test.go` (21) + `wallet_repository_test.go` (2, 8 with subtests), against canned TronGrid pages in the real response shape. Run: `cd crypto-wallet-service && GOTOOLCHAIN=local go test ./...` — **57 tests across 7 packages**. |

**The rule the whole phase reduces to:** the cursor may only move over a transfer that has been **read**
and is **accounted for**. Chain silent, database silent, wallet missing → the cursor is *held* and the
address is retried next tick. Holding costs a repeated read; advancing wrongly costs a deposit nobody
will ever look for again. That asymmetry is the design.

### 🚨 Adversarial review broke the first version. Read this part.

Two reviewers were run against the finished code, as P0.7 did. **They found four demonstrated defects,
two of them HIGH — in the new code, in exactly the failure mode the phase exists to eliminate: *the
cursor advanced over something the code never actually looked at*.** Both are fixed and both now have
tests that fail without the fix. The lesson is not that review is useful; it is *where* the bugs were.

1. **HIGH — #25 was unfixed for every address awaiting its first deposit.** The cursor row was only ever
   written when a deposit was **credited**, and an address that has never received one therefore never
   got a row — so `seedFloor` was recomputed from the clock on **every tick**. A persistence fix that
   silently behaved like a permanent **rolling one-hour window**: service down 12:00→14:00, user's first
   deposit lands 12:30, recovery scan invents a 13:00 floor and drops it forever. That is #25 verbatim,
   landing on a user's first-ever deposit. Note the asymmetry the reviewer named: when `LoadCursors`
   *errored* the code refused to invent a watermark ("guessing costs someone's money") — but when it
   *succeeded with no row*, it invented one, unguarded. **Fix:** write the floor down on the first
   successful scan, so it is consulted once and is thereafter a fact rather than a recomputation.
2. **HIGH — a full page advanced the cursor over transfers it had just logged as invisible.** The scan
   read **newest-first**, so a full page truncated the **oldest** rows — precisely the ones the cursor
   was about to step over. It printed a warning and advanced anyway; the warning was decoration.
   **The premise that made it look unavoidable was simply false:** this document and the code both
   asserted the endpoint had no `since` parameter. **`min_timestamp` works** — verified live (5 rows → 2,
   inclusive at the boundary) — and this repo was **already** passing it to the sibling TRC-20 endpoint.
   **Fix:** read *forward* from the cursor (`min_timestamp=cursor` + `order_by=block_timestamp,asc`), so
   a full page truncates the **newest** end — the part not reached yet — and the next tick continues
   from where this one stopped. Contiguous, no gap, no pagination, progress guaranteed rather than hoped
   for. **Probe the API; do not reason from what you assume it lacks.**
3. **MEDIUM — the truncation detector measured the wrong collection** (`len(txs)` on the *filtered*
   transfer list, so 199 contract calls + 1 transfer read as "plenty of room" on a full page). Now the
   page reports its own `RawCount`/`MaxBlockTime`, and the cursor advances to the end of what was
   **read** — including rows that were never transfers. Without that, a page of pure contract calls
   would re-fetch itself every 15 seconds forever, never reaching the deposit behind it.
4. **MEDIUM — every lottery wallet was being scanned, and my change made it worse.**
   `ListActiveDepositAddresses` was `WHERE is_active = true` with no user filter: **5 of the 13 active
   wallets on this database are lottery wallets with a NULL `user_id`** (`lottery_id` is NULL on them
   too, so `user_id IS NULL` is the only discriminator). ~40% of the scanner's TronGrid calls fetched
   pages it could only throw away — **burning the very quota whose exhaustion produces the 429s that
   #15 exists to survive**. The old code silently skipped them; my `record()` treated "no user" as *we
   could not account for this* and held the cursor, so each would have pinned a cursor and logged a
   warning every 15 seconds forever. A regression I introduced, on the "an error is not a result" axis,
   pointing the wrong way.

**Where the bugs were hiding is the real finding: the test doubles were more permissive than the
database.** `fakeCursorStore` kept `loaded` and `saved` as **separate maps**, so a `SaveCursor` was never
visible to the next `LoadCursors` — and no test ran two ticks. The suite therefore **could not observe a
cursor round-trip**, which is the entire point of Phase 2, and bug 1 lived precisely there. `Create` in
the tx fake appended unconditionally instead of enforcing `idx_transactions_tx_hash_user`, so a double
credit would have been invisible to every test in the file. Both now model the database, the fake
TronGrid honours `min_timestamp`/`order_by`/`limit`, and the monitor's clock is injectable — because a
rolling window looks identical to a fixed one unless a test can move time between two ticks.

**Generalise:** a fake that is more permissive than the real thing does not test the code, it tests the
fake — and it fails in exactly the direction that hides bugs, because the thing it forgot to model is
usually the thing the design depends on.

### What we got wrong going in — worth keeping

- 🩸 **The idempotency gate already existed, and the migrations directory does not know it.** This document
  told the next engineer that persisting the watermark would make the `(tx_hash + user)` dedup load-bearing,
  and implied it needed building. It was already there —
  `idx_transactions_tx_hash_user: UNIQUE (tx_hash, user_id) WHERE tx_hash IS NOT NULL` — **live, and in no
  file in this repo.** A deposit-scoped unique index was written, applied, and then dropped again on
  discovering it was a strict subset of an existing one. *Ask the database, never `supabase/migrations/`* —
  the same lesson as [[rls-column-grants-critical]], now paid for twice.
- 🎯 **That inverted the actual fix.** Because the gate exists, a re-scan never could double-credit — it gets
  a `unique_violation`. So the real hazard was the opposite of the one predicted: reading that violation as a
  **failure** would pin the cursor to a transaction that is fully settled and retry the same doomed insert
  every 15 seconds forever. `domain.ErrDuplicateTransaction` exists so the scanner can read it as
  **"already in the books" = success**. **#15 was an error misread as a result; this is a result misread as
  an error.** Same axis, opposite direction, one line apart.
- 🔬 **The dedup read was asking a question nobody had asked.** `GetByTxHash` is
  `WHERE tx_hash = $1` through `QueryRowContext` — **no `LIMIT`, no `ORDER BY`** — and the caller then
  compared the `user_id` of whatever row came back. A hash legitimately spans two users: **three already do
  on this database**, all the same shape — one user withdrew to another user's *deposit address*, so the same
  hash is correctly a `withdrawal` for the sender and a `deposit` for the recipient (`045ed84c…ff10`, 200 TRX
  → `TChV6duPFB…HPtM2g`). Only the in-memory watermark's refusal to ever look twice was hiding it. Replaced
  with `ExistsByTxHashAndUser`, which asks the exact question — and returns its error instead of discarding
  it (`existing, _ := …` treated a failed read as "never seen", which is **#15 again, wearing a hat**).
- ⚠️ **The USDT `AddressMonitor` was dead, and deleted rather than repaired** — as this document instructed.
  It was constructed on every boot with its `Start` commented out, carrying its own copy of every bug this
  phase closes. Its service-level read (`GetIncomingUSDTTransfers`) went with it. `pkg/tron`'s USDT plumbing
  survives for Phase 4 to triage.
- 🔬 **Mutation testing caught a vacuous test, and the tests were the thing being tested.** Nine mutations
  were planted; eight were caught. The ninth — *ignore the cursor-load error and scan on an invented
  watermark* — passed, because that test's fixture used `blockTime: 6000` (1970), which the one-hour seed
  floor filters out whether the guard exists or not. **The fixture could not tell the two worlds apart, so it
  was only testing itself.** Fixed with a realistic block time. Two other mutations (list-addresses error,
  wallet-lookup error) are *equivalent mutants*: both paths already return the same thing, so the split buys
  a better log line, not different behaviour — worth saying out loud rather than claiming coverage.
- ✅ **Verified empirically against Nile, not from memory**: `block_timestamp`, `blockNumber` and
  `ret[0].contractRet` all exist on `/v1/accounts/{addr}/transactions`; `limit=200` is exactly the
  ceiling (**`limit=201` → `400`**); **`min_timestamp` is honoured and inclusive**; and
  `order_by=block_timestamp,asc` is accepted and really sorts ascending.
- ⚠️ **One of those measurements was used to argue something it does not support** — caught in review.
  The comment cited "block time trailed `raw_data.timestamp` by 977–3140 ms" as evidence that *clock skew
  is routine*. **It is not skew at all**: that quantity is ordinary signing→inclusion latency, and every
  such sample is equally consistent with perfectly synchronised clocks. (The honest gap is also far wider
  than quoted — **96 seconds** observed on live Nile, 30× the cited ceiling.) #16's real argument needs no
  measurement: `raw_data.timestamp` is **a number the sender chooses and nothing on chain checks**. It is
  not a slow clock, it is an unverified claim, and it has no bound to calibrate slack against. **A true
  measurement cited for the wrong proposition is still a wrong comment.**

### Decisions taken, and why

- **`ContractRet` is reported, not enforced, by the reader.** `GetTRXTransactions` says what the chain says;
  the monitor decides. Only an *explicit* non-`SUCCESS` is skipped — demanding `== "SUCCESS"` would mean a
  node that stops populating `ret` silently halts **every deposit on the platform**. Fail-closed on money is
  right; fail-closed on a field we merely hope is present is an outage.
- **The seed floor stays one hour, and is a starting point, not a window.** An address with no cursor looks
  back one hour, **and that floor is written down on the first successful scan** — which is what makes it a
  starting point rather than a recomputation, and is the actual fix for #25 (see the review section: the
  first version got this wrong). Reaching further back would retroactively credit history on first deploy,
  which is a deliberate operation, not a side effect of shipping.
- **A quiet *seeded* address does not move its cursor.** There is no block time to move it *to*, and writing
  `time.Now()` there would be #16 rebuilt from scratch. An *unseeded* one is the opposite case and must get
  its row written — the two together are the whole rule: **write the floor once, then only ever move on
  block time.**
- **`SaveCursor` is monotonic in SQL** (`WHERE last_block_time < excluded.last_block_time`), not just in Go.
  A rewind would make the watermark's central claim false with nothing to catch it. **Probed live** (in a
  rolled-back transaction): forward `5000 → 9000` applies; rewind `9000 → 3000` **does not raise, it simply
  does not apply** — so the Go caller's `err == nil` is not a false success and it logs no false alarm;
  a same-value rewrite is likewise silent; and `(address, network)` really does give two independent rows
  for one address on two networks.
- **Cursor key is `(address, network)`.** A TRON address is byte-identical on Nile and mainnet, and the
  admin network switcher rebinds this service at restart; one shared cursor would let a mainnet watermark
  hide Nile deposits.

### Left open, deliberately

- 🚩 **`CreateUnsignedTransaction` cannot serve a user twice — a real, pre-existing bug, and Phase 3's.**
  It leaves `tx_hash` unset, so Go's zero value writes an **empty string**, which is NOT NULL, so
  `idx_transactions_tx_hash_user` applies to it. **Verified on the live database: a user's second unsigned
  withdrawal collides with their first.** `POST /transactions` is live (`router.go:44`). It has never
  fired — the table holds zero empty-hash rows — but it is broken the first time that endpoint is used
  twice by one person. Phase 3 owns the withdrawal path; the correct fix is to write NULL, not an empty
  string, and that changes what every caller of `Create` writes. **Phase 2's obligation was only not to
  lie about it:** `isDuplicateTxForUser` refuses to translate an empty-hash collision into "already
  recorded", so the scanner's meaning stays exact and this path stays honestly broken instead of quietly
  mislabelled.
- **`gas_topup` has zero rows and no writer** — and the gas wallet is **retired** (Phase 3 removed it from
  payouts, Phase 6 entirely). The monitor's comment used to name gas subsidies as an inflow the dedup
  covers; that sentence survived a rewrite by being copied, and is now deleted. Nothing writes the type, so
  if gas top-ups ever return **unrecorded**, they would be credited as user deposits. Not reachable today —
  but a comment promising coverage nothing provides is how it *becomes* reachable.
- **Deposits are still credited at 1 confirmation** (`only_confirmed` is not set). Pre-existing; changing it
  is a product decision about how fast a deposit appears, not a security fix.
- **The dedup keys on `(tx_hash, user)`, so one hash carrying *two* transfers to the *same* user would
  credit only the first.** The reader loops over `raw_data.contract` and can in principle emit two `in`
  entries sharing a hash; the second would find `exists = true`, read as "accounted for", and the cursor
  would pass it. **Unreachable on TRON** — java-tron validates one contract per transaction, and a
  200-transaction sample from a live mainnet high-traffic address is **200/200 single-contract**. Also
  pre-existing: the old dedup keyed the same way. Recorded because the *database's* unique index keys the
  same way too, so this would have to be solved at both layers if a chain that allows it ever lands
  (**a real consideration for the dormant EVM/Solana adapters**, where batched transfers are ordinary).
  Independently reproduced by review: 1 TRX + 5000 TRX under one txID credited **1 TRX**.
- **A full page is now routine, not a hazard** — reading forward from the cursor means it truncates the
  end we have not reached, so it is logged at INFO ("more history to read") and the next tick continues.
  Pagination via `meta.fingerprint` exists and stays unused: it buys nothing once the read is contiguous.
- **The `contractRet` check is defensive, not load-bearing.** The same 200-transaction sample is
  **200/200 `SUCCESS`**, and a `TransferContract` that fails is rejected at broadcast rather than mined. It
  is kept because it is nearly free and it is the right shape (P0.5a: read the receipt), not because it
  fires.

---

### The finding, as originally written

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

> ✅ **The trap was real, and half wrong — see "What we got wrong going in" above.** The dedup did become
> load-bearing, and its *read* was indeed broken (an arbitrary row for a hash that spans two users). But the
> **database gate already existed** (`idx_transactions_tx_hash_user`, live, absent from this repo), so a
> re-scan could never have double-credited. It would have hit a `unique_violation` — which made
> *misreading that violation as a failure* the real hazard, and the cursor livelock the bug to avoid.

---

## ✅ Phase 3 — the exit path (`#11` + `#24` + the `:3001` gap) — **DONE 2026-07-17**

Grouped because they share one root cause: **the Next.js tier at `:3001` has no rate limit at all.** The
ASP.NET `RateLimiter` that shipped earlier protects the .NET API — it does not cover these routes.

### `#11` (HIGH) — reserve before signing  ·  **closed**

`/api/withdraw` was check-then-act, and the act moved money: read the chain balance over HTTP, compare,
ask the signer to send. Ten parallel requests read the **same** balance — the chain cannot catch up in
milliseconds — so all ten passed and all ten were signed.

**The fix is a port of P0.6 (`331949e`), not an invention:** win the right to move the money with one
conditional write, *before* moving it. `claim_withdrawal` (migration `20260717130000`) locks the user
row `FOR UPDATE`, re-reads status / `withdrawal_disabled` / `frozen_amount` from the **committed** row,
subtracts in-flight withdrawals from the chain balance, and inserts the `transactions` row
(`status='pending'`, `tx_hash=NULL`) — atomically. A racing twin blocks on that lock and then evaluates
against a balance that already includes its sibling's claim.

Two things are worth knowing before touching it:

- 🎯 **A lock alone would NOT have fixed this, and that is the whole point.** The loser blocks, wakes up,
  and re-reads *the same stale chain balance* — a TRON transfer needs ~3s to reach a block and longer to
  surface in TronGrid's account view — so it would pass on identical evidence and sign too. What changed
  is not the *order* of the reads but the *question*: spendable = chain balance MINUS what we have already
  signed for and not yet seen deducted. That number only exists in our database, which is why the check
  and the reservation had to become one statement.
- 🚨 **The reservation is TRON-only, and the function now enforces that itself.** The whole timer argument
  is TRON's expiration rule, and it does not survive a change of chain: **EVM has no expiration**, so a
  signed transfer sits in the mempool indefinitely and "older than 180s ⇒ mined or dead" is simply false —
  the reservation would lapse while the transfer is still perfectly able to land, reopening #11's freeze
  bypass *through the timer*. The ambiguity contract is TRON-only too (`tron.AmbiguousBroadcastError` lives
  only in `pkg/tron`), so a lost EVM broadcast arrives as a plain 500, which the route reads as *"answered
  and refused"* and releases for. **Both halves fail together and both fail silently** — nothing in the
  route or the schema mentions a chain family. TRON is the only active family today (EVM ×9, Solana ×2 sit
  behind the `is_active` + RPC-env dual gate), but activation is one UPDATE and this function would have
  gone on answering `ok`. It refuses non-TRON outright (`unsupported_network`), using `is distinct from` so
  an *unknown* network — NULL family — is refused too, since `NULL <> 'tron'` is NULL, i.e. not true, i.e.
  exactly the unrecognised chains sailing through the gate meant to stop them. Same shape as the 18-decimal
  gate: the correct failure mode, not a fix.
- 🎯 **The reservation is released by TIME, not by status — and the clock comes from the chain's own
  rules.** A TRON transaction carries an `expiration` and cannot be included after it passes; probed on
  Nile rather than recalled (`wallet/createtransaction`, 2026-07-17): `expiration - timestamp = 59.3s`.
  So past ~(signer timeout) + 60s + inclusion, a withdrawal is either already deducted from the balance we
  just read or can never be mined — either way, reserving it again is wrong. `p_settle_seconds` = **180s**
  and the route now sets an explicit 60s timeout on the transfer **because that arithmetic is only valid if
  the time to reach the signer is bounded**. ⚠️ 180s is a **budget, not a budget with headroom** — 60 to
  reach the signer + 60 of expiration + 60 for inclusion and TronGrid catching up, three terms for three
  jobs. (The real slack is elsewhere and is large: `pkg/tron` caps createtransaction and broadcast at 15s
  each, so in practice the tx expires by ~T+75, under half the window.) Inside the window we over-reserve,
  which self-corrects; the asymmetry is P0.7's (over-reserving delays a user's own next withdrawal,
  under-reserving pays it with someone else's money).
- The in-flight filter is `status <> 'failed'`, **not** `status in ('pending','confirming')`. Status is the
  ledger's truth and a withdrawal is still written `'completed'` on broadcast — unchanged by this phase, and
  worth stating precisely, because it is **not** the platform's convention: the PAYOUT paths deliberately do
  the opposite (`'confirming'` first, reconciled against the chain later — *"a payout is recorded in TWO
  steps, never one"*). This matches the ticket-purchase and refund paths. Either way, a broadcast is
  *exactly* the state where the coin has left and the balance does not show it, so keying the reservation on
  a non-terminal status would release it at the precise moment it is needed. `'failed'` means the signer
  **answered and refused**: our best evidence that no coin moved — evidence, not proof, since an unparseable
  error body lands there too — and the only outcome that releases early.
- After the claim, everything follows P0.6's other rule — ask **"did we ever START the transfer?"**, not
  "did it succeed?". An explicit non-2xx *without* `{ambiguous:true, tx_hash}` → `'failed'` (release). Go's
  ambiguous-500, or never hearing back at all → **hold** (row stays `pending`, hash recorded if known, crit
  alert, `withdrawal` category). The user gets a **202** and the receipt renders **PENDING**, never "Failed"
  — telling someone nothing moved when it may have is how they withdraw twice.

### `#24` — the unbounded cache and the borrowed key  ·  **closed**

Both halves were needed, and neither is sufficient alone:

- `lib/ttl-cache.ts` — the L1 `Map` is bounded (`maxEntries`, default 500) with **LRU** eviction. LRU, not
  FIFO, because with FIFO a flood of junk keys simply pushes the real entries out: the cache stops being a
  cache exactly when it is under attack. This is the shared root — `/api/balance` keys on
  `address|network|token` where the **caller invents `token`**, and `/api/trx-transactions` keys on any
  address it is handed, so fixing the routes one at a time would have left the next one to reintroduce it.
- `/api/lottery-wallet` — the key space is narrowed to addresses that really are some lottery's wallet
  (`assertLotteryWallet`, inside the cache loader so a hit costs nothing and junk is **never cached at
  all**). A DB error fails **closed** (503), because "we could not check" is not "go ahead".
- 🚩 **The `?refresh=1` bypass was the hole the guard did not close, and it was found while writing this.**
  Validating the address does nothing when the caller can skip the cache with a query string — and every
  lottery's address is *published on its own page*, so a real key is free. It is removed; nothing had ever
  passed it. Now this endpoint costs at most one upstream pass per lottery per TTL window however hard it
  is hammered.
- `20260717130100` indexes `lotteries(lottery_wallet_address)`. The guard runs before the expensive work on
  an endpoint a stranger can call, so without an index it would be a **seq scan per request** — a cheaper
  DoS than the one it closes, aimed at the database. *A guard on an unindexed column is not a guard.*

### The `:3001` gap  ·  **closed (best-effort)**

`webapp/proxy.ts` (Next.js 16's renamed middleware) now rate-limits `/api/*`: 120/min per IP, **5/min for
`/api/withdraw`**, 429 + `Retry-After` to match the .NET tier's convention. It is **per-instance** and the
box runs 4 `clover-web` forks (verified with `pm2 list`, not recalled), so the real ceiling is ~4×. That
fits rather than fails: the resource it most needs to protect — this process's heap — is per-instance too.
Its own bucket `Map` is bounded, for the obvious reason.

🚨 **The key must be `x-real-ip`, and getting this wrong was worse than having no limiter.** The first
version keyed on `x-forwarded-for[0]` behind a comment asserting *"it is only trustworthy because nginx
sets it"* — a guess, and false. The box says (read, not assumed):

```nginx
proxy_set_header X-Real-IP $remote_addr;                        # overwrites the client's → unforgeable
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;    # = "$http_x_forwarded_for, $remote_addr"
```
`$proxy_add_x_forwarded_for` **appends**, so the leftmost entry is a string the caller typed. Two bugs, and
the second is the one that matters: (1) a fresh XFF per request = a fresh bucket = nothing is ever limited;
(2) **putting a VICTIM's IP in XFF fills the victim's bucket — 6 requests a minute and that user cannot
withdraw.** A limiter keyed on attacker-controlled input is a remote off-switch for anyone whose IP you can
guess. `real_ip_header CF-Connecting-IP` + `set_real_ip_from` (Cloudflare fronts the origin) means
`$remote_addr` is already the true client IP, so `X-Real-IP` carries it. **Not** `cf-connecting-ip`: nginx
does not re-set that one, so a caller reaching the origin directly could invent it.

🎯 **This repo had already answered the question, and I did not look:** `Clover.Api`'s `TrustForwardedFor`
defaults to **false**, commented *"Enable ONLY behind a trusted reverse proxy / CDN (otherwise a client can
spoof the header to dodge per-IP limits)"*. The other tier had written down the exact hazard.

Also: eviction does **one** delete per insert, not a full sweep. The tempting "purge dead windows first"
is O(n) per request precisely when you are under load, and frees nothing when all n windows are live —
5,000 tracked keys would turn every later request into a 5,000-step walk, in middleware, ahead of all route
work, for legitimate callers too.

### Also folded in: the empty `tx_hash` collision Phase 2 found

`CreateUnsignedTransaction` wrote `tx_hash` as `''`, and `''` is not NULL, so
`idx_transactions_tx_hash_user` treated it as a real hash and a user's second unsigned withdrawal collided
with their first. Go now writes **NULL** (`nullIfEmpty`) and maps NULL back to `""` on every read.

⚠️ **Both halves were mandatory, and the read half is the one that would have bitten:** `#11`'s claim rows
are `status='pending'` with a NULL hash, and `ListPending` selects exactly `status='pending'` and scanned
`tx_hash` straight into a `string`. The live table holds **zero** NULL-hash rows, so no read had ever met
one — the fix for #11 would have made `converting NULL to string is unsupported` a **per-tick** failure of
`PendingTXChecker`. `checkPending` also now skips hashless rows: there is no question to put to the chain
about a transfer that was never broadcast.

🚨 **And then it happened AGAIN, one column over — this is the lesson of the phase.** Adversarial review
found that fixing `tx_hash` and stopping there ships a **worse instance of the very bug being fixed**, in
the adjacent column of the same SELECT: `block_number` is nullable **with no default**, `claim_withdrawal`'s
insert does not mention it, and `ListPending` scanned it straight into an `int64`. Reproduced against the
real database through real lib/pq: `Scan error on column index 10, name "block_number": converting NULL to
int64 is unsupported`. It had never fired because Go's `Create` binds its int64 zero (writes `0`) while
.NET omits the column (writes NULL) — and every .NET row is `confirming`/`completed` while `ListPending`
reads `status='pending'`, **of which the live table had zero**. `claim_withdrawal` is the first writer of
`pending` + NULL. Transiently that kills one tick per in-flight withdrawal; **permanently** once any
withdrawal is *held*, because a held row stays `pending` forever. And it is self-sealing: the scan fails →
zero rows → the new `tx.TxHash == ""` guard is **unreachable**, so the very code written to handle the
hashless row can never run. All three reads now go through `sql.NullString` / `sql.NullInt64` (which also
fixes `GetByID`, reachable at `GET /api/v1/transactions/:id` and **already broken today** for the 32 live
rows .NET wrote).

🔬 **The tests stayed green the whole time, and could not have done otherwise:** every fake in that package
hands back Go values, and a Go value is never NULL — so the fakes agreed with each other while disagreeing
with Postgres. `null_scan_test.go` now exists to be the one thing they were not: a source of NULLs. It is
mutation-tested (revert either column → both tests fail with the real error). **Generalise: when a new
writer starts producing rows a query has never seen, the column you noticed is not the question — the whole
SELECT list is.**

🎯 Consequence worth keeping: `checkPending`'s comment used to say it resolves *"the transactions THIS
service created"*. That is no longer true — the webapp writes `pending` rows now — and resolving them there
is **wanted**: a held, ambiguous withdrawal carrying its hash is exactly what that loop can settle against
the chain. But "we made all of these" had been the unstated premise for assuming every row has a hash.

### Verified (Ramin's own E2E is still the last line — [[final-testing-policy]])

- **A real two-connection race, not a simulated one.** Session A holds an uncommitted claim; session B
  claims concurrently → B blocks on `while locking tuple in relation "users"` and hits its `lock_timeout`.
- 🔬 **Mutation-tested, because the first probe proved nothing.** A single-connection probe passes
  *identically with `FOR UPDATE` deleted*. Against a `claim_withdrawal_nolock` mutant, B sails through with
  `in_flight=0` and **both** sessions claim 10 TRX from the same 100 TRX balance — #11 reproduced in
  miniature. The lock is load-bearing and now demonstrably so. (Mutant dropped.)
- **Rolled-back live-DB probe** of the arithmetic: 3 racers on one stale 100 TRX read → 10 ✅, 10 ✅
  (`in_flight=10`), then **89 refused** (`in_flight=20`). Ledger chain 100→90→80, so each row's
  `balance_after` is the next row's `balance_before` — the property #11 broke. Frozen / disabled / banned /
  no-account all rejected. Zero probe rows left behind.
- **ACL proven per role:** `service_role` ✅ callable, `anon` ❌ *permission denied*, `authenticated` ❌.
  `CREATE FUNCTION` grants EXECUTE to **PUBLIC** by default — the same hole that had to be closed
  retroactively on `claim_lottery_for_refund` (`da41fcf`).
- **NULL-vs-`''` proven on the live index:** `''` twice → `unique_violation` (**the bug, reproduced**);
  NULL twice → both insert (**the fix**); a real hash twice → still `unique_violation` (**Phase 2's deposit
  dedup intact, not weakened**).
- **The cache bound tested against the real module and mutation-tested too:** 10k distinct keys → bounded at
  100; a polled key survives a 500-key flood; a recency touch does **not** extend TTL. Both mutants caught
  (touch removed → the hot key is evicted; eviction removed → `size=10000`, i.e. #24 itself).
- **The `unsupported_network` gate proven per family** (rolled back): `tron_nile` → `ok` · `polygon_amoy`,
  `solana_devnet`, and an unknown code → all `unsupported_network`, nothing claimed.
- **The nginx premise read off the box, not assumed** — `X-Real-IP $remote_addr` + `X-Forwarded-For
  $proxy_add_x_forwarded_for` + `real_ip_header CF-Connecting-IP`; `pm2 list` confirms **web ×4**, api ×1,
  worker ×1, wallet ×1.
- Go builds/vets/tests clean (`GOTOOLCHAIN=local` — the pinned toolchain 403s from Iran); webapp `tsc` +
  `eslint` clean.

### 🚨 What adversarial review did to this phase (4 reviewers — read this before skipping the pass)

**It broke the finished, green-tested code again — exactly as it did in Phase 2 — and both HIGHs were in
the parts I was most confident about.**

| | Found | Outcome |
|---|---|---|
| **HIGH** | `block_number` NULL kills `ListPending` — the same bug I was fixing, one column over | fixed + mutation-tested |
| **HIGH** | the rate limiter keyed on a **forgeable** header ⇒ bypass **and** a remote withdrawal-lockout for any victim IP | fixed (`x-real-ip`), premise read off the box |
| **HIGH (latent)** | the 180s window + the ambiguity contract are **TRON-only**, silently inherited by any activated chain | function now refuses non-TRON |
| MED | `settle()`'s error never inspected ⇒ coin moved, ledger says `pending`, nothing reconciles it | checked + crit alert |
| MED | eviction sweep O(n) per request under load | one delete per insert |
| LOW | "we always leave `p_fee_buffer` behind" is false for N ≥ 2 concurrent claims | comment corrected |
| **×8** | **false / unsupported claims in my own new comments** (a dedicated fact-checking pass) | all corrected |

🩸 **The fact-checking pass found eight, and P0.7's lesson repeats: reviewers who cannot break the code
still find real defects in what it says about itself.** Several were contradicted by the code sitting
beside them. The instructive ones:

- *"Booked on the broadcast, matching the other money paths"* — **backwards.** The payout paths do the
  opposite on purpose (`'confirming'` + reconcile; *"a payout is recorded in TWO steps, never one"*). It
  matches ticket-purchase and refund only. I generalised from two paths to "the platform".
- *"ioredis cannot run here"* — **false twice.** `proxy.ts` runs in the **Node** runtime (Next 16's
  default; the build manifest says so), Redis is live on the box and `REDIS_URL` is set. Per-instance is a
  *choice* (the heap argument stands), not a constraint. I invented a limitation to justify a decision that
  did not need one.
- *"Go writes 0, .NET writes NULL"* — the 32 is right, the split is not: **8 of those NULLs are the
  webapp's own withdraw route** (5 withdrawal + 3 network_fee). There is a third writer, and it sat inside
  the very count I cited to argue the webapp was a *new* writer.
- *"Go only hands a 202 to callers that reconcile"* — Go cannot check that; it is a contract, not
  enforcement. And this route *is* reconciled — by `PendingTXChecker`, as this same diff says. The real
  reason not to opt in is duller and correct: **202 is 2xx**, and the success branch books `'completed'` on
  any 2xx.
- *"the only outcome that **proves** no coin moved"* — contradicted 17 lines up by my own `catch`, which
  routes an unparseable body into that branch right after saying such a body is not a verdict to trust.
- *"a polled key **survives** a flood"* — LRU dies the moment `maxEntries` distinct junk keys land between
  two touches, which is what a flood *is*. My own test interleaved a touch per junk key, flattering it.
- *"One alert per unresolved withdrawal, not one per retry"* — the key is unique per claim, so it can never
  coalesce; a retry mints a new claim anyway.
- *"60s of margin"* — there is none. The third 60s is the inclusion budget; one term was doing two jobs.

Reviewers also **confirmed** the parts worth confirming: the `FOR UPDATE` genuinely serialises (the loser's
`sum` is a separate statement, so READ COMMITTED gives it a fresh snapshot); the 180s bound holds for TRON
with real margin (`pkg/tron` caps createtransaction/broadcast at 15s each, and the route's abort cancels
Go's *request context*, so the tx cannot be built later than ~T0+60 ⇒ expiration ≤ ~T0+120); `%w` survives
so `errors.As` still sees an ambiguous broadcast; every non-ambiguous error genuinely precedes the
broadcast, so `'failed'` never releases coin that moved; `search_path=''` is safe through all three
triggers on `transactions`, and `notify_on_transaction` returns early unless `status='completed'`, so a
pending claim raises no premature "Withdrawal Sent"; `peek()` does not extend TTL; the guard cannot be
evaded by case/whitespace (`lottery_wallet_address` is `varchar(64)`, not `bpchar`, so `=` is exact).

### ⬜ Known and deliberately NOT closed here (scope boundary, stated rather than implied)

- **Cross-path staleness.** The reservation makes withdrawal safe against *withdrawal*. A ticket purchase
  also debits the user's own wallet on-chain, and its `transactions` row is written **after** the transfer,
  so it cannot act as a reservation — a withdrawal racing a ticket buy can still both read one stale
  balance. Pre-existing, not worsened, and no coin is stolen (one transfer simply fails on-chain). Closing
  it properly means giving the ticket path a real reservation, which is the same work as the
  **confirming-lifecycle** item below and is **Ramin's product call**.
- **A crash between claim and settle** leaves a `pending` row that reserves for 180s and then stops. Nothing
  moved, but nothing can prove that either — the safe direction, and it is visible (`pending_tx` already
  renders as an info alert: *"normal unless it stays stuck"*).
- **The webapp has no test runner** (only `lint` + `i18n:check`), so the cache bound has no committed
  regression guard. The Go and DB halves do. Adding one is a real decision, not a drive-by.

---

## ✅ Phase 4 — signer hardening (`#18` + `#19` + the Go review backlog) — **DONE 2026-07-17**

**This closes the audit.** `#18` and `#19` were the last two of the 27 numbered findings open. Neither was
user-reachable — that is why the phase sat here rather than higher — and both had to land before
EVM/Solana wake up.

### `#18` — the signer verifies what it signs  ·  **closed**

**The finding said: it signs the txID the node hands back without checking that it hashes the raw_data
being broadcast. The fix is not the check the finding asks for**, and the difference is the whole phase.

🔬 **Probed on Nile first, because the fix depends on it:** `/wallet/broadcasttransaction` **ignores both
`txID` and `raw_data_hex`** in the request. It rebuilds the transaction from the `raw_data` JSON and
hashes that. (Sent `raw_data` from tx1 with `raw_data_hex` + `txID` from tx2: the node reported tx1's
hash, and recovered the same signer address as the control that sent tx1's own `raw_data_hex` — changing
`raw_data_hex` had **no effect at all**.) So checking `txID` against `raw_data_hex` would have compared
two fields the network never reads.

`raw_data` **is** the transaction. Two things had to become true, and neither is sufficient alone:

1. **the body says what we asked for** — one TransferContract, our owner, our recipient, our amount,
   checked against a `TransferIntent` the caller now passes in. Without it, a hostile node hands us a
   self-consistent *"pay everything to me"* and any hash check passes.
2. **the digest we sign is the digest of exactly that body** — we re-serialise `raw_data` to protobuf
   **ourselves** (~40 hand-rolled lines, no new dependency) and sign our own bytes' hash. Without it, the
   node hands us an honest-looking body beside a txID that hashes a different transaction; we sign, it
   drops our broadcast and sends the other one carrying our signature.

Nothing the node says about the transaction's identity is trusted any more. `TransferTRXNative` reports
**our** hash, not the node's — and `SignTransaction` refuses when the two disagree, which is also the
canary if TRON ever changes how raw_data is serialised.

**Verified against the live network, not just the tests.** The node itself was asked who signed:
java-tron recovered **exactly our key's address** over our own digest ⇒ our serialisation *is* the
network's. The control — a signature over a different digest — recovered a **different** address, so that
is a measurement rather than a tautology. And the attack was reproduced end to end: a real,
internally-perfect *"pay the attacker instead"* built by the real node, proven well-formed (it verifies
against the **attacker's** own intent), then refused.

### `#19` — the recipient is an address that exists  ·  **closed**

`to_address` carried `binding:"required"` and nothing else, and "required" only asks whether the field is
present. `ValidateAddress` is now on the **`Adapter` interface**, so a chain waking up cannot inherit
TRON's answer, and it is called in `HandleTransferTRX` before a node call or a key is touched — including
on the unrouted fallback path, which would otherwise have been the hole.

| chain | what it did | what it does |
|---|---|---|
| **TRON** (live) | checked length, leading `T`, alphabet — all three about how the string *looks* | Base58Check, checksum enforced; **zero address refused** |
| **EVM** (dormant) | `common.HexToAddress` **coerces**: `"hello"` → `0x000…0`, sweep burns, real hash, "successful sweep" in the ledger | `IsHexAddress` + EIP-55 when the caller supplies one + zero address refused |
| **Solana** (dormant) | refused a *malformed* recipient — and nothing else | + **`IsOnCurve`**: base58 has no checksum here, and 1202 of 2466 single-char typos (48.7%) are provably keyless |

### The 2026-07-06 Go review backlog — triaged, 7 of 10 already dead

Re-verified against current code rather than the 10-day-old note: **7 of the 10 file:line citations were
stale.** #1 (revert unchecked) was closed by P0.5a, #2 (deposit watermark) by Phase 2, #3 (internal-key
auth) by P0.3. #5, #6 and #9's *code* lived in the TRC-20 transfer chain — **deleted here** (below) —
which closes them by absence. What survived, and was fixed:

- **#4 — no request body limit.** Mounted, but **not** `SecureRequestMiddleware`, which was written for
  this, has sat unmounted since, and would have been worth little: it tests `c.Request.ContentLength`,
  *a number the sender writes*. A chunked request declares `-1` and streams whatever it likes. That is
  Phase 3's `x-forwarded-for` lesson in a new costume. `http.MaxBytesReader` bounds the **read** instead.
  (Proven: the ContentLength approach fails the chunked test; MaxBytesReader passes it.)
- **#8 — negative amounts** on `POST /transactions`: `binding:"required"` rejects `0` and nothing else,
  so `-1000` became a `-1,000,000,000` sun withdrawal row.
- **The weakest address check in the repo** — `transaction_service.go`'s `len(addr)==34 && HasPrefix("T")`,
  weaker even than the one #5 complained about — now delegates to the checksum-verifying one.
- **The fake signing stubs are deleted.** `crypto.Sign` took a private key, **ignored it**, and returned
  `sha256(message)`; `crypto.GenerateAddress` returned sha256 of the private-key *string* dressed as an
  0x address; `HDWallet.SignBitcoin` signed Keccak256 with go-ethereum's Sign. Zero callers, all
  exported, all correctly shaped for the job they did not do. Deleted rather than annotated: the next
  person reaching for "sign a message" in that package must not find one that compiles.
- 🆕 **Admin alerts were being cancelled by the request that raised them** (in the backlog's "also noted"
  list; **live**, and worse than it reads). `AdminAlert` spawns `go rpcCall(c.Request.Context(), …)`, and
  net/http cancels that context the instant the handler returns — microseconds later. **This silently
  defeated Phase 3's whole ambiguous-broadcast design**: the single most important alert this service
  raises, *"a transfer was signed and we never learned whether it landed"*, is raised immediately before
  the handler answers, so it was the most reliably lost of all. Measured: **0/30 delivered before, 30/30
  after**.
- **EVM `chain_id` NULL** → `big.NewInt(0)` → now refused at config load, naming the row. ⚠️ The backlog
  called this "replay-able non-EIP-155 signing", which was true of older go-ethereum; **measured on
  v1.17.3: it panics** (`invalid chainID 0`). Real finding, wrong stated impact — the correction is in
  the code because the next person to read that backlog will believe it.
- **`native_smallest` on EVM** was a lower layer **inventing a zero** — finding #17's exact shape, which
  P0.7 spent a phase removing from .NET. int64 tops out at 9.22 **ETH**, an ordinary balance. Nothing
  reads the field and EVM is dormant, so it is now loud and honestly described rather than rewritten; the
  real fix is the int64→big.Int rework that gates EVM.

### The TRC-20 transfer chain is deleted

`pkg/tron/usdt.go` in full, plus `BlockchainService.TransferUSDT`, `TransferService.TransferUSDT` and its
request/result types. Unreachable since the native-coin-only pivot — `/transfer/usdt` has answered **410
Gone** without touching any of it — and the deprecation note in `transfer_service.go` already said to
remove them "when the token path is dropped for good". Grepped across the whole monorepo (Go, .NET, TS,
SQL): every caller posts `/transfer/trx`. Three backlog findings die with it, and the signer becomes
single-purpose, which #18 requires — a signer that holds a transaction against a stated intent signs ONE
kind of transaction, so a second, unreachable caller that signs TriggerSmartContract is not something to
keep warm.

### 🚨 What adversarial review did to this phase — read this before skipping the pass

**Four reviewers. Three broke code that was finished, green, and already mutation-tested; the fourth found
five false claims in my own comments. Third phase in a row.**

- 🩸 **The expiration tripwire was calibrated to permit exactly what it exists to catch.** I set the
  ceiling at 120s "because 60 + 120 = the full 180s reservation". The migration that *defines* that
  reservation says, in as many words, that 180 is **three** 60s terms — reach the signer, expiration,
  inclusion — and adds *"it is a budget, not a budget with headroom; be honest about that before shaving
  it."* My arithmetic spent the inclusion term. The ceiling is **60s**. 🎯 *The number I needed was
  written down, in the file I was citing, in a sentence warning me not to do what I did.*
- 🩸 **And the check could not fail for its largest inputs.** `time.Duration(expiration-timestamp) *
  time.Millisecond` — Duration counts **nanoseconds**, so the multiply overflows and a window of 2^58 ms
  computes as **exactly 0s**. A reviewer got a real signature for a transaction broadcastable for ~9.1
  million years. The subtraction wraps on its own too (MaxInt64 − MinInt64 = −1). Unreachable through a
  real node — and the only guard on Phase 3's budget was unable to fail at its extremes.
- 🩸 **The allow-list checked only the top level while claiming to account for the whole transaction.**
  `Permission_id` — TRON's multisig selector, precisely "a field we do not encode that changes what the
  network executes" — walked into `contract[0]` and got a signature, digest unchanged.
- 🩸 **The checksum was an OPT-IN, not a gate.** `DecodeTronAddress` also took 41-hex, behind my comment
  *"hex has no room to hide a typo, so there is nothing to verify"* — which is backwards; hex has exactly
  as much room, which is **why** base58 carries a checksum. Measured: **0 of 1938 base58 typos accepted,
  600 of 600 hex typos accepted.** *Validating the key is worthless if the caller can opt out* — the
  `?refresh=1` lesson in a new place. Two callers wanted different things: node replies legitimately
  speak hex, a caller's recipient does not. Split them.
- 🩸 **`EncodeTronAddress` scribbled four bytes past its argument.** `base58Check` said
  `append(data, checksum...)`, which writes **in place** when the caller's slice has spare capacity. A
  reviewer found it because it corrupted their own test data — **and I dismissed that as their bug**, ran
  an isolated test, watched it pass, and concluded my code was fine. It passed because our callers hand
  it a slice whose next four bytes are the checksum it writes back unchanged. **Saved by coincidence, and
  my "verification" only measured the coincidence.**
- 🩸 **My probe measured the validation ORDER and read acceptance into it.** I concluded java-tron
  "accepts an expiration 25 hours out" from a SIGERROR. A SIGERROR proves the signature was checked, not
  that the expiration was allowed — and java-tron caps expiration at head+24h. *A true measurement cited
  for the wrong proposition is still a wrong claim*: the conclusion survived, the evidence never
  supported it.
- 🩸 **"1 in 4 billion" was inverted.** I wrote that the old shape-only check let "roughly 1 in 4 billion
  mistyped addresses through". 2⁻³² is the residual false-accept rate **of the checksum I was adding** —
  the old check let through essentially **all** of them. I quoted the new code's strength as the old
  code's weakness, in the comment explaining why the change was needed.
- ⚠️ Also false, each contradicted by code beside it: *"each of these silently becomes the zero address"*
  (`0x123` becomes `0x…0123` — and it is the one case the zero-check would **not** have caught); *"this
  changes nothing for every other caller"* about `UseNumber` (`blockResponse.Transactions` is `[]any`);
  the detached alert's *"bounds the whole call"* (the client's own 5s timeout always fires first).
  **P0.7's lesson for the third time: reviewers who cannot break the code still find real defects in what
  it says about itself.**
- 🎯 **What they could NOT break is worth as much as what they could.** No path signs anything but
  `H(our_encoding(owner, to, amount))` with all three checked against the intent; no type confusion across
  15 fields × 8 hostile types; no validation bypass to any signer; `appendVarint` byte-identical to
  `protobuf/encoding/protowire` including 10-byte varints; `DecodeTronAddress` panic-free over 272,902
  fuzz executions; the goldens externally anchored rather than circular.

### Verified

- `go build`, `go vet` clean; the whole suite green (`pkg/tron`, chain, handlers, middleware, service).
- 🔬 **The goldens are real Nile transactions**, not fixtures our encoder produced — that would only prove
  the encoder equals itself (Phase 0's lesson). `TestEncoderReproducesRealNodeBodies` holds our
  serialisation against bodies java-tron built, byte for byte, in both address spellings.
- 🔬 **Mutation-tested twice: 14/14 then 10/10 caught, zero survivors.** The second pass restored every
  defect the reviewers proved and confirmed the new tests see it. Three mutations survived its first run —
  each a real test gap (TRON's burn address untested in `pkg/tron`, the `base58Check` aliasing untested at
  all, EIP-55's bare form uncovered) — and "did not compile" was **never** counted as caught.
- 🩸 **The fake node was more permissive than any real one** — it answered a fabricated txID beside
  `raw_data: {"expiration": …}`: no contract, no addresses, no relationship between hash and body, and
  the old signer signed it happily. Phase 2's lesson exactly. It now builds coherent transactions.
- 🩸 **The live probe caught what no unit test could:** the first `maxExpirationWindow` was measured
  against **our own clock**, and this machine is **154 seconds behind the chain** (the head block, ≤3s
  old, read 152.2s ahead of `time.Now()`). It refused every honest transfer on the first real run. A
  control that depends on the signer's clock being right fails on any box with drifting NTP — and it
  fails closed on **honest** traffic. The goldens could never have shown it; they froze a 57s window.
- 🎯 **The node builds `expiration` from the REFERENCE BLOCK**, not from `timestamp`: two builds 1.5s
  apart returned the *same* expiration, and consecutive ones stepped by exactly 3000 ms — the block clock,
  visible in the data. So the window is `60_000 −` the head block's age, landing in (57_000, 60_000].
  That is why 60s is a ceiling an honest node cannot exceed, rather than a number chosen by taste.
- ⚠️ **Two of my own probes were void, and said so:** one control hit `DUP_TRANSACTION_ERROR` because the
  node had cached the transaction from the previous probe; one "✅ refused" was the signer rejecting a
  reply with **no raw_data at all**, because the node had declined to build the hostile transaction — a
  green tick for the wrong reason, proving only that the probe could not tell the two worlds apart.

### ⬜ Deliberately NOT closed here

- **The int64→big.Int rework for 18dp chains.** The *gate* is fail-closed and stays: `/transfer/trx`
  refuses an `amount_smallest` past int64 rather than truncating, and `chains.chain_id` is now checked at
  load. The rework itself (`long`→`numeric`/BigInteger across .NET, plus `total_collected`) is the
  separately scoped GATE before EVM/Solana activation — starting it inside a signer-hardening phase is how
  a phase stops ending.
- **EVM per-wallet nonce serialisation** (`evm_adapter.go`) — dormant, and it belongs with the activation
  work rather than with the signer.
- **`Confirmations()` ignoring `receipt.Status`** — dormant AND uncalled; `TransactionOutcome`, which
  `/tx-outcome` actually uses, already checks Status. Deleting it from the `Adapter` interface is probably
  better than fixing it.
- **Secrets zeroisation beyond the signer** (backlog #10) — `SignTransaction` wipes the key bytes it
  handles; the mnemonic/seed/hex strings live on as immutable Go strings and need a `[]byte` rewrite. That
  belongs to the key-isolation goal (Phase 5), not here.


### 📋 The deferred backlog — everything knowingly left open, in one place

**The audit is closed, so this table is now the whole of what is knowingly open on the money paths.**
None of it belongs to a phase; it is here so none of it survives only in a commit message. Each was a
deliberate call, not an oversight. Nothing below is a regression — every item is either pre-existing, a
product decision, or work that is properly scoped elsewhere.

| Item | Why it was left | Whose |
|---|---|---|
| **Cross-path staleness** — a withdrawal racing a **ticket purchase** can still both read one stale balance. The ticket path debits the same wallet and writes its `transactions` row *after* the transfer, so it cannot act as a reservation. | Pre-existing, not worsened, nothing stolen (one transfer just fails on-chain). Fixing it = a real reservation for the ticket path = the confirming-lifecycle item below. | 📣 **Ramin (product)** |
| **Confirming lifecycle for the remaining money paths** — ticket purchase and refund (and withdrawal) book on a plain 2xx. A **reverted withdrawal therefore stays `'completed'` forever** with a `balance_after` that never happened, because `ListPending` only revisits `'pending'`. | A ticket would appear ~1 min after payment and the README/landing sell **"Instant"**. That is a product trade, not an engineering one. | 📣 **Ramin (product)** |
| **`?refresh=1` amplification on `/api/balance` + `/api/trx-transactions`** — both skip the cache on an **unvalidated** address (and `/api/balance` lets the caller invent `token`), so each request buys an upstream call to the signer. | Both are login-gated and now rate-limited at the proxy, so the cost is bounded. Fixing properly = validate the address belongs to the caller, which changes behaviour for any caller passing someone else's address. Not to be done blind. | code |
| **Orphaned claims** — a crash/deploy between claim and settle leaves a `'pending'` row with a NULL hash. The *reservation* self-releases at 180s (correct), but the row lingers in the user's history and raises no alert. | Safe direction, and visible: `pending_tx` already renders as an info alert (*"normal unless it stays stuck"*). A reaper is its own small piece of work. | code |
| **The webapp has no test runner** (only `lint` + `i18n:check`), so the `#24` cache bound has **no committed regression guard**. The Go and DB halves do. | Adding a test framework to the webapp is a real decision with deploy weight (`npm ci` installs devDeps), not a drive-by inside a security phase. | 📣 **Ramin** |
| **A sub-~3 TRX in-flight prize can still be swept** (1-winner lottery) — a broadcast-but-unmined prize has no claim row, so reservation=0 and only the ceiling protects it. | Pre-existing; P0.7 neither introduced nor worsened it. So "never sweeps money owed" means "never, above a few TRX". | code |
| **Auto-clear a DROPPED payout** (P0.5b left it a 30-min crit alert) — needs the tx's own `expiration` captured at broadcast. | From a hash alone, "never mined" ≡ "not mined yet". 🎯 **Phase 3 found the missing primitive**: TRON's `expiration` is exactly that clock, and `wallet/createtransaction` returns it. | code |
| ✅ ~~**Free hygiene:** `anon`/`authenticated` still hold **TRUNCATE**~~ — **CLOSED 2026-07-17** (`20260717160000`). ⚠️ **This row understated it twice.** It said *"on `lotteries`"*: measured, it was **47 of the 48 tables in `public`**, and TRIGGER + REFERENCES with it. And "a REVOKE is free" was **half a fix** — `pg_default_acl` carried `anon=arwdDxtm/postgres`, so **every new table would have been re-granted TRUNCATE at CREATE time** and the next migration would have silently undone it. Both halves shipped: the revoke, and `ALTER DEFAULT PRIVILEGES`. Proven by creating a table in a rolled-back probe — it comes out with TRUNCATE/TRIGGER/REFERENCES **false** while SELECT/INSERT stay **true** (the control: the probe discriminates rather than reporting false for everything). 🎯 *"Free" hid a scope error and an expiry date; measuring cost one query.* ⬜ Residual: `m` (MAINTAIN) is still in the default for anon/authenticated — same class, no client can use it, not removed because it was outside the approved scope. | — | ✅ done |
| 🆕 **The `long` → `BigInteger` rework for 18-decimal chains** (ETH/BNB/POL). The **gate** is fail-closed and shipped: `/transfer/trx` refuses an `amount_smallest` past int64 rather than truncating, and `chains.chain_id` is checked at load. | The rework itself spans .NET (`long`→`numeric`/BigInteger, plus `total_collected`) and is the **separately scoped GATE before EVM/Solana activation**. Starting it inside a signer-hardening phase is how a phase stops ending. ⚠️ It is a **prerequisite for waking any 18dp chain**, together with Phase 3's `unsupported_network` gate. | code |
| 🆕 **EVM per-wallet nonce serialisation** — concurrent sends from one wallet call `PendingNonceAt` with no lock and collide. | Dormant (EVM double-gated off), and it belongs with the activation work rather than with the signer. | code |
| 🆕 **`Confirmations()` ignores `receipt.Status`** on EVM — a reverted tx reads as confirmed. | Dormant **and uncalled**: it is on the `Adapter` interface with zero call sites, and `TransactionOutcome` — which `/tx-outcome` actually uses — already checks Status. **Deleting it from the interface is probably better than fixing it.** | code |
| 🆕 **Secrets zeroisation beyond the signer** (2026-07-06 review #10) — `SignTransaction` wipes the key bytes it handles, but the decrypted mnemonic/seed/private-key hex linger as immutable Go strings. | Needs a `[]byte` rewrite of `GetPrivateKey` and its callers, and it belongs to the key-isolation goal (**Phase 5**), where the right answer may be "the box never holds the key at all" rather than "wipe it faster". | code |
| 🆕 **`native_smallest` is a lie on 18-decimal EVM chains** — int64 tops out at 9.22 **ETH**, so a larger balance reports **0**. Now logged loudly and honestly documented rather than silently invented. | Nothing reads the field (grepped: no reader in the webapp or .NET) and EVM is dormant. The real fix is the `BigInteger` rework above. It is finding **#17's shape** — a lower layer inventing a number — which P0.7 spent a phase removing from .NET. | code |

---

## 🎯 Phase 5 — move signing off the box  ·  size **L**  ·  **IN PROGRESS — the last phase, and the actual goal**

> ⚠️ **Renamed 2026-07-17, from "the watch-only box".** The old name described a design that cannot exist
> here — see the correction box below. Step 1 of the corrected phase is **done and deployed inert**.

Everything above is hygiene. **P0 through P4 did not touch the key-isolation goal at all: root on the box
still drains everything.** This is Ramin's #1 security objective, in his own words:

> *"اگر هکر تونست به سرور نفوذ کنه به هیچ عنوان نتونه به کلید خصوصی ولت‌ها دسترسی داشته باشه… امنیت
> سوپابیس رو خودم تضمین میکنم ولی سرور رو نمیتونم."*

Threat model: **the attacker has root on the OVH box.** Supabase is trusted; anything reachable *from* the
box is in scope.

> ## 🚨 2026-07-17 — THE PREMISE BELOW WAS WRONG. Read this before anything else in this section.
>
> Everything this section used to say about an **xpub** and a **watch-only box** described an
> architecture **this project does not have**. Verified two ways before touching code:
>
> - **On the box:** `crypto-wallet-service/config.yaml` has exactly three keys under `encryption:` —
>   `source`, `key`, `mnemonic_passphrase`. **There is no `mnemonic:`.** And there is no field to read
>   one into: `config.SecurityConfig` has no such member (`internal/config/config.go`).
> - **On the live database:** 16 wallets, **16 distinct `encrypted_seed` values**.
>
> **The real architecture: every wallet generates its own 12-word mnemonic** at creation
> (`tron.GenerateMnemonic()` in all three paths — `CreateWallet`, `GenerateLotteryWallet`,
> `ImportWallet`), AES-256-GCM-encrypts it under one shared `encryption.key`, and stores it in
> `wallets.encrypted_seed`. **The mnemonics live in Supabase. What the box holds is the key that
> opens them.** `hd_index` is a global counter, so each of the 16 trees uses exactly one index — it
> is vestigial, not a shared tree.
>
> **What that invalidates:**
> 1. **"Give the box the xpub only" is incoherent.** There are 16 independent trees; there is no
>    single xpub, and one xpub per wallet would live in the same table the box already reads.
> 2. **P1a — "derive deposit addresses from the xpub so deposits keep working" — is a NO-OP.**
>    `wallets.deposit_address` is a plain `varchar NOT NULL` column. Nothing derives an address at
>    read time. **Deposits already work with zero key material**, and did before this phase existed.
>    The one piece the old plan called "genuinely independent and shippable" had nothing to ship.
> 3. **The threat is unchanged and real**, only the mechanism differs: root reads `encryption.key`
>    from a file, reads the 16 `encrypted_seed` rows with the DB credentials sitting beside it,
>    decrypts all 16, drains everything.
>
> 🎯 **And the correction was already in the repo.** `.lotto_context.md` has said *"هر ولت
> mnemonicِ خودش را دارد"* — each wallet has its own mnemonic — since the `c35b099` session. The plan
> for the final phase of the project's #1 security goal contradicted a fact its own context file had
> already written down, and three memory notes repeated the wrong version until someone read the
> config. **A premise inherited across sessions is not evidence. `grep` the struct.**
>
> **What follows is the corrected phase.**

> ### ⚠️ Read this before opening [[wallet-key-isolation-plan]] — the numbering collides
>
> **"Phase 5" here is that note's "P1", and nothing else.** The key-isolation plan has its own P0…P7:
>
> | this file | that note | state |
> |---|---|---|
> | — | **P0** emergency hygiene | ✅ code done (`c35b099`) · 📣 Ramin owes the restart + 2 dashboard rotations |
> | **Phase 5** | **P1** watch-only box | 🎯 **this** |
> | — | P2 signer off the box · P3 least-privilege DB · P4 policy engine · P5 hot/cold · P6 detection · P7 prove it | later |
>
> A fresh session that opens that note and starts at *its* P0 is doing already-finished work.

**⚠️ The trap, already paid for once:** moving the key into **Supabase Vault achieves nothing**. The box
holds the service-role key in three files plus the pooler password, so it reads the Vault itself — and it
must hold the key in RAM to sign regardless. Verified live in session 138. The **watch-only split is the
real fix**; everything short of "the box possesses neither a key that signs nor a credential that makes
something else sign arbitrarily" is theatre.

**The honest ceiling, worth saying out loud before starting:** while a hot wallet exists, a root attacker
can always *initiate policy-legal* moves. Zero is not reachable. **Bounded** is: cap the hot float, make
every signature attributable, alert. That is what P2–P5 of that note are for; Phase 5 is the step that
kills the two paths worth the most (a key on disk, and a key in RAM).

**Mostly infrastructure, but the code half is ours.** [[wallet-key-isolation-plan]] holds the live facts —
re-verify them before acting, since the code has moved twice since they were pinned.

### 🩸 Phase 5 is NOT independently shippable — read this before writing any of it

**The one thing the old plan got right, and it survives the correction:** the box is what signs every
payment this platform makes. Take `encryption.key` away with nowhere else to sign and the platform still
takes deposits (`deposit_address` is a stored column — no key needed) and **cannot pay a single prize,
fee, refund or withdrawal**.

Verified by grep, 2026-07-17 — seven callers reach `/transfer/trx`, and it needs `GetPrivateKey`:

| caller | what stops |
|---|---|
| `DrawService.cs` (×3) | prize payouts, platform fee, creator fee |
| `RefundService.cs` | refunds |
| `AdminFinanceService.cs` | treasury sweeps |
| `TicketPaymentHandler.cs` | ticket purchases |
| `CreatorPlanPaymentHandler.cs` · `CreatorInvitePaymentHandler.cs` | creator plans + paid invites |
| `webapp/app/api/withdraw/route.ts` | user withdrawals |

[[wallet-key-isolation-plan]] calls P1 *"highest value-to-effort in the whole plan — do it before
anything else architectural"*. That hides the sequencing: **P1 takes the ability to sign away, and P2 is
what gives it back somewhere Ramin trusts.** They are one deployable unit, not two phases you can land a
week apart. ⚠️ That note's P0–P7 are **also written against the xpub premise** and are wrong wherever they
lean on it — read the 2026-07-17 box above before following any of it.

🎯 **The corrected decomposition** — ⚠️ the "P1a / P1b" split below the fold is superseded; P1a was a
no-op (see the 2026-07-17 box above). What is actually true:

**There is no partial credit, and that is the whole difficulty.** The box must not be able to decrypt
seeds ⇒ it must not hold `encryption.key` ⇒ **signing must move off the box entirely**: the signer reads
`encrypted_seed` itself, decrypts, derives, signs, broadcasts. Anything that hands a key *back* to the box
is theatre, and so is anything that lets the box *ask* for a key.

- ✅ **Step 1 — reproduce the derivation inside Supabase, and prove it. DONE 2026-07-17.**
  `supabase/functions/wallet-signer` (Deno) re-implements Argon2id → AES-256-GCM → BIP39 → BIP32 →
  keccak → Base58Check. **Proven 16/16 against the live wallets**, deployed **inert** (`verify` only;
  `sign` returns 501). This is the step the old plan lacked: it de-risks the architecture before anything
  depends on it. Details + measurements below.
- 🔄 **Step 2 — the signer itself. THE CRYPTO CORE IS DONE AND PROVEN; the node I/O is not.**
  `supabase/functions/tron_tx.ts` ports Phase 4's design: the intent yardstick, the allow-list at
  **every** level, the 60s expiration tripwire, our own protobuf re-serialisation, our own digest,
  recoverable secp256k1 signing. **60/60 selftest** + **15/15 sign checks**. Details below.
  - ⬜ **Still missing, and it is I/O rather than crypto:** calling `/wallet/createtransaction` to
    build the body, and `/wallet/broadcasttransaction` to send it. Deliberate — a broadcast moves
    real money, so it belongs with Step 4's "prove a real payout", not with a signer nothing calls.
  - ✅ **The live node's reply was probed anyway (2026-07-17), because the goldens are *mined*
    transactions and the signer will be fed *build* replies.** `/wallet/createtransaction` returns
    `raw_data` with exactly the five allowed fields (and contract/parameter/value with exactly
    theirs) for **both** `visible:true` (base58) and `visible:false` (41-hex); windows measured
    57398 / 58246 ms; `txID == sha256(raw_data_hex)`. **So the allow-list does not over-refuse real
    traffic** — which is the failure mode a fail-closed allow-list actually has.
- ⬜ **Step 3 — the box's credential must stop being able to sign-by-proxy.** ⚠️ **The old plan
  sequenced this LAST (as "P3"); it is load-bearing for Step 2's value.** A signer that signs whatever
  it is asked, reachable with a credential the box holds, is **a signing oracle — strictly worse than
  today**, because it adds an attack path without removing one.
  🚨 **AUDITED 2026-07-17 (Ramin then paused Phase 5). It is far bigger than "revoke a grant" — see
  the Step 3 audit below before planning it.** The headline: **`postgres` OWNS every table, so a
  REVOKE against the box is theatre.**
- ⬜ **Step 4 — route the seven callers, prove a real payout on Nile, and only THEN remove
  `encryption.key` from the box.** The order is not negotiable. Removing it first is a self-inflicted
  outage on every money path at once.

### 🔬 What Step 1 measured — numbers, not estimates

| | |
|---|---|
| **Derivation correctness** | **16/16** live wallets re-derived byte-identically inside Supabase |
| **Argon2id (t=1, m=64 MiB, p=4) cost** | **~977 ms of CPU per wallet** in a Deno Edge Function |
| **Edge Function CPU ceiling** | **~2 s.** Verifying 16 in one call → `WORKER_RESOURCE_LIMIT` after ~3 s; even `t=2` on **one** wallet dies |
| **Headroom for Step 2** | **~1 s.** The signer must build, verify, serialise, sign and broadcast in what is left after Argon2id |

🚩 **That last row shaped Step 2 — and Step 2 then ANSWERED it. ✅ The Edge Function fits.** Measured
2026-07-17: **signing costs 5 ms** (derive ~980 ms + sign 5 ms ≈ 1 s of the ~2 s budget), and the two
remaining pieces are network I/O, which costs wall-clock rather than CPU. So the fallbacks the row
warned about — a cheaper KDF (a re-encryption migration) or a signer that is not an Edge Function —
**are not needed.** The question is closed with a number.

### 🔬 What Step 2 measured — the signer, graded by the network

| check | result |
|---|---|
| Our protobuf == the node's own `raw_data_hex`, byte-for-byte | **11/11** chain transactions |
| sha256(our protobuf) == the **txID the chain recorded in a block** | **11/11** |
| `verifyAndHashRawData` reproduces the chain's txID from the honest body | **11/11** |
| Hostile bodies + address gate refused (with an honest-accept control) | **27/27** |
| ⭐ **Our signature == the signature the network already accepted** | **5/5** goldens, 3 wallets, both recovery bits |
| Signature recovers the owning wallet | 5/5 |
| Cost | derive ~980 ms · **sign 5 ms** |

⭐ **The signature row is the strongest evidence in this whole phase.** btcec (Go) and @noble (Deno)
both use RFC6979 deterministic nonces, so the same digest and key must produce the same bytes — and
they do, for transactions TRON validated into blocks. **The network has already voted on our signer's
output.** No broadcast, no money, no fixture we authored.

🔬 **The int32 hazard was measured, not asserted.** JS `>>` is int32, and every raw_data carries a
~1.78e12 millisecond timestamp: in Node 22, `1784276455422 >> 7` is **14570527** rather than
13939659807, and a naive transcription of Go's varint loop reproduces **0/11** of the bodies the
network executed where the shipped BigInt version reproduces **11/11**. A transcription would have
failed *every* transfer — fail-closed, but an outage.

⚠️ **A deliberate Go/Deno divergence, stated rather than hidden:** `JSON.parse` **is** the lossy cast,
so Go's `json.Number` trick has no equivalent. `Number.isSafeInteger` is the honest bound — sound
(a value past 2^53 cannot round *down* into the safe range) but narrower than Go's int64: this signer
refuses above ~9.007e15 sun (~9 billion TRX). Far above any transfer here. **Refused, never truncated.**

**The goldens are real production values, which is the only reason 16/16 means anything.** Those 16
addresses were written by the *Go* implementation and are funded on Nile — an external arbiter, not a
fixture generated from the code under test (the Phase 1 lesson, applied). And the check was
**mutation-tested before being believed**: a build deriving at `index + 1` produced
`TMdWcYBGsHCTGPeDA1KabEqN581mtUHcXP` for a wallet stored as `TTxhHuvZSHWqmAxmimeLbCYJ1nMhk952E9` and was
caught (409); a build hex-decoding the encryption key was caught via the error branch. ⚠️ A third mutation
(`t=2`) was **void** — it died on `WORKER_RESOURCE_LIMIT` rather than reporting a decrypt failure, which
is the "did not compile is not a caught mutation" trap wearing a new costume. It is recorded as void, not
counted as a catch.

### 🚨 The Step 3 audit — why it stalled, and what it costs (2026-07-17)

**Ramin paused Phase 5 here.** Steps 1–2 are done, proven and inert; this is what Step 3 turned out to
be, measured against the live database so the next session does not re-derive it.

**1. All three tiers connect as `postgres`, and `postgres` OWNS every table.**

| | |
|---|---|
| Go wallet · .NET api · .NET worker | `Username=postgres.hqgpmgdfwzajmsgdoxab` — one pooler password, in files on the box |
| webapp | service-role (PostgREST) |
| `postgres` | `rolsuper=false` but **`rolbypassrls=true`**, `rolcreaterole=true`, and a **member of `service_role`** |
| owner of `platform_settings`, `platform_wallets`, `withdrawal_requests`, `wallets`, `transactions`, `lotteries` | **`postgres`** |
| `service_role` → `vault.decrypted_secrets` | **SELECT = true** (so Vault is not a boundary from either credential) |

🩸 **THE BLOCKER: revoking anything from `postgres` is theatre.** An owner holds implicit rights and can
re-grant itself in one statement. So **Step 3 cannot begin with a REVOKE** — it must begin by giving each
tier a role that is *neither* `postgres` *nor* an owner. That is a migration across four processes (Go,
api, worker, webapp), and until it lands, every grant-level control in this phase is decorative.

**2. A concrete drain that survives Steps 1, 2 AND 4 — verified, not theorised.**

`cold_wallet_address` (`TC3qzZZdiBtZ4XHH3va8BE663nCmaEVF4G`) lives in **`platform_settings`**, which the
box can UPDATE, and `auto_sweep_enabled` is **`true`**. So:

> root reads the pooler password → `UPDATE platform_settings SET value = '"<attacker>"' WHERE key =
> 'cold_wallet_address'` → auto-sweep runs → **the treasury pays the attacker, and every signature is
> valid.** A perfect signer signs it happily.

⚠️ **Not a new hole, and worth stating plainly rather than inflating** (the audit's recurring sin): today
root already holds `encryption.key` and can sign anything, so this path buys an attacker nothing extra.
It matters because it is the path that **remains after the key leaves the box** — i.e. it is a finding
about *the fix*, not about production. 🎯 **[[treasury-exit-is-sweep-only]] is only a control if the
registered address is somewhere the box cannot write.** Today it is not.

**3. The policy engine's inputs are all the box's to write.** `withdrawal_requests`, `lotteries`,
`wallets`, `transactions`, `platform_settings` — INSERT and UPDATE, all true. A policy engine that
re-derives "the truth" from these tables is checking the attacker's own writing. The only inputs a
compromised box cannot forge are **the chain itself**, **an Edge Function secret** (env, unreachable from
the DB), and **a second factor**. Anything else is decoration.

**4. Steps 3 and 4 are mutually entangled, which is why neither is "next".**
- Step 3 only *matters* after Step 4: while `encryption.key` is in `config.yaml`, root skips the signer
  and signs directly, so no policy binds it.
- Step 4 without Step 3 is the **signing oracle**.
⇒ They land as **one cutover**: policy engine + de-privileged roles + cold address out of reach + callers
routed + key removed. Stageable, but not landable in pieces.

**5. The honest ceiling, restated with evidence behind it.** Even done perfectly, the box orchestrates
payouts, so root can always initiate **policy-legal** moves. Phase 5's real wins are therefore: the key
is no longer *on* the box (root cannot drain instantly, or offline), the treasury destination is out of
the box's reach, per-hour/day caps bound the loss, and every signature is attributable and alertable.
**Zero is not reachable. Bounded is.** That was true in the original plan and the audit confirms it.

### Prerequisites, honestly

- **Nothing in Phases 0–4 blocks it.** Phase 5 does not need the deploy to land first, though the plan
  wants a quiet platform, so pairing it with the deploy is natural.
- ⚠️ **[[clean-slate-relaunch-plan]] must come first if wallets are being regenerated at all** — key
  rotation orphans wallets, and that plan wipes dev data *before* rotating. **Never after mainnet.**
- 📣 **Ramin's two dashboard rotations** (pooler password, service-role key) belong to the key-isolation
  P0 and are still owed. They do not block the code, but P3 of that note (taking service-role away from
  the box) is meaningless until the service-role key is one he trusts.

---

## Suggested order, and why

1. ✅ ~~**Phase 0 (headers + Go bump)**~~ — **done 2026-07-17, awaiting deploy.** The estimate held, but the
   value did not land where the checklist expected: the headers were the easy part, and the item worth the
   phase was a cdnjs `<script>` nobody had listed.
2. ✅ ~~**Phase 1 (#20)**~~ — **done 2026-07-17, awaiting the same deploy.** Ran past "half a day" because
   the durable half went in too — correctly, since the 3-draw database made changing the verification
   contract free exactly once.
3. ✅ ~~**Phase 2 (deposits)**~~ — **done 2026-07-17, awaiting the same deploy.** Landed inside its estimate.
   The plan's shape held exactly — watermark, persisted, block time, hash as the gate — but its *reasoning*
   was wrong in one load-bearing place: the gate already existed in the database, which inverted the hazard
   from "a re-scan double-credits" to "a settled deposit livelocks the cursor". The half-day that would have
   gone into building a second unique index went into asking the database first.
4. ✅ ~~**Phase 3 (withdraw + `:3001`)**~~ — **done 2026-07-17, awaiting the same deploy.** Closed the **last
   HIGH** and the unauthenticated OOM. #11's fix was indeed a port of P0.6 rather than an invention, and the
   estimate held — but the plan's framing was too small in two ways worth carrying forward. It called #11 a
   missing *lock*; a lock alone would not have fixed anything (the loser wakes and re-reads the same stale
   balance), because what had to change was the **question**, not the ordering. And it scoped #24 to a
   *bound*; the bound was the easy half, while the item that actually protected the signer was deleting a
   `?refresh=1` bypass no plan mentioned and nothing had ever called. **Both halves of the phase were
   larger than "add the thing that is missing" and smaller than a redesign.**
5. ✅ ~~**Phase 4 (signer)**~~ — **done 2026-07-17, awaiting the same deploy. The audit is closed.** The
   estimate held, and the plan's framing was wrong in the most useful way yet: it asked for a hash check
   (*does txID hash raw_data_hex*) against two fields the network turns out not to read. Probing the node
   before writing the fix is what turned this from a checksum into a signer that verifies what it signs.
   The 18dp gate stayed a gate — the `long`→BigInteger rework is still ahead of EVM/Solana, and Phase 3's
   `unsupported_network` gate is still what stands between a chain activation and a reopened #11.
6. 🎯 **Phase 5 (P1 watch-only)** — **START HERE.** The architectural goal, and now the only phase left.
   Everything before it was hygiene; this is the one Ramin actually asked for.

Phases 0–4 are independent of each other and of the mainnet test. Phase 5 wants a quiet platform.

**How to triage the next scanner report** (this cost real time, so it is written down):
```bash
go list -deps ./... | grep <pkg>          # is the vulnerable PACKAGE (not module) even in the build?
go mod why <pkg>                          # what drags it in?
govulncheck ./...                         # symbol-level: do we CALL it?  ⚠️ run on the OVH box — vuln.go.dev 403s from Iran
dotnet list package --vulnerable --include-transitive
npm audit --omit=dev                      # then `npm ls <pkg>` — a CLI in `dependencies` poisons the prod tree
```
