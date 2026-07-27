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

> ## 📍 STATUS — 2026-07-26
>
> **All 10 phases (0–9) are built. Phase 9 is the last one.** A backgammon match can be played end to
> end — free or for a TRX stake — with provably-fair dice, a public verifier, escrowed stakes, atomic
> settlement, a fair-play layer that guarantees a match holding money can always reach an end, a full
> admin control room at **`/admin/games`**, public marketing pages at **`/games`**, a real lobby with
> directed and link challenges, per-player history with a replay viewer, and the whole surface in
> **22 languages**.
>
> 🟢 **THE SECTION IS NO LONGER DARK.** Ramin opened it himself: `games_settings.enabled = true` **and**
> `games.status = 'live'`. So today **every signed-in member can play backgammon**, and the public
> pages, sitemap, `llms.txt` and `/browse` link are all live. Live data at the end of Phase 9:
> 2 finished matches, 0 ledger rows, mainnet, 0 alerts.
>
> 🚨 **ONE THING IS HALF-OPEN AND IT IS THE MONEY.** `status = 'live'` means the registry reports
> `staking: true`, so the lobby offers stake buttons of 10–1000 TRX — but **there is no active
> `games_escrow` wallet on `tron_mainnet`** (`platform_wallets` holds only `platform_fee` and `pro`).
> A staked match therefore **refuses to start** and raises a crit alert. That is the designed
> fail-closed behaviour and no coin can move, but the path is visibly broken for anyone who picks a
> stake. Verified 2026-07-26: `active games_escrow on current network = 0`, and no alert has fired yet
> because nobody has tried.
>
> ⏭️ **What is left is not code:**
>
> 1. **Generate the `games_escrow` wallet** — Finance → Wallets, or
>    `POST /api/v1/admin/finance/wallets/generate {"role":"games_escrow"}`. This is the one step with no
>    button in the games panel, and with the status already `live` it is now **urgent** rather than
>    merely pending. (Alternatively set the status back to `free_only` until the wallet exists — that
>    closes the stake buttons and leaves free play running.)
> 2. **Ramin's own E2E, on the deployed box** — by standing policy that happens after a deploy and only
>    by him. Never per-phase.
> 3. ⏸️ **IndexNow has still not been pinged.** Phase 8 deliberately held it back while the URLs 404'd.
>    They now resolve, so this is worth doing — `IndexNowClient` takes a path list.

---

## 🔦 What "the section is dark" means, and how to turn it on

Three independent switches decide whether anyone can see or play a game. All three must be open. They
are separate on purpose: one is "is this product live at all", one is "is this particular game ready",
and one is "which kinds of visitor may see it".

| # | Switch | Where it lives | Today | What it controls |
|---|--------|----------------|-------|------------------|
| 1 | **Section master** | `platform_settings.games_settings → enabled` | **`true`** 🟢 (Ramin, 2026-07-25 18:45 UTC) | Off ⇒ the whole Games section does not exist for anyone but an admin, whatever the other two say. |
| 2 | **Per-game status** | `games.status` for `slug='backgammon'` | **`live`** 🟢 (Ramin, by 2026-07-26) — ⚠️ but see the escrow warning above | `hidden` = invisible · `coming_soon` = visible teaser, not playable · `free_only` = playable, stake 0 · `live` = free **and** staked. |
| 3 | **Per-group visibility** | `games.hidden_for_groups` | `[]` 🟢 | A jsonb array of `guest` / `authenticated` / `creator`. Anyone in a listed group does not see the game at all. Empty = everyone. **Already correct.** |

**Right now (0 of 3 closed): the section is fully OPEN.** All three switches are green, so any
signed-in member can play at `/play/backgammon`, guests see the public pages, and the sitemap,
`llms.txt` and `/browse` all list it. ⚠️ Because switch 2 is `live` rather than `free_only`, the
lobby also offers stakes — and the **escrow wallet that staking needs does not exist yet**, so those
buttons lead to a refusal. See *Turning STAKING on* below; step 1 is the missing one.

### To open it for free play by everyone

🎛️ **The normal way is `/admin/games`** (Phase 7): set the master switch on and the game's status to
*Free play only*. Two saves, each audit-logged, each capability-gated.

The SQL below is kept because it is still the fastest way to *check* a switch, and because an admin
panel that will not start is not a way to turn a section on. Both values in one statement so the
section can never be half-open:

```bash
ssh -i ~/.ssh/clover_server root@54.37.99.20 "docker exec supabase-db psql -U postgres -d postgres -c \"update public.platform_settings set value = jsonb_set(value,'{enabled}','true') where key='games_settings'; update public.games set status='free_only' where slug='backgammon';\""
```

After that: **every logged-in user** can play at `/play/backgammon`, and the registry endpoint returns
backgammon to guests too. Play is FREE at `free_only` — see below for what staking additionally needs.

To close it again, set `enabled` back to `false` (switch 1 alone is enough — it overrides the rest).

### Turning STAKING on — three steps, and the first is easy to forget

Since Phase 5 the money path exists, but it takes more than flipping a switch:

1. **Generate the games escrow wallet** — ⚠️ **the one step with no button in the games panel**:
   `POST /api/v1/admin/finance/wallets/generate` with `{"role":"games_escrow"}`, or Finance → Wallets.
   It holds a loser's stake for the ~minute between the two settlement legs and keeps the rake
   afterwards as the residual. Without an active one on the current network, a staked match refuses to
   start and raises a crit alert — deliberately loud, because the alternative is two players staring at
   a board that never deals. `/admin/games` shows this as **Staking readiness: MISSING** and warns
   inline the moment anyone selects `live`.
2. **`games_settings.enabled = true`** (switch 1 above) — the master switch on `/admin/games`.
3. **`games.status = 'live'`** — the status dropdown on the same page. `free_only` means exactly what it
   says; `live` is the only status that opens staking, and the server checks it again before holding a
   single sun.

Stake bounds ship at **10–1000 TRX** with a **2000 TRX per-user daily cap**, all three editable on
`/admin/games`. The 10 TRX floor is not greed: every settlement withholds a 0.5 TRX network-fee reserve,
so at a 1 TRX stake the chain would take a bigger cut than the house. The escrow wallet is deliberately
**not sweepable** — sweeping it could carry away coin owed to a winner who has not been paid yet. A
rake-only sweep is still unbuilt; `/admin/games/finance` shows the outstanding float it would have to
respect.

**What flipping it now DOES do (changed by Phase 8):** the public `/games` hub and `/games/backgammon`
landing become reachable, enter the sitemap and `llms.txt`, and `/browse` grows a Games link — all
within about 30 seconds, because each of those reads the registry with no credentials and caches it
briefly. Turning it back off removes all of them again on the same clock.
**Since Phase 9 there is also** a Games entry in the app's own sidebar and mobile menu, a link in the
landing header, a callout on `/how-it-works` and `/faq`, and the whole surface in 22 languages. Each of
those asks the API whether the section is visible rather than knowing the rule, so closing the section
removes all of them too.

## ▶ START HERE — handoff as of 2026-07-26 (end of Phase 9 — the last phase)

### The four lines a fresh session needs before anything else

1. **All ten phases (0–9) are built, committed, pushed and deployed to production.** Nothing is
   uncommitted and nothing is unpushed.
2. 🟢 **The section is OPEN** — Ramin set `games_settings.enabled = true` and `games.status = 'live'`
   himself. Any signed-in member can play; guests see `/games`.
3. 🚨 **Staking is switched on but has no escrow wallet.** `platform_wallets` has no `games_escrow` row
   on `tron_mainnet`, so the lobby offers stakes that cannot start. Fail-closed, no money at risk, but
   broken to a user — generate the wallet, or drop the status back to `free_only` until it exists.
   Ramin's own E2E happens on the box after a deploy and only by him; and IndexNow should now be
   pinged, which Phase 8 deliberately held back while the URLs 404'd.
4. ⚠️ **If you have been asked to "do Phase 8 or 9": both are done and live.** Read the `✅ Shipped`
   section of the phase in question before writing anything.

### The live state, read from production 2026-07-25 (not recalled)

| Fact | Value |
|---|---|
| Section master (`games_settings→enabled`) | **`true`** 🟢 — Ramin, 18:45 UTC, via `/admin/games` |
| `games.status` (backgammon) | **`hidden`** 🔴 — the only closed switch |
| `games.hidden_for_groups` | `[]` 🟢 |
| Stake bounds · rake · daily cap | 10–1000 TRX · 500 bps · 2000 TRX |
| Matches · moves · ledger rows | **0 · 0 · 0** |
| `games_escrow` wallet | **none** — staked play refuses until one exists |
| Network | `mainnet` |
| pm2 | 8/8 online; `clover-wallet` and `clover-umami` untouched by every games deploy |

### What Ramin owes, in order

1. **Flip `games.status`** on `/admin/games` — *Free play only* opens free play to every registered
   user and lights the public pages; *Live* additionally opens staking.
2. **Generate the `games_escrow` wallet** (Finance → Wallets, role `games_escrow`) — **only needed for
   staking**, and the one step in the whole section with no button of its own. The panel already
   reports its absence as *Staking readiness: MISSING*.
3. **His E2E**, on the deployed box. Standing policy: he tests after a deploy, never per phase.

🎛️ **The thing Phase 7 changed for the operator:** every switch in "What 'the section is dark' means"
below is now a **control in `/admin/games`**, not a SQL statement against production. The SQL is kept
in this document because it is still the fastest way to check what a switch actually is, and because
an admin panel that cannot start is not a way to turn a section on — but it is no longer the only way.

### 🚨 Phase 6 in one paragraph, because the admin screens sit on top of it

Every state a match can be in now has something that moves it forward. The **clock sweeper** ends
matches that are running; the **recovery sweeper** (`GameRecoverySweeper`, every 60s and at startup)
expires challenges nobody took, rebuilds unreadable positions from the append-only transcript
(`BackgammonReplay`), and voids what it cannot rebuild; **adjudication** is where anything ambiguous
parks, with stakes still held. Three admin actions already exist in
`webapp/lib/admin/registry.ts` — `game.open_dispute`, `game.void_match` (`games.moderate`) and
`game.award_match` (`games.adjudicate`, approval-gated) — Phase 7 gave them buttons and added no logic.
Ending a match with money on it goes through `void_game_match` / `award_game_match` / the ordinary
settlement path, and nothing else may write a settled match by hand.

### 🚨 The money path exists now. Six things about it that are not obvious from the code

1. **There is no internal balance on this platform, and that is why the escrow looks the way it
   does.** A user's money IS the on-chain balance of their own custodial wallet. So a staked match
   takes a HOLD (a `game_ledger.stake_lock` row; nothing moves) and settles with ONE real transfer
   afterwards, from the loser's wallet only. Full argument in the Phase 5 section below.
2. **A hold is only a hold if every spend path subtracts it.** Five do: `claim_withdrawal` (inside
   the function, under the row lock), the ticket handler, the creator-plan handler, the
   creator-invite handler, and the two API pre-checks. `GameStakeHold` is the one place that asks.
   **Anything new that can move a user's coin must subtract it too.**
3. **The game legs are excluded from `DrawService.ReconcileConfirmingPayoutsAsync` on purpose.**
   Left in, the lottery reconciler would flip them to `completed` without releasing the loser's
   escrow hold — and the coin would stay reserved forever. One money path, one owner.
4. **The loser's hold is released on CHAIN CONFIRMATION, not at settlement.** Until the transfer is
   in a block their chain balance still shows the stake, so releasing earlier lets them spend it
   twice. The winner's hold is released at settlement, because their stake was never going anywhere.
5. **Staked play needs an ops step Ramin must do — see "Turning staking on" below.** Without an
   active `games_escrow` platform wallet, a staked match refuses to start and raises a crit alert.
6. **`Σ(locks) = Σ(payout + rake + refund)` is asserted at WRITE time**, inside `settle_game_match`
   and `refund_game_match`, so an unbalanced ledger cannot be committed. `game_settlement_audit()`
   exists to catch what did NOT go through those functions.

### 🚨 What every later phase must not get wrong

1. **Never write `game_matches` from an admin screen or a new service.** `game.open_dispute`,
   `game.void_match` and `game.award_match` call database functions that settle AND flip the status in
   one transaction, asserting the ledger invariant before they commit. Anything that writes the row
   directly is a second settlement implementation nothing holds to the first. Phase 7's panel obeys
   this: it reads the ledger and never re-derives what a match pays.
2. **Read [[live-db-probe-techniques]] before claiming any money fix works.** A single-connection
   test passes even with `FOR UPDATE` deleted; the real probe is two psql connections with
   `lock_timeout` — and **confirm the mutant genuinely differs before believing it passed**, which
   Phase 6 learned the hard way when an extraction produced an empty file and the mutation test
   silently measured nothing.
3. **Check which database a probe is talking to.** The dev machine's `webapp/.env.local` still points at
   the **rollback-only cloud project**, which has none of the games tables — a probe run there reports
   `PGRST205 · could not find the table` for every one of them and looks exactly like a missing
   migration. Production is `db.myclover.win`. Prefer running probes on the box; `npm run
   games:admin-probe` exists for precisely this and prints the host it used.
4. **The escrow wallet is deliberately NOT sweepable.** If a rake sweep is ever added, it must sweep
   only the balance above the outstanding float — `game_ledger` knows the difference between rake earned
   and stakes in transit, and the finance page shows both.
5. **Presence never goes in a row.** It is the API process's own socket table. Anything that needs it
   asks `GET /api/v1/admin/games/presence`, and treats "not been told" as its own state.
6. **Never restate the visibility rule a fourth time.** It lives in the RLS policies, in
   `GamesService`'s SQL, and in `lib/games/registry.ts` for rendering. Everything since reaches it by
   *asking the API with no credentials* — which is what `lib/games/public.ts` does, and why nothing in
   the webapp can show a hidden game: it never receives one. A new surface that needs to know what a
   guest may see calls that, or calls the API the same way.
7. **A dark section must be silent everywhere, not merely unlinked.** The sitemap, `llms.txt` and the
   `/browse` link are each gated on the same credential-free read. A sitemap entry for a page that
   404s announces the section as loudly as the page would.
8. **Run box builds detached.** `nohup npx next build > /tmp/build.log 2>&1 &` and poll the log: a
   plain SSH session dies with the connection and leaves `.next` half-written under four live workers.
   Rebuild `.next` fully *before* reloading pm2, not underneath it — Phase 8 did and produced zero
   `ChunkLoadError`s where Phase 7 produced a burst.

### 🩸 Four ways a probe lied in this initiative, and the control that caught each

Every one of these looked like a real finding. None of them was. **State the control before believing
the result.**

| The probe said | It actually meant | The control |
|---|---|---|
| `PGRST205 · could not find the table 'public.game_matches'` | The probe was talking to the **rollback-only cloud project**; production is `db.myclover.win` | Check the host. `npm run games:admin-probe` prints it |
| Every route 404s on `:3000` | `:3000` on this machine is a **different app** | `/login` 404s there too; ours is `:3001` |
| `strings -e l` finds **0** occurrences of `admin/games` | A `[Route("…")]` argument is **UTF-8 attribute metadata**, not a UTF-16 user string | `admin/draws`, deployed for months, shows the identical pattern; `admin/gamez` shows 0 |
| **0** hreflang alternates on the new public pages | Next emits React's camelCase `hrefLang` | `/how-it-works`, correct for weeks, reports 0 to the same grep |

Two more of the same family: a 404 from an authed `/api/v1` route proves nothing (an absent route
401s, and an absent path under a routed controller 404s with an **empty body** — the body is the
discriminator), and a public page still serving old content after a switch is flipped may simply be
**stale-while-revalidate holding the last good render** because revalidation failed, not a leak.

### What exists right now

**📒 See the Ledger below** — one table, checked against the live box, of everything built and
everything left. It deliberately replaced the second inventory that used to live here: two lists of
the same facts is how one of them quietly goes stale.

### 🧱 Where each knob lives, and which screen operates it

| Thing | Stored as | Operated from |
|---|---|---|
| The three switches | `platform_settings.games_settings→enabled`, `games.status`, `games.hidden_for_groups` | `/admin/games` |
| Stake bounds / rake | `games.min_stake_sun`, `max_stake_sun`, `rake_bps` | `/admin/games` · live values: 10–1000 TRX, 500 bps |
| Fair-play knobs | `games_settings`: clock, `daily_stake_cap_sun`, `abuse_timeout_limit`, `abuse_window_hours`, `abandon_matched_seconds`, `matchmaking.challenge_expiry_seconds` | `/admin/games` · all read live except the clock/rake, which snapshot per match. `matchmaking.queue_timeout_seconds` and `default_rake_bps` are **read by nothing** and deliberately not shown |
| Live matches | `game_matches` + `idx_game_matches_active` | `/admin/games/matches` · presence comes from `GET /api/v1/admin/games/presence`, never from Postgres |
| The adjudication queue | `status='adjudicating'` + `idx_game_matches_disputed`, `disputed_at`, `dispute_reason` | `/admin/games/matches?filter=disputed` |
| Verdicts | registry actions `game.open_dispute`, `game.void_match`, `game.award_match` | the match inspector · they call DB functions, and nothing else may end a match with money on it |
| Finance | `game_ledger` (4 kinds), `game_matches.rake_sun/payout_sun/settled_at/disbursed_at`, `game_settlement_audit()` | `/admin/games/finance` · the invariant is asserted at write time; the audit is the "what bypassed it" view |
| Metrics | `game_matches` + `game_ledger` | `/admin/games/metrics` · nothing pre-aggregated, on purpose — a rollup table is a second source of truth that can stop being written |

⚠️ **`games.status` and `hidden_for_groups` are read in THREE places** — the migration's RLS policies,
`GamesService`'s SQL, and `webapp/lib/games/registry.ts`. A panel that changes what a status *means*
must change all three in the same commit.

**The section is DARK.** `platform_settings.games_settings.enabled = false` and the `backgammon` row
is `status='hidden'`, so none of this is visible to a user. Turning it on is an admin action; do not
flip it as a side effect of a phase.

⚠️ **Consequence for testing:** while the section is dark, only an **admin** passes the playability
check in `GameMatchService.LoadPlayableGameAsync`, so two admin accounts are needed — or the section
is turned on deliberately. To play with two ordinary accounts, an admin sets the master switch on and
the status to **Free play only** on `/admin/games`. Staked play additionally needs status **Live** and
an active `games_escrow` wallet — see "Turning STAKING on" above.

### Standing rules for every later phase

1. **RLS does not protect the API.** Every backend tier connects as `postgres`, which owns the tables
   and bypasses RLS. Any visibility or ownership rule must be re-stated in the service's SQL.
2. **`REVOKE` before `GRANT` on every new table**, and keep browser SELECT column-scoped — this stack
   auto-grants `ALL` on new `public` tables to `anon`/`authenticated`. See the Phase 0 section. Phase 4
   is the proof it was worth it: `server_seed` was deny-by-default the moment it existed.
3. **`server_seed` never reaches a live match's client.** The gate is the `WHERE` clause in
   `GetVerificationJsonAsync` plus the column grant — do not add a conditional projection beside it,
   and never "fix" a `permission denied` by granting the table.
4. **One snapshot payload serves both seats.** That is what stops the two boards from ever disagreeing.
   A per-viewer field gives it up; gate on match state instead.
5. **Any browser WebSocket carries a hub ticket, never the JWT** — nginx logs query strings. See
   `HubTicketStore`.
6. **Do not add a motion/animation dependency.** Phase 2 concluded none is needed and the reasoning is
   in `games-backgammon-design.md` §3. (Phase 3's one dependency was a wire protocol, not motion — the
   distinction is argued in `webapp/lib/games/game-connection.ts`.)
7. **`npm run games:verify-check` must stay green.** If it fails, the C# engine and the public verifier
   have drifted. Do NOT regenerate the fixtures to make it pass — they are the contract; find out which
   side moved.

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

### 🔒 Access model — re-confirmed by Ramin 2026-07-26, unchanged since

Stated again here because it is the thing most likely to be quietly "improved" by a later phase:

1. **Guests SEE the section.** The registry endpoint is `[AllowAnonymous]` and answers a logged-out
   visitor with the same visibility-filtered list anyone else gets. Phase 8 gives them a page to look
   at; the API side has behaved this way since Phase 0.
2. **Playing requires an account.** No guest play, no anonymous matches.
3. **EVERY registered user can play.** ⚠️ This is deliberately *unlike* the lottery side, where
   HOSTING is gated on creator status. There is no tier, no application, no quota for playing a game.
   If a phase ever finds itself adding a creator check to a play path, it has misread this.
4. **The admin can hide the whole section, or any individual game, from any group** — and that
   capability is the reason switches 1–3 above are three switches rather than one.

All four are true in code, and since Phase 7 all four are operable: point 4's per-group checkboxes are
on `/admin/games`, beside the status dropdown they work with.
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
| 3 | **Realtime**: SignalR hub, matchmaking, clocks, free play on the real board | ✅ **done + deployed** 2026-07-26 | `4bde57b` |
| 4 | **Provably-fair dice**: commit-reveal + TRON anchor + /verify | ✅ **done + deployed** 2026-07-26 | `98053d9` |
| 5 | Betting: escrow, settlement, rake (money path) | ✅ **done + deployed** 2026-07-26 | `706d25f` |
| 6 | Fair play: disconnects, abandonment, disputes, recovery | ✅ **done + deployed** 2026-07-26 | `f6ac0e3` |
| 7 | Admin suite: /admin/games (registry, live ops, finance, adjudication) | ✅ **done + deployed** 2026-07-25 | `ac0605f` |
| 8 | Public pages + SEO + guest visibility | ✅ **done + deployed** 2026-07-25 | `49ed582` |
| 9 | Match lobby & history polish, i18n 22, tour step, launch checklist | ☐ | — |

### 📒 Ledger — everything built, everything left (verified against the live box, 2026-07-26)

Every line below was checked against the running system rather than recalled: the switches and counts
come from the database, the code paths from the deployed source, the state of each phase from its own
deploy record further down this file.

#### Built, deployed and live on the box — all invisible while the section is dark

| # | What | Where |
|---|---|---|
| 0 | Registry / match / transcript schema + the three-switch visibility framework | migration `20260725120000` |
| 0 | Registry API, visibility-filtered, `[AllowAnonymous]` so guests get the same filtered list | `Clover.Api/{Controllers,Services}/Games*.cs` |
| 0 | Admin capability keys `games.view / manage / moderate / adjudicate` | `webapp/lib/admin/capabilities.ts` |
| 1 | Backgammon rules engine — pure C#, no I/O, the sole authority on legality | `Clover.Core/Games/Backgammon/` |
| 1 | Cross-language contract + its gate | `backgammon-fixtures.json`, `npm run games:verify-check` |
| 2 | The SVG table: board, checkers, dice, motion spec, synthesised sound | `webapp/components/games/backgammon/`, `lib/games/backgammon-{board,motion}.ts` |
| 2 | Review harness (admin-only, `games.view`) | `/admin/games/board` |
| 3 | Match lifecycle: matchmaking, turn loop, transcript, timeouts | `Clover.Api/Services/GameMatchService.cs` |
| 3 | Match clock + settings snapshot + live-turn bridge | `Clover.Core/Games/` |
| 3 | SignalR hub, presence, clock sweeper, hub tickets | `Clover.Api/Games/` |
| 3 | The live table page + typed socket client | `webapp/app/(dashboard)/play/backgammon/`, `lib/games/game-connection.ts` |
| 3 | nginx WebSocket upgrade on `/api/v1` | **box-only, not in this repo** — snippet in the Phase 3+4 deploy record |
| 4 | Provably-fair dice: commit → unmined TRON block → reveal | `Clover.Core/Games/Backgammon/BackgammonFairness.cs`, migration `20260726090000` |
| 4 | Public verification endpoint (anonymous, finished matches only) | `GET /api/v1/games/matches/{id}/verify` |
| 4 | TS rules port + public verifier + the page | `webapp/lib/games/backgammon-{rules,verify}.ts`, `/verify/game/[id]` |
| 5 | Escrow ledger, stake lock, settlement, rake, refunds, the asserted invariant | migration `20260726120000` |
| 5 | The hold, subtracted by **every** path that can spend a wallet | `claim_withdrawal` + `GameStakeHold` in the ticket / plan / invite paths |
| 5 | The two on-chain settlement legs, their reconciler, the audit watchdog | `GameEscrowService`, `GameSettlementSweeper` |
| 5 | Stake ladder + pot panel on the table; shared money formula | `play/backgammon/`, `StakeTerms.cs`, `registry.ts#stakeTerms` |
| 6 | Grace floor (clock format v2) | `Clover.Core/Games/MatchClock.cs` |
| 6 | Transcript rebuild + the recovery sweeper | `BackgammonReplay.cs`, `GameRecoverySweeper.cs` |
| 6 | Stale-match sweep, abuse counter, dispute + verdict functions | migration `20260726140000` |
| 6 | The three admin verdict actions | `webapp/lib/admin/registry.ts`: `game.open_dispute`, `game.void_match`, `game.award_match` |
| 7 | Admin reads + the three registry write actions | `webapp/lib/admin/games.ts`, `games-actions.ts`, `registry.ts` (`game.set_section_enabled`, `game.save_settings`, `game.save_registry`) |
| 7 | Five screens: registry & visibility, matches, inspector, finance, metrics | `webapp/app/(admin)/admin/games/**` |
| 7 | The presence endpoint — the one admin read Postgres cannot answer | `Clover.Api/Controllers/AdminGamesController.cs`, `MatchPresence.PresentIn` |
| 7 | A probe that runs the admin data layer against any database | `npm run games:admin-probe` |
| 8 | Public hub + per-game landing, server-rendered end to end | `webapp/app/[locale]/games/**` |
| 8 | Server-only board (so the pages may `await`) | `webapp/components/games/backgammon/SsrBoard.tsx` |
| 8 | The guest-view reader — no credentials, so it inherits the visibility rule | `webapp/lib/games/public.ts` |
| 8 | Anonymized activity counts | `GET /api/v1/games/{slug}/lobby` |
| 8 | `Game` / `CollectionPage` / `FAQPage` / breadcrumb JSON-LD | `webapp/lib/seo/jsonld.ts` |
| 8 | Route + crawl registration, all gated on visibility | `proxy.ts`, `app/sitemap.ts`, `app/llms.txt/route.ts`, `/browse` |

**Live state, read from the database on 2026-07-25:** section master **`true`** — ⚠️ Ramin turned it on
himself from the new panel at 18:45 UTC (`game.section_toggle` is in the audit log), so switch 1 is now
OPEN and only `games.status` still holds the section dark — backgammon `hidden`,
`hidden_for_groups` `[]`, stake bounds `10–1000 TRX`, rake `500 bps`, daily cap `2000 TRX`, abuse
`3 / 24h`, **0** matches, **0** ledger rows, **0** transcript rows, **0** audit problems, all 10 games
SQL functions present, network `tron_mainnet`, **no `games_escrow` wallet yet**.

#### Every deploy, in one table

Each phase's own deploy record is further down this file; this is the index. No games deploy has ever
restarted `clover-wallet` or `clover-umami`, and each of their uptimes is the proof.

| Phase | Commit | Deployed | What moved | Rollback |
|---|---|---|---|---|
| 0 | `83312c4` | 2026-07-25 | API only | `deploy-backup-20260725-084833` |
| 1 | `493af76` | — | pure library, nothing called it | — |
| 2 | `3f9adf5` | 2026-07-25 | web only | `deploy-backup-20260725-101452` |
| 3+4 | `4bde57b` / `98053d9` | 2026-07-26 | API + web + migration + `npm install` + an nginx WebSocket rule | `deploy-backup-20260726-games34` |
| 5 | `706d25f` | 2026-07-25 16:14 UTC | API + web + migration | `deploy-backup-20260725-160820` |
| 6 | `f6ac0e3` | 2026-07-25 16:41 UTC | API + web + migration | `deploy-backup-20260725-163711` |
| 7 | `ac0605f` | 2026-07-25 18:29 UTC | API + web | `deploy-backup-20260725-181405` |
| 8 | `49ed582` | 2026-07-25 19:50 UTC | API + web | `deploy-backup-20260725-194326` |

⚠️ **The nginx WebSocket rule on `/api/v1` is server-only and is NOT in this repo** — the snippet lives
in the Phase 3+4 deploy record and a copy sits in that deploy's backup folder. A rebuilt box needs it
re-applied by hand or SignalR silently degrades to SSE.

#### Not built yet, in the order the plan runs them

| Phase | What is missing | Why it matters |
|---|---|---|
| 9 | Match lobby & history, replay viewer, per-user stats, rematch, share-a-challenge; **i18n across 22 locales**; tour step; launch checklist | The table, the pot panel and the verify page are English-only today |

#### Smaller things deliberately left behind, and where they belong

| What | Left to | Why it was not done now |
|---|---|---|
| A winner is not notified when they are paid | 9 | The ledger rows are inserted `confirming`, and `notify_on_transaction` only fires on `completed` — so nothing fires today. Wiring it is polish, not correctness. |
| The escrow wallet's accrued rake has no sweep | later | Sweeping it could carry away coin owed to a winner between the two settlement legs. `/admin/games/finance` now shows the outstanding float a rake-only sweep would have to respect, but the sweep itself is unbuilt. |
| No open-challenge lobby, no challenge-by-username | 9 | Matchmaking is quick-match only; the API has everything a lobby would read. |
| The opening is a coin flip recorded as ply 0 | — | Deliberate v1 simplification, not a gap; the traditional single-die roll-off has no UI. |
| `staking` match status is never written | — | Our escrow is one transaction, so it is structurally unobservable. Kept in the CHECK for a chain that ever needs a slow escrow. |

**Deliberate v1 simplifications** (recorded, not forgotten): no doubling cube · flat pot, so a gammon
or backgammon is *recorded* but does not multiply the payout · PvP only, no AI · no tournaments · no
spectators · the opening is a coin flip rather than the traditional roll-off.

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

### ✅ Shipped 2026-07-25

- **`Clover.Core/Games/`** — `MatchClock` (per-move budget + reserve bank), `MatchSettings` (the terms
  snapshot), `GameJson` (one options object for every jsonb blob a match writes), and
  `Backgammon/BackgammonMatchState` (the live-turn bridge). All pure, all tested.
- **`BackgammonGame.ParseCanonical`** — a READER for the engine's own canonical string, added because
  a live match reads its state back on every reconnect. It does not touch what `Canonical()` emits, so
  no recorded transcript can be invalidated by it.
- **`Clover.Api/Services/GameMatchService`** — matchmaking, the turn loop, the clock, the transcript.
- **`Clover.Api/Games/`** — `GameHub` (SignalR), `MatchPresence`, `MatchClockSweeper`, `HubTicketStore`.
- **`Clover.Api/Controllers/GameMatchesController`** — `/api/v1/games/matches/{quick,active,{id},…}`.
- **`webapp/app/(dashboard)/play/backgammon/`** + **`webapp/lib/games/game-connection.ts`**.
- `BackgammonBoard` gained `onBarClick`/`onTrayClick`/`bearOffTarget` — entering from the bar and
  bearing off are the two moves whose ends are not points, and without them they would have needed a
  control outside the board. A board with two of its moves in a side panel is a form, not a board.

**What was decided, and why:**

- **The turn is built one checker at a time, but the ENGINE's position never moves until it is
  finished.** `BackgammonMatchState` keeps the committed game frozen at turn start and accumulates the
  chosen moves beside it. That is not bookkeeping: "use as many dice as you can" and "play the higher
  die if only one will go" are properties of the *whole* turn, judged from the position as it was when
  the dice were rolled. Freezing it means the legality question the server asks is the question the
  rules ask — and it makes *take back* a list pop rather than a replay.
- **The turn commits itself the moment the engine offers nothing further.** No "Done" button: the
  engine's own generator decides when a turn is over, which covers "all dice spent" and "nothing else
  is legal" without the server distinguishing them, and means a player is never asked to acknowledge
  a move they could not avoid while their clock runs.
- **The clock never reads a clock.** Every `MatchClock` method takes `now` as an argument, so
  "flagged by one millisecond" and "acted with one millisecond left" are ordinary unit tests instead
  of a sleep and a hope. It is the only thing in this system that takes a game away from someone who
  did not lose it on the board, so it is tested at the boundary, from both seats.
- **A sweeper, not just the turn loop, enforces the clock.** Without it a clock only runs out when the
  loser next sends a message, so closing the tab makes you unloseable and your opponent waits forever.
  The sweeper keeps deadlines in memory and touches the database only when one passes; the flag itself
  is decided inside the row lock, so the cache decides *when to look* and Postgres decides what
  happened. It re-syncs from `game_matches` at startup, which is the answer to "the API restarted
  mid-game".
- **Two independent guards make a double-submit impossible**, and being independent is the point: the
  row lock (`SELECT … FOR UPDATE`) serializes actions on a match, and `UNIQUE (match_id, ply)` refuses
  the second write even if the lock were somehow lost. Both were probed against the live schema.
- **Matchmaking runs under one advisory lock.** `FOR UPDATE SKIP LOCKED` stops two joiners taking the
  same challenge; it does nothing about two players pressing "play" in the same instant, both finding
  nothing, and both posting a challenge — two people waiting for exactly the opponent they wanted.
  Matchmaking happens a handful of times a minute, so serializing it costs nothing.
- **The clock starts when both sockets are up, not when the challenge is accepted.** A player who has
  not loaded the board is not thinking, they are downloading. Presence lives in the hub (it is a fact
  about this process's connections), so the hub makes that call and the service stays storage-shaped.

**🔐 One dependency, and one security decision that came with it.**

`@microsoft/signalr@10.0.0` is the first new webapp dependency since Phase 0 — 65 KB in a chunk that
only the play route loads. It is not the same kind of decision Phase 2 refused: a motion library would
have *hosted* animations we were going to author anyway, whereas a realtime client implements a wire
protocol we do not define, versioned against a server we do not control. Its transport negotiation
also means the game works over SSE if the proxy is not passing `Upgrade` headers, where a hand-rolled
WebSocket would simply fail.

🩸 **What that dependency exposed.** A browser cannot put an `Authorization` header on a WebSocket
handshake, so every SignalR client puts its token in the query string — and nginx's default
`combined` log format logs `$request`, query included. The obvious implementation would have written
a **one-hour, full-account Supabase JWT into a plaintext file on every connection**, for a free game,
for reasons that have nothing to do with games. So the URL carries a **hub ticket** instead
(`HubTicketStore`): a random 32-byte value, minutes-long, exchanged back for the real token *only* on
the hub path, where the ordinary bearer pipeline still checks its signature and expiry. The JWT never
leaves the header. Anywhere else a ticket is not a JWT and simply fails, so this cannot become a
second, weaker way into the REST API.

**🔬 How Phase 3 was verified (no deploy, no E2E — those are Ramin's):**

- **356 xUnit tests green, 0 warnings** (was 285): the clock at its boundary, the turn bridge across a
  simulated reconnect, the settings snapshot, and the canonical reader — including that a canonical
  claiming a win its own board does not support is *refused*. That last one was **mutation-tested**:
  disabling the check makes the test fail, so it is load-bearing rather than decorative.
- **Every SQL statement the service issues was run against the REAL schema** on the box inside a
  `BEGIN … ROLLBACK`, with Dapper's parameters replaced by literals — proving the columns, casts,
  joins and the `network` default all exist. It left nothing behind (0 matches, 0 moves after).
- **Both database guards were probed and both bit**: a second row at ply 1 was refused by
  `UNIQUE (match_id, ply)`, and an `UPDATE` on a recorded ply was refused by the append-only trigger.
- **The board was rasterised and looked at**, not read: the bar pick-up ring, the bear-off tray
  highlight and the untouched opening position, from the real server-rendered markup.
- `tsc --noEmit` clean, `eslint` clean on the new files, `next build` green with `/play/backgammon`
  present. ⚠️ The temporary `/bgm-probe` route built for the rasterisation **was deleted before commit**.

**Known gaps, deliberately left to later phases:** ~~a challenge that is claimed but never joined
stays at `matched`~~ — **CLOSED by Phase 6**: `expire_stale_game_matches` cancels it after
`abandon_matched_seconds` (300s), and it is provably stake-free because the escrow is locked in the
transaction that deals the board. Still open: there is no lobby list of open challenges or direct
challenge-by-username (Phase 9); the opening is decided by a coin flip recorded as ply 0 rather than
by the traditional single-die-each roll-off (a deliberate v1 simplification, not a gap).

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

### ✅ Shipped 2026-07-26

- **Migration `20260726090000`** — `server_seed`, `server_seed_commit`, `client_seed_a/b`,
  `beacon_network`/`beacon_block_number`/`beacon_block_hash`, `roll_index`, `fairness_version`.
- **`Clover.Core/Games/Backgammon/BackgammonFairness.cs`** — the whole scheme, pure and tiny.
- **`GameMatchService`** — commit at `matched`, anchor at start, derived rolls, reveal at the end, and
  a public verification payload built in Postgres.
- **`GET /api/v1/games/matches/{id}/verify`** — anonymous, and the only place the seed is ever served.
- **`webapp/lib/games/backgammon-rules.ts`** — a real TypeScript port of the rules engine.
- **`webapp/lib/games/backgammon-verify.ts`** + **`/verify/game/[id]`** — the public page.
- **`npm run games:verify-check`** — the cross-language gate.

**What was decided, and why:**

- **A commitment alone is not enough, and the block is the reason.** Publishing `SHA256(seed)` stops
  the server changing its mind *after* the fact. It does nothing about generating a thousand seeds
  beforehand, simulating the game under each, and committing to the one that wins. Choosing a TRON
  height that has not been produced closes that: you cannot simulate what depends on a hash nobody has
  mined. The client seeds are the second, independent lock — a seed the server could not predict.
- **Bytes ≥ 252 are discarded, not reduced.** 256 is not a multiple of 6, so `byte % 6` alone makes
  faces 1–4 about 0.4% likelier than 5–6. Nobody would ever notice it in play. That is exactly why it
  had to go: the claim being made here is not "fair enough", it is "check the arithmetic yourself".
- **No CSPRNG fallback, ever.** A match with no commitment refuses to roll at all. A fallback that
  quietly produces unverifiable dice after a partial failure is the shape of an excuse that cannot be
  disproved afterwards — and it would appear precisely when something had already gone wrong.
- **Unanchored is reported, not hidden.** If the beacon is unreachable when play begins, free play
  proceeds and the verify page says the chain link is missing. A staked match refuses to start —
  written now, dead until Phase 5, so the money path cannot inherit the lenient branch by default.
- **The seed's gate is a `WHERE` clause, not a conditional column.** The verification query does not
  match a row that is still playable, so there is no branch anywhere that could later be edited into
  serving a live match's seed. The Phase 0 column-scoped grant keeps it out of browser reads too —
  verified on the box: `server_seed` is SELECT-able by `postgres` and `service_role` and nobody else.
- **The verifier is a rules engine, not a hash check wearing one's coat.** It replays every move
  through a port of the same generator the server used. Anything less would verify that the dice were
  fair while taking "and the moves were legal" entirely on trust.

**🩸 The port's one real subtlety, and it would have made the verifier lie.** A move's canonical
notation does not include the die: `4/off` is `4/off` whether it was borne off with a 5 or a 6. The C#
engine de-duplicates and compares plays by that notation. The natural TypeScript port compares the
whole move object — which is *stricter*, and a verifier stricter than the engine calls honest games
tampered. Mirroring the engine exactly matters more than which design is nicer.

**🔬 How Phase 4 was verified:**

- **372 xUnit tests green** (was 356). Beyond the fixtures: that changing ANY published input changes
  the dice (a field that is in the message but does not reach the numbers would be theatre), that the
  faces are uniform across 60,000 dice, and that doubles come up ~1/6 — the last one catches a stream
  that reused a byte for both dice, which every per-face test would happily pass.
- **`npm run games:verify-check` — 52/52 on the first run**, locally and again on the box. It runs the
  REAL verifier under `node --experimental-strip-types` against the same fixture file the C# suite is
  held to, and includes four tamper cases: a changed die, a swapped seed, an illegal move and a forged
  position hash are each caught, by the specific check that should catch them. *A verifier that never
  says no has not been tested.*

**Deployed 2026-07-26 (with Phase 3) — see the deploy record below.**

**Known gaps for later phases:** the verify page is English-only (Phase 9 owns the 22-locale pass) and
is deliberately not in `sitemap.ts` — there are no public matches yet, and Phase 8 owns public SEO.

## 🚀 Deploy record — Phases 3 + 4, 2026-07-26

Both phases shipped together. **Not web-only:** API + web + a migration + an `npm install`.

- **Pre-flight** (the traps this box has taught): both `appsettings.json` CRLF-normalised **== HEAD**
  (`08582227…` / `15605b6d…`, `SupabaseUrl: https://db.myclover.win`) so shipping them was safe;
  `git diff 89f6295..HEAD --diff-filter=D` **empty**, so the `git archive` never-deletes trap did not
  apply; `ecosystem.config.js` `--exclude`d and its md5 verified unchanged after the extract.
- **Migration** applied via `docker exec supabase-db psql`. ACL probed straight afterwards:
  `server_seed` is SELECT-able by **`postgres` and `service_role` only**, while `authenticated` holds
  the other 24 columns including `server_seed_commit`. That is the Phase 0 column-scoped grant doing
  exactly the job it was built for.
- **Build**: `npm install` (first new webapp dep since Phase 0 — `@microsoft/signalr@10.0.0`),
  `dotnet build Clover.slnx -c Debug` 0/0, `npx next build` clean. `npm run games:verify-check` was
  re-run **on the box** — 52/52.
- **Restart**: `pm2 restart clover-api clover-worker` + rolling `pm2 reload clover-web`.
  **`clover-wallet` and `clover-umami` were never touched** (uptimes 2D and 5D straight through).
  8/8 online. Rollback `/home/clover/deploy-backup-20260726-games34`.
- **🔧 nginx now forwards WebSocket upgrades on `/api/v1`.** The block had `proxy_http_version 1.1`
  but no `Upgrade`/`Connection` headers, so SignalR would have negotiated down to SSE. Added:
  ```nginx
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection $connection_upgrade;
  ```
  The `$connection_upgrade` map already existed at `/etc/nginx/conf.d/upgrade-map.conf` (the `/`
  block uses it). ⚠️ **The nginx config is server-only and not in this repo** — if the box is ever
  rebuilt, this is the snippet to restore. Backup `nginx-myclover.win.bak` sits in the deploy folder.
  - 🩸 Two lessons from doing it. A file-wide grep for `connection_upgrade` said "already present"
    because the **`/` block** (Next.js) has it — the `/api/v1` block did not. Locate the block by
    index and check inside it, never grep the whole file. And an **unquoted heredoc let the shell eat
    `$http_upgrade`**, writing `proxy_set_header Upgrade ;` — `nginx -t` caught it, no reload happened,
    and the backup restored it. *Always `<<'EOF'` when the payload contains `$`, and always `nginx -t`
    before `reload`.*
- **Verified with controls, because a bare status code proves nothing here:**
  `/api/v1/games/matches/<uuid>/verify` → **404** while an absent route under `/api/v1` → **401**;
  that difference is what proves the route exists and is anonymous. `/api/v1/games` → 200 (still the
  dark-launch empty list), `/play/backgammon` → **307** (the auth guard, the correct answer to an
  unauthenticated probe), `/verify/game/<uuid>` and `/fa/verify/game/<uuid>` → **200** and the page
  renders its real states. `strings -e l` on the running `Clover.Api.dll` (.NET literals are UTF-16):
  `matchState` ×2, `/api/v1/hubs` ×3, `server_seed` ×13, and `bgm-roll` ×1 in `Clover.Core.dll`.
  Dll built 14:29:52 < api start 14:31:24. Worker **0 `tick failed`**, API **0** startup exceptions.
- **Still dark, deliberately:** `games_settings.enabled=false`, `backgammon.status='hidden'`,
  `game_matches` count **0**. Nothing about this deploy is visible to a user, and turning it on is an
  admin action.

⏭️ **To play it:** an admin sets `games_settings.enabled = true` **and** `games.status = 'free_only'`,
then two accounts open `/play/backgammon`. Until then only an admin passes the playability check.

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

### ✅ Shipped 2026-07-26

- **Migration `20260726120000`** — `game_ledger`, the settlement columns on `game_matches`,
  `game_escrow_hold_sun`, `claim_game_stakes`, `settle_game_match`, `refund_game_match`,
  `game_settlement_audit`, an amended `claim_withdrawal`, and `games_escrow` added to
  `platform_wallets`' role CHECK. Applied to the self-hosted DB.
- **`Clover.Api/Services/GameEscrowService.cs`** — balances read outside any transaction, the claim,
  the settlement, the two on-chain legs and their reconciler.
- **`Clover.Api/Games/GameSettlementSweeper.cs`** — reconcile → disburse → audit, every 20s.
- **`Clover.Api/Services/GameStakeHold.cs`** — the one question every other spend path asks.
- **`Clover.Core/Games/StakeTerms.cs`** + `stakeTerms()` in `webapp/lib/games/registry.ts` — the money
  formula, named, in the two places that mirror the SQL.
- **`GameMatchService`** — the `stakeSun != 0` refusal is gone; stake bounds, the `live` check, the
  affordability pre-check, the lock inside the deal transaction, and settlement inside `FinishAsync`.
- **The table** — a stake ladder in the lobby and a pot panel that separates settled from paid.

**What was decided, and why:**

- **There is no internal balance, so the escrow is a HOLD plus ONE transfer.** A user's money is the
  on-chain balance of their own custodial wallet — the dashboard reads it from the chain, and so do
  the withdrawal and ticket paths. There is no account to debit. So a staked match reserves the coin
  where it sits (`game_ledger.stake_lock`, nothing moves) and settles afterwards with a real transfer.
- **Only the loser's stake moves.** The winner is owed `pot − rake`, and `stake` of that is already
  theirs; sending it out and back would burn two network fees to hand someone their own money. The
  result is exactly two transfers per staked match — and **zero on a void**, because nothing ever
  left. That last property is worth more than it looks: refunds are the path most likely to be
  exercised by a bug, and here they cost nothing and cannot fail on-chain.
- **The stakes are NOT escrowed on-chain at the start.** The obvious build moves both stakes to a
  platform wallet before the first roll. It would delay every game by a broadcast — and honestly by
  ~19 confirmations, since booking on a broadcast is the exact mistake `docs/ticket-confirming-
  lifecycle.md` exists to undo — cost three transfers instead of two, and on a 10 TRX stake the burn
  would rival the rake. The hold gives the same guarantee **provided every spend path honours it**,
  which is a property of code we own, and it is tested.
- **Collect before you pay, and wait for the chain in between.** Paying the winner first would mean
  funding a payout against a transfer that can still revert. So the winner waits ~a minute, and the
  UI says which of "settled" and "paid" is true rather than blurring them.
- **The rake is what does NOT leave the escrow wallet.** A per-match rake transfer would cost more in
  network fees than the rake itself at any sane stake. Accruing it as the residual makes it free, and
  the invariant tells an operator exactly how much of that balance is rake versus float.
- **`staking` is deliberately never written.** Phase 0 defined it for "escrow in flight"; ours is one
  database transaction, so a crash rolls it back whole and no match can ever be observed in it. A
  status that could only ever lie is worse than an unused one.
- **The invariant is asserted, not reported.** `settle_game_match` and `refund_game_match` both check
  `Σ(locks) = Σ(payout+rake+refund)` and raise before returning, so an unbalanced ledger cannot be
  committed — and since settlement shares the transaction that ends the match, the game does not end
  either. `game_settlement_audit()` then exists for exactly one purpose: catching money that did not
  go through those functions.
- **A sweeper, not a queue job.** Settlement is a fact about rows, and a queue message can be lost by
  the very crash that makes settlement interesting. It also means the recovery path and the happy
  path are the same code, which is the only way the recovery path is ever really tested.
- **Refused and Unavailable are different answers.** No escrow wallet is a fact about this match that
  waiting will not change, so the match is cancelled and the players are told; a wallet-service blip
  is a fact about right now, so the match is left at `matched` and the next join retries. Collapsing
  the two would either destroy matches over a blip or leave people waiting at a board forever.

**🔬 How Phase 5 was verified:**

- **A rolled-back live-DB probe, 20 checks:** the lock, idempotency on redelivery, the hold, **the
  hold closing the withdrawal exit**, the settlement arithmetic (pot 200 / rake 10 / payout 190 /
  transfer 90), the winner's hold released while the loser's stays, exactly-once, a duplicate payout
  refused by the unique index, an amount rewrite refused by the trigger, a void, insufficient funds
  naming who and leaving **zero partial rows**, the daily cap, free play, and a clean audit.
  - 🩸 **The first run failed because the probe hard-coded `tron_nile` and the platform is on
    mainnet** — an accidental mutation test that landed on the right check: a hold scoped to the
    wrong network is a hold of zero, and "THE HOLD IS NOT CLOSING THE EXIT" is what it said.
- **Mutation-tested deliberately:** `claim_withdrawal` without `- v_game_hold` → the same check goes
  red. The probe measures the code, not itself.
- **A REAL two-connection race** (a single-connection probe passes even with `FOR UPDATE` deleted):
  two matches that both need one player's coin. Connection A takes the lock and sleeps; B, with
  `lock_timeout=4s`, dies — and Postgres names the spot: `while locking tuple in relation "users"`.
  Against a lock-free twin (`claim_game_stakes_nolock`) **B sails through**: both matches locked 100
  TRX out of a 150 TRX balance. That is the bug, reproduced. Twin dropped, rows deleted, zero left.
- **Every SQL statement the services issue, run against the real schema inside `BEGIN … ROLLBACK`**
  with Dapper's parameters replaced by literals.
  - 🩸 **This found a genuine blocker:** `platform_wallets.role` carried a CHECK allowing only
    `platform_fee|pro|cold_external`, so the escrow wallet could **never have been created** and
    staked play would have refused forever with "no games escrow wallet" — which reads like a
    forgotten ops step rather than an impossible one. The migration now extends the constraint.
  - It also confirmed the exclusion works: the lottery reconciler's query picks up **0** of the game
    legs.
- **ACLs asked of Postgres, not inferred:** `game_ledger` holds no table-level grant for
  anon/authenticated and exactly 10 column-scoped SELECTs for `authenticated`; all five new functions
  are `postgres=X | service_role=X`. Phase 0's REVOKE-first recipe earning itself again.
- **724 xUnit tests green** (was 372). `StakeTermsTests` asserts the ledger identities across every
  rake the registry's CHECK allows, not one worked example.
  - 🩸 Fixed a **pre-existing flaky test from Phase 4**: `commit[..^1] + "0"` rebuilt the same string
    for one commit in sixteen — a genuinely random 6% failure in the suite that gates the dice.
- **`npm run games:verify-check` — 62/62** (was 52): the stake arithmetic joined the cross-language
  gate, and the new checks were themselves mutation-tested (`floor` → `ceil` ⇒ red).
- `dotnet build` 0/0, `tsc --noEmit` clean, `eslint` clean, `next build` green.

### 🚀 Deploy record — Phase 5, 2026-07-25 16:14 UTC. Green. Section still DARK.

API + web. **The wallet and umami tiers were never touched** (uptimes 2D and 5D straight through), and
the migration had already been applied while building the phase.

- **Pre-flight:** both `appsettings.json` CRLF-normalised **== HEAD** and still
  `SupabaseUrl: https://db.myclover.win` after the extract; `git diff 98053d9..HEAD --diff-filter=D`
  **empty**, so the `git archive` never-deletes trap did not apply; `package.json` unchanged ⇒ no
  `npm install`; `ecosystem.config.js` md5 **identical before and after** (a `git archive HEAD
  backend-dotnet webapp` cannot carry it — it lives at the repo root).
- **Build:** `dotnet build Clover.slnx -c Debug` **0/0**; `npx next build` clean;
  `npm run games:verify-check` re-run **on the box — 62/62**.
- **Restart:** `pm2 restart clover-api clover-worker` + rolling `pm2 reload clover-web`. 8/8 online.
  Rollback `/home/clover/deploy-backup-20260725-160820`.
- **Positive proof the new code is what is RUNNING** (`strings -e l`, because .NET literals are
  UTF-16): `claim_game_stakes`×1, `settle_game_match`×1, `refund_game_match`×1,
  `game_escrow_hold_sun`×2, `game_settlement_audit`×1, `games_escrow`×4, `game_stake`×5 in
  `Clover.Api.dll`, `StakeTerms` in `Clover.Core.dll` — and **`Staked matches are not open yet`×0**,
  which is the old gate being provably gone rather than the new code merely being present. Dll built
  16:12:17 < api start 16:13:49.
- **Probed with controls, because a bare status code proves nothing here:**
  `/api/v1/games/matches/<uuid>/verify` → **404** while an absent route under `/api/v1` → **401**;
  that *difference* is what proves the route exists and is anonymous. `/api/v1/games` → 200 with the
  dark-launch `{"section_enabled":false,…,"games":[]}`, `/api/v1/games/matches/quick` → 401 without a
  token, `/play/backgammon` → **307** (the auth guard), site 200 locally and through Cloudflare.
- 🔬 **The settlement sweeper was proven to be TICKING, not merely deployed.** It logs nothing when
  healthy — the same "silence == healthy" shape as the worker — so silence could not distinguish a
  running sweeper from a hosted service someone forgot to register. `pg_stat_statements` can:
  `ListDisbursableAsync`'s query went **42 → 46 calls in 45 seconds**, which is exactly its 20s tick.
  Worth reusing for any future silent scheduler.
- Worker **0 `tick failed`**, API **0** startup exceptions, **0** new admin alerts.
- **Still dark and provably inert:** `games_settings.enabled=false`, `backgammon.status='hidden'`,
  `game_matches` **0**, `game_ledger` **0**, `game_settlement_audit()` **0 problems**, and no
  `games_escrow` wallet yet — so staked play is refused three ways over. Turning it on is the
  three-step admin action in "Turning STAKING on" above.

**Known gaps left to later phases:** no winner notification yet (Phase 9 owns polish — the ledger rows
are inserted `confirming`, and `notify_on_transaction` only fires on `completed`, so nothing fires
today); the pot panel is English-only (Phase 9); the escrow wallet's accrued rake has no sweep of its
own until the Phase 7 finance panel can tell rake from float; and an abandoned staked match still ends
only when its clock runs out, which is Phase 6's subject.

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

### ✅ Shipped 2026-07-26

- **Migration `20260726140000`** — adjudication columns, `void_game_match`, `award_game_match`,
  `open_game_dispute`, `expire_stale_game_matches`, `game_staked_timeout_count`, and the fair-play
  knobs (`abuse_timeout_limit` 3, `abuse_window_hours` 24, `abandon_matched_seconds` 300).
- **`MatchClock`** gained the grace floor (`GraceUntil` + `GraceUsed`, clock format v2).
- **`Clover.Core/Games/Backgammon/BackgammonReplay.cs`** — rebuilds a position from the transcript.
- **`GameMatchService`** — `ArmGraceAsync`, `RecoverAsync`, `ListUnreadableAsync`, and the abuse gate
  on staked matchmaking.
- **`GameHub`** arms the floor on disconnect; **`GameRecoverySweeper`** expires the stale, rebuilds the
  unreadable and voids what it cannot.
- **`webapp/lib/admin/registry.ts`** — `game.open_dispute` and `game.void_match` (`games.moderate`),
  `game.award_match` (`games.adjudicate`, which defaults to the approval state).

**What was decided, and why:**

- **The whole phase has one job: nothing with money on it may sit still.** Phase 5 made a match able to
  hold a stake, and a hold that nothing releases is indistinguishable from taking the money. So every
  non-terminal state now has something that moves it forward — the clock sweeper for matches that are
  running, the recovery sweeper for the ones that are not, and adjudication for the ones a human has to
  decide.
- **The grace floor is the only kindness, and it is bounded twice over.** It arms only when the player
  who dropped is the one ON ROLL (a disconnect on the opponent's turn risks nothing, and arming there
  would burn the match's one grace on a moment that could not have cost anybody anything) and only when
  their reserve is already under the trigger (a player with two minutes banked does not need thirty
  seconds). It is marked used at the moment it is armed, so drop-reconnect-drop buys nothing — otherwise
  it is an extension available on demand to precisely the person who should not have one.
- **`DeadlineFor` takes the LATER of the deadline and the floor.** Applying the floor inside the one
  method every flag path already calls means the sweeper, the mutation guard and the resync cannot
  disagree — and a floor that could pull a deadline IN would be a way to flag an opponent early.
- **A crashed match is rebuilt, not refunded.** The stored position is a fast-path snapshot;
  `game_moves` is the source of truth and it is append-only. So an unreadable position is replayed
  through the engine and repaired if the replay reproduces the recorded state hash. Voiding is the
  fallback — a staked match should not be refunded because a JSON field moved in a deploy.
- **The replay matches recorded plays against what the ENGINE offers.** A transcript containing a play
  the rules do not allow therefore cannot be rebuilt, and the hash is the verdict rather than the vibe:
  a replay ending on a different position than the one recorded is not a recovery, it is a different
  game. The recovered clock starts a FRESH turn, because charging a player for a period in which the
  server could not have accepted their move is the clock taking a game away for the platform's failure.
- **The abuse counter is a QUERY, not a column.** A stored score needs a decay job, and a decay job that
  quietly stops running turns a 24-hour staked-play pause into a permanent one that nobody chose and
  only the banned player notices. Derived from the matches themselves it expires by arithmetic. It
  counts only STAKED losses on time — banning someone for closing a tab on a free game would be a
  punishment in search of a harm.
- **One implementation of "end this match and move the money".** `void_game_match` and
  `award_game_match` do the refund/settlement AND the status flip in one transaction, and the admin
  panel calls them over RPC rather than writing the match row. Two languages hand-writing settlement is
  how they end up disagreeing about somebody's balance.
- **Leaving is not a special case.** Navigating away is the same clock as sitting there thinking; the
  Resign button is the explicit exit. That is not an omission — it is what makes "only the clock takes a
  game away" a sentence with no exceptions in it.

**🔬 How Phase 6 was verified:**

- **A rolled-back live-DB probe, 19 checks:** void → refund + status + both holds released + refusing to
  void twice; dispute → park, refuse a second dispute, refuse one on a settled match; award → refuse a
  stranger, settle at the right numbers, record the verdict, refuse to re-decide; the stale sweep
  cancelling exactly the abandoned rows; the abuse counter counting staked-on-time-lost-in-window and
  nothing else (free, on-the-board, won, and out-of-window losses all correctly ignored).
- 🩸 **The probe's first run "failed" on the audit — and the audit was right.** Its 5 flags were the
  hand-written `finished` rows the abuse fixtures insert, which never went through
  `settle_game_match`. That is exactly the class of row `game_settlement_audit()` exists to catch, so
  the assertion was rewritten to demand it: the watchdog is now tested by proving it BITES, not by
  proving it is quiet. (5 and not 6 — it ignores free play.)
- 🩸 **A mutation test that silently measured nothing, and how it was caught.** Extracting the function
  with `pg_get_functiondef` inside a heredoc produced an **empty file**, so the "mutant" run was the
  ordinary code and passed — a green mutation test proving nothing at all. Checking that the mutant file
  actually differed is what found it. Rewritten by hand, the real mutant (the stale sweep without its
  `NOT EXISTS (game_ledger)` guard) **cancels a match holding 20 TRX of two players' money** and the
  probe says so. 🎯 *Always confirm the mutant is genuinely different before trusting that it failed —
  or that it passed.*
- **The C# side mutation-tested too:** `DeadlineFor` ignoring the floor → 1 test red; the grace made
  re-armable → 2 tests red. Both restored green.
- **747 xUnit tests** (was 724), including a replay suite built on the committed fixture game in BOTH
  transcript shapes — production's (a `roll` ply then a `move` ply) and the fixture's compact one — plus
  every way a transcript must be refused: no opening ply, an illegal play, dice the roll did not
  produce, an unknown ply kind, a double roll, and a stream that ends on the wrong position.
- 🩸 A test bug worth recording: the fixture's `game.start` is the opening canonical **position**, not
  the opening **seat**. Reading it as a seat produced a header the replay correctly refused — the code
  caught the test.
- `dotnet build` 0/0, `tsc --noEmit` clean, `eslint` clean on the changed files (the registry's
  remaining `any`s are pre-existing), `next build` green, `games:verify-check` 62/62.

### 🚀 Deploy record — Phase 6, 2026-07-25 16:41 UTC. Green. Section still DARK.

API + web; **the wallet and umami tiers were never touched** (uptimes 2D and 5D straight through).
Migration applied before the code, and inert until it: nothing called the new functions.

- **Pre-flight:** `appsettings.json` still `https://db.myclover.win` on both after the extract; zero
  deletions in the commit; no dependency change; `ecosystem.config.js` md5 identical before and after.
- **Build on the box:** `dotnet build` 0/0, `games:verify-check` 62/62, `next build` clean. Restarted
  api + worker, rolling reload for web, 8/8 online.
  Rollback `/home/clover/deploy-backup-20260725-163711`.
- **Marker check, read carefully rather than counted blindly** (`strings -e l`):
  `expire_stale_game_matches`, `game_staked_timeout_count`, `void_game_match`, `recovered_at` each ×1
  in `Clover.Api.dll`; `GraceUntil`/`GraceUsed` ×1 in `Clover.Core.dll`; the replay's refusal message
  present. **`award_game_match` and `open_game_dispute` are 0 in the API — and that is correct**, not a
  miss: those are called from the WEBAPP over RPC, and both (plus `game.void_match`) are present in the
  built Next server bundle. A marker list you cannot explain the zeros in is not a verification.
  - 🩸 `graceUntil` (camelCase) is **not** in the binary and never will be: `GameJson`'s naming policy
    computes JSON names at runtime, so the only literal an assembly carries is the PROPERTY name. Grep
    for what the compiler actually emitted.
- 🔬 **The recovery sweeper was proven to be TICKING, not merely deployed** — same
  `pg_stat_statements` technique as Phase 5's settlement sweeper: its `expire_stale_game_matches` call
  count advanced across a 70-second window (it runs every 60s, plus once at startup).
- **Probed with controls:** verify → **404** while an absent `/api/v1` route → **401**;
  `/api/v1/games` → 200 dark-launch payload; `/play/backgammon` → 307; public site 200. Worker **0**
  `tick failed`, API **0** exceptions, **0** new admin alerts.
- **Still dark:** `enabled=false`, `status='hidden'`, 0 matches, 0 ledger rows, audit clean.

## Phase 7 — Admin suite: `/admin/games` ✅

Full management tools (Ramin's requirement — everything operable without SQL). **Shipped 2026-07-25 —
"✅ Shipped" below records what landed and how it was verified; this list is what was asked for.**

- 🎛️ **THE VISIBILITY PANEL IS THE PART RAMIN ASKED FOR BY NAME (2026-07-26), and it was the one piece
  of this phase that was already blocking him.** Every switch in "What 'the section is dark' means"
  above had to be operable here: the **section master toggle** (one control that hides the entire Games
  section from everyone), **per-game status**, and **per-group visibility** for guest / authenticated /
  creator. The data model had supported all of it since Phase 0; only the UI was missing. ✅ Built first,
  as the brief said to.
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

### ▶ Starting brief (written at the end of Phase 6) — SPENT, kept for its traps

The brief that planned this phase said it owed `registry writes, four screens, and one new
capability-gated mutation set`, and that turned out to be right — it shipped as five screens because
metrics earned its own. Its six traps are all still live rules and have been folded into
**▶ START HERE → What every later phase must not get wrong** at the top of this file, which is where a
fresh session will actually look. The originals:

| Piece | Where | Status |
|---|---|---|
| Capability keys + the `approval` default on `games.adjudicate` | `webapp/lib/admin/capabilities.ts` | ✅ Phase 0 |
| The three switches, as data | `games.status`, `games.hidden_for_groups`, `games_settings→enabled` | ✅ Phase 0 |
| Stake bounds, rake, all fair-play knobs | `games` columns + `games_settings` keys | ✅ Phases 0/5/6 |
| The adjudication queue, as state | `status='adjudicating'` + `disputed_at`/`dispute_reason`, `idx_game_matches_disputed` | ✅ Phase 6 |
| Verdict actions, approval-gated | registry: `game.open_dispute`, `game.void_match`, `game.award_match` | ✅ Phase 6 |
| The finance truth | `game_ledger`, `game_matches.rake_sun/payout_sun/settled_at/disbursed_at`, `game_settlement_audit()` | ✅ Phase 5/6 |
| A read-only board renderer + fixtures harness | `components/games/backgammon/`, `/admin/games/board` | ✅ Phase 2 |

**So Phase 7 is: registry writes, four screens, and one new capability-gated mutation set.** The only
genuinely NEW logic is the registry editor (status / visibility / bounds / rake / knobs) — everything
else is a view over data that already exists, plus buttons wired to actions that already exist.

**Order to build in.** The visibility panel first, because it is the one Ramin is blocked on. Then the
adjudication queue (the verdict actions are already written and untested by any UI). Then live ops,
finance and metrics, which are read-only and therefore the cheapest to get wrong safely.

**Traps this phase can walk into:**

1. **Do not write `game_matches` from an admin screen.** Ending a match with money on it goes through
   `void_game_match` / `award_game_match`, which settle AND flip the status in one transaction and
   assert the ledger invariant before committing. A direct UPDATE is a second settlement implementation.
2. **`games.status` and `hidden_for_groups` are interpreted in THREE places** — the migration's RLS
   policies, `GamesService`'s SQL, and `webapp/lib/games/registry.ts`. A change to what a status *means*
   lands in all three or in none.
3. **A registry editor is a money control.** `rake_bps` and the stake bounds decide what a player is
   charged, so `games.manage` is `approvable: true` for a reason — do not let the panel bypass
   `gateAction`.
4. **Presence is in-process.** `MatchPresence` lives in the API's memory and the webapp cannot query it;
   a "connected?" column has to come from the API, not from Postgres.
5. **Clock and rake are SNAPSHOTTED per match.** Editing them changes the next match, never one in
   flight — say so in the UI or an operator will assume otherwise.
6. **The escrow wallet is not sweepable, deliberately.** If a rake sweep is added here, it must sweep
   only the balance above the outstanding float; `game_ledger` knows the difference between rake earned
   and stakes in transit.

### ✅ Shipped 2026-07-25 — every switch is now a control, not a SQL statement

**Five screens, one new capability-gated mutation set, and no new logic anywhere near the money.**
The verdict actions already existed (Phase 6); this phase gave them buttons. Nothing here writes
`game_matches`, and nothing recomputes what a match pays — the ledger is read, never re-derived.

| Screen | Route | What it owes |
|---|---|---|
| Registry & visibility 🎛️ | `/admin/games` | the **master switch**, per-game status, per-group visibility, stake bounds, rake, sort, and the clock / fair-play knobs |
| Live ops + adjudication | `/admin/games/matches` | filter chips (in progress / disputed / waiting / ended / all), match-id search, **connection lights** |
| Match inspector | `/admin/games/matches/[id]` | read-only board, transcript, money, fairness anchor, the three verdicts |
| Finance | `/admin/games/finance` | outstanding holds, rake all-time / 30-day + series, `game_settlement_audit()`, escrow wallet, recent ledger |
| Metrics | `/admin/games/metrics` | matches/day, distinct players, free↔staked, avg stake, timeout/forfeit/void rates, the abuse list |

**Code.** `webapp/lib/admin/games.ts` (reads) · `webapp/lib/admin/games-actions.ts` (Server Actions) ·
three new registry entries in `webapp/lib/admin/registry.ts` · the five pages above ·
`backend-dotnet/src/Clover.Api/Controllers/AdminGamesController.cs` + `MatchPresence.PresentIn` ·
`webapp/scripts/games-admin-probe.mjs` (`npm run games:admin-probe`). Sidebar: the Phase 2 "Board
preview" entry became **Games**, and `/admin/games` links on to the rest.

- 🎛️ **The master switch is its own action, and it is two-step.** `game.set_section_enabled` is separate
  from `game.save_settings` because of what the APPROVAL QUEUE would otherwise say: a merged action
  reaches a second admin described as "update games settings" when what is actually being asked is
  *may the entire Games section go live*. It also never touches any game's `status` — two switches is
  the design, and an executor that helpfully flipped both would make the section impossible to arm
  without publishing it.
- 🎯 **The settings executor MERGES, and a probe asserts that it does.** `matchmaking.queue_timeout_seconds`
  and `default_rake_bps` are seeded but read by **nothing**, so they are deliberately not shown — a knob
  in an admin panel that moves nothing is worse than no knob. A replace-style write would silently
  delete them, so the live-DB probe fails if either disappears after the merge.
- 🎯 **Presence is the one thing that could not come from Postgres**, and it gets its own API route
  (`GET /api/v1/admin/games/presence`, gated on `games.view`). `MatchPresence` is the API process's own
  socket table; a row saying "both connected" survives the restart that made it false. So the seat light
  has **three** states — connected / not connected / *not been told* — and a failed poll leaves the last
  snapshot in place rather than repainting every seat as offline.
- 🎯 **`0` means unbounded, not zero.** `max_stake_sun = 0` is "no ceiling"; the executor only compares
  min against max when a ceiling actually exists, and the field says so in the UI.
- 🩸 **A probe that ran against the wrong database and looked like a catastrophe.** Replaying the data
  layer's PostgREST calls from the dev machine returned `PGRST205 — could not find the table
  'public.game_matches'` for every games table. The cause was not a missing migration: the local
  `.env.local` still points at the **rollback-only cloud project**, which never received them.
  Production (`db.myclover.win`) answered 200 to all of them. ⇒ **Check which host a probe is talking to
  before believing what it says**, and prefer running it on the box.
- 🔬 **The verification that actually proves this phase**, in the order it was done:
  1. every column the data layer selects, every guard it relies on, and both executors' writes, replayed
     against the **live box schema** inside one `BEGIN … ROLLBACK`;
  2. the same reads through **PostgREST**, because SQL cannot test an embed alias —
     `game:games!game_matches_game_id_fkey(slug)` resolves or 400s, and only PostgREST knows which;
  3. **mutation tests on every layer** — a bogus column, a bogus FK hint, a bogus RPC, a bogus table —
     each confirmed to fail, so "it all passed" cannot mean "it measured nothing";
  4. `npm run games:admin-probe` — which **imports `lib/admin/games.ts` itself** and calls every reader
     against production, so the select lists and the mapping run exactly as a page runs them.
- 🔬 **A reversible production fixture closed the last gap.** Zero matches existed, so the inspector path
  had never run on a populated row. Both append-only triggers turn out to be `BEFORE UPDATE` **only**, and
  a `stake_sun = 0` match writes no `game_ledger` rows at all ⇒ a free-play fixture with a fixed id is
  fully reversible and touches no money table. It proved the detail path (2 plies, board drawable, money
  balanced) and the filters, then one `DELETE` cascaded it away. Verified afterwards: 0 matches, 0 moves,
  0 ledger rows, section still dark.
- 🔬 **Route smoke test with a control:** `/login` → 200 while all five admin routes → 307 to `/login`.
  Neither code proves anything alone; the *difference* is what proves the routes exist and are guarded.
  ⚠️ A first attempt probed `:3000` and got 404s — that port is a **different app** on this machine, which
  the control (`/login` also 404) is what revealed.
- 🩸 Two defects found and fixed before shipping: a match-id search that was not a uuid would have reached
  PostgREST as `id=eq.not-a-uuid`, a 400, and a blanked page; and `Math.random()` was being used as a
  React key in the abuse table.
- 🎯 Audit: `game.*` rows are now their own **Games** category in the audit log (the category spans two
  `resource` values, `game` and `game_match`, so the filter uses `in` rather than `eq`), verdicts are
  flagged high-risk, and the approval queue names the game or the match instead of printing a bare type.

### 🚀 Deploy record — Phase 7, `ac0605f`, 2026-07-25 18:29 UTC. Green. Section still DARK.

API + web, **no migration** and **no dependency change**. `clover-wallet` (2D) and `clover-umami` (5D)
were never touched — their uptimes ran straight through. Rollback
`/home/clover/deploy-backup-20260725-181405`.

- **Pre-flight:** the repo's `appsettings.json` already carries `https://db.myclover.win`, so the
  extract could not downgrade prod config; zero deletions in the commit; `ecosystem.config.js` md5
  identical before and after (`--exclude` did its job).
- **Build on the box:** `dotnet build` 0/0 · `games:verify-check` 62/62 · `next build` clean, all six
  `/admin/games*` routes listed. Restarted api + worker, rolling reload for web, **8/8 online**.
- 🩸 **`next build` over a plain SSH session died with the connection.** The session dropped mid-build
  and left `.next` half-written while four `clover-web` workers were serving out of it. Production stayed
  200 throughout, but the fix is the rule: **run the box build detached** (`nohup … > /tmp/build.log 2>&1 &`)
  and poll the log, so a dropped pipe cannot leave the build directory in an indeterminate state.
- 🔬 **Marker check — and the zero that had to be explained.** `admin/games` is **0** under
  `strings -e l` (UTF-16) and **1** under plain `strings` (UTF-8), because a `[Route("…")]` argument is
  an *attribute blob*, which is UTF-8 metadata, not a #US user string. The control settles it:
  `admin/draws` — a controller that has been deployed for months — shows the identical UTF-8-only
  pattern, and a deliberately-wrong `admin/gamez` is 0. `games.view` ×1 (a real user-string literal),
  `AdminGamesController` ×2, `PresentIn` ×1, dll mtime 18:18:20 < process start 18:29:52.
  ⚠️ The UTF-16 hit for `presence` was **not** the route: it is Phase 3's `PresenceView` / log message.
  Counting it as a pass would have been reading the wrong string.
- 🩸 **The 401 that proves nothing.** `GET /api/v1/admin/games/presence` → 401 — but so does
  `/api/v1/admin/games/nope-not-real` and `/api/v1/admin/nope/presence`. Unlike the Phase 4 verify
  endpoint, there is **no 404-vs-401 difference to exploit** for an authed route under `/api/v1`, so the
  binary marker above is the evidence, not the status code. The webapp side *does* have a usable
  control: `/login` → 200 while all five `/admin/games*` routes → 307 to `/login`.
- 🔬 `npm run games:admin-probe` run from the deployed tree against production: every reader green,
  mutation case still failing correctly.
- **Logs:** worker `0` "tick failed" · API log file **empty** (the single grep hit was the pm2 header
  line, whose *filename* contains "error") · **0** new admin alerts. The web log's `ChunkLoadError`s are
  all stamped **18:29:53–54**, the two seconds of the rolling reload itself — the same signature the
  Phase 5 and Phase 6 deploys left — and **nothing has been logged since**. Public pages, `/how-it-works`,
  `/faq`, `/browse` and two non-English locales all 200 afterwards.
- **Still dark:** `enabled=false`, `status='hidden'`, 0 matches, 0 ledger rows, audit clean,
  **no `games_escrow` wallet** — which the panel reports as *Staking readiness: MISSING*.

## Phase 8 — Public pages + SEO + guest visibility ✅

Guests see it, Google indexes it, playing requires signup. **Shipped 2026-07-25 — see "✅ Shipped" below.**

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

### ✅ Shipped 2026-07-25 — the section has a public face, and it stays invisible until it is opened

**Two routes, one anonymous API endpoint, and a board that renders without JavaScript.**

| What | Where |
|---|---|
| Public hub | `webapp/app/[locale]/games/page.tsx` |
| Per-game landing (`[slug]`, because chess is a row and not a file) | `webapp/app/[locale]/games/[slug]/page.tsx` |
| Shared header/footer + stylesheet | `games/GamesChrome.tsx`, `games/games.css` |
| Server-rendered board | `webapp/components/games/backgammon/SsrBoard.tsx` |
| Guest-view reader | `webapp/lib/games/public.ts` |
| Anonymized activity | `GET /api/v1/games/{slug}/lobby` → `GamesService.GetLobbyJsonAsync` |
| JSON-LD | `gamesHubJsonLd`, `gameJsonLd`, `faqSectionJsonLd` in `lib/seo/jsonld.ts` |
| Registration | `proxy.ts` (`/games` in `localizedRoutes`), `app/sitemap.ts`, `app/llms.txt/route.ts` |

- 🎯 **Visibility is not re-implemented — it is inherited.** `lib/games/public.ts` calls the API with
  **no credentials at all**, exactly as a crawler arrives, so the server resolves it into the `guest`
  group and filters. A dark section comes back empty and the page 404s. There is no branch in the
  webapp that could show a hidden game, because it never receives one. Same reason the lobby endpoint
  reuses `ViewerCte` instead of restating the rule a fourth time.
- 🎯 **The dark section is silent everywhere, not just on the page.** The sitemap omits the URLs, the
  `llms.txt` Games block disappears, and `/browse` drops its Games link — each gated on the same
  credential-free registry read. A sitemap entry for a page that 404s would announce the section as
  loudly as the page itself. `llms.txt` went from `force-static` to dynamic for exactly this; the
  sitemap has been paying that cost since SEO Phase 1.
- 🎯 **`SsrBoard` exists so the pages can `await`.** The Phase 2 board is a client component; a server
  page that fetches in its body keeps its client siblings in the same streaming boundary and this app's
  async next-intl root layout never finishes hydrating them. `/browse` solved it by having no client
  components holding page data, and this is the same answer. Geometry, stacking and palette all still
  come from `lib/games/backgammon-board.ts` + `board.css`, so it is a presentation twin, not a fork.
- 🎯 **The money on the marketing page comes from `stakeTerms`** — the same function the table and the
  settlement SQL are held to by `games:verify-check`. A worked example that drifts from what a player
  is actually paid is worse than no worked example.
- 🩸 **The lobby endpoint returns counts and exactly one id.** Nobody is named: a logged-out visitor has
  no business knowing who is playing, and an open challenge carries a stake, which makes its owner a
  target. The one id belongs to a **finished** match, whose verify page is already public — so the page
  links a real proof instead of describing one.
- 🔬 **How it was verified, and the three controls that mattered:**
  1. The lobby SQL replayed against the live schema in `BEGIN…ROLLBACK`, four ways: guest+dark → **no
     rows** (the 404), guest+open → payload, `hidden_for_groups=["guest"]` → invisible to a guest **but
     still visible to a member** (proving the filter is per-group, not a blanket switch).
  2. A **stub API** on a spare port served a realistic payload so the *visible* path could be rendered
     and inspected without opening the section on production — which is Ramin's decision, not a test step.
  3. `/play/backgammon` → **307** after `/games` joined `localizedRoutes`. That is the one number that
     proves the Phase 3 routing trap did not arm.
- 🩸 **The "leak" that was a cache.** With the stub killed, the pages kept serving the full games
  content. That is stale-while-revalidate: when revalidation *fails* Next keeps the last good render,
  deliberately, so an API blip does not take a marketing page down. With the API **healthy but dark**
  (an empty registry, which is what flipping the switch actually looks like) the pages flipped to
  Not-found in **11 seconds**. ⇒ Turning the section off reaches the public within the revalidate
  window; an unreachable API is a different case and is meant to hold.
- 🩸 **`hrefLang`, not `hreflang`.** A grep for the lowercase attribute reported **0** alternates on the
  new pages — and also on `/how-it-works`, which has shipped correctly for weeks. Next emits the React
  camelCase attribute verbatim. Both pages carry the full 23-entry cluster. **The control is what saved
  a working thing from being "fixed".**
- 🔬 **What a JS-less crawler sees.** Because the body awaits, React streams: on this page 67 hidden
  `<svg>` shells carry the board's points and checkers, to be moved into place by script. Measured
  against `/browse` (21 `<template>`s, the HTML equivalent): **neither page defers a single character
  of text** — every heading, the FAQ and the worked example are in the visible DOM. Only the board's
  *interior* needs JS. It is decorative and `aria-label`ed, so this is a known, acceptable cost rather
  than a surprise; the reassembled board was rasterised and checked to be a correct opening position.
- **Deferred to Phase 9, on purpose:** the landing-page header link into `/games` (its nav copy is
  i18n and would need all 22 locales), and the same link from `/how-it-works` and `/faq` — those two
  pass their entire body as `children` to the **client-side** `ContentPage`, and adding a body `await`
  there is the exact shape that strands a page behind the async root layout. `/browse` got the link
  instead: it already awaits safely and is the higher-traffic crawl path anyway.

### 🚀 Deploy record — Phase 8, `49ed582`, 2026-07-25 19:50 UTC. Green. Section still DARK.

API + web, **no migration** and **no dependency change**. `clover-wallet` (2D) and `clover-umami` (5D)
untouched. Rollback `/home/clover/deploy-backup-20260725-194326`.

- **Pre-flight:** `ecosystem.config.js` md5 identical before and after; zero deletions in the commit.
- **Build on the box:** `dotnet build` 0/0 · `games:verify-check` 62/62 · `next build` clean with both
  `/[locale]/games` routes. ✅ Run **detached** this time (`nohup … > /tmp/p8build.log 2>&1 &`), which is
  what the Phase 7 deploy learned the hard way — and unlike Phase 7 the reload produced **no
  ChunkLoadErrors at all**, because `.next` was rebuilt fully before the workers were reloaded rather
  than underneath them. 8/8 online.
- 🩸 **A 404 that needed a control to mean anything.** `/api/v1/games/backgammon/lobby` → 404, and so
  does `/api/v1/games/nope/lobby` — the status alone cannot distinguish "the route exists and is
  correctly hiding a dark game" from "the route was never registered". The **body** is the
  discriminator: both routed calls return `{"statusCode":404,"message":"Game not found",…}` from
  `NotFoundException`, while a genuinely unrouted path (`/api/v1/gameszzz/nope/lobby`,
  `…/lobbyzz`) returns an **empty body**. That difference is the proof.
- 🔬 **The trap check, on production:** `/play/backgammon` → **307 → /login** while `/login` → 200.
  `/games` joined `localizedRoutes` and the authed guard is intact.
- 🔬 **The dark section is silent, measured rather than assumed:** `/games`, `/games/backgammon` and
  `/fa/games` all render **Not found** with `noindex`, `/games` does not contain the word "backgammon"
  even once, the sitemap carries **0** games URLs out of 22, `llms.txt` has **no** Games block, and
  `/browse` shows **no** Games link.
- **Logs:** worker `0` "tick failed" · the API log's only "error" match is the pm2 **filename**
  (`clover-api-error-11.log`); its content is ordinary startup · the web log's newest line is
  `✓ Ready in 352ms` at 19:50:06 and nothing after · **0** new admin alerts.
- **Switches after the deploy:** `enabled = true`, `backgammon.status = 'hidden'` — one switch closed.
- ⏸️ **IndexNow was deliberately NOT pinged.** Submitting URLs that currently 404 would waste crawl
  budget and announce a section that has not launched. The ping belongs to the moment `games.status`
  opens; `IndexNowClient` already exists and takes a path list.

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

### ✅ Shipped 2026-07-26 — a lobby that knows who a challenge is for, a record worth keeping, and 22 languages

**One migration, four new API reads/writes, three new screens, and 3,507 translated strings.** The
brief said this phase owed surfaces and copy rather than logic, and that was right with one exception:
"play my friend", "here is a link" and "rematch" are all the same missing idea — *a challenge that is
not for whoever arrives first* — and that idea had to become a column.

| Piece | Where |
|---|---|
| `visibility` + `invited_player` on `game_matches` | migration `20260727100000` |
| Post a private / directed challenge · take one by id | `GameMatchService.ChallengeAsync` / `JoinAsync` |
| The authenticated lobby, own history, own tally | `ListChallengesJsonAsync` / `ListHistoryJsonAsync` / `GetStatsJsonAsync` |
| Lobby, share link, rematch, `?c=` auto-join | `app/(dashboard)/play/backgammon/PlayBackgammonClient.tsx` |
| History + stats · replay viewer | `…/play/backgammon/history/` + `…/history/[id]/` |
| Games nav entry (desktop + mobile) and the tour step | `Sidebar` · `MobileNav` · `DashboardTour` · `lib/games/useGamesNav.ts` |
| Landing header link · `/how-it-works` + `/faq` callout | `Landing3D` · `components/games/GamesCallout.tsx` |
| 167 keys × 22 locales | `messages/*.json` + `scripts/i18n-merge.mjs` |

- 🎯 **A shared link had to be more than an unlisted id.** The cheap version — "share the match id, let
  anyone join by id" — fails specifically: you send the link to a friend and a stranger's quick-match
  takes the challenge thirty seconds before they open it, at your friend's stake. So the claim path has
  to be able to ASK whether a challenge is available *to the person asking*, which means the answer is
  stored. `visibility` is that answer: `public` (listed, claimable by quick-match), `link` (only someone
  holding the id), `direct` (only `invited_player`). Quick-match now filters on `= 'public'`, and that
  one predicate is the whole guarantee.
- 🎯 **What the lobby reveals is a decision, and it is written down.** It names the challenger by
  username / display name / avatar — all three are already public at `/u/[username]`, and naming them is
  what makes "challenge @someone" and "rematch" mean anything. It does NOT carry the challenger's user
  id (a uuid on no other public surface), any balance, or anybody else's private challenge. A logged-out
  visitor still gets only the anonymized counts from Phase 8, which name nobody.
- 🎯 **The replay viewer runs the VERIFIER.** It is a different question from `/verify/game/[id]` ("what
  happened?" vs "was this fair?") and therefore a different page — but writing a second, lighter replay
  would have been a second implementation of the rules, one that could disagree with the board the
  players actually saw. It reuses `verifyMatch`, so a position that cannot be reproduced stops the
  replay and says so rather than drawing a game nobody played.
- 🎯 **The nav entry asks instead of knowing.** `useGamesNav` calls `GET /api/v1/games` with whatever
  identity the browser has and shows the entry if a playable game comes back — the same
  inherited-visibility posture as Phase 8's public pages. So an admin sees it while the section is dark,
  closing the section removes it with nothing to deploy, and an unreachable API means no entry rather
  than a menu item that 404s. It exposes `visible` (governs the marketing link into `/games`, where a
  `coming_soon` teaser is a fine destination) separately from `playHref` (governs the app menu, which
  must not seat anyone at a game that will refuse to deal).
- 🩸 **A conditional nav item is a trap for a fixed-length tour.** `MENU_DESKTOP` was a static list and
  the spotlight's layout pass already handled a missing anchor by hiding the coach — which in practice
  means the blocking overlay with no coach and no way forward but Escape. Fixed by filtering the list
  against the DOM when the tour starts. That was a latent bug for every conditional entry, not just Games.
- 🩸 **`setState` inside the autoplay effect was a real defect, not a lint opinion.** The replay stored
  "the game is over" in two places (`playing` and `step >= last`) that could disagree. Deriving `atEnd`
  removed the cascading render AND the second source of truth — and made room for the better behaviour,
  where pressing play at the end watches it again instead of being a disabled button.
- 🔬 **The migration and all three new reads were replayed against the LIVE box schema inside one
  `BEGIN … ROLLBACK`**, with controls that make the passes mean something: both negative constraint
  probes (a `direct` challenge with no invitee, a self-invite) were refused, a valid directed challenge
  was accepted, a bogus column was rejected, and the "new columns are not granted to anon/authenticated"
  check was paired with a control proving the same query DOES find `stake_sun` granted to
  `authenticated`. An assertion with no control is a sentence, not evidence.
- 🎯 **The new columns are deliberately NOT granted to browser roles**, and the RLS lobby policy was
  tightened in the same migration (`visibility = 'public' OR invited_player = auth.uid()`) — Phase 0's
  version predated private challenges and would have shown one to any browser querying PostgREST
  directly. Three statements of a rule have to change together or not at all.
- 🩸 **A 404 has to be reachable before the status check.** `JoinAsync` calls `RequireMayClaim` BEFORE
  testing whether the challenge is still open: otherwise a stranger holding a direct challenge's id gets
  "no longer open", which confirms the id names a real match — the one thing the 404 is there not to say.
- 🔧 **`scripts/i18n-merge.mjs` is new and general.** Every phase so far hand-edited 22 JSON files;
  this deep-merges per-locale fragments, refuses to touch `en.json` (the source of truth `i18n-check`
  compares against), and keeps existing values unless `--overwrite`. 3,507 keys added, 0 replaced.
- ⚠️ The 20 non-en/fa locales are **AI-translated** and still owe a native review, exactly as the rest
  of the app's copy does.

### ▶ Starting brief (written at the end of Phase 8, for whoever picks this up) — SPENT

**Everything Phase 9 needs already exists as data or as an endpoint.** Like Phase 7, this phase owes
surfaces and copy, not logic — with one genuine exception (the i18n pass), which is mechanical but
large.

| Piece | Where it already is | What is missing |
|---|---|---|
| Match history | `game_matches` (+ `idx_game_matches_active`), `game_moves` | a profile screen; there is no endpoint that lists a user's own matches yet — that is the one new read to write |
| Replay viewer | `webapp/lib/games/backgammon-{rules,verify}.ts` already replay a whole match in the browser; `/verify/game/[id]` does it publicly | a *non-verification* viewer, i.e. the same replay presented as entertainment rather than as proof |
| Per-user stats | derivable from `game_matches` (`winner`, `stake_sun`, `result_kind`) | the aggregate query + the tiles |
| Lobby / open challenges | `status='open_challenge'` rows; the public teaser counts them already | a real lobby: list them, join one, challenge by username |
| Rematch | `POST /api/v1/games/matches/quick` already resumes-or-creates | a button that carries the opponent |
| Tour step | `[[onboarding-tour-initiative]]` — desktop `data-tour`, mobile `data-mtour` | one step pointing at the Games entry |
| i18n | the 22-locale pipeline + `npm run i18n:check` gate | **every games string**: the table, the pot panel, `/verify/game/[id]`, and the Phase 8 public pages are English-only by deliberate agreement (“inline en/fa is acceptable during Phases 2–8 only”) |

**Order to build in.** i18n last, not first: it is the only part that has to be redone if any copy
changes, and Phase 9 will change copy. Lobby and history first (they are what a player misses),
then rematch and stats, then the tour step, then the locale pass, then the launch checklist.

**Traps this phase can walk into:**

1. **The landing-header link into `/games` is Phase 9's job, and it needs 22 locales.** Phase 8
   deliberately did not add it — `Landing3D`'s nav copy is i18n, and a hard-coded English entry would
   fail `i18n:check`. The same link from `/how-it-works` and `/faq` has a *different* reason for being
   deferred: both pass their entire body as `children` to the **client-side** `ContentPage`, and a
   server body that `await`s while its content sits in a client subtree is the exact shape that
   strands a page behind this app's async next-intl root layout. If those two ever need live data,
   make them client-free first. `/browse` got the link because it already awaits safely.
2. **A lobby that lists open challenges is a money surface.** The Phase 8 teaser counts them and
   names nobody on purpose: a challenge carries a stake, which makes its owner a target. A real lobby
   has to decide, deliberately, how much it reveals to whom — and it must be a decision, not a
   `select *`.
3. **Do not add a creator gate to anything on a play path.** Every registered user can play; that is
   the locked access model and it is deliberately unlike lottery hosting.
4. **`npm run games:verify-check` must stay green through the i18n pass.** It runs the real verifier
   against the shared fixture file. If translation work ever touches `lib/games/backgammon-*.ts`, that
   gate is what catches it.
5. **The launch checklist ends with Ramin's E2E, on the box, after the deploy.** Not before, not per
   phase — and the section is opened by an admin action, never as a side effect of shipping code.

---

## Post-phase — the Games showcase: a hub you arrive in, and cards with real art ✅ 2026-07-27

Not a plan phase. Ramin asked for the Games page to look like a product rather than a list, and for a
picture per game — because the section is about to hold more than one.

**The structural problem, which the pictures only made obvious.** The app's own Games menu entry
pointed **straight at `/play/backgammon`**. That is exactly right while there is one game and wrong
the moment there are two: a menu aimed at a table has to pick a favourite, and it would still be
pointing at yesterday's favourite after chess shipped. There was no room to arrive in. So:

- **`/play` is now the signed-in hub** (`page.tsx` + `PlayHubClient.tsx` + `hub.css`). It asks
  `GET /api/v1/games` with the browser's own token — it does not re-implement the visibility rule, so
  an admin previewing a dark game sees it and nobody else does — draws a card per game, and each card
  opens that game's lobby at `/play/{slug}`. `useGamesNav` grew a `hubHref` alongside `playHref`, and
  the sidebar + mobile "More" sheet now use it. The lobby's exit arrow goes back to `/play`, because
  "out of backgammon" and "out of games" stopped being the same door.
- **One card component, both sides of registration** — `components/games/GameCard.tsx` +
  `game-card.css`. It is presentational (no hooks, no `'use client'`) so the SAME file renders inside
  the server-rendered public hub and the client-rendered authed one; each caller passes finished
  strings, because the two disagree about the words (English marketing vs 22-locale app copy) and must
  agree about the picture.
- **The art is registry data.** `games.cover_image_url` has existed since Phase 0 ("hub card + OG art")
  and had been NULL ever since. Migration `20260727200000` fills it for backgammon; **chess gets its
  own picture by being a row, with no component edit and no deploy.** A row with no art gets a designed
  fallback (emerald wash + the game's own icon), not a hole — `coming_soon` games are precisely the
  ones that will not have a photograph yet.
- The art doubles as the **link preview**: `/games/{slug}` now emits `og:image`/`twitter:image`, so a
  `summary_large_image` card finally has a large image, and the same file is the page's hero.
- 23 new keys under `games.hub`, all **22 locales**, `i18n:check` green. No ICU plurals in the live
  counts (`{count} waiting for an opponent`) — plural categories differ per language and the checker
  only compares variable names, so a form that reads correctly at any count is the safer contract.

**Where the picture came from.** `C:\Ramin\Create_image` (GapGPT), `--format cover` (1.91:1, the OG
ratio), `--no-logo`, four candidates across `gemini-3-pro-image-preview` and `gpt-image-2`. The
gemini frames were the most luxurious and the least *legible* — beautiful abstract velvet that does
not say "backgammon" at 350 px. Shipped file: `webapp/public/game-art/backgammon.webp`, 1400×733,
99 KB.

🩸 **The asset is under `/game-art/`, deliberately NOT `/games/`.** `/games/{slug}` is a real route.
An asset sharing that prefix is served by the static handler only for as long as the file exists — the
day it goes missing the dynamic route answers instead, and **this stack serves a missing page as 200**,
so the broken image would arrive as HTML and pass every check that reads only the status code.

### Follow-up the same day — the header icons were invisible (`00a7552`)

Ramin reported the notification and chat buttons could not be seen on `/play`. They could not: the
dashboard header's icons are **PNGs drawn for the ivory dashboard** — measured, the source art is
**pure black** (mean luminance 0 over 1213 opaque pixels) — and this app has **no dark mode**, so on
`#0A1811` the contrast was **1.12** against a 3.0 minimum for a UI control. Inverted: **13.28**.

🎯 **The fix already existed and could not reach the second page.** It lived in `play.css` as
`body.lb-dark`, and `play.css` is imported only by `/play/backgammon`. Moved to **`dashboard.css` as
`body.db-dark`** — beside the `.db-hbtn` it corrects, inside the stylesheet the whole route group
loads — with one spelling of the class in **`useDarkDashboard()`**. A magic string copied per page is
how a third dark page ends up half-fixed. Post-deploy control: `lb-dark` appears in **0** built files,
which proves the rename shipped rather than merely the addition.

⚠️ **`.db-topbar` is `position: fixed` and stays pinned on ≤900px, where the sidebar disappears.** Any
dashboard page that paints itself full-bleed needs top clearance or its own title sits under those
buttons. The hub takes `padding-top: 68px` there — measured at 375 px: topbar bottom 54, title top 68,
zero overlap on all three header elements.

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
