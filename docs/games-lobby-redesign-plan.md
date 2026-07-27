# Backgammon lobby redesign — plan & status tracker

Rebuild the entry to a backgammon match: **big buttons instead of stacked cards**, the steps moved into
**one guided pop-up**, a desktop layout that **uses the width**, and a **share link you cannot miss**.
Requested by Ramin 2026-07-27, with backgammon.com's entry flow as the reference for the *shape* (not
the content — see "What we deliberately do not copy").

**Workflow (strict, same as the games plan):** one phase at a time → update `.lotto_context.md` +
`README.md` → commit → push → deploy → **wait for Ramin's approval before the next phase**. He tests
himself and only once DEPLOYED — never end a phase asking him to test.

---

## ▶ START HERE — handoff as of 2026-07-27, end of Phase 6 — THE PLAN IS COMPLETE

**All six phases are built, pushed and DEPLOYED** (`5d3d074`, `575698d`, `8134f3a`, `2b8ce2d`,
`2a8a598`, `e9737d8`). The lobby today: a page that uses its width, **two entry buttons** for the one
decision that has consequences outside the game, a **guided dialog** holding every step after it —
stake table → quick-or-friend → link-or-username → **clock** — and a **waiting screen whose subject is
the invitation**: the URL in a field, a full-width Copy button, share targets, and the two lines saying
what happens next and that nobody else can take it.

**⏭️ NOTHING IS NEXT — this tracker is closed, and 🏁 Ramin's own E2E on the deployed site PASSED**
(2026-07-27, all six phases: *"کار کرد، اوکیه همه چی"*). If new work arrives for this area, read the
✅ Shipped block of each phase before touching it: between them they hold every trap this initiative
has already paid for.

**Follow-ups that were deliberately NOT built** are listed at the bottom of this document — join by
short code, match play + the doubling cube, play vs AI, a rematch button in the result card. Each is
its own initiative, not a phase here.

**Decisions taken by Ramin, do not re-open:**
- 🚫 **Match length is OUT.** Why: the "🚫 Match length is not a phase here" section below.
- 🚫 **No client-side affordability check.** Why: the Phase 3 section below.
- 🎯 **Quick game gets no settings step**, and after Phase 4 the `quick` endpoint does not even *accept*
  a speed — see "the pairing guarantee" in Phase 4.
- 🎯 **The mobile bottom nav stays white on the lobby.** A second dark page is what would change it —
  see Phase 6.

## 📍 STATUS

| Phase | What it delivers | State |
|---|---|---|
| 1 | The room: desktop layout that fills the width, two entry buttons | ✅ **deployed** `5d3d074` |
| 2 | The free flow, in a pop-up (Quick game / Play a friend / link) | ✅ **deployed** `575698d` |
| 3 | The staked flow: the stake table with the TRX mark | ✅ **deployed** `8134f3a` |
| 4 | **Speed** presets — server-validated, per match | ✅ **deployed** `2b8ce2d` |
| 5 | The share link, made impossible to miss (lobby + table) | ✅ **deployed** `2a8a598` |
| 6 | Edge states, accessibility sweep, tour anchors, polish | ✅ **deployed** `e9737d8` |
| — | **Match play (first to N points)** — its own initiative, not a phase here | 🚫 out of scope, see below |

### What exists now, in files

| Thing | Where |
|---|---|
| The lobby (page + step machine) | `webapp/app/(dashboard)/play/backgammon/PlayBackgammonClient.tsx` — `Lobby()` |
| Its stylesheet | `…/play/backgammon/play.css` — `.lb-*` |
| The dialog primitive | `webapp/components/games/GameDialog.tsx` + `game-dialog.css` — `.gd-*` |
| The step state | one `step` in `Lobby`: `null \| 'stake' \| 'how' \| 'friend' \| 'speed' \| 'quick' \| 'invite'` |
| The speed allow-list | `Clover.Core/Games/MatchSettings.cs` — `SpeedsFrom` / `WithSpeed` |
| Its projection to the browser | `Clover.Api/Services/GamesService.cs` — the `speeds` CTE → `speed_presets` |
| The waiting screen | `ShareInvite()` + `WaitingRoom()` inside `.bgx-overlay` — a centred column over the board |
| Copy | `games.lobby.*` + `games.waiting.*` in `webapp/messages/*.json`, 22 locales |

### Live state, read 2026-07-27 (do not trust this table — re-query it)

`games_settings.clock` = `per_move_seconds 20`, `reserve_seconds 120`, `grace_trigger_seconds 15`,
`grace_floor_seconds 30`, and since Phase 4 `presets = {speed: 10/60, casual: 30/180}`. `games` row:
`backgammon`, status `live`, stakes 10–1000 TRX, rake 500 bps, cover `/game-art/backgammon.webp`.
**`current_network` = `nile`.** The game wallet exists on Nile and **not** on mainnet, so a network
switch is a wallet prerequisite.

---

## The flow Ramin specified

The Free/Staked choice is **on the page**. Everything after it is one pop-up that walks forward and can
always walk back.

```
        ┌──────────────────┐   ┌──────────────────────┐
 page   │   Play for free  │   │  Play for TRX  ◎     │
        └────────┬─────────┘   └──────────┬───────────┘
                 │                        │
                 │                        ▼
                 │                 ① STAKE  — the amount table, TRX + ≈USD
                 │                        │
                 ▼                        ▼
        ② HOW    ( Quick game )    ( Play a friend )
                       │                   │
                       │                   ▼
                       │            ③ FRIEND — Create new game
                       │                   │   (no "Join game" — we use our link instead)
                       │                   ▼
                       │            ④ SETTINGS — Speed  [Match length: see below]
                       │                   │
                       ▼                   ▼
                 ⑤ SEARCHING          ⑥ LINK READY — the link, big, with Copy
```

**Quick game does not get a settings step** — Ramin's words: it goes straight in, like today's *Find a
game*. That is not only what he asked for, it **solves a real problem**: two strangers matched by the
queue must agree on a clock, and nobody negotiates. So **quick match is always Standard**, and speed is
choosable only on a challenge you create for a named friend or a link — where the other side accepts
your terms by taking it. Written down here so nobody "improves" it later into a queue that pairs a
10-second clock with a 30-second one.

---

## What we deliberately do not copy from backgammon.com

- **「Play vs AI」.** There is no bot here and building a strong backgammon bot is a project, not a
  button. More importantly the README's whole argument is *we do not print numbers a bot invented* —
  the match-details screen deliberately has no performance rating for exactly this reason. An AI
  opponent is a real initiative; it is not part of a lobby redesign.
- **「Join game (8-digit code)」.** Ramin's instruction: use the link we already have. A short code is a
  genuinely better mobile/voice affordance than a long URL, so it is noted at the bottom as a possible
  follow-up — but it is a new server-side namespace with its own collision, expiry and guessing
  concerns, and it is not needed to ship this.

## 🚫 Match length is not a phase here — and why

**It does not exist.** There is no `points`, no `score`, no series container anywhere: not in
`game_matches`, not in `Clover.Core/Games`, not in the API. A MY CLOVER match is one game.

Making "first to N points" real means all of:

1. a **series container** — several games sharing one identity, with a running score;
2. **scoring**: a gammon is 2 points and a backgammon 3. `result_kind` already *records* them, but the
   payout is flat by explicit v1 decision — so the value of a game would change for the first time;
3. the **doubling cube**, which is the natural partner of match play and is deferred in the games plan
   because "escrow interaction is non-trivial: needs max-exposure locking";
4. **the money path**: a stake would have to cover a whole series, so the hold must survive multiple
   games and settlement moves to series end. That is a change to the thing this project is most careful
   about, and by standing rule it needs live-DB probe proof, not reasoning.

So Phase 4 ships **Speed only**, and the settings step is built with room for a second row. If Ramin
wants match play, it deserves its own tracker with the cube beside it — a "1 / 3 / 5" slider that
silently plays a single game either way would be the worst of the three options.

---

## Phase 1 — The room: a layout that uses the width

**The complaint, precisely.** `.lb-inner` is `max-width: 560px` centred in a ~1830 px viewport, so the
lobby is a narrow ribbon with two large voids. Stretching the current cards to fill it would only make
big cards; the fix is to give the space **content that belongs there**.

Desktop (≥1100 px), inside `max-width: 1200px`:

```
┌────────────────────────────────────────────────────────────────┐
│  ◈ Backgammon                     19 played · 10 won · 53% · −1 │
├───────────────────────────────┬────────────────────────────────┤
│  PLAY                         │  WAITING FOR AN OPPONENT       │
│   ┌─────────────────────────┐ │   @someone · Free      [Join]  │
│   │  ▶  Play for free       │ │   @other   · 20 TRX    [Join]  │
│   └─────────────────────────┘ │   ─────────────────────────    │
│   ┌─────────────────────────┐ │   nobody waiting → the empty   │
│   │  ◎  Play for TRX        │ │   state says so, once          │
│   └─────────────────────────┘ │                                │
│   [ your open challenge ]     │  [ your last results ]         │
├───────────────────────────────┴────────────────────────────────┤
│  Dice you can check │ The server decides │ Your stake stays put │
└────────────────────────────────────────────────────────────────┘
```

- The challenge list stops being a footnote below the fold and becomes the right rail — it is the one
  thing on this page that is about **other people**, and it was the thing Ramin's earlier bug report
  was about ("two people sitting in the same empty lobby").
- The three fairness tiles reuse the hub's `.hub-trust` pattern, so the two Games surfaces agree.
- <900 px collapses to one column, buttons first, and clears the fixed `.db-topbar`
  ([[dashboard-dark-page-header]] — the hub already does this).

**Nothing about the existing behaviour changes in this phase.** The current stake picker and Find-a-game
still work; only their arrangement moves. That keeps Phase 1 independently shippable and independently
revertable.

**Deliverables:** `lobby.css` restructure, the two entry buttons (inert-ish: free button = today's free
path, TRX button reveals today's picker until Phase 3 replaces it), the record strip, the right rail,
22 locales for any new string.

### ✅ Shipped 2026-07-27

Measured before and after, at four viewports, against the real stylesheet:

| viewport | row used by content | grid | mode buttons | overlap with the fixed header |
|---|---|---|---|---|
| 1920 | **30% → 72%** | 946 + 360 rail | 2 × 449 | none |
| 1280 | → 96% | 784 + 360 rail | 2 × 368 | none |
| 1000 | → one column | 878 | 2 × 415 | none |
| 375 | → one column | 351 | 1 × 314 | none |

- 🎯 **The free/staked choice stopped being an amount.** A `Free` chip used to sit in the same row as
  10 / 20 / 50 / 100 TRX, so the only decision on the page with consequences outside the game looked
  like the smallest of five amounts. It is now two large buttons — one of which mentions money — and
  the amount picker is something the staked branch *reveals*. The mode lives in state rather than
  being inferred from `amount === 0`, which is what lets Phase 2 turn these buttons into the dialog's
  entrance without re-deciding it.
- 🎯 **The rail is a fixed 360px, not a fraction.** A challenge row is a name, a stake and a button; it
  does not improve at 500px, it just gets emptier — which is the complaint this phase answers. The
  spare width goes to the column that can use it.
- 🎯 **The open-challenge list moved above the fold.** It is the only thing on this page about *other
  people*, and it used to be below three cards — the exact shape of the bug where two players sat in
  the same "empty" lobby while each was listed one scroll away.
- 🩸 **`.db-topbar` is `position: fixed` and the lobby header's exit button sits exactly where its
  icons are.** It only misses on a very wide screen: with the shell centred at max-width 1320, the two
  overlap below roughly 1714px — so the clearance is unconditional rather than behind a breakpoint
  tuned to today's max-width. Ramin's own screenshot was wide enough to hide this.
- 🩸 **Filling the width required capping the text.** An uncapped `.lb-note` in a 946px column runs to
  ~120 characters. Capped in `ch`, not pixels.
- `ChallengeList` lost its own `<section>` and heading — a component that draws its own chrome cannot
  be placed. The rail supplies both, plus a count.
- Two message keys retired (`lobby.waitingHead`, `lobby.freeOption`), six added, 22 locales, gate green.

## Phase 2 — The free flow, in one pop-up

**The dialog primitive is the real deliverable**, because Phases 3–5 all live inside it:
`components/games/GameSetupDialog` — a step machine with a header, a back affordance, and a body per
step.

Non-negotiables for it, because a wizard is exactly where these get skipped:

- **focus trap + Escape + focus returned** to the button that opened it; `role="dialog" aria-modal`
- **a bottom sheet on mobile**, not a shrunken desktop dialog
- **`prefers-reduced-motion`** honoured for the step transitions
- **back at every step**, and closing mid-flow creates nothing
- the **searching** state lives *inside* the dialog — a beautiful wizard that ends by dumping you on the
  old bare screen is not a flow, it is two flows

Steps shipped here: HOW (Quick game / Play a friend) → FRIEND (Create new game) → SEARCHING / LINK READY.
No server change. The named-opponent challenge (`@username`) keeps working and gets a home in the FRIEND
step rather than a separate section.

⚠️ The **`?c=` deep link must keep landing correctly** — someone opening a shared link should never see
the wizard, and the "you already have a challenge open" case must be reachable *from inside* the new
entry rather than only from the old card.

### ✅ Shipped 2026-07-27

`components/games/GameDialog.tsx` + `game-dialog.css` — a titled, escapable, focus-trapped container
with an optional back arrow. It knows nothing about backgammon; the step machine lives in the lobby, in
**one** piece of state (`step`), which is what makes closing safe at every point: every branch creates
its thing on its **last** press, so there is never a half-made challenge to clean up.

Steps: **HOW** (Quick game · Play a friend) → **FRIEND** (Create a link · or @username) → **QUICK** /
**INVITE** waiting states. `quick` and `invite` are separate steps rather than one `working` because
they wait for different things — *"looking for an opponent"* is a lie while a link is being minted.

🩸 **The trap had a hole, and it was the step change that opened it.** Moving to the next step unmounts
the button that had focus; focus falls back to `<body>`, which is **outside** the panel, so the Tab
handler bound to the panel never fires again and the next Tab walks into the page behind the overlay.
Fixed with a `stepKey` prop that re-places focus on every change of the body — hence two effects
(session vs focus placement) rather than one, since re-running the session effect would return focus to
the opener mid-flow.

🩸 **Escape listens on the `document`, not on the panel.** A handler bound to the panel only fires while
focus is inside it — which is precisely the state that fails when something steals focus, i.e. the case
you most want Escape to rescue.

🩸 **`overflow` is saved and restored, not assumed to be `visible`** — the table sets `overflow: hidden`
on the body while a match is on screen, and stomping it would silently unlock the page behind it.

**Verified by driving it, not by asserting:** the harness lifts the component's own `FOCUSABLE` selector
and Tab algorithm out of the source so it cannot drift. Step HOW: 3 focusables, **0 escapes in 24 tabs**
both directions, all stops reached. Step FRIEND after a step change: focus **placed inside**, 5
focusables, **0 escapes in 32 tabs**, the input reachable. **The control that makes those zeros mean
something: the page behind the overlay really does hold 2 focusable elements to escape to.** Desktop =
centred 466px card; 375px = bottom sheet, full width, rounded top only, touching the bottom edge, grab
handle drawn, no horizontal overflow.

⚠️ **What Phase 2 does NOT do, by design:** once a match or challenge exists the parent swaps the whole
lobby for its own waiting/table view, so the dialog cannot own the LINK READY screen. That screen is
Phase 5's subject, and it is still today's small text button.

Nine keys added, three retired (`findGame`, `makeLink`, `inviteHead`), 22 locales; `common` already
carried or/retry/back/close so the dialog needed no words of its own for those. A key audit confirms
all **116** message keys the lobby references resolve, and no `games.lobby` key is now unused.

## Phase 3 — The staked flow: the amount, stated properly

The stake step is a **table, not a row of chips**: each amount as a row with the **TRX mark
(`/icons/tron.png`)**, the amount, the live ≈USD from the oracle, and — this is the part that must not be
lost in the redesign — **what the winner is actually left with**. Today's `lb-terms` line says the pot,
the rake and the network fee. A stake picker that shows a number without its terms is a rake you can
only read after losing.

- amounts from `stakeLadder()` (registry-driven: 1× / 2× / 5× / 10× the floor, dropped if above the
  ceiling) + the custom amount, validated against the same bounds
- **the fail-closed case stays fail-closed**: no game wallet on the current network ⇒ staking refuses,
  visibly, with the reason — never a stake button that deals a board it could not settle
- balance awareness: an amount you cannot cover should say so *before* the settings step, not after
- then the flow rejoins Phase 2's HOW step

### ✅ Shipped 2026-07-27

The picker left the page. The page now holds only the **decision** — money or not — and every detail
that follows from it belongs to the dialog, which opens at a new **STAKE** step for the TRX branch and
hands over to HOW when the amount is chosen (with a back arrow that returns to it).

**Rows, not chips, because a chip can only carry an amount.** Each row is the TRX mark, the amount,
the live ≈USD beneath it, and — the point of the whole phase — **what the winner is actually left
holding**, from the same `stakeTerms()` the settlement SQL and the C# suite are pinned to. The terms
sentence sits under the table and restates itself when the amount changes. *A picker that shows a
stake without its terms is a rake you can only read after losing.*

| Stake | ≈ USD | You win |
|---|---|---|
| 10 TRX | $3.31 | **18.5** |
| 20 | $6.62 | 37.5 |
| 50 | $16.54 | 94.5 |
| 100 | $33.08 | 189.5 |

🚫 **The balance-awareness bullet was dropped on purpose, and this is the interesting part.** The
server already has the check — `GameEscrowService.AssertCanAffordAsync` — and it subtracts the admin
freeze, in-flight withdrawals, **existing game holds** and the chain's fee reserve, then refuses with
the exact numbers: *"you have X available, this match needs Y (Z is held by a match you are already
in)"*. `/api/balance`, the only figure the browser can reach, knows about **none of those four**. A
client-side gate would therefore be precisely the laxer rule that service's own comment warns against —
*"a pre-check that used a laxer rule than the gate would tell people yes and then refuse them, which
is worse than not asking."* So the refusal arrives through the dialog's error step, in the server's
words. The same mechanism covers a missing game wallet on the current network.

**Verified:** the harness lifts `NETWORK_FEE_SUN` out of `registry.ts` and recomputes the column with
the same arithmetic, so a wrong column would show as a wrong number — 10 → 18.5 reproduces the worked
example in the README and on `/games/backgammon` exactly. Picking 50 restates the terms as 94.5 and
moves the gold selection; Next reaches HOW with a back arrow; the widest row (100 → 189.5) does not
collide at 375px, where the sheet is full-width and the body scrolls rather than clips.

Two keys added (`colStake`, `colWin`) — everything else the table says already existed. Five CSS blocks
retired from `play.css` (`lb-stakes`, `lb-stake*`, `lb-custom*`, `lb-amount`, `lb-terms`) and one dead
class removed (`lb-play` styled nothing and nothing referenced it).

## Phase 4 — Speed presets (server + UI)

`game_matches.settings` is **already a per-match snapshot** of the clock and rake, taken at creation
precisely so retuning the platform cannot change a match in flight. Speed rides that machinery — this
phase adds a *choice of which terms get snapshotted*, not a new mechanism.

### 🚨 The one security rule

**The client sends a preset NAME, never milliseconds.** `speed: "casual"`, resolved server-side against
an allow-list. The clock is an input to the money path — a longer clock changes when a staked match
times out — so a client-supplied number would be a client-supplied stake term. Everything else in this
phase is presentation.

### 🎯 The pairing guarantee, and why it is already structural

Quick game gets **no settings step**, so quick match always uses **Standard**. That is not just Ramin's
instruction — it is what stops the queue pairing a 10-second clock with a 30-second one, which nobody
would have negotiated.

And the guarantee holds by construction, not by a check: `QuickMatchAsync` claims only
`visibility='public'` challenges, and **public challenges are minted by quick match alone** (Games
Phase 9 refuses `public` on the challenge endpoint — `link` and `direct` are the only values it takes).
So every public challenge already carries the Standard clock. **Speed is choosable only on a challenge
you create for a link or a named person, where the other side accepts your terms by taking it.** Do not
add a speed filter to the queue to "fix" a problem the visibility predicate already prevents.

### Every touch point, as of 2026-07-27

| # | File | What changes |
|---|---|---|
| 1 | `Clover.Core/Games/MatchSettings.cs` | `PerMoveMs · ReserveMs · GraceTriggerMs · GraceFloorMs · RakeBps`, `Version = 1`, `Defaults` = 20 s / 120 s / 15 s / 30 s / rake 0. `FromPlatform(platformJson, rakeBps)` reads the snake_case **seconds** blob and falls back to `Defaults` **field by field**. Give it a preset name and a `presets` map; keep the field-by-field fallback. |
| 2 | `Clover.Api/Controllers/GameMatchesController.cs` | `QuickMatchRequest(Slug, StakeSun, ClientSeed)` and `ChallengeRequest(Slug, StakeSun, Visibility, InvitedUsername, ClientSeed)` each gain an optional `Speed`. |
| 3 | `Clover.Api/Services/GameMatchService.cs` | **TWO** snapshot sites, both `settings = game.Settings.ToJson()` — the quick-match post (~line 154) and the challenge insert (~line 273). `game.Settings` is built once at ~line 1745 via `MatchSettings.FromPlatform(row.SettingsJson, row.RakeBps)`. Miss one site and half the matches ignore the choice. |
| 4 | `platform_settings['games_settings'].clock` | Gains `presets`. Today's four values become **Standard**, so a player who chooses nothing plays exactly the game they play now. An **absent** `presets` key must degrade to "Standard only" rather than throwing — the same posture as the existing per-field fallback. A migration seeding it is optional (it is a settings blob, not DDL) but worth writing for parity. |
| 5 | `webapp/app/(admin)/admin/games/GamesRegistryClient.tsx` | Already edits the four clock numbers (~lines 281–300) and already tells the operator *"the rake and the clock are snapshotted into each match when it is created"*. Presets belong beside them. |
| 6 | `webapp/…/PlayBackgammonClient.tsx` | A `settings` step between FRIEND and the invite action — **only** on the friend branch. The dialog already supports it: add the step to the `step` union and keep `stepKey` accurate, or [[the focus trap breaks]] (see Phase 2). |

### Suggested presets

Standard is today's numbers and must stay the default. Speed and Casual are new:

| Preset | per move | reserve |
|---|---|---|
| Speed | 10 s | 60 s |
| **Standard** (default) | **20 s** | **120 s** |
| Casual | 30 s | 180 s |

`grace_trigger` / `grace_floor` are fair-play knobs, not a speed dial — leave them platform-wide unless
there is a reason, and if a preset does override them, say so in the admin copy.

### Proof this phase owes

- unit tests: preset resolution, an out-of-list value refused, an absent value resolving to Standard,
  and the snapshot proving a match plays on the clock it was created with
- a live-DB rollback probe that a bogus preset cannot reach `settings`, **with a mutation test** — a
  validator that rejects everything and one that is dead look identical from outside
  ([[live-db-probe-techniques]])
- post-deploy: .NET string markers need `strings -a -e l` (UTF-16), paired with a misspelled control
  **and** a known-good old string, and aimed at the **right assembly**

### ✅ Shipped 2026-07-27

The clock is now a choice on the friend branch, and it is a **name** the whole way down: the browser
sends `speed: "casual"`, the server resolves it against its own list, and an unrecognised name is a 400
rather than a quiet fall-back to standard. *Substituting silently would mean the invitation says one
clock and the match runs another — and on a staked match the clock is a term of the bet.*

**One list, two readers.** `clock.presets` in `games_settings` is the allow-list.
`MatchSettings.SpeedsFrom` **enforces** it; a `speeds` CTE in `GamesService` **publishes** it as
`speed_presets` on the registry payload the lobby already fetches. So the seconds printed next to
"Speed" are the server's own numbers, not a second copy that can drift — which matters, because those
seconds are when somebody loses on time.

🎯 **`standard` is a reserved name and is never stored.** Standard *is*
`clock.per_move_seconds`/`reserve_seconds` — the clock every match on this platform has already been
played on. Storing it a second time inside `presets` would be two numbers that can disagree about what
"the default" means. Both readers ignore a blob that defines it, and the migration deletes it. The
mutation test below is what proves that guard is doing work rather than sitting there.

🚫 **Three deviations from the plan above, all deliberate:**

1. **`quick` does NOT gain a `speed` parameter** (touch point 2 said both endpoints would). The pairing
   guarantee is stated one section up as structural — so the honest implementation is for the endpoint
   that mints `public` challenges to have no way to express a clock at all, not to accept one and be
   trusted to ignore it. `QuickMatchAsync`'s snapshot site is unchanged and now carries a comment
   saying why.
2. **Grace stays section-wide**, as the plan suggested it should, and is asserted by a test rather than
   left to habit: a dropped player's one rescue must not shrink because their opponent liked a faster
   game.
3. **The migration is not optional.** With `presets` absent both readers correctly degrade to "standard
   only" — which is a lobby with one clock and no choice. The seed is what makes the feature exist.

**Where it landed, file by file:**

| File | What changed |
|---|---|
| `Clover.Core/Games/MatchSettings.cs` | `Speed` field (appended to the DTO ⇒ a pre-Phase-4 row reads back as `standard`), `Version` → 2, `SpeedsFrom`, `WithSpeed` |
| `Clover.Api/Services/GameMatchService.cs` | `ChallengeAsync(… speed)`; resolve-or-400; snapshot site **2** carries it, site **1** is commented as deliberately standard |
| `Clover.Api/Controllers/GameMatchesController.cs` | `ChallengeRequest.Speed` |
| `Clover.Api/Services/GamesService.cs` | `games_cfg` / `speed_standard` / `speeds` CTEs → `speed_presets` |
| `supabase/migrations/20260727220000_games_speed_presets.sql` | seeds `speed` 10/60 and `casual` 30/180, deletes a stored `standard` |
| `webapp/…/PlayBackgammonClient.tsx` | the `speed` step, `inviteVia`/`sendInvite`, `SPEED_LABEL_KEYS` |
| `webapp/components/games/game-dialog.css` | `.gd-speed*` — emerald, not gold: this step is on **both** the free and staked branches |
| `webapp/…/admin/games/GamesRegistryClient.tsx` + `lib/admin/{games,registry}.ts` | four numbers, bounded by the same rule as the clock they are alternatives to |

🩸 **The friend step stopped creating things.** Both its actions used to fire the challenge; now they
choose a recipient and walk forward, and the **speed step is the last press**. That keeps Phase 2's
invariant — closing the dialog at any point leaves nothing behind — literally true, and it is why
`inviteKind` is held for exactly one step. When the platform offers only one clock the step is skipped
entirely rather than shown with a single option, which is a press that decides nothing.

**Verified:**

- **785 contract tests green**, 21 of them new. The refusals are paired with acceptances, and the
  control is `A_preset_this_platform_does_not_offer_is_refused_even_though_another_one_might` — the
  *same* name resolves on a platform that defines it, so a null means "not on this list" and not "the
  resolver is dead".
- 🔬 **Mutated the resolver** to fall back to standard instead of refusing: **5 tests failed**, all of
  them the refusals. Reverted, 785 green again. Without that run, "the tests pass" would have been a
  sentence about a validator nobody proved was reachable.
- 🔬 **Rolled-back live-DB probe** of the projection with a blob holding `speed`, `casual`, a
  deliberately broken preset (`"fast"` as a string, `0` reserve) and a hostile `standard` at 1s/1s.
  Result: `speed` 10/60, `casual` 30/180, broken → **20/120 field by field**, `standard` → **20/120,
  emitted once**, ordered fastest-first. Then **mutated the SQL** to drop `where p.key <> 'standard'`:
  the hostile 1s/1s row appeared *and sorted first*. The guard is load-bearing. `clock` re-read after
  rollback: no `presets` key, DB untouched.
- `npm run i18n:check` green — 1573 keys × 22 locales, 7 new (`speedTitle`, `speedNote`, `speedTerms`,
  `speedUsual`, `speedFast`, `speedStandard`, `speedCasual`). `tsc --noEmit` clean; eslint on the
  touched files adds **0** new problems (the 5 in `lib/admin/registry.ts` are on HEAD too).
- One line of dead code removed on the way past: `const terms` in `Lobby` had been unused since
  Phase 3 retired `.lb-terms`.

**🚀 Deployed 2026-07-27 ~17:50 UTC — `2b8ce2d`. The first phase of this redesign to touch .NET, so
api + worker + web, and the migration.** Backup `/home/clover/deploy-backup-20260727-173955`
(`dotnet-bin.tgz` + `next.tgz` + both `appsettings` + ecosystem + `dump.pm2` + **the pre-migration
`games_settings` blob**). Order: backup → migration → `git archive HEAD -- webapp backend-dotnet
supabase | tar -x` → chown → `dotnet build -c Debug` → `next build` → `pm2 restart clover-api
clover-worker` + rolling `pm2 reload clover-web`.

- Pre-flight: commit **deletes nothing** (no `git archive` no-delete trap), **no dep change** (no
  `npm install`), box source == `HEAD~1` on every changed file, and **both `appsettings.json` matched
  HEAD** CRLF-normalised — they are tracked and *are* overwritten by the extract, and `SupabaseUrl` on
  both still reads `https://db.myclover.win` afterwards. `ecosystem.config.js` lives at the repo root
  so a scoped archive never carries it.
- Migration applied via `docker exec supabase-db psql`, then **run a second time**: byte-identical
  blob, so it is genuinely idempotent rather than merely written to be.
- **785 tests green on the box** (`--no-build`, against the binaries that are now running).
- 🩸 **`strings -e l` is not the whole story.** The refusal `That is not a speed this game offers.` is
  UTF-16 ×1 in `Clover.Api.dll` (misspelled control ×0, known-good old string `A challenge is either
  for a link` ×1). But `presets` read **0** in UTF-16 and briefly looked like a failed build — a
  `[JsonPropertyName]` argument is a *custom-attribute blob*, stored **UTF-8**. Plain `strings`:
  `presets` ×1, and the pre-existing `grace_floor_seconds` ×1 too, which is what proves the encoding
  is the explanation and not the new code. Method names (`SpeedsFrom` ×3, `WithSpeed` ×2,
  `SpeedOption` ×1; control `SpeedsFrmo` ×0) are UTF-8 as well.
- **The two readers agree on live data**, which is the check the whole design is for: the anonymous
  `GET /api/v1/games/backgammon` returns `speed_presets` = Speed 10/60, **Standard 20/120**, Casual
  30/180, fastest-first — resolved from the same row `MatchSettings.SpeedsFrom` enforces against.
  Same list on `GET /api/v1/games`.
- Nothing else on the shared CTE broke: `/games/backgammon/lobby` **200**, `/games/nosuchgame`
  **404** (the visibility rule is untouched), `POST /games/matches/challenge` **401** not 404.
- Web: BUILD_ID `fv0GR94QmbEYS5uLaRzpt`; `gd-speed` in **4** `.next` files — the same count as the
  Phase 3 control `gd-stake-row`, with `gd-spede` at 0 — and `speedTerms`/`speedUsual` in **47**,
  matching the control `colWin`. Persian copy present in `messages/fa.json` on the box.
- Health: worker **0** `tick failed`, api **0** startup exceptions, `myclover.win` **200**,
  `/games/backgammon` **200**, local :3001 **200**, **8/8** PM2 online. `Clover.Api.dll` mtime
  17:42:25 < api process start 17:50:19. No `pm2 save` (no topology change); wallet and umami never
  touched.

## Phase 5 — The share link, made impossible to miss

Ramin: *"من الان کلی گشتم تا پیداش کردم"* — he had to hunt for it. **This is the phase that answers that
complaint**; Phase 2 could not, for the architectural reason recorded in its section (once a challenge
exists the parent swaps the whole lobby for its own waiting view, so the dialog never owns that screen).

**Where it lived before this phase:** `ShareLink()` in `PlayBackgammonClient.tsx` — a single
`bgx-textbtn accent` in the table's dock, rendered only when `snapshot.visibility === 'link'`. The URL is
built in the browser (`${window.location.origin}/play/backgammon?c=${matchId}`) deliberately, because the
origin worth sharing is the one the player is looking at.

- the **waiting screen** (not the dialog) is the subject: the URL in a real field, a full-width **Copy
  link** button, confirmation on copy, share targets from icons we already ship
  (`telegram.png`, `whatsapp.png`, `x-twitter.png`), and a line saying what happens next and that
  nobody else can take it
- 🩸 **the clipboard can refuse** — insecure origin, Safari, a denied permission. Today the `catch` is
  empty, so the button silently does nothing. Show the URL selectable instead of failing quietly.
- keep the `?c=` arrival working: someone opening a shared link must land in the match, never in the
  wizard

### ✅ Shipped 2026-07-27

The link stopped being a footnote. `ShareLink` — a `bgx-textbtn` in the dock, between an auto-roll
switch and "cancel" — is now **`ShareInvite`, a card in the middle of the board**: the URL in a real
field, a full-width Copy button that turns gold on success, Telegram / WhatsApp / X, and two lines
saying what happens next and that nobody else can take it. Measured: **the element at the visual centre
of the board is the share card**, at 1920 and at 375. *That is the whole phase — the answer to "کلی
گشتم تا پیداش کردم" is not a better button, it is a button that is where you are already looking.*

🩸 **The clipboard's refusal was a silent failure, and now it is the fallback.** The old `catch` was
empty — an insecure origin (no `navigator.clipboard` at all), Safari outside a gesture it recognises,
or a denied permission all produced a button that did nothing. It now **selects the whole URL and says
so**, which is what the player was about to do anyway.

🎯 **One centred column, not two centred cards.** `.bgx-waiting` and the new `.bgx-share` would both
have claimed `top: 50%`. They now live in a `.bgx-overlay` flex column — invitation first, because it
is the only thing on this screen the player can act on. The column is `pointer-events: none` with
`auto` on its children: a public challenge with nobody else waiting renders an *empty* column, and
without that it would be an invisible box eating clicks over the middle of the board.

Two message keys that had been **defined and never rendered** are now used: `waiting.linkNote` (nobody
else can take it) and `waiting.directNote` (a named challenge gets the promise, not a URL — it is
already at the top of that person's lobby). The banner stopped repeating `waiting.link`, which the card
now says: the same sentence twice on one screen is not emphasis.

`useSyncExternalStore` reads the origin, rather than `typeof window === 'undefined'` during a render.
This subtree is client-only today, so the mismatch is theoretical — but it is the difference between a
component that is correct and one that happens not to be rendered on the server yet.

**Verified by driving the real code, not a copy of it.** The harness **extracts `copy()` from the source
file** and evaluates it, so a change to the component's clipboard handling that this stops agreeing with
is a real failure rather than harness drift:

| clipboard | wrote | button | manual line | selection |
|---|---|---|---|---|
| works | the exact 75-char URL | **Copied** (gold) | hidden | — |
| permission denied | nothing | Copy link | **shown** | **0–75, the whole URL** |
| absent (insecure origin) | nothing | Copy link | **shown** | **0–75** |
| **control: works again** | the URL | **Copied** (gold) | hidden | — |

That last row is the point: without it, "manual" would be indistinguishable from *whatever this harness
always does*. Layout at 1920 and 375: card centred on the board, share above the waiting list, Copy
button exactly the field's width, all three share targets **44 px**, no horizontal overflow, nothing
wider than the card that holds it. And the control for the pointer-events claim — with the panel
present `elementFromPoint` at the board's centre returns `bgx-share`; with an empty column it returns
the board.

🩸 **Two harness bugs that reported the product as broken, both recorded because the next phase will hit
them.** (1) The first run measured a 66 px-tall input and a field wider than its card — the harness was
missing the app's global `* { box-sizing: border-box }`. (2) The board box measured **0 tall**, because
`.bgx-app` is a three-row grid (`auto / minmax(0,1fr) / auto`) and a harness with only a `<main>` puts
it in the auto row, so the overlay's `max-height: 88%` resolved against nothing. *A harness that omits
the shell is not measuring the component, it is measuring the harness.*

⚠️ **What this environment cannot exercise:** `document.hasFocus()` is **false** in the headless pane, so
focus events never fire and the field's select-on-focus could not be driven — a plain control input
behaved identically, which is what identified it as the environment rather than the code. What *is*
proven: the handler exists in the source, and `select()` — the exact call it makes — selects all 75
characters, as does the refusal path running the lifted component code.

**🚀 Deployed 2026-07-27 ~18:37 UTC — `2a8a598`. Web-only.** Backup
`/home/clover/deploy-backup-20260727-183421` (`next.tgz` + package + ecosystem + `dump.pm2`). Recipe:
`git archive HEAD -- webapp | tar -x` → `chown -R clover:clover webapp` → `rm -rf .next/types` →
`npx next build` as clover (**detached**) → rolling `pm2 reload clover-web`. **.NET, the Go wallet and
umami were never touched** — no deletions, no dependency change, `ecosystem.config.js` lives at the
repo root so a `-- webapp` archive never carries it (md5 unchanged).

- BUILD_ID `fv0GR94QmbEYS5uLaRzpt` → **`e-OwqoCK9lMmuf2P6scWW`**. All three shipped files == HEAD on the
  box, CRLF-normalised.
- Markers, all in **4** `.next` files — the same count as the positive controls `gd-stake-row`,
  `gd-speed`, `bgx-textbtn` and `bgx-waiting-join`: `bgx-overlay`, `bgx-share-copy`, `bgx-share-url`,
  `bgx-share-apps`, `bgx-share-note`, `bgx-share-manual`. Negative control `gd-stake-rowe` = 0.
  `ShareLink` = **0** occurrences in the box's source, `ShareInvite` = 3.
- The copy is in the bundle in both directions: the English *"would not let us copy"* and the Persian
  *«اجازهٔ کپی نداد»* in 2 files each, with a never-written control string at 0. `/icons/telegram.png`,
  `whatsapp.png`, `x-twitter.png` all **200**.
- 🩸 **My first control was a misspelling and I nearly read it as a signal.** `bgx-stake-row` came back
  0 — because the Phase 3 class is `gd-stake-row`; the `bgx-` version never existed. It sat in the
  output looking exactly like a regression. *A control you have not confirmed matches something is not
  a control.* (Same family as the `findGame` source-map hit in Phase 2.)
- Health: `myclover.win` **200**, `/games/backgammon` **200**, local :3001 **200**, `/play` **307**
  (the auth redirect), worker **0** `tick failed`, **8/8** PM2 online. No `pm2 save` — no topology change.

## Phase 6 — The states nobody demos, plus the sweep

- every state drawn on purpose: loading, nobody waiting, you already have a challenge, staking closed,
  API unreachable, challenge expired while the dialog was open. (**Clipboard refused is done** —
  Phase 5 turned it from a silent no-op into the manual-copy fallback.)
- a11y sweep of the whole flow (tab order, labels, contrast against the dark surface — the header
  already taught us what black-on-black costs)
- `data-tour` / `data-mtour` anchors re-checked: the first-run tour points into this area and a fixed
  step list breaks on a moved anchor. 🩸 It has bitten once already — a conditional nav item made the
  spotlight's "anchor not found" path hide the coach behind a blocking overlay with no way out but
  Escape.
- `npm run i18n:check` green; **every phase ships its own 22 locales** — the lobby is already fully
  translated, so English-inline is not acceptable here the way it was during the original Phases 2–8
- known nits carried from earlier phases, deliberately deferred to here rather than forgotten:
  - `.lb-ch-join` is **38 px** tall, under the 44 px touch target — pre-existing, not a regression
  - focus lands on the dialog's **back arrow** on a step that has one, because it is the first
    focusable. Predictable, but the primary action might be the better landing.
  - the mobile bottom nav stays `rgba(255,255,255,.94)` on these dark pages — a deliberate choice so
    far, worth a second look with fresh eyes

### ✅ Shipped 2026-07-27

**The headline is a measurement, not a polish.** The `--*-hint` tier — the colour that draws the stake
terms, the ≈USD, the clock seconds and every note in this flow — measured **3.41:1** against the live
composited backdrop of a challenge row. WCAG AA wants 4.5:1 for text that size. It failed in all three
namespaces (lobby, table, dialog) and had failed since Phase 1. *The header taught this codebase what
black-on-black costs; this was the same lesson one notch quieter, which is why nobody saw it.*

| tier | was | measured | now | measured |
|---|---|---|---|---|
| `--l-hint` (lobby) | 0.40 | **3.41** on a challenge row | **0.52** | 4.74 |
| `--t-hint` (table) | 0.42 | **3.81** on the share card | **0.50** | 4.84 |
| `--gd-hint` (dialog) | 0.42 | **3.79** on the dialog ground | **0.50** | 4.84 |

The lobby needed 0.52 rather than 0.50 because a challenge row stacks its own surface on top of the
card, and that deeper stack put 0.50 on **exactly 4.50** — passing by nothing. Everything else in the
palette already passed and is untouched: `--*-muted` 6.1–7.1, emerald 7.7, gold 11.0.

**Three states that used to render as nothing:**

1. 🩸 **`game === null` meant three different things at once** — still loading, this game takes no
   stakes, and the API is unreachable — and all three drew the same page. *A player whose connection
   had dropped was quietly told the platform does not do stakes.* There is now a `gameState`, a warning
   line with a **Retry** for the unreachable case, and a sentence for staking-closed.
2. **The TRX button's place is held while we find out whether there is one.** A second button
   appearing a beat later moves the one the player was already reaching for. The placeholder is inert
   by construction — `aria-hidden`, `pointer-events: none`, **0 focusable descendants**, asserted.
3. **The challenge rail said nothing at all** until the first response. It now says it is looking. A
   line rather than a spinner, deliberately: the failure mode Phase 1 was avoiding is a spinner that
   never resolves into "nobody is waiting", and a sentence replaced by either outcome cannot be that.

**Both carried nits, fixed:**

- `.lb-ch-join` and `.bgx-waiting-join` — the same Join button in two places, and the one that can
  commit a stake — went **38 → 44 px**. `.bgx-textbtn` (the dock's "cancel" / "leave") was a 35 px
  target and is now 44.
- **Focus lands in the dialog's BODY**, not on its back arrow. The placement now searches `.gd-body`
  first and falls back to the panel-wide query. 🩸 The fallback is load-bearing — a step with no
  controls must still land focus inside the panel, which is the Phase 2 hole — and scoping the
  *placement* must not scope the *trap*: the Tab cycle still contains `back` and `close`.

**The third nit is a decision, not a fix.** The mobile bottom nav stays white on the lobby. It is
hidden at the table already (`body.bgx-playing`), so this is one route, and `.db-main` already reserves
84 px so nothing hides behind it. Making persistent navigation change colour by route is a whole-app
decision and a worse default than a seam. What would change the answer: a **second** dark page, at
which point it stops being an exception and becomes a pattern.

**Tour anchors: checked, nothing to do.** `git log` over the whole initiative shows `Sidebar.tsx`,
`MobileNav.tsx` and `DashboardTour.tsx` **untouched** — the anchors live in the persistent dashboard
layout, not in the lobby, which is exactly why the tour survived five phases of surgery here. The
`games` anchor is still `data-tour="games"` on the sidebar item pointing at `games.hubHref`, and the
tour still filters its static list against the DOM before it starts.

**Verified.** The harness lifts `FOCUSABLE` out of `GameDialog.tsx` and asserts in the page that the
component really scopes to `.gd-body`, and contrast is computed from `getComputedStyle` with the full
ancestor stack composited — not from the numbers in the CSS comment, which would only agree with
themselves.

- Focus: scoped → **`firstBody`**; **control**, the old panel-wide query → **`back`** (so the change
  did something); empty body → falls back and still lands **inside the panel**; Tab cycle still
  `back, close, firstBody, …, cta`.
- Contrast: all seven sampled elements PASS, tightest margin **+0.24**. **Controls**: the same element
  set back to the old `0.40` reports **3.41 FAIL**, and at opaque ink **13.46 PASS** — so the
  measurement discriminates rather than always saying yes.
- Targets: Join **44**, dock text button **44**, dialog CTA **52**. Skeleton: `aria-hidden="true"`,
  `pointer-events: none`, **0** focusables inside.
- `npm run i18n:check` green — 1580 keys × 22 locales, 3 new. `tsc` clean; eslint on the lobby is
  **clean** (the one error in `GameDialog.tsx` is the pre-existing `setMounted`, on HEAD too).
- One lint error I introduced and removed rather than suppressed: `setGameState('loading')` in the
  effect body is a cascading render — it belongs in the retry *handler*, which is the event that means
  "try again". And `onKeyDown`'s dependency array listed `onClose`, which it never reads; since the
  caller passes an inline arrow, that was re-creating the Tab handler on every render of the page
  behind the dialog.

**🚀 Deployed 2026-07-27 ~19:05 UTC — `e9737d8`. Web-only.** Backup
`/home/clover/deploy-backup-20260727-190035`. BUILD_ID `e-OwqoCK9lMmuf2P6scWW` →
**`Lqt1Mjn-c-g583hX8X2KB`**. Same recipe as Phase 5; **.NET, the Go wallet and umami never touched**.
Health: `myclover.win` **200**, `/games/backgammon` **200**, local **200**, worker **0** `tick failed`,
**8/8** PM2 online. `lb-mode-skel` and `lb-warn` in **4** `.next` files (control `lb-mode-skal` = 0);
the three new keys in **47**, matching the control `nobodyWaiting`.

🩸 **The verification grep found nothing — old value OR new — and that was the grep, not the CSS.**
The minifier rewrites `rgba(246,244,237,0.52)` as the 8-digit hex **`#f6f4ed85`**, so a pattern written
in `rgba()` form matches neither. *A check that returns 0 for the thing you removed **and** the thing
you added is not evidence of anything.* Re-run against the real form: `--l-hint:#f6f4ed85` present,
`--t-hint:#f6f4ed80` present, `--gd-hint:#f6f4ed80` present; the retired `#f6f4ed6b` (0.42) gone from
both; control `#f6f4edff` = 0.

⚠️ **And that re-run surfaced something real:** one `--l-hint:#f6f4ed66` — the **old, failing 0.40** —
is still in the bundle. It is **`.legal{…}`**, not `.lb-app{…}`: `webapp/app/legal.css` declares its own
`--l-hint` at 0.40 for the Terms and Privacy pages, scoped separately, so there is no leak either way.
But it is the **same defect on another dark surface**, measuring ~3.5:1. Deliberately **not** fixed
here — `.legal` is a different surface with its own palette and history, and patching it blind is the
partial-patching this project keeps paying for. Flagged as its own task.

---

## Things Ramin did not list that belong anyway

Collected here rather than hidden inside phases, so he can strike any of them:

1. **Quick game must not silently pair mismatched clocks** — resolved by making speed a challenge-only
   choice (Phase 4). It is the one decision in this plan that a later "improvement" could break.
2. **The stake terms must survive the redesign** (Phase 3). A prettier picker that drops the rake line
   would be a regression disguised as a polish.
3. **The clipboard can refuse** (Phase 5). It fails silently today.
4. **The searching state belongs in the dialog** (Phase 2).
5. **The `?c=` arrival path** must not open the wizard (Phase 2).
6. **Mobile is a bottom sheet** (Phase 2). A centred desktop dialog at 375 px is how a nice flow becomes
   an unusable one.
7. **The tour anchors** (Phase 6).
8. **Cancelling a challenge from inside the new entry** — today it is a card that will be gone.

## Possible follow-ups, deliberately not in these phases

- **Join by short code** — better than a URL to read aloud; needs its own namespace, expiry and
  guess-resistance.
- **Match play (first to N points) + the doubling cube** — its own initiative, see above.
- **Play vs AI** — its own initiative, and it must never produce a number the site then presents as
  analysis.
- **A rematch button inside the result card** — the pieces exist (directed challenges) and it is the
  cheapest retention feature here.

## Standing constraints

- Ramin drives this **step by step** and tests only once deployed ([[final-testing-policy]]).
- Authed routes stay under `/play/…`, never `/games/…` — `proxy.ts` matches localized public paths by
  prefix and returns before the auth check.
- The DB is self-hosted: migrations via `docker exec supabase-db psql -U postgres` on the box, tracked
  in `supabase/migrations/` for parity.
- Any change touching stake terms needs live-DB probe proof with controls, not reasoning.
- Zero new dependencies unless there is no alternative; the games section has added none so far.
