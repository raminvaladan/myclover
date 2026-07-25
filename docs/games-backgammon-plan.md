# Games section — Backgammon first — plan & status tracker

Open a **Games** section on MY CLOVER: skill games playable **free or for TRX stakes**, starting with
**Backgammon (تخته‌نرد)**; Chess comes as a follow-up initiative reusing all the infrastructure built
here. Same brand promise as the lottery: **provably fair, transparent, verifiable** — dice via
commit-reveal anchored to a TRON block hash, full move transcript, public verify page.

Planned 2026-07-22. **Implementation started 2026-07-25 at Phase 0** (model: **Opus 5** — the plan
originally said Opus 4.8; Ramin moved it to 5 when it shipped).

**Workflow (strict):** phase-by-phase; at the end of EACH phase → update `.lotto_context.md` +
`README.md` → commit → push → **wait for Ramin's approval before the next phase**. Ramin tests
himself and ONLY once DEPLOYED — never end a phase asking him to test.

---

## ▶ START HERE — handoff as of 2026-07-25

**Phases 0, 1 and 2 are done. Phase 3 is next and has not been started.** Everything below in this
section is state a fresh session needs and cannot infer from the code.

### What exists right now

| | Where | Deployed? |
|---|---|---|
| Registry + match + transcript schema | `supabase/migrations/20260725120000_…sql` | ✅ applied to the **self-hosted** DB on the box |
| Registry API (`GET /api/v1/games`, `/games/{slug}`) | `Clover.Api/{Controllers,Services}/Games*.cs` | ✅ live |
| Rules engine + 285 tests | `Clover.Core/Games/Backgammon/` | ❌ pure library, nothing calls it yet |
| Cross-language fixtures | `webapp/lib/games/backgammon-fixtures.json` | n/a |
| The SVG table + motion + sound | `webapp/components/games/backgammon/`, `webapp/lib/games/backgammon-{board,motion}.ts` | ✅ live |
| Review harness | `/admin/games/board` (admin-only, `games.view`) | ✅ live |

**The section is DARK.** `platform_settings.games_settings.enabled = false` and the `backgammon` row
is `status='hidden'`, so none of this is visible to a user. Turning it on is an admin action; do not
flip it as a side effect of a phase.

### The five things that will bite Phase 3 if it does not read them

1. **Route the authed game at `/play/backgammon`, not `/games/backgammon`.** Full reasoning in
   Phase 3 below — `proxy.ts` returns early on localized public paths, so the Phase 8 marketing
   prefix would swallow an authed `/games/…` route and strip its guard.
2. **No SignalR backplane needed** — `clover-api` is a single `fork` instance (verified on the box
   2026-07-25). Re-check `pm2 list` rather than trusting this line.
3. **RLS does not protect the API.** Every backend tier connects as `postgres`, which owns the tables
   and bypasses RLS. Any visibility or ownership rule must be re-stated in the service's SQL.
4. **`REVOKE` before `GRANT` on every new table**, and keep browser SELECT column-scoped — this stack
   auto-grants `ALL` on new `public` tables to `anon`/`authenticated`. See the Phase 0 section.
5. **Do not add a motion/animation dependency.** Phase 2 concluded none is needed and the reasoning
   is in `games-backgammon-design.md` §3. If Phase 3 wants one, it has to beat that argument first.

### How to actually SEE a UI change in this environment

The in-app browser pane composites nothing here: screenshots time out **and** every
`getBoundingClientRect` returns zero. What works: `curl` the server-rendered page → pull the `<svg>`
out with a regex → rasterise it with **`sharp`** (already in `webapp/node_modules`) → read the PNG.
For anything layout-dependent, read the rule out of `document.styleSheets` and check its arithmetic
instead of trying to measure it.

---

## Locked design decisions

### Product (Ramin, 2026-07-22)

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

### Craft (Ramin, 2026-07-25) — why the phase order changed

> «این یه بازیه، باید گرافیک و زیباییش خیره‌کننده باشه و هیجان‌انگیز… یه شاهکار می‌خوام تحویل بگیرم.»

- **Visual quality is a constraint, not a final phase.** The original plan built a "solid but plain"
  board in the realtime phase and skinned it eight phases later. That is backwards for a *game*: the
  board is the product, and retrofitting motion onto a UI built without it produces exactly the
  stiff, cheap feel we are trying to avoid. So the design system now lands **before** the first
  playable build — Phase 2 — and every later phase renders on the real board.
- **New dependencies are pre-approved** where they raise the ceiling. Chosen in Phase 2 with a
  written justification each (candidates: a spring-physics motion library for checker drag/settle
  and dice tumble; a small Web-Audio layer for the felt/click/dice sound set). Bundle cost is
  budgeted per addition; nothing gets installed "because it's popular".
- **Art assets** (board felt, wood grain, cover/OG imagery, the `/games` hero) may be produced with
  the local generator at `C:\Ramin\Create_image` (gpt-image-2). Board geometry itself stays vector —
  generated raster art is for texture and marketing, never for the play surface.
- **Security is deliberately later**: the money path is hardened in Phases 5–6 and reviewed as its
  own pass before launch, per Ramin. That does NOT license sloppy foundations — Phase 0 still ships
  the grant/RLS discipline below, because a schema is the one thing you cannot cheaply re-do later.

---

## 10-phase plan & status

Renumbered 2026-07-25 (the old plan had 9 phases and put all polish last; zero code existed, so
renumbering cost nothing). The design phase is the insertion; everything else kept its content.

| # | Phase | Status | Commit |
|---|-------|--------|--------|
| 0 | Foundations: schema, game registry, visibility framework | ✅ **done + deployed** 2026-07-25 | `83312c4` |
| 1 | Backgammon rules engine (pure C#) + exhaustive tests | ✅ **done** 2026-07-25 | `493af76` |
| 2 | **Table design system**: board art, checkers, dice, motion, sound | ✅ **done + deployed** 2026-07-25 | `3f9adf5` |
| 3 | Realtime: SignalR hub, matchmaking, clocks, free play on the real board | ☐ | — |
| 4 | Provably-fair dice: commit-reveal + TRON anchor + /verify | ☐ | — |
| 5 | Betting: escrow, settlement, rake (money path) | ☐ | — |
| 6 | Fair play: disconnects, abandonment, disputes, recovery | ☐ | — |
| 7 | Admin suite: /admin/games (registry, live ops, finance, adjudication) | ☐ | — |
| 8 | Public pages + SEO + guest visibility | ☐ | — |
| 9 | Match lobby & history polish, i18n 22, tour step, launch checklist | ☐ | — |

---

## Phase 0 — Foundations: schema + game registry + visibility framework ✅

Goal: all persistent shapes exist, section is dark (hidden), API skeleton serves the registry
respecting visibility. No gameplay yet.

**Shipped:**

- **Migration `20260725120000_games_p0_registry_and_match_schema.sql`** — applied to the self-hosted
  DB (`/opt/supabase` on the OVH box), tracked in git for parity.
  - `games` — registry: `slug` (`backgammon`), `name_i18n`/`description_i18n` (locale→text maps like
    `support_categories`, seeded in all 22 shipped locales), `status`
    (`hidden` | `coming_soon` | `free_only` | `live`), `hidden_for_groups` (jsonb array of
    `guest|authenticated|creator`), `min_stake_sun`, `max_stake_sun`, `rake_bps`, `sort_order`,
    `icon`, `cover_image_url`, `meta`.
  - `game_matches` — `game_id`, `player_a`, `player_b`, `status`
    (`open_challenge` | `matched` | `staking` | `in_progress` | `finished` | `adjudicating` |
    `voided` | `cancelled`), `stake_sun` (0 = free play), `network`, `winner`, `result_kind`
    (`normal` | `gammon` | `backgammon` | `timeout` | `resign` | `forfeit_abandon` | `void`),
    `state` (jsonb, canonical engine state), `clock` (jsonb), `settings` (jsonb — rake/clock knobs
    snapshotted at creation), `ply_count`, timestamps. Seed/commit columns arrive in Phase 4,
    settlement columns in Phase 5.
  - `game_moves` — append-only: `match_id`, `ply`, `side`, `kind`, `dice`, `move`,
    `state_hash_after`, `server_ts`. THE dispute/replay/verify source of truth.
  - `platform_settings` key `games_settings` — section master switch + clock/rake/cap defaults.
- **`GamesController`** — `GET /api/v1/games` and `GET /api/v1/games/{slug}`, visibility-filtered
  server-side, `[AllowAnonymous]` so guests get the same filtered registry.
- **`webapp/lib/games/registry.ts`** — shared types + the visibility predicate mirrored from the
  backend, plus the i18n-map resolver.
- **Admin capability keys** — new `games` section in `webapp/lib/admin/capabilities.ts`:
  `games.view`, `games.manage`, `games.moderate`, `games.adjudicate` (the last defaults to the
  `approval` state; it decides money).

**Rules that MUST be followed (from prior audits — non-negotiable) and how Phase 0 satisfies them:**

- **RLS scopes ROWS, not COLUMNS.** Every browser SELECT grant here is *column-scoped*, so a column
  added by a later migration is **deny-by-default** until someone grants it explicitly. That is not
  bookkeeping: Phase 4 adds `server_seed` to `game_matches`, and a blanket table grant would have
  published the dice secret to every logged-in browser the moment the column existed.
- **The browser holds ZERO write grants** on all three tables — no INSERT/UPDATE/DELETE to `anon` or
  `authenticated`. Money-adjacent columns (`stake_sun`, `winner`, settlement fields) are therefore
  unreachable by construction, not merely by policy.
- **Statuses live in CHECK constraints that code treats as OPEN sets** — read rules
  (`status <> 'draft'`-style), never an allow-list that silently goes stale (the "lost lotteries"
  lesson). The full terminal set is defined now so later phases do not have to alter the constraint.
- **No new `public` functions were created**, so the Supabase auto-grant gotcha
  (`REVOKE EXECUTE FROM anon, authenticated`) has nothing to bite; when a later phase adds one, it
  must revoke and re-check advisors.
- The transcript is **append-only in the database**: a trigger raises on UPDATE of `game_moves`, so
  no future bug — or operator — can rewrite a disputed game's history.

**Deliverable (met):** migration applied, ACLs verified by asking Postgres directly, API returns the
hidden registry to admins and an empty list to everyone else.

**Deployed 2026-07-25** — API only (`pm2 restart clover-api`; wallet, worker and web untouched, and
no `next build`, because the webapp side is inert until a later phase gives it UI). Rollback backup
`/home/clover/deploy-backup-20260725-084833`. Verified on the box with real ES256 tokens minted from
the stack's own signing key: anonymous → `{"section_enabled":false,"viewer_group":"guest","games":[]}`
(200, also through Cloudflare), a junk Bearer token → still guest rather than 401, a plain user →
empty with `viewer_group:"authenticated"`, and the admin → the hidden game with all 22 locales.
`/games/backgammon` 404s for a guest and 200s for an admin. Control: an absent route under
`/api/v1` still 401s, so the 200s above are the route answering and not a catch-all.

## Phase 1 — Backgammon rules engine (pure C#, no I/O) + exhaustive tests ✅

The money-critical core. A deterministic, side-effect-free engine:

- Board model (24 points, bar, off), turn state, dice pair, doubles = 4 moves.
- **Legal move generation** incl. the hard rules: must enter from the bar first; must use both dice
  when possible; if only one die can be played, it MUST be the higher when both are individually
  playable but not together; bearing off exact/overshoot rules (highest-point rule); hitting blots;
  blocked (≥2 checker) points; no legal move → forced pass.
- End detection + `result_kind`: normal / gammon (loser borne off none) / backgammon (loser has a
  checker on the bar or in winner's home board).
- **Canonical serialization** of state + moves (stable field order, invariant culture, no floats) —
  this exact byte stream is hashed into the Phase 4 transcript, and `lib/backgammon-verify.ts` must
  reproduce it byte-identically (same discipline as `ProvablyFairDraw.Canonical` ↔ `draw-verify.ts`;
  see docs on the draw-canonical lesson).
- **Test suite (xUnit): 200+ cases** — every rule above, known tricky positions (single-die forced
  higher, blocked re-entry, bear-off with a 6 from the 4-point, doubles during bear-off), plus a
  fuzz harness: random legal games to completion, invariants checked every ply (checker count = 15,
  no negative points, hash stability, TS↔C# canonical equality on fixtures).

**Deliverable (met):** `Clover.Core/Games/Backgammon/` — `BackgammonTypes`, `BoardState`,
`BackgammonRules`, `BackgammonGame`. **285 tests green, 0 warnings**, zero UI, no I/O anywhere in the
engine. Referenced by API + worker through `Clover.Core`, which both already depend on.

**How it is built, and why:**

- **Storage is absolute; every rule is written in mover-relative coordinates** (point 1 = nearest
  bearing off, 24 = farthest, bar = 25, off = 0), with one conversion function between them. That
  makes a checker's move `p - d` for *both* players, so every rule is written once instead of twice
  and mirrored — and a bear-off cannot end up subtly wrong for exactly one colour.
- **The whole turn is generated, not one move at a time.** "Use both dice if you can" and "play the
  higher die if only one" are properties of the turn, not of a move: a move that looks fine can
  strand the other die. So the generator enumerates every legal sequence, keeps the longest, and —
  when the longest is a single die — keeps only those playing the higher. Two filters replace a pile
  of special cases, and interactive play is served from the same source of truth, so a player is
  never offered a move that leads to a dead end.
- **The transcript stores the die used, not the distance moved.** Bearing off from the 3-point with a
  5 has `from-to = 3` and `die = 5`; deriving it would record the wrong die exactly where the rules
  are subtlest.

**🩸 The fuzz harness earned its place on the first run.** A checker was being deleted on every hit:
the blot was removed using the MOVER's point number, which names the mirror-image point in the
opponent's frame — so the real blot survived, a phantom checker appeared elsewhere, and the board
silently drifted. It is the one operation where both coordinate frames name the same physical point.
**The hand-written hit test did not catch it**: in that particular shape the two errors cancelled in
the per-side totals, so the 15-checker invariant still held. Random games found it in minutes.
Fixed by resolving the destination to an absolute point once and using it for both checkers, and
pinned by a regression test that asserts *where* the checkers ended up rather than a total that can
be right by accident — mutation-tested by reintroducing the bug and confirming the test fails.

**Cross-language contract:** `webapp/lib/games/backgammon-fixtures.json` — 7 positions, 10
legal-play sets (including the tricky ones: must-play-the-higher-die, only-the-lower-playable,
closed board, bearing off a 6 from the 4-point, no overshoot past a checker behind), and a complete
70-ply game with the board and state hash after every ply. The C# suite asserts the engine
reproduces the file exactly; the Phase 4 TypeScript verifier will be held to the same bytes. One
file, two languages — golden values duplicated per language drift, and a drifting contract makes a
verifier that calls honest games tampered.

## Phase 2 — Table design system: board, checkers, dice, motion, sound

The phase that decides whether this feels like a product or a prototype. Nothing here is gameplay
logic — it is the rendering and motion layer the next six phases build on, driven by fixtures from
the Phase 1 engine (no server needed).

- **Art direction pass first, code second:** one written direction (palette against the existing
  glass/green brand, felt + wood materials, lighting, checker profile, dice faces, typography for
  clocks and scores), reviewed with Ramin before implementation. Generated texture/hero art via
  `C:\Ramin\Create_image`.
- **Renderer decision, justified in writing:** SVG + GPU-composited transforms is the default
  (crisp at any DPI, themeable via CSS variables, cheap to make accessible, and the same asset
  doubles as the marketing hero). WebGL is only chosen if the direction demands real 3D — it costs
  accessibility and bundle size, and the board is a 2D surface.
- **Motion language:** checker pick-up/drag/snap with spring physics, dice tumble-and-settle,
  hit → bar arc, bear-off flourish, turn hand-off, clock urgency. Every animation gets a duration
  and easing in one shared spec so the whole table moves like one object.
  `prefers-reduced-motion` is honoured everywhere with a still-legible fallback.
- **Sound set:** checker click on felt, dice rattle, hit, bear-off, low-clock tick. Off by default
  until the user opts in, persisted, mobile-unlock handled.
- **Dependencies:** decided here with a per-library justification and bundle cost. Ramin has
  pre-approved installing what the quality bar needs.
- **Responsive + touch from day one:** mobile portrait, mobile landscape, tablet, desktop; 44px
  minimum touch targets; the board never scrolls the page while dragging.
- **Storybook-style harness route** (dev-only) that renders the board from engine fixtures — the
  positions from Phase 1's tricky-case list — so the visuals can be reviewed without a live match.

**Deliverable (met):** the written direction is [`games-backgammon-design.md`](games-backgammon-design.md);
the board is `components/games/backgammon/`, the model and motion spec are `lib/games/`, and the
review harness is **`/admin/games/board`** (admin-only, behind the new `games.view` capability).

**What was decided, and why:**

- **SVG, not Canvas or WebGL.** A board is thirty-odd static shapes, not a particle field. SVG keeps
  every point and checker a real element that can take a focus ring, an `aria-label` and a pointer
  handler — so keyboard play and screen readers are a property of the renderer instead of a
  rebuild — stays crisp at any DPI, and drops into the Phase 8 landing page as the hero without a
  screenshot. WebGL would look striking and cost a second renderer on low-end phones, the whole
  accessibility story, and a flat surface pretending to have a camera over it.
- **No new dependency, and that is a conclusion rather than a reflex.** Every animation that gives
  this table its feel is bespoke — a die settling on a face that is already decided, a hit arcing to
  the bar, a checker shrinking into the tray. A library would host those, not author them. The one
  thing it genuinely provides is an interruptible spring, which is ~40 lines in
  `lib/games/backgammon-motion.ts` and is better tuned by hand against the real board than by
  importing 34 KB and a version-coupling to React 19 / Next 16.
- **Sound is synthesised, not sampled** — no assets, nothing for the CSP to allow, nothing to fetch
  before the first click, and a dice roll built from randomised transients never sounds like the
  same recording twice. Off until asked for, and remembered.
- **The harness is driven by the ENGINE's fixtures, not by mock data.** Every position on that page
  came out of the C# engine, so anything that looks wrong is a rendering bug and never a position
  the real game could not reach. Stepping the recorded 70-ply game re-applies each move through the
  TypeScript model and compares against what the engine wrote — cross-language drift surfaces there
  rather than in Phase 4 with a player asking why their match will not verify.

**🩸 Three things the first render taught, all now rules in the design doc:**

1. **An SVG `<rect>` with no fill paints BLACK.** The invisible hit-areas over each point took their
   `fill: transparent` from a stylesheet, so the entire playfield rendered as a black slab until
   `board.css` loaded. Structure that must be right without CSS does not live in CSS — it is a
   presentation attribute now.
2. **Colours need literal fallbacks.** `var(--bgm-x)` alone makes the markup a board *only inside
   this app*; `var(--bgm-x, #hex)` keeps theming and makes it correct standalone, which is what the
   "same asset is the marketing hero" claim actually requires.
3. **Derive geometry, do not hard-code it.** "Five checkers at full size" overflowed the point,
   because five 64-wide checkers do not fit in a 300-long one. The spacing is now computed from the
   point so the rule and the geometry cannot disagree.

**Deployed 2026-07-25** — web only (`pm2 reload clover-web`, rolling; .NET, worker and wallet never
restarted; no dependency change so no `npm install`). Rollback `/home/clover/deploy-backup-20260725-101452`.
Verified on the box: new BUILD_ID, the `/admin/games/board` route present in the server bundle, the
board's CSS in the static chunks, site 200 locally and through Cloudflare, `/admin/games/board` → 307
(the admin guard, which is the correct answer to an unauthenticated probe), worker 0 tick failures,
8/8 PM2 online.

**Verified by rendering, not by reading:** the board was rasterised from the real server-rendered
markup at several fixtures — opening, a position with checkers on the bar and blots on both sides,
and a bear-off race — from both seats, and inspected. That is how the black playfield, the
overflowing stacks and dice sitting on top of a checker column were all found and fixed.

## Phase 3 — Realtime: SignalR GameHub + matchmaking + free play

- **GameHub** (WebSocket, ASP.NET SignalR): `JoinMatch`, `Roll`, `Move`, `Resign`, `OfferRematch`,
  server → client: state snapshots, opponent presence, clock sync. Every mutation re-validated
  against the engine server-side; client legality hints are cosmetic.
- **Auth on the socket**: Supabase JWT validation on hub connect (same as REST), user↔connection
  mapping, one active connection per player per match (new connection supersedes).
- **Topology — checked 2026-07-25, no backplane needed.** `pm2 list` on the box: `clover-api` runs as
  a **single `fork` instance** (it is `clover-web` that runs 4 in cluster mode). So SignalR needs
  neither the Redis backplane nor sticky routing. Redis *is* active on the box if a second api
  instance ever appears — but adding a backplane now would be solving a problem that does not exist.
  Re-check this before Phase 3 rather than trusting this line: it is a fact about a running box.

- 🚨 **Route the authed game at `/play/…`, NOT `/games/…` — a collision this plan originally walked
  straight into.** `webapp/proxy.ts` tests `isLocalizedPublicPath(pathname)` and **returns early**
  (line ~185) *before* it ever reaches the `protectedRoutes` check. `isLocalizedPublicPath` matches
  on prefix (`p === r || p.startsWith(r + '/')`). So the moment Phase 8 adds `/games` to
  `localizedRoutes` for the public marketing pages, a dashboard route at `/games/backgammon` would
  be swallowed by the intl middleware and **served with no auth guard at all** — a live, staked game
  reachable logged-out.
  The codebase already solved this once and the fix is its house style: public `/lottery/[id]` is
  localized, the authed area is `/lotteries` — deliberately *not* a shared prefix. Follow it:
  **authed play `/play/backgammon` (added to `protectedRoutes`), public marketing `/games` +
  `/games/backgammon` (added to `localizedRoutes` in Phase 8).** Neither prefix contains the other.
- **Matchmaking:** quick-match queue (stake-band + free), direct challenge (existing follows/messaging),
  open-challenges list. Challenge accept → `matched`.
- **Server clocks:** per-move timer + reserve bank (defaults in `games_settings`: 20s/move + 120s
  reserve). Clock authoritative server-side, ticked on server timestamps only.
- **Reconnect v1:** on rejoin, full state + clock resync from server; TV-style "opponent reconnecting"
  banner. (Full fairness policy is Phase 6; here just make resync correct.)
- **Free play E2E** at `(dashboard)/play/backgammon` (auth-only — and see the routing note above),
  rendered on the **Phase 2 board** — this is the first time a human plays a real game, and it
  should already look finished.
- Webapp gotchas: prod build serves `:3001` (`next build` required to see changes); no
  `next/font/google` (Fontsource only); if `next build` errors in `.next/dev/types/*` → delete the
  whole `.next` and rebuild.

**Deliverable:** two accounts can play a full free game live, with clocks, on the prod build.

## Phase 4 — Provably-fair dice: commit-reveal + TRON anchor + public verify

Mirrors the lottery's provable fairness so "no cheating" is *checkable*, not a promise:

- At `matched`: server generates `server_seed`, stores + publishes `SHA256(server_seed)` (the commit);
  each player submits a `client_seed` (auto-generated, user-overridable); a recent **TRON block
  hash + height** is snapshotted as the public entropy anchor (same beacon idea as the draw).
- Each roll `i`: `HMAC-SHA256(server_seed, matchId|blockHash|seedA|seedB|i)` → two dice via unbiased
  rejection sampling (no modulo bias). Roll index increments per turn; all inputs land in `game_moves`.
- At match end (or void): `server_seed` revealed; transcript complete.
  ⚠️ `server_seed` is a **new column with no browser grant** — Phase 0's column-scoped SELECT keeps
  it invisible by default. Do not "fix" that by granting the table.
- **Public verify page `/verify/game/:id`** + **`lib/backgammon-verify.ts`**: recomputes the commit,
  every roll, and replays every move through a TS port of the engine's legality check on the
  canonical stream — byte-identical to C# (fixtures cross-tested in CI from Phase 1).
- Verify page is public + SEO-indexable (it's marketing: "click, verify, trust") and renders the
  Phase 2 board in replay mode.

**Deliverable:** finished matches independently verifiable in the browser; commit shown in-game
before the first roll.

## Phase 5 — Betting: escrow + settlement + rake (money path)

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

## Phase 6 — Fair play: disconnects, abandonment, disputes, recovery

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

## Phase 7 — Admin suite: `/admin/games`

Full management tools (Ramin's requirement — everything operable without SQL):

- **Registry:** per-game status (`hidden`/`coming_soon`/`free_only`/`live`), per-group visibility
  checkboxes, min/max stake, rake bps, sort; section master switch. Changes audit-logged.
- **Live ops:** active-matches monitor (players, stake, clock, connection state, realtime), match
  inspector (read-only board + transcript), force-void (refund both) behind the approval gate.
- **Adjudication:** Phase 6 queue UI — replay viewer, verdict buttons (approval-gated).
- **Finance:** escrow ledger, per-match invariant check (`locks = payout+rake+refund`), rake revenue
  totals/series, daily settlement audit.
- **Metrics:** matches/day, unique players, free↔staked ratio, avg stake, disconnect/forfeit rates,
  abuse-score list.
- **RBAC:** capability keys shipped in Phase 0 — `games.view`, `games.manage` (registry),
  `games.moderate` (live ops), `games.adjudicate` (money → default `approval` state). Owner full.

**Deliverable:** every knob above works from the panel; money actions produce approval requests.

## Phase 8 — Public pages + SEO + guest visibility

Guests see it, Google indexes it, playing requires signup:

- **Public routes** (marketing route group): `/games` hub + `/games/backgammon` landing — a prefix
  that deliberately does NOT contain the authed `/play/…` routes (see the Phase 3 routing note) — what it is,
  how provably-fair dice work (link a real `/verify/game/:id`), rules primer, the Phase 2 board as
  the hero, FAQ, stake ranges, register CTA. Read-only lobby teaser (counts + anonymized open
  challenges).
- **The two Next traps for new public pages (both have bitten before — do NOT skip):**
  1. **No idle-async `page.tsx`** — an `await`/DB fetch in a server page body = blank 200 via the
     async root layout; fetches go in a `<Suspense>` child.
  2. **Register the routes in `proxy.ts` AND `sitemap.ts`** — otherwise 404 in prod / invisible to
     crawlers. ⚠️ Adding `/games` to `localizedRoutes` is the exact moment the Phase 3 routing trap
     would arm itself: `isLocalizedPublicPath` matches by PREFIX and returns before the auth check,
     so anything under `/games/` would lose its guard. Confirm the authed game still lives at
     `/play/…` before adding the prefix.
- **SEO:** JSON-LD (`Game` schema on the landing, `FAQPage` for the FAQ, breadcrumbs), title/meta/OG
  per locale, hreflang via the existing i18n URL-locale machinery, `/llms.txt` update, internal links
  (landing header, `/how-it-works`), IndexNow ping post-deploy, umami events (view, register-CTA,
  first-match).
- **Gating:** dashboard game routes stay auth-only; public pages honor the Phase 0 visibility rules
  (`hidden_for_groups` containing `guest` hides from logged-out + crawlers via the same filter).

**Deliverable:** public pages live per visibility flags, sitemap/hreflang/JSON-LD validated,
Lighthouse SEO green.

## Phase 9 — Lobby & history polish, i18n 22, tour, launch

- **Around the game:** match lobby polish, match history + replay viewer in profile, per-user stats
  (games, win rate, TRX won), rematch flow, share-a-challenge link.
- **i18n:** all game UI + public pages through the 22-locale pipeline (`i18n:check` gate); inline
  en/fa is acceptable during Phases 2–8 only.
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

- Model: **Opus 5**, strictly phase-by-phase with Ramin's approval between phases. Commit **and
  push** at each phase end; deploy when the phase produces something worth having on the box.
- Ramin tests ONLY once deployed; verify your own work yourself (build green, probes, suite).
- Money-path claims require live-DB probe proof, not reasoning.
- Any workflow run spawning >5 subagents → ask Ramin first.
- The DB is **self-hosted** now (`/opt/supabase` on the OVH box) — migrations are applied there via
  `docker exec supabase-db psql -U postgres`, NOT through the Supabase cloud MCP (that project is
  rollback-only). Track every migration in `supabase/migrations/` for parity.
- Box has no `.git`; ship via `git archive` per the deploy runbook. `.NET` builds `-c Debug` on the box.
