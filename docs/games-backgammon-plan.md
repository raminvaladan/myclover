# Games section — Backgammon first — plan & status tracker

Open a **Games** section on MY CLOVER: skill games playable **free or for TRX stakes**, starting with
**Backgammon (تخته‌نرد)**; Chess comes as a follow-up initiative reusing all the infrastructure built
here. Same brand promise as the lottery: **provably fair, transparent, verifiable** — dice via
commit-reveal anchored to a TRON block hash, full move transcript, public verify page.
Planned 2026-07-22; implementation starts in a fresh session (model: **Opus 4.8**) at **Phase 0**.

**Workflow (strict):** phase-by-phase; at the end of EACH phase → update `.lotto_context.md` →
commit → **wait for Ramin's approval before the next phase**. Do NOT push unasked. Ramin tests
himself and ONLY once DEPLOYED — never end a phase asking him to test.

---

## Locked design decisions (Ramin, 2026-07-22)

- **Backgammon first, to completion; Chess after** (separate initiative later — engine + UI only,
  everything else here is reusable: registry, hub, escrow, verify, admin).
- **Server-authoritative everything**: move legality, dice, clocks, results — all computed in the
  ASP.NET Core backend. The browser only renders and requests. This is the anti-cheat foundation.
- **No new language/runtime**: C# engine + SignalR realtime + Next.js UI + existing wallet ledger.
- **Guests can SEE the games section; playing requires an account** (register CTA on every play affordance).
- **Admin can hide the whole section or individual games per user group** (guest / authenticated /
  creator / admin) — visibility framework ships in Phase 0, so everything is dark-launchable.
- **Stakes in native TRX** (native-coin-only pivot), USD approximation shown via the existing oracle.
  Escrow/settlement on the **internal ledger** (fast, atomic); deposits/withdrawals stay on the
  existing on-chain rails with their finality discipline. Fairness is proven by cryptography
  (commit-reveal + TRON block anchor + transcript), not by putting each move on-chain.
- **Fair disconnect policy**: losing a connection NEVER loses the game by itself — only the clock
  decides. Grace/reserve time absorbs drops; abandoning = clock death = forfeit; server-fault
  matches are voided with full refunds; ambiguous cases go to an admin adjudication queue.
- **v1 simplifications (deferred, recorded in "Deferred" below):** no doubling cube, flat pot
  (gammon/backgammon recorded in the result but do not multiply the payout), PvP only (no AI),
  no tournaments, no spectator mode.

---

## 9-phase plan & status

| # | Phase | Status | Commit |
|---|-------|--------|--------|
| 0 | Foundations: schema, game registry, visibility framework | ☐ not started | — |
| 1 | Backgammon rules engine (pure C#) + exhaustive tests | ☐ | — |
| 2 | Realtime: SignalR hub, matchmaking, clocks, free play | ☐ | — |
| 3 | Provably-fair dice: commit-reveal + TRON anchor + /verify | ☐ | — |
| 4 | Betting: escrow, settlement, rake (money path) | ☐ | — |
| 5 | Fair play: disconnects, abandonment, disputes, recovery | ☐ | — |
| 6 | Admin suite: /admin/games (registry, live ops, finance, adjudication) | ☐ | — |
| 7 | Public pages + SEO + guest visibility | ☐ | — |
| 8 | Premium dashboard UX, i18n 22, tour step, launch checklist | ☐ | — |

---

## Phase 0 — Foundations: schema + game registry + visibility framework

Goal: all persistent shapes exist, section is dark (hidden), API skeleton serves the registry
respecting visibility. No gameplay yet.

**Tables (new, all RLS on):**
- `games` — registry: `slug` (`backgammon`), `name_i18n`/`description_i18n` (locale→text maps like
  `support_categories`), `status` (`hidden` | `coming_soon` | `free_only` | `live`), `min_stake_sun`,
  `max_stake_sun`, `rake_bps`, `hidden_for_groups` (jsonb array of `guest|authenticated|creator`),
  `sort_order`. Writes service_role only; public read only of rows visible to the caller's group.
- `game_matches` — `game_id`, `player_a`, `player_b`, `status`
  (`open_challenge` | `matched` | `staking` | `in_progress` | `finished` | `voided` | `adjudicating`),
  `stake_sun` (0 = free play), `network`, `winner`, `result_kind` (`normal` | `gammon` | `backgammon`
  | `timeout` | `resign` | `forfeit_abandon` | `void`), `state` (jsonb, canonical engine state),
  `clock` (jsonb), seeds/commit columns (Phase 3), settlement columns (Phase 4), timestamps.
  Players read their own matches; lobby rows (`open_challenge`) readable by authenticated.
- `game_moves` — append-only: `match_id`, `ply`, `player`, `move` (jsonb), `dice`, `server_ts`,
  `state_hash_after`. THE dispute/replay/verify source of truth. Service_role writes; players read own.
- `platform_settings` key `games_settings` — section master switch + defaults.

**Rules that MUST be followed (from prior audits — non-negotiable):**
- RLS scopes ROWS not COLUMNS: pair every row policy with explicit **column** grants; no blanket
  `GRANT ALL`. Statuses live in CHECK constraints that settlement code treats as open sets (the
  "lost lotteries" stale-enum lesson).
- New `public` functions: `REVOKE EXECUTE FROM anon, authenticated` (Supabase auto-grant gotcha),
  then run `get_advisors` and keep it clean. Target ACL `postgres | service_role`.
- Money-adjacent columns (`stake_sun`, `winner`, settlement fields) are NEVER client-writable.

**Backend:** `GamesController` skeleton — `GET /api/games` (visibility-filtered), DTOs, feature flag.
Dapper note: map timestamps as `DateTime`, never `DateTimeOffset`, in positional records (3× trap).

**Deliverable:** migration applied, advisors clean, API returns the hidden registry to admin only.

## Phase 1 — Backgammon rules engine (pure C#, no I/O) + exhaustive tests

The money-critical core. A deterministic, side-effect-free engine:

- Board model (24 points, bar, off), turn state, dice pair, doubles = 4 moves.
- **Legal move generation** incl. the hard rules: must enter from the bar first; must use both dice
  when possible; if only one die can be played, it MUST be the higher when both are individually
  playable but not together; bearing off exact/overshoot rules (highest-point rule); hitting blots;
  blocked (≥2 checker) points; no legal move → forced pass.
- End detection + `result_kind`: normal / gammon (loser borne off none) / backgammon (loser has a
  checker on the bar or in winner's home board).
- **Canonical serialization** of state + moves (stable field order, invariant culture, no floats) —
  this exact byte stream is hashed into the Phase 3 transcript, and `lib/backgammon-verify.ts` must
  reproduce it byte-identically (same discipline as `ProvablyFairDraw.Canonical` ↔ `draw-verify.ts`;
  see docs on the draw-canonical lesson).
- **Test suite (xUnit): 200+ cases** — every rule above, known tricky positions (single-die forced
  higher, blocked re-entry, bear-off with a 6 from the 4-point, doubles during bear-off), plus a
  fuzz harness: random legal games to completion, invariants checked every ply (checker count = 15,
  no negative points, hash stability, TS↔C# canonical equality on fixtures).

**Deliverable:** green suite; engine package referenced by API + worker; zero UI.

## Phase 2 — Realtime: SignalR GameHub + matchmaking + free play

- **GameHub** (WebSocket, ASP.NET SignalR): `JoinMatch`, `Roll`, `Move`, `Resign`, `OfferRematch`,
  server → client: state snapshots, opponent presence, clock sync. Every mutation re-validated
  against the engine server-side; client legality hints are cosmetic.
- **Auth on the socket**: Supabase JWT validation on hub connect (same as REST), user↔connection
  mapping, one active connection per player per match (new connection supersedes).
- **Topology check (do this first):** ask `pm2 list` on the box — if the .NET api runs >1 instance,
  SignalR needs the Redis backplane (Redis already on the box) or sticky routing; single instance
  needs nothing. Never assume from notes.
- **Matchmaking:** quick-match queue (stake-band + free), direct challenge (existing follows/messaging),
  open-challenges list. Challenge accept → `matched`.
- **Server clocks:** per-move timer + reserve bank (e.g. 20s/move + 2min reserve; knobs in
  `games_settings`). Clock authoritative server-side, ticked on server timestamps only.
- **Reconnect v1:** on rejoin, full state + clock resync from server; TV-style "opponent reconnecting"
  banner. (Full fairness policy is Phase 5; here just make resync correct.)
- **Free play E2E** at `(dashboard)/games/backgammon` (auth-only): functional SVG board — click/drag
  moves, legal-target highlights, dice display, clocks, resign. Solid but plain; premium skin is Phase 8.
- Webapp gotchas: prod build serves `:3001` (`next build` required to see changes); no
  `next/font/google` (Fontsource only); if `next build` errors in `.next/dev/types/*` → delete the
  whole `.next` and rebuild.

**Deliverable:** two accounts can play a full free game live, with clocks, on the prod build.

## Phase 3 — Provably-fair dice: commit-reveal + TRON anchor + public verify

Mirrors the lottery's provable fairness so "no cheating" is *checkable*, not a promise:

- At `matched`: server generates `server_seed`, stores + publishes `SHA256(server_seed)` (the commit);
  each player submits a `client_seed` (auto-generated, user-overridable); a recent **TRON block
  hash + height** is snapshotted as the public entropy anchor (same beacon idea as the draw).
- Each roll `i`: `HMAC-SHA256(server_seed, matchId|blockHash|seedA|seedB|i)` → two dice via unbiased
  rejection sampling (no modulo bias). Roll index increments per turn; all inputs land in `game_moves`.
- At match end (or void): `server_seed` revealed; transcript complete.
- **Public verify page `/verify/game/:id`** + **`lib/backgammon-verify.ts`**: recomputes the commit,
  every roll, and replays every move through a TS port of the engine's legality check on the
  canonical stream — byte-identical to C# (fixtures cross-tested in CI from Phase 1).
- Verify page is public + SEO-indexable (it's marketing: "click, verify, trust").

**Deliverable:** finished matches independently verifiable in the browser; commit shown in-game
before the first roll.

## Phase 4 — Betting: escrow + settlement + rake (money path)

The rules of engagement for ALL of this phase: atomic SQL with row locks, idempotent settlement,
and verification with the live-DB probe techniques (rolled-back `DO` probes; REAL 2-connection race
via psql — a single-connection test passes even with `FOR UPDATE` removed; mutation-test the probe).

- **Stake lock:** on both players ready → ONE transaction: `SELECT ... FOR UPDATE` both wallet rows
  (deterministic lock order by wallet id), check confirmed balance ≥ stake, write two
  `game_stake_lock` ledger entries, flip match `staking → in_progress`. Insufficient funds → clean
  abort, nothing partial. Stake respects the balance-finality gating rules (only finalized balance).
- **Settlement (exactly-once):** match end and payout in the SAME transaction: winner gets
  `2×stake − rake`, `game_rake` entry to the platform ledger (per-game `rake_bps`), match →
  `finished` with settlement id. Idempotency key = match id; re-running is a no-op. Crash between
  end and settle is impossible by construction (same tx); a startup sweep asserts
  `finished ⇒ settled` and alerts otherwise.
- **Refund paths:** `voided` (pre-first-move abort, server fault, adjudicated void) → both stakes
  returned in one tx, `game_refund` entries. Invariant everywhere: `Σ(locks) = Σ(payout+rake+refund)`
  per match — checked by an admin dashboard sum and an `admin_alerts` watchdog.
- **Limits & safety:** per-game min/max stake, per-user daily stake cap (`games_settings`), 2FA/aal
  requirements matching existing money paths, rate limiting on match creation (existing throttler).
- **Free play unchanged:** `stake_sun = 0` skips this entire layer.

**Deliverable:** staked matches settle correctly under the 2-conn race probe; ledger invariant
dashboard green; advisors clean.

## Phase 5 — Fair play: disconnects, abandonment, disputes, recovery

Ramin's fairness requirement, made mechanical:

- **Only the clock loses games.** Disconnect pauses nothing; reserve time absorbs it. Reconnect
  within reserve → play on, no penalty. Reserve exhausted on your turn → timeout forfeit; opponent
  wins the pot (it's indistinguishable from stalling, and the transcript proves whose clock died).
- **Grace floor:** if a player disconnects with <15s reserve remaining, a one-time per-match
  30s reconnection floor applies before the flag falls (knob in `games_settings`) — kind to flaky
  mobile networks without being exploitable (once per match).
- **Abandonment:** navigating away = the same clock rules; an explicit "leave" is a resign. Repeated
  timeout-forfeits in staked games raise an abuse score → temporary staked-play ban (free play
  unaffected); admin-visible.
- **Both disconnected / server crash:** heartbeat + startup recovery sweep: rebuild in-flight matches
  from `game_moves`; if state can't be reproduced exactly → `voided` + refund both + `admin_alerts`.
- **Adjudication queue:** anything ambiguous → `adjudicating` (stakes stay escrowed), lands in
  /admin with the full transcript + replay. Admin verdicts (award / void+refund) are RBAC-gated
  money actions → route through the existing approval workflow (requester + approver).

**Deliverable:** pull-the-cable tests behave exactly as written above; recovery sweep proven by
killing the api mid-match (on the box, not just locally).

## Phase 6 — Admin suite: `/admin/games`

Full management tools (Ramin's requirement — everything operable without SQL):

- **Registry:** per-game status (`hidden`/`coming_soon`/`free_only`/`live`), per-group visibility
  checkboxes, min/max stake, rake bps, sort; section master switch. Changes audit-logged.
- **Live ops:** active-matches monitor (players, stake, clock, connection state, realtime), match
  inspector (read-only board + transcript), force-void (refund both) behind the approval gate.
- **Adjudication:** Phase 5 queue UI — replay viewer, verdict buttons (approval-gated).
- **Finance:** escrow ledger, per-match invariant check (`locks = payout+rake+refund`), rake revenue
  totals/series, daily settlement audit.
- **Metrics:** matches/day, unique players, free↔staked ratio, avg stake, disconnect/forfeit rates,
  abuse-score list.
- **RBAC:** new capability keys `games.manage` (registry), `games.moderate` (live ops),
  `games.adjudicate` (money → default `approval` state). Owner full as usual.

**Deliverable:** every knob above works from the panel; money actions produce approval requests.

## Phase 7 — Public pages + SEO + guest visibility

Guests see it, Google indexes it, playing requires signup:

- **Public routes** (marketing route group): `/games` hub + `/games/backgammon` landing — what it is,
  how provably-fair dice work (link a real `/verify/game/:id`), rules primer, screenshots, FAQ,
  stake ranges, register CTA. Read-only lobby teaser (counts + anonymized open challenges).
- **The two Next traps for new public pages (both have bitten before — do NOT skip):**
  1. **No idle-async `page.tsx`** — an `await`/DB fetch in a server page body = blank 200 via the
     async root layout; fetches go in a `<Suspense>` child.
  2. **Register the routes in `proxy.ts` AND `sitemap.ts`** — otherwise 404 in prod / invisible to
     crawlers.
- **SEO:** JSON-LD (`Game` schema on the landing, `FAQPage` for the FAQ, breadcrumbs), title/meta/OG
  per locale, hreflang via the existing i18n URL-locale machinery, `/llms.txt` update, internal links
  (landing header, `/how-it-works`), IndexNow ping post-deploy, umami events (view, register-CTA,
  first-match).
- **Gating:** dashboard game routes stay auth-only; public pages honor the Phase 0 visibility rules
  (`hidden_for_groups` containing `guest` hides from logged-out + crawlers via the same filter).

**Deliverable:** public pages live per visibility flags, sitemap/hreflang/JSON-LD validated,
Lighthouse SEO green.

## Phase 8 — Premium dashboard UX + i18n 22 + tour + launch

The "user enjoys it" phase:

- **Board skin:** glass design language matching Live Glass Draw — SVG board with depth, checker
  drag physics + snap animation, dice-roll animation showing the fairness commit, hit/bear-off
  effects, sound set (toggle, persisted), reduced-motion respect, mobile-first touch targets,
  landscape layout, dark/light.
- **Around the game:** match lobby polish, match history + replay viewer in profile, per-user stats
  (games, win rate, TRX won), rematch flow, share-a-challenge link.
- **i18n:** all game UI + public pages through the 22-locale pipeline (`i18n:check` gate); inline
  en/fa is acceptable during Phases 2–7 only.
- **Tour:** add the Games section step to the Clover Guide menu tour (desktop `data-tour` +
  mobile `data-mtour`).
- **Launch checklist:** advisors clean; deploy via the runbook (git archive → OVH, pm2, worker env
  `DOTNET_ENVIRONMENT`); `pm2 save` if topology changed; section flipped `live` for chosen groups;
  Ramin's E2E happens now, on the deployed box — not before, and not per-phase.

**Deliverable:** backgammon fully live (free + staked) behind admin flags; Chess initiative unblocked.

---

## Deferred (explicitly out of v1 — decide later)

- Doubling cube (escrow interaction is non-trivial: needs max-exposure locking).
- Gammon/backgammon payout multipliers (recorded in `result_kind` from day one; flat pot in v1).
- AI opponent (chess gets Stockfish-WASM cheaply later; strong backgammon AI is a project).
- Tournaments, leaderboards/Elo, spectator mode, mobile Expo app parity.
- Chess itself — next initiative: C# move validation + board UI only; registry/hub/escrow/verify/
  admin/SEO all reused.

## Standing constraints for the implementing session

- Model: **Opus 4.8**, fresh session, start at Phase 0, strictly phase-by-phase with Ramin's
  approval between phases. Commit at each phase end (no push unasked).
- Ramin tests ONLY once deployed; verify your own work yourself (build green, probes, suite).
- Money-path claims require live-DB probe proof, not reasoning.
- Any workflow run spawning >5 subagents → ask Ramin first.
- Box has no `.git`; ship via `git archive` per the deploy runbook. `.NET` builds `-c Debug` on the box.
