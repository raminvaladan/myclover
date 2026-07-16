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

1. **Phase 1 (#20)** — half a day, and it defends the provably-fair claim. Cheapest real win on the board.
2. **Phase 2 (deposits)** — the only open item that hurts a real user on an ordinary day.
3. **Phase 3 (withdraw + `:3001`)** — closes the last HIGH and the unauthenticated OOM.
4. **Phase 4 (signer)** — before EVM/Solana wake up.
5. **Phase 5 (P1)** — the architectural goal; start once the platform is quiet.

Phases 1–4 are independent of each other and of the mainnet test. Phase 5 wants a quiet platform.
