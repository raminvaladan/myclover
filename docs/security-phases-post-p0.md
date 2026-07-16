# Security phases after P0 — the remediation plan

**Status as of 2026-07-16:** P0 is **code-complete, pushed, and deployed** (`6542821`, live on OVH and
verified). This document phases everything the audit left open, plus the items found outside it.

Source of the findings: [`security-audit-2026-07-16.md`](security-audit-2026-07-16.md) (29 findings).
Already closed: #1–#14, #17, #21, #22, #23, #26, #27.
Still open: **#11, #15, #16, #18, #19, #20, #24, #25**, the P1–P3 key-isolation roadmap, and 10 findings
from the 2026-07-06 Go wallet review.

**Nothing in this document blocks the testnet E2E or the mainnet test.** The audit's own words for the
P0-adjacent set: *"before you advertise — not before the mainnet test."* The order below is therefore by
**who gets hurt, how often**, not by severity label.

---

## Phase 0 — supply chain + response headers  ·  size **S**  ·  ~half a day

Added 2026-07-16 after Ramin brought an **Aikido** scan (26 dependency CVEs, several "Critical"). I verified
every one against the real build. **The scan's headline is inverted:** none of the 26 is reachable, and the
only vulnerabilities our code actually calls are 3 that Aikido never reported.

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

### The work

1. **Security headers on nginx** (~1h, real, highest value here). CSP, HSTS (with `preload` only once you're
   sure), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`. ⚠️ CSP on a Next.js
   app needs care — inline styles/scripts and the nonce story will break things if rushed; stage it with
   `Content-Security-Policy-Report-Only` first. ⚠️ The nginx config is **server-only, not in the repo** — see
   [[production-server-launch]]; consider versioning it while in there.
2. **Bump the Go toolchain to ≥ 1.26.5 and rebuild** (~30m). This is the *only* change that closes a
   vulnerability we actually call. Nothing in the code changes.
3. **Bump `golang.org/x/net` 0.49.0 → 0.55.0 and `golang.org/x/crypto` 0.47.0 → 0.52.0** (~30m). Not because
   they're reachable — they aren't — but they're one-line bumps, they keep the scanner quiet, and
   reachability is not a permanent property (activating Solana/EVM changes the graph).
4. **Move `shadcn` to `devDependencies`** (~15m), then re-run `npm audit --omit=dev`.
5. **Mark the Aikido secret finding resolved** — code clean since `94c81c6`, value rotated 2026-07-16.
6. Re-run `govulncheck ./...` **on the box** afterwards to confirm zero reachable.

---

## Phase 1 — `#20`: bound *when*, not just *what*  ·  size **S**  ·  ~half a day

**Do this first.** It is the cheapest item on the list and the only open finding that silently breaks the
one claim the whole platform is built on.

#21 (shipped) bounds *what* a creator may write into `winners_config`. It does not bound *when*.
`CreateStep2JsonAsync` calls only `AssertOwnerAsync` — ownership, no status check — and the UPDATE at
`LotteryWriteService.cs:141-152` has **no status filter**. So a creator can rewrite `winner_count` 5 → 1 and
`winners_config` to 100%/1 place **during the sealed countdown**, after 200 people have bought tickets
against the advertised 5 prizes.

The reason it is worse than it sounds: neither field is in `draw_settings_snapshot`, so **the public
verifier stays green**. The draw remains "provably fair" while paying out something nobody agreed to.

- **Fix:** add the lifecycle guard to the step-2 write (`and status = 'draft'`, or whatever the real
  editable set is — read it, don't assume), in the same predicate as the ownership check so the two cannot
  drift apart. Same shape as P0.6's atomic claim.
- **Also decide:** should `winner_count` / `winners_config` join `draw_settings_snapshot`? If they had been
  in it, the verifier would have caught this on its own. That is the durable fix; the guard is the cheap one.
- **Check for pre-existing bad rows** before mainnet (cheap, and #21 only guards *new* writes):
  `select id, winners_config from lotteries where winners_config::text ~ '-';`
  Moot if the clean-slate relaunch wipes data first.

---

## Phase 2 — the deposit ledger (`#15` + `#16` + `#25`)  ·  size **M**  ·  ~1–2 days

**The only open item that hurts a real user on an ordinary day.** The audit is blunt: at ~200 users this is
*"the steady state, not a freak event."* It costs support pain and trust, not funds — which is exactly why it
is easy to keep postponing.

One unit, three faces:
- **#15 (HIGH)** — `workers.go:339`: the monitor advances its watermark **even for an address whose scan
  errored**. One TronGrid 429 ⇒ that deposit is skipped **forever**. It never appears in the books or the
  user's notifications.
- **#16** — `trx_transactions.go:137`: the deposit filter uses the **sender's** clock
  (`raw_data.timestamp`), not block time. It orders by one clock and filters by another, so a depositor whose
  wallet clock is 2 minutes slow is never credited.
- **#25** — `workers.go:287`: the watermark is **in-memory** with a fixed 1-hour lookback. Any outage longer
  than an hour silently loses every deposit in the window.

**Fix as one piece:** per-address watermark · persist it · use block time · make `tx_hash` the idempotency
gate so re-scanning is free and a failed address is simply retried instead of skipped.

> Note the shared root with P0.7's #17: **an error was being treated as a result.** #15 advances past a scan
> that never happened, the same way Go used to answer `200 {balance: 0}` for a read that never happened.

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

1. **Phase 0 (headers + Go bump)** — half a day of mostly config. Contains the only vulnerabilities our code
   actually calls, plus the missing security headers, and it clears the whole Aikido board.
2. **Phase 1 (#20)** — half a day, and it defends the provably-fair claim. Cheapest real code win.
3. **Phase 2 (deposits)** — the only open item that hurts a real user on an ordinary day.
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
