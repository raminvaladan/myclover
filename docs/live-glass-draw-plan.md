# Live Glass Draw — plan & status tracker

Turn the lottery draw into a **live, watchable, provably-fair show**. People gather to watch each place
drawn in realtime and can independently verify fairness afterwards. Supersedes the old one-shot
`DrawService.FairDraw` (50/50 merit/random pools) — whose "provably fair" seed was cosmetic (picks used
fresh OS entropy, not a seeded PRNG). Started 2026-07-08.

**Workflow (strict):** phase-by-phase; at the end of EACH phase → update `.lotto_context.md` →
commit + push → **wait for Ramin's approval before the next phase**.

---

## Locked design decisions (Ramin)

- **Points boost = up to 2×** — saturating curve: 0 pts → 1×, ∞ → 2×; never < 1×, never dominates.
- **One user wins at most one place** — after a win, all of that user's tickets leave the line.
- After a lottery closes → **scheduled event with a 5-minute countdown**, then the live reveal.
- **Anti-whale**: per-user weight cap **10%** of the line (water-filling; auto-relaxes to no-cap when
  too few distinct users, i.e. `distinctUsers × cap% < 100`).
- All knobs live in `platform_settings.draw_settings` so **admin can retune later** (Phase 6).
- Both ticket numbers AND points are mechanically involved: ticket = the entry + the reveal number;
  points = slice size on the weighted line.
- Beacon = **TRON block hash** (verifiable on TronScan; per-lottery its own chain's block for multichain).

---

## 7-phase plan & status

| # | Phase | Status | Commit |
|---|-------|--------|--------|
| 1 | Provably-fair engine + schema (backend, additive) | ✅ done | `826a70c` |
| 2 | seal → countdown → reveal lifecycle (worker) | ✅ done | `147677a` |
| 3 | Realtime broadcast + paced reveal | ✅ done | `84fb0cd` |
| 4 | Frontend live-show UI | ✅ done | `602604d` |
| 5 | Public verify page + open-source checker | ✅ done | `63b0742` |
| 6 | **Admin control room** (monitor/controls/audit/payouts/knob-config) | ⬜ **NEXT** | — |
| 7 | i18n fan-out (22 locales) + full E2E | ⬜ todo | — |

All of P1–P5 are committed **and pushed**; `master` is in sync with `origin/master`.

---

## What shipped (P1–P5)

### P1 — engine + schema (`826a70c`)
Pure, dependency-free engine in `backend-dotnet/src/Clover.Core/Draw/`:
- `ProvablyFairDraw.cs` — weighted line, per-user water-filling cap, sampling without replacement,
  BigInteger-exact (so a JS verifier reproduces it). Split into `ComputeLine` (seal) + `Sample` (reveal).
- `DrawCrypto.cs` — commit-reveal: `Commit = SHA256(server_seed)`,
  `MasterSeed = SHA256(server_seed | block_hash | participants_hash)`, HMAC-SHA256 counter-stream `UniformBelow`.
- `DrawSettings.cs` — knobs parsed from the `draw_settings` jsonb (defensive defaults).
- Migrations (additive, applied live): `sealed` status; seal/beacon columns on `lotteries`; tables
  `lottery_draw_entries` / `lottery_draw_transcript` / `lottery_draw_events`; seeded `draw_settings`.
- Tests: `tests/Clover.ContractTests/ProvablyFairDrawTests.cs` (property tests — determinism, floors,
  2× boost ceiling, one-user-one-prize, ~10% cap + low-participation relax).

### P2 — seal → countdown → reveal (`147677a`)
- `DrawService.SealAsync` — atomic active→sealed: freeze the line into `lottery_draw_entries`, publish
  `draw_commitment`, pick a future TRON block (head + 20), set `draw_scheduled_at = now() + countdown`.
- `DrawService.RunDrawAsync` — reveal: fetch the block hash (`TronBeaconClient`) → `master_seed` →
  `ProvablyFairDraw.Sample` over the frozen line → persist `lottery_draw_transcript` → existing idempotent
  payout unchanged.
- Scheduler: active-closed → seal, sealed-due → reveal, drawing-stale → recover; ticket target-hit +
  creator/admin "draw" routes → seal. `claim_lottery_for_draw` now claims sealed(due)/stale-drawing.
- ⚠️ The old **monthly top-3 cap was DROPPED** — replaced by the per-user 10% weight cap.

### P3 — realtime paced broadcast (`84fb0cd`)
- `DrawShowService` pacer (`DrawShowPacer`, a 1s worker `IntervalService`): promptly enqueues a due
  reveal, and emits paced events onto a timeline anchored at `draw_scheduled_at` into
  `lottery_draw_events`. Grand prize (place 1) revealed LAST. Idempotent per `(lottery, seq)`, crash-safe.
- Public bootstrap `GET /lottery/:id/draw`. Migration added `lottery_draw_events` to the
  `supabase_realtime` publication.

### P4 — frontend live-show UI (`602604d`)
- Self-contained `webapp/components/draw/`: `LiveDraw` container (bootstrap + Supabase Realtime) →
  `DrawStage` pure presenter. States: **countdown** (sealed sphere + countdown + provably-fair panel),
  **live** (CSS slot machine locking on `place_result` + weighted-line pins + winner cards), **completed**
  (final tableau + revealed seeds + CSS confetti + Replay).
- Phase derived from the **event timeline**, not DB status (status flips to completed at reveal, before
  the paced show ends; seeds withheld in the UI until `show_complete`).
- Mounted above the grid in `webapp/app/(dashboard)/lottery/[id]/page.tsx`; self-gates for pre-engine
  completed draws. Pure-CSS `clover-*` keyframes; new `liveDraw` i18n namespace (en+fa + 20 placeholders).

### P5 — public verify page + open-source checker (`63b0742`)
- Backend `GET /api/v1/lottery/:id/verify` (`DrawShowService.GetVerifyBundleAsync`) → for a completed
  draw, the full verification bundle (frozen line, transcript, revealed seeds, commitment,
  participants_hash, beacon, resolved settings). Reads `lottery_draw_entries` directly (bypasses its RLS)
  because full transparency is the point.
- `webapp/lib/draw-verify.ts` — dependency-free **byte-for-byte port** of `DrawCrypto` + `ProvablyFairDraw`
  (Web Crypto SHA-256/HMAC + BigInt). Cross-checked against a standalone C# harness (`ok=true`, incl. the
  whale-cap path; rejects tampering).
- Public `/verify/[id]` (container `page.tsx` + pure `VerifyView.tsx`) runs the checker in-browser and
  shows a step-by-step ✓/✗ proof + public inputs + beacon explorer link + explainer. The P4
  provably-fair panel links to it once seeds reveal.
- `tsconfig` `target` ES2017 → ES2020 (for BigInt literals; Next/SWC transpiles so runtime is unchanged).
  New `verify` i18n namespace (en+fa + 20 placeholders).

---

## Remaining

### Phase 6 — admin control room (NEXT)
A professional admin view for the whole draw lifecycle. Proposed scope (confirm with Ramin, respect the
RBAC `CapabilityGuard` + approval workflow — money/draw actions are gated; see the admin-rbac memory):

- **Monitor** — list draws by state (sealed / drawing / completed / cancelled): countdown, participant
  count, beacon block + status, seeds (post-completion), pending payouts. Realtime-updating.
- **Controls** — manual seal, force-reveal, recover a stuck `drawing`, retry a pending payout/claim. These
  hit the existing `DrawService` (`SealAsync` / `ExecuteDrawAsync`) and must go through the capability gate.
- **Audit** — per-draw transcript + event timeline + provably-fair inputs; deep-link to `/verify/:id`.
- **Payouts** — `lottery_winners` + pending `prize_claims`; retry.
- **Knob config** — edit `platform_settings.draw_settings` (`points_boost_max`, `points_half_boost`,
  `user_weight_cap_percent`, `countdown_seconds`) via an admin form; `DrawSettings.FromJson` already reads
  it per-draw. Needs an admin-guarded write endpoint (mirror the existing platform-settings admin pattern).

⚠️ **Settings-snapshot decision (do this in P6):** knobs are read live at seal and are NOT snapshotted per
lottery. Once P6 lets an admin retune them, the verifier's `participants_hash` + weights checks would fail
for *older* draws (they'd be recomputed with the new knobs). Recommended fix: snapshot the resolved
settings at seal time (e.g. a `draw_settings_snapshot` jsonb column on `lotteries`, written in
`SealAsync`, and returned by the verify endpoint instead of the live settings). Small backend change +
additive migration. The core checks (commitment, master seed, winners-from-frozen-line) are already
settings-independent, so the outcome stays provable regardless — this only keeps the *line-integrity*
checks green after a retune.

### Phase 7 — i18n fan-out + E2E
- Translate the `liveDraw` + `verify` namespaces into the other 20 locales (they currently hold English
  placeholders); keep `i18n:check` green.
- Full P1–P7 testnet E2E once everything is live.

### Owed by Ramin (not phases — infra/ops)
- **Make it live:** rebuild + restart. `cd webapp ; npx next build ; pm2 reload clover-web` **and**
  rebuild/restart the backend — `pm2 reload clover-api` + `pm2 restart clover-worker` (Claude can't run
  PM2 — shell EPERMs). Nothing in P1–P5 is served until this happens.
- **Live E2E of the show + verify:** an active lottery that closes → seals → 5-min countdown → live reveal
  + paced events → `/verify/:id` shows all-green. Verify TronGrid (nile) is reachable from the box (VPN if
  geoblocked, like the CoinGecko oracle).

---

## Key contracts & reference

**Public endpoints** (`/api/v1/lottery/...`; proxied from the webapp via `/api/lottery/[...path]`):
- `GET /lottery/:id/draw` — live-show bootstrap: `status, draw_scheduled_at, sealed_at, drawn_at,
  winner_count, commitment, participants_hash, beacon{network,block_height,block_hash},
  server_seed/master_seed (null until completed), events[]`.
- `GET /lottery/:id/verify` — verify bundle (completed only): the above + `entries[]` (frozen line) +
  `transcript[]` + `settings{}`; non-completed → `{ verifiable: false }`.
- `POST /lottery/creator/:id/draw` (creator) and `POST /lottery/admin/:id/draw` (admin) — both now **seal**
  (start the live countdown), not instant-draw.

**Realtime:** Supabase `postgres_changes` INSERT on `public.lottery_draw_events`, filter
`` `lottery_id=eq.${id}` `` (row = `id, lottery_id, seq, type, payload, created_at`).

**Event payloads:** `show_start{winner_count}` · `place_start{place,digit_width,spin_seconds}` ·
`place_result{place,winning_number,total_weight,digit_width,winner{user_id,display_name,username,avatar_url,ticket_code,weight},prize_amount,prize_percent}`
· `show_complete{winner_count}`.

**DB tables (public):**
- `lotteries` — seal/beacon cols: `draw_commitment, server_seed, master_seed, participants_hash,
  beacon_network, beacon_block_height, beacon_block_hash, sealed_at, draw_scheduled_at, drawn_at`.
- `lottery_draw_entries` (frozen line) — `lottery_id, ticket_id, user_id, ticket_code, points, weight, seq`.
  RLS enabled, **no public policy** (backend-only; the verify endpoint reads it via Dapper).
- `lottery_draw_transcript` — `lottery_id, place, winning_number, total_weight, digit_width,
  winner_user_id, winner_ticket_id, winner_ticket_code, winner_weight`. Public read.
- `lottery_draw_events` — `id, lottery_id, seq, type, payload(jsonb), created_at`. Public read + in the
  realtime publication.

**Settings** (`platform_settings.draw_settings` jsonb → `DrawSettings.FromJson`): `points_boost_max`
(→ `BoostMaxMilli` ×1000, default 2.0), `points_half_boost` (default 200), `user_weight_cap_percent`
(default 10), `countdown_seconds` (default 300); internal `BaseWeightUnits` = 1_000_000.

**Key files:**
- Backend: `Clover.Core/Draw/{ProvablyFairDraw,DrawCrypto,DrawSettings}.cs`;
  `Clover.Api/Services/{DrawService,DrawShowService}.cs` + `DrawShowPacer` + `TronBeaconClient`;
  `Clover.Api/Controllers/LotteryController.cs` (draw / creator-draw / admin-draw / verify routes).
- Frontend: `webapp/components/draw/{LiveDraw,DrawStage,SlotMachine,WinnerCard,ProvablyFairPanel,Confetti,
  rank,types,useDrawState}.{tsx,ts}`; `webapp/lib/draw-verify.ts`; `webapp/app/verify/[id]/{page,VerifyView}.tsx`;
  live-draw mounted in `webapp/app/(dashboard)/lottery/[id]/page.tsx`; keyframes in `webapp/app/globals.css`.

**Gotchas:**
- The running PM2 `Clover.Api` locks `Clover.Core.dll` → build with `dotnet build … -o <scratch>` (plain
  build/test fails at the *copy* step, not compile).
- The strict `react-hooks` compiler ESLint rules (`set-state-in-effect` / `purity` / `refs`) flag effects
  the whole app already uses; `next build` does NOT gate on them (confirmed). Match the app's existing idiom.
- BigInt literals need tsc `target` ≥ ES2020 (now set). Runtime output is unchanged (SWC transpiles).
- The preview dev server + screenshot tool gets flaky under heavy HMR; verify with `preview_eval`/DOM reads
  instead of screenshots when needed.
- The verify bundle exposes the entry line publicly (user_ids / ticket_codes / points) — intrinsic to
  provable fairness (winners + ticket numbers were already public).

---

## Resume guide for Phase 6 (fresh session)

1. Read this file + the `live-glass-draw-initiative` memory. Do the standing session-start review
   (git status, `gh repo view myclover-win/myclover`, Supabase advisors/tables).
2. Explore the existing admin area (`webapp/app/(admin)/admin/**`) — reuse its chrome, the RBAC
   `CapabilityGuard` / approval-queue pattern, and the platform-settings admin write pattern.
3. Propose the Phase 6 surface to Ramin (monitor / controls / audit / payouts / knob-config) + the
   settings-snapshot fix; get his OK on scope before building (per the strict per-phase workflow).
4. Build backend admin endpoints (guarded) + the admin UI; wire the `draw_settings` editor; add the
   seal-time settings snapshot (migration + `SealAsync` + verify endpoint) so retuning never breaks old
   verifications.
5. Per-phase close-out: update `.lotto_context.md` + this tracker → commit + push → wait for approval.
