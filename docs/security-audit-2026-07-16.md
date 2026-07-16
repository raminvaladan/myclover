# MY CLOVER — Security Report

**Date:** 2026-07-16. **Method:** 17 agents across the Go wallet service, the .NET money paths, the
database, the webapp's privileged routes and the secret surface. Every finding was then handed to an
adversary agent whose job was to refute it; ~29 survived. Written for Ramin — plain English, outcomes
first. Everything below was read in the code, not inferred from docs or comments.

> ## ⚠️ Verified by hand against the LIVE database, not just claimed
>
> The three worst findings below are not analysis — they were **executed** against the production
> database on 2026-07-16, each inside a transaction that was rolled back. Impersonating an ordinary
> logged-in user with `set local role authenticated` + a `request.jwt.claims` sub — exactly what
> PostgREST gives any browser session:
>
> | Attack | Result |
> |---|---|
> | Creator rewrites their own lottery: `winners_percent=0`, `creator_fee_percent=100`, `platform_fee_percent=0`, `total_collected=999999` | **succeeded** |
> | User sets their own `role='admin'` and `points=999999` | **succeeded** |
> | User reads their own `wallets.encrypted_seed` (232 chars of ciphertext) + `hd_index` | **succeeded** |
>
> Live policy/grant state confirming it:
> - `lotteries_creator_update` — role `{public}`, USING/CHECK `creator_id = auth.uid()`, **no status
>   restriction**, alongside a blanket UPDATE grant on **all 51 columns** to `authenticated`.
> - `users_update_own` — same shape, **all 30 columns**.
> - `wallets_select_own` / `wallets_update_own` — same shape, **all 11 columns**.
>
> **The root cause in one line: RLS restricts which ROW, never which COLUMN.** Every
> "a user may edit their own profile" policy silently also grants that user every privileged column on
> that row — their role, their freeze, their points, their wallet's seed and deposit address.
>
> Nothing was changed by these tests. `anon` is not affected (the policy predicates need an
> `auth.uid()`); the exposed role is `authenticated`.

---

## 1. What can actually hurt you

**Start with the honest headline: your biggest problem today is not the private keys.** The keys are guarded well enough that an attacker needs a foothold on the box to reach them — but your *database* currently lets any ordinary logged-in user rewrite the columns that decide who gets paid. A creator can change their own lottery's payout split to "creator 100%, winners 0%" with a single HTTP request from a browser and take every buyer's money; any user can promote themselves to creator, switch off an admin's fund freeze, or double their own draw odds. That is a one-request, no-skill, self-serve theft, and it is live right now.

**The second thing is the one you are not expecting, and it is roughly as large: money vanishing with nobody attacking at all.** Your payout path records a prize as *paid* the moment TronGrid accepts the broadcast — not when it lands in a block — and then permanently locks the winner out of any retry; if that transaction is dropped (normal on a congested mainnet), the winner is never paid, the UI shows a hash that resolves to nothing, and the money gets swept into your own treasury. Separately, a network hiccup at the wrong moment makes the system either pay a winner twice or delete a buyer's tickets while keeping their coin, a double-clicked "Pay" button charges a buyer twice with no record of the second charge, and a single TronGrid rate-limit permanently loses a user's deposit from your books. None of these need an enemy — they need a bad afternoon on mainnet, which is exactly what a mainnet test is for finding.

**The third thing is the goal you actually asked about.** An attacker with root on the OVH box can currently move every wallet by reading a password that is printed in your source code — `lottery-internal-secret-2026` — and asking the signer nicely. They never need the keys at all. Fix that first, then the structural work below.

### Two things you believe that are not true

**Supabase Vault will not solve this.** I want to be direct because this would cost you weeks. The box holds your Supabase service-role key in three files plus the pooler password. Anything the box is allowed to read out of Vault, an attacker with root on the box reads out of Vault the same way, using the same credentials, from the same machine. And even if Vault were perfect, the signing process must hold the key in plain memory to produce a signature at all — root can read that memory. Vault moves the secret from one place root can read to another place root can read. It buys you nothing against your stated threat.

**Passkeys will not solve this either — but do them anyway, for a different reason.** Passkeys protect *your admin account* from phishing and password theft. That is real value and worth the afternoon it costs. But an attacker who already has root on the box does not log into your admin panel — they talk directly to the signer on localhost. Passkeys are a lock on the front door of a building the attacker is already standing inside.

**The honest ceiling.** As long as a hot wallet exists and your platform pays winners automatically, root on the box can always initiate a *policy-legal* move — because "pay this winner" is a legitimate action and the box is what decides who the winner is. You cannot reach zero. What you can reach is **bounded**: the box cannot sign (P1), a separate signer refuses anything outside policy (P2), the hot float is capped so the worst day costs you a known number (P3), and every signature is attributable and alerted within seconds (P4). That is the real target, and it is achievable.

---

## 2. Open findings

Merged across both audits. "Needs an attacker?" = whether someone has to be actively malicious for this to cost you money.

| # | Sev | What breaks | Where | Attacker? | Effort |
|---|-----|-------------|-------|-----------|--------|
| 1 | **CRITICAL** | Creator rewrites their own lottery's fee split to 100% creator / 0% winners via PostgREST and takes every buyer's stake. `valid_percents` still passes. Draw stays "provably fair" — the split is just stolen. Same policy also lets them rewrite `total_collected`, `ticket_price`, `status`. | `lotteries` RLS + column grants; read live at `DrawService.cs:611` | yes | S |
| 2 | **CRITICAL** ✅ FIXED | Prize recorded as **paid** on broadcast acceptance, not on-chain confirmation. Dropped/expired tx = winner never paid, `tx_hash` set, `paid_at` set, `confirmed_at=now()`. Retry gate at `DrawService.cs:820-823` sees the hash and returns `already_paid` **forever**; admin retry button can't see it either. ⚠️ **This row overstated the impact and the correction matters:** it claimed the residual sweep then moves the money to the platform treasury. **It does not.** `SweepResidualAsync`'s safety ceiling is `feeReserve × (winnerCount + 4)` with `feeReserve` = 0.5 TRX (`ChainGas.cs:59`), so an unpaid 100 TRX prize leaves ~100 TRX in the wallet → `sweepable ≈ 99.5` ≫ ceiling 2.5 → **SKIP** (the code comment says exactly this). The true impact is **stranded, not stolen** — which is what makes "alert and wait for a human" an acceptable answer for a dropped tx. | `DrawService.cs:865,876-900,820-823`; `blockchain_service.go:157` | no | L |
| 3 | **CRITICAL** ✅ FIXED (payout paths) | Broadcast error throws away the already-known txID, so an *ambiguous* result is reported as a *definite failure*. (a) Winner paid twice, lottery wallet drained below what it owes others. (b) Buyer's tickets deleted while their coin stayed in the lottery wallet — no ledger row, no refund path, money paid out to other players. **(a) is closed**: the hash now survives as `*tron.AmbiguousBroadcastError` → 202, and `RetryPendingPayoutsAsync` no longer releases a claim after the transfer left. **(b) — `TicketPaymentHandler` — is deliberately still open** and moves to P0.6: it books its side effect on any 2xx, so it must get a confirming lifecycle of its own before it may be shown an ambiguous answer. | `pkg/tron/client.go:68`; callers `DrawService.cs:349`, `TicketPaymentHandler.cs:117-207` | no | M |
| 4 | **HIGH** | `users.role` self-writable: any user PATCHes themselves to `creator` (free hosting, kills your revenue model) or `admin` (/admin entry). Combined with #1: any user → creator → takes 100% of their own lottery's pool. | `users` RLS; `AdminAccessService.cs:29` | yes | S |
| 5 | **HIGH** | `status` / `withdrawal_disabled` / `frozen_amount` self-writable: the account you just froze switches its own freeze off and withdraws. Your only fraud control, defeated by the person it targets. | `users` RLS; enforced only at `webapp/app/api/withdraw/route.ts:62-80` | yes | S |
| 6 | **HIGH** | `wallets` rows client-writable: user rewrites `deposit_address` → prize payouts sent out of custody to an attacker address, signed by the lottery escrow key. Also: duplicate addresses mis-credit a victim's deposit to the attacker; overwriting `encrypted_seed` strands funds forever. | `wallets` RLS; `DrawService.cs:299-320,419,669,744`, `RefundService.cs:207` | yes | S |
| 7 | **HIGH** | `wallets.encrypted_seed` + `hd_index` **readable by the wallet owner** over PostgREST. Ciphertext isn't spendable today — but your encryption key is leaked in git history at `e08999e` and unrotated. Harvested ciphertext can never be un-harvested. | `wallets` RLS | yes | S |
| 8 | **HIGH** | `users.points` self-writable and captured into `points_at_purchase` → exactly 2× draw weight, permanently baked into the sealed line, invisible to your public verifier. | `20260710140000_linear_weight_and_lock_points.sql:68` | yes | S |
| 9 | **HIGH** | The internal key is `lottery-internal-secret-2026`, hardcoded in 8 tracked files + git history, and still the live value. Anyone with any local foothold drains every wallet. Also: silently falls back to the published `dev-internal-key-change-in-production` when unset — and `config.example.yaml:63` documents a setting the code never reads, so the next clean deploy *arms this*. Also: `/transfer/trx` never checks the wallet belongs to the caller. | `middleware/auth.go:14-17`; `withdraw/route.ts:8` + 7 more; `handlers/transfer.go:83-161` | yes | S |
| 10 | **HIGH** | Unauthenticated `/api/lottery-detail?id=` does `select('*')` with the service-role key — leaking the secret `server_seed` from the moment of **seal**. Anyone computes the winners ~4 min before the Live Glass Draw reveals them. Retroactive: any mainnet draw run with this live is unprovable forever. | `webapp/app/api/lottery-detail/route.ts:17` | yes | S |
| 11 | **HIGH** | `/api/withdraw` is check-then-act with no lock. 10 parallel requests all read the same chain balance, all pass, all sign → an admin's 900 TRX freeze bypassed. Ledger rows record a balance history that never happened. No rate limit on :3001 at all. | `webapp/app/api/withdraw/route.ts:80` | yes | M |
| 12 | **HIGH** ✅ FIXED | Double-clicked Pay enqueues two identical jobs; both pass a non-atomic gate; buyer charged twice on-chain; the second charge produces **no** ledger row and no notification, and gets stranded in the lottery wallet. Fires on day one of the mainnet test. | `TicketPaymentHandler.cs:77,112-117` | no | S |
| 13 | **HIGH** ✅ FIXED | Ticket payment never re-checks lottery status at settlement. Pays into an already-refunded lottery (buyer never refunded, coin stranded) or a sealed one (buyer pays full price for zero chance, their money inflates the frozen winners' pool). | `TicketPaymentHandler.cs:71` | no | S |
| 14 | **HIGH** | **Any creator can seal ANY other creator's lottery.** Role checked, ownership never. One POST per lottery kills every active lottery on the platform; target-based buyers lose their refund right and are force-drawn on a fraction of the pool. Irreversible. | `LotteryController.cs:186-194` | yes | S |
| 15 | **HIGH** | Deposit monitor advances its watermark even for addresses whose scan **errored** → that deposit is skipped forever. One TronGrid 429 = a user's real deposit never appears in your books or their notifications. At ~200 users this is the steady state, not a freak event. | `internal/service/workers.go:339` | no | M |
| 16 | **MEDIUM** | Deposit filter uses the **sender's** clock (`raw_data.timestamp`), not block time — a depositor whose wallet clock is 2 min slow is never credited. Orders by one clock, filters by another. | `internal/service/trx_transactions.go:137` | no | S |
| 17 | **MEDIUM** | Balance read errors are reported as **HTTP 200, balance 0**. The "chain unreachable" gate protecting platform-wallet deletion therefore never fires → an admin deletes a wallet holding 5,000 TRX during a TronGrid blip. Also writes phantom `network_fee` rows up to 50 TRX. | `tron_adapter.go:55`; `handlers/wallet.go:202`; `WalletServiceClient.cs:174-191` | no | S |
| 18 | **MEDIUM** | Signer signs the txID **the node hands back**, without checking it hashes the raw_data being broadcast. Verified empirically: it signed "pay 5000 to attacker" while raw_data said "pay 5 to winner". Breaks the core custodial rule. Needs TronGrid/TLS/config compromise — not user-reachable. | `pkg/tron/usdt.go:155` | yes | S |
| 19 | **MEDIUM** | `/transfer/trx` never validates `to_address`. On EVM, `common.HexToAddress` silently coerces garbage → treasury sweep burned at `0x0`, real tx hash, "successful sweep" in the ledger. **Dormant today** (EVM double-gated off) — but activation is one DB update + one env var. | `evm_adapter.go:257`; `handlers/transfer.go:83-133` | no | S |
| 20 | **MEDIUM** | Step-2 PATCH has no lifecycle guard: creator rewrites `winner_count` 5→1 and `winners_config` to 100%/1 place **during the sealed countdown**. Those two fields aren't in `draw_settings_snapshot`, so the verifier stays green. 200 buyers' 5 advertised prizes become 1. | `LotteryWriteService.cs:152` | yes | S |
| 21 | **MEDIUM** | `winners_config` accepts out-of-range percents (only sum==100 + monotonic checked). `[{1:200},{2:-100}]` passes → prize = 160% of pool, unpayable forever; lottery marked `completed`; admin retry fails on every press. Entire pot stranded, looks exactly like an exit scam. | `LotteryWriteService.cs:613` | yes | S |
| 22 | **MEDIUM** | Residual sweep reserves pending **prize** claims but not pending **fee** claims → a creator fee that failed to pay is swept into your platform treasury while their claim retries forever every 60s. | `DrawService.cs:935` | no | S |
| 23 | **MEDIUM** ✅ FIXED (race) | Same double-enqueue race on `/creator/invites/{id}/pay` — invitee pays the inviter twice for one invite, second payment has no ledger row. Invite prices are uncapped. The race is closed by the same atomic claim (and creator PLAN payments, which the audit missed, had it too and are fixed with it). ⬜ **The uncapped price is NOT fixed** — that is send-invite validation, not atomicity, and belongs with P0.7. | `CreatorInviteService.cs:226`; `CreatorInvitePaymentHandler.cs:49-84` | no | S |
| 24 | **MEDIUM** | Unauthenticated `/api/lottery-wallet?address=` accepts any string as a cache key into a Map that is **never pruned** → web tier OOM/restart loop, and ~2 amplified calls per request onto the **key-holding signer** (the one process that must stay responsive during a draw). No rate limit exists on :3001. | `webapp/app/api/lottery-wallet/route.ts:160`; `lib/ttl-cache.ts:24` | yes | S |
| 25 | **LOW** | Deposit watermark is in-memory with a fixed 1-hour lookback → any outage >1h silently loses every deposit in that window from your books. | `internal/service/workers.go:287` | no | S |
| 26 | **LOW** | Any user can forge `withdrawal_requests` rows → your admin finance dashboard's money totals are attacker-controlled fiction. Not a payout path; nothing consumes the table. | `withdrawal_requests` RLS; `webapp/lib/admin/finance.ts:359` | yes | S |
| 27 | **LOW** | Live TronGrid key `035e88c1-…` hardcoded in tracked source and **actually in use** (`TRON_PRO_API_KEY` is unset). Someone burns it → lottery pages show 0 prize pools, and the wallet service's reads/broadcasts degrade at the same time. | `webapp/app/api/lottery-wallet/route.ts:10` | yes | S |

**Root cause behind #1, #4–#8, #26 — worth saying once:** these base money tables (`users`, `wallets`, `lotteries`, `withdrawal_requests`) were created outside your migration history, which is why no migration defines them. They carry blanket table-level UPDATE grants to `anon`/`authenticated`, with RLS policies that only scope *which row*. **RLS restricts which row, never which column.** So every "user can edit their own profile" policy silently hands the user every privileged column on that row — their role, their freeze, their points, their wallet's seed. One revoke fixes seven findings.

---

## 3. The plan

### P0 — Blocks mainnet
**Goal:** no user can steal money with a browser, and no ordinary failure silently loses it.

**Closes:** #1–#14, #17, #21, #22, #27.
**Effort:** ~3–5 focused days. Most of it is small; #2 is the one real chunk of work.

Do it in this order:

1. **The revoke (half a day, closes #1, #4–#8, #26).** `REVOKE UPDATE ON users, wallets, lotteries, withdrawal_requests FROM anon, authenticated`, then re-grant only genuinely self-editable presentation columns (`display_name`, `bio`, `avatar_url`, `country`, `username`; for lotteries: `title`, `description`, `image_url`). `REVOKE SELECT ON wallets` and expose `deposit_address`/`network`/`is_active` through a view that cannot project `encrypted_seed`. Everything legitimate already writes as service-role, so nothing breaks. Also stop using the self-writable `users.role` as your authorization source — derive admin from `admin_access`, which is already locked down correctly.
2. **Rotate and de-hardcode the internal key (half a day, #9, #27).** Fresh random value in the three gitignored files only. Delete all 8 `|| 'lottery-internal-secret-2026'` fallbacks and the `dev-internal-key-change-in-production` default — fail loudly on a missing env instead. Add the startup `Fatal` guard next to the two you already have for the encryption key and passphrase. Treat both old values and the TronGrid key as permanently burned. Fix `config.example.yaml:63` (it documents a setting the code ignores — that is how the next box gets the published key).
3. ✅ **Payment atomicity (#12, #13, #23) — DONE.** The conditional write is exactly as prescribed (`… where id = any(@ids) and status='reserved' and payment_attempted_at is null and exists (select 1 from lotteries where id=t.lottery_id and status='active') returning id`, abort on a row-count mismatch), wrapped in `FOR UPDATE … order by id` so a second job blocks and re-evaluates under the lock, and in a transaction so a partial claim rolls back. Same shape for invites and plans. Verified against the live schema in a rolled-back probe: winner claims 3/3, the concurrent twin claims **0**, a sealed lottery claims **0**, a partial claim returns 2 → abort. Two things the one-line plan above does not say, both of which cost real money:
   - **WHERE the claim goes is the safety property.** It must run *before* the oracle/balance calls, not just "before any transfer". `release_lottery_tickets` DELETEs any `reserved` row handed to it with **no owner check**, so a job that releases before claiming can destroy a batch another job has already claimed and PAID for (its finalize then dies on `TICKET_NOT_FOUND`: buyer charged, zero tickets, no ledger row, no alert). And that is the *likely* path, not a corner: the winner's transfer drains the wallet, so the loser's balance re-check returns "insufficient" and releases. Claiming first makes every release, by construction, a release of rows that job owns.
   - **A lost claim has two causes needing opposite handling** — "another job owns it" (leave it alone) vs "the lottery is no longer active" (release, or the reservation ghosts forever and `tickets_sold` stays inflated). The second is routine: this handler seals a target-based lottery the moment a purchase fills it, stranding every purchase in flight beside it. Even then only the **unclaimed** rows may be released, or you delete a concurrent winner's paid ticket.
4. ✅ **Finding #3(b) (the ticket half) — DONE**, alongside the above. Go now reports an ambiguous broadcast even to callers that did not opt in to the 202 (a 500 carrying `ambiguous: true` + the hash), and `WalletCallAsync` raises a typed `WalletAmbiguousException` so a caller can tell "the node refused it" from "we never found out". The handlers hold + alert instead of releasing. **The plan missed the worst flavour:** the ambiguity is not only Go's to report — a client timeout or connection reset means .NET never heard back at all, which is *more* ambiguous, and the worker's timeout is 60s precisely because transfers are slow. Those are now ambiguous too, with a null hash (resolve via the sender's address on-chain).
4. **Ownership check on seal (10 minutes, #14).** One line. Reuse `AssertOwnerAsync`.
5. ✅ **Ambiguous ≠ failed (#3) — DONE** (shipped with #2; they are one unit). `TransferTRXNative` now reads the txID *before* broadcasting and returns `*tron.AmbiguousBroadcastError` carrying it when the reply is lost; the handler answers **202 + hash** instead of 500. Two corrections to the plan above, both found while implementing:
   - **Not every broadcast error is ambiguous.** `c.post` errors on any non-200 too, so treating them all as "maybe sent" would park every TronGrid **429** in unconfirmed limbo waiting on a hash that was never broadcast. Only transport failures and 5xx are genuinely unknown; a 4xx is the edge saying it never forwarded the request. `post` now returns a typed `*HTTPStatusError` so they can be told apart.
   - **The 202 must be opt-in** (`accept_unconfirmed: true`). `/transfer/trx` is shared with callers that make their side effect terminal on any 2xx — `TicketPaymentHandler` marks the ticket valid and credits `lotteries.total_collected`. Handing *those* a 202 would mint a free ticket and inflate the prize pool with coin that may not exist. Only the payout paths (which record the hash unconfirmed and reconcile it) set the flag.
   - Still open from this item: `TicketPaymentHandler` / the API's 10s wallet-client timeout — folded into **P0.6**, since fixing them properly means giving those flows a confirming lifecycle of their own.
6. ✅ **Sent ≠ confirmed (#2) — DONE.** Payouts are now written non-terminally (`transactions.status='confirming'`, `paid_at` null) at all four write sites, and `DrawService.ReconcileConfirmingPayoutsAsync` (worker, 60s) is the **only** writer of `paid_at`. The gate keys off `paid_at`; a hash without it means *in flight* and is left to the reconciler. Reverted → cleared and re-owed for a **new** transfer. Three deviations from the plan above, all deliberate:
   - **A dropped tx is alerted, not auto-retried.** The plan assumed a confirmation poll can clear a dropped hash. It cannot: "never mined" and "not mined *yet*" are the same answer from a hash alone, so clearing on a timeout is a guess whose failure mode is paying a prize twice. Proving it dead needs the tx's own `expiration` captured at broadcast. Until then: crit alert at 30 min. Safe to wait — see the correction to #2's impact below.
   - **Go's `ListPending` was NOT widened to include `confirming`.** Go owns `pending`, .NET owns `confirming`. Only .NET can close `lottery_winners`/`prize_claims`/`fee_claims`; if Go's poller got there first it would mark the ledger row `completed` while `paid_at` stayed null forever — worse than the original bug.
   - **No migration needed.** `tx_status` already had `confirming`, and `fee_claims`' CHECK (`pending|claiming|paid`) needed nothing new because `claiming` already means "in flight, hands off".
   - The `raw_data_hex`-as-fake-hash fallback was already gone (`036bb43`).
7. **Small, cheap, real (half a day, #17, #21, #22).** Propagate chain read errors instead of returning `200 {balance: 0}`. Bound `winners_config` percents to [0,100]. Subtract pending fee claims in the sweep.

**What P0 does NOT solve:** root on the box still drains everything. Deposits can still be silently lost from your books (#15, #16, #25) — I've put those in P0-adjacent below because they cost you support pain, not funds. None of the key-isolation goal is touched yet.

**P0-adjacent, before you advertise (not before the mainnet test):** #15, #16, #25 (deposit monitor: per-address watermark, use block time, persist it, make tx_hash the idempotency gate so re-scanning is free), #11 (withdraw race — reserve before signing), #24 (bound the cache, don't let anonymous callers pick the upstream key), #10 (leaks the seed — actually this one **is** P0 if you care about the fairness claim; see §4).

---

### P1 — Watch-only box
**Goal:** the box holds only an xpub, derives deposit addresses from it, and physically cannot produce a signature.

**Effort:** ~1 week. **This is your highest value-to-effort step and it is the direct answer to your stated goal.**

**What it buys you, plainly:** an attacker with full root on OVH can read your database, your Supabase keys, your source, and every byte of every process — and still cannot move a single coin, because no key material exists on that machine. Deposit address generation, balance display, and the whole user-facing app keep working from the xpub alone. Your #1 goal becomes true for the first time.

**What it does NOT buy you:** the box can still *ask* the signer to sign. So an attacker with root can still initiate legal-looking moves ("pay this winner", "sweep to cold"). It also leaks privacy — an xpub reveals all your addresses to anyone who steals it. And it means a real operational change: payouts now depend on a second machine being up.

---

### P2 — Signer off the box + policy engine
**Goal:** a separate signer that refuses anything outside a fixed policy, regardless of who asks.

**Effort:** 2–3 weeks. Do it after P1 and after the mainnet test.

The policy is what turns "root can ask" into "root can ask and mostly gets told no":
- Sweep destination must be the derived hot wallet or the **pre-registered** cold address. Nothing else, ever. (You already deleted arbitrary-destination withdraw — keep that permanent.)
- Withdrawal destination comes from the user's own row **as written by service-role**, not from a client-writable column (this is finding #6 done properly).
- Per-transaction / per-hour / per-day caps, enforced by the signer, not the caller.
- A kill switch that stops all signing without a deploy.

**This is where Passkeys and TOTP genuinely earn their keep:** cold-address changes, raising caps, and disabling the kill switch should require your passkey + TOTP at the signer, not at the web app. That is a lock on a door the attacker is *not* already inside. (Your memory already records the intent for cold-address change to need email OTP + passkey + TOTP — that belongs here.)

**What it does NOT solve:** an attacker with root can still drain up to your caps, to policy-legal destinations, for as long as they go undetected. That's what P3 and P4 are for.

---

### P3 — Bound the loss
**Goal:** make the worst possible day cost a number you chose in advance.

**Effort:** ~1 week. Hot/cold split, hot float capped at (say) one day of expected payouts, everything above it swept to cold automatically. Combined with P2's caps, an attacker with total control of the box for an hour costs you the hot float, not the treasury. This is the step that converts an existential risk into a business expense.

---

### P4 — Detection
**Goal:** you find out in minutes, not from a user's tweet.

**Effort:** 2–3 days once P2 exists — you already have `admin_alerts` with severity, dedup, ack/resolve and a realtime badge. Feed it: signing-volume spikes above baseline, first-seen destination addresses, xpub mismatch between the box and the signer, caps approached, kill-switch state changes, and (from P0) any payout whose broadcast hash never confirms. That last one is worth a dedicated alert regardless of the rest — it is your only defence against finding #2 recurring in some new form.

---

### P5 — Prove it
**Goal:** demonstrate, not assume.

**Effort:** 2–3 days. Give yourself root on a clone of the production box and try to extract a key or move funds outside policy. Write down what you could and couldn't do. If you can still drain it, P1–P3 aren't done. This is also the only honest basis for making security claims to users on a transparency-first platform.

---

## 4. Do these before you advertise

These get dramatically harder — or permanently impossible — once real users and real money arrive:

1. **The `wallets` seed exposure (#7) + the leaked `encryption.key` at `e08999e`.** Every user who reads their own ciphertext today keeps it forever. After the fix, everything already harvested stays harvested. If you launch first, remediation means re-keying every wallet and migrating every balance — with users' money in them. Revoke the SELECT and rotate the key **before** real balances exist. Your clean-slate relaunch plan already sequences this correctly (wipe → rotate → regenerate); follow it.
2. **Wallet derivation / P1's xpub split.** Changing how addresses are derived after users have deposit addresses printed in their profiles is a migration nightmare. Do the watch-only split while the wallet set is disposable.
3. **The money schema (#2's sent→confirmed split).** Adding a non-terminal transaction status and a confirmation poller means touching every `transactions` row's lifecycle. Trivial now with test data. Painful with a year of real ledger you cannot rewrite.
4. **The RLS revoke (#1, #4–#8).** Cheap now. After launch, every column you take away from `authenticated` risks breaking a client path you'll have to debug live — and by then some of those columns have already been abused.
5. **`/api/lottery-detail` leaking `server_seed` (#10).** This one is uniquely retroactive: **the first mainnet draw you run with this live is a draw whose secret was public from the moment of seal, and no later patch restores that proof.** For a platform whose entire pitch is provable fairness, that is a permanent asterisk on your record. Fix before the mainnet test, not before the ad campaign.
6. **Rotating the internal key (#9).** Post-launch this needs a coordinated simultaneous restart of the Go service, the API, the worker and the webapp. Right now it's an afternoon.
7. **The two items on your own pre-launch TODO** — rotating the 4 secrets in `e08999e`, and the `claim_lottery_for_refund` revoke (✅ this one's now done). Don't let them slip past the launch-prep moment.

---

## 5. Not worth doing / already fine

**Supabase Vault — don't.** Covered above. It relocates a secret from one root-readable place to another root-readable place, and the signing process needs the key in RAM regardless. Spend the time on P1 instead; that's the step that actually delivers what you want from Vault.

**Passkeys — do them, but understand what for.** They protect your admin login from phishing and credential theft (real, worth an afternoon). They do nothing against root on the box. They earn their real keep in P2, gating cold-address changes and cap increases at the signer.

**Zeroizing decrypted keys in memory — skip.** A previous audit flagged that `GetPrivateKey` doesn't wipe the mnemonic and derived key from memory. Partly infeasible (Go strings are immutable), and pointless: anyone who can read that process's heap already has the encryption key and the BIP39 passphrase from the *same heap* and from `config.yaml` on disk — strictly more powerful. The signing path already wipes the key bytes (`usdt.go:169-175`). The real fix is P1/P2, not heap hygiene inside a process that must hold the key to function.

**The five unmounted security middlewares (`security.go`) — skip, or delete.** Rate limiting, IP whitelisting, security headers, audit logging, request-size caps: all written, none mounted. But auth runs before any body is bound, the service binds loopback-only, and anyone who holds the internal key can just call `/transfer/trx` and take the money — a rate limit doesn't help against that. No concrete scenario exists. Worse, mounting `SecureRequestMiddleware` as written would 400 your entire money path (it demands an exact `application/json` Content-Type; .NET sends `application/json; charset=utf-8`). My recommendation: delete the file, so it stops reading like protection that's in force when none of it runs.

**The dead TRC-20 code (address checksum, `USDTToSun` truncation, USDT broadcast-echo hash) — skip.** All three defects are real; all three are unreachable. `/transfer/usdt` returns 410 Gone without touching the service, and the native path already reads the txID from the correct source. Delete the TRC-20 primitives when convenient — your own code comment already says to.

**The negative-amount `CreateTransaction` bind (`wallet.go:234`) — one character, take it anyway.** `binding:"required"` → `binding:"required,gt=0"`. Endpoint has zero callers and writes nothing that moves money, so it's not urgent — but better: delete the orphan route entirely. An unused endpoint that writes `withdrawal` rows into your live ledger is a liability with no upside.

**Already fixed today, not re-listed:** the BIP39 passphrase drift now fails closed (4 guards including a signing-time derived-address check — good work, that was a real landmine), and `claim_lottery_for_refund` + `increment_lottery_views` have had EXECUTE revoked from public/anon/authenticated.

---

## Where I'm uncertain

Being straight about coverage, because a false sense of completeness is worse than a gap you know about:

- **The EVM finding (#19) is dormant and I verified the gates are closed** (`is_active=false` in the seed migration, plus the `EVM_RPC_*` env requirement). I did not audit the EVM/Solana paths to the same depth as TRON, because they don't run today. **Before you flip multichain on, they need their own pass** — the 18-decimal `long`→BigInteger gate your memory already flags is exactly the kind of thing that bites there.
- **The txID-substitution finding (#18) requires compromising TronGrid or your TLS path.** I could not assess how likely that is. It's a structural violation of a real custodial rule and cheap to fix, so it's worth the hour — but I'm not claiming it's imminent.
- **I did not test the live OVH box.** Everything about deployment state (which env vars are actually set, what `ecosystem.config.js` really passes at runtime, whether the box's `appsettings.json` matches the repo) is read from files, not observed on the machine. Your own memory notes the last deploy was *not* web-only despite looking like it — so verify the box's state directly, don't trust the repo as a mirror of it.
- **I did not audit the mobile app, the i18n surface, or the support ticketing system.** No coverage claimed there.
- **The draw's cryptography itself I did not independently verify** beyond confirming the seed-exposure path (#10) and the two config-mutation paths (#1, #20) that let someone change the payout *around* an honest draw. The draw math being correct and the draw *result* being honest are two different claims; I only examined the second.