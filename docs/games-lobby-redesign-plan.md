# Backgammon lobby redesign — plan & status tracker

Rebuild the entry to a backgammon match: **big buttons instead of stacked cards**, the steps moved into
**one guided pop-up**, a desktop layout that **uses the width**, and a **share link you cannot miss**.
Requested by Ramin 2026-07-27, with backgammon.com's entry flow as the reference for the *shape* (not
the content — see "What we deliberately do not copy").

**Workflow (strict, same as the games plan):** one phase at a time → update `.lotto_context.md` +
`README.md` → commit → push → deploy → **wait for Ramin's approval before the next phase**. He tests
himself and only once DEPLOYED — never end a phase asking him to test.

---

## 📍 STATUS

**Decisions taken 2026-07-27 (Ramin):** Match length is **out** — Phase 4 ships Speed only. Build
Phase 1 first.

| Phase | What it delivers | State |
|---|---|---|
| 1 | The room: desktop layout that fills the width, two entry buttons | ✅ **done, deployed** |
| 2 | The free flow, in a pop-up (Quick game / Play a friend / link) | ✅ **done, deployed** |
| 3 | The staked flow: the stake table with the TRX mark | ✅ **done, deployed** |
| 4 | **Speed** presets — server-validated, per match | ⏳ |
| 5 | The share link, made impossible to miss (lobby + table) | ⏳ |
| 6 | Edge states, accessibility sweep, tour anchors, polish | ⏳ |
| — | **Match play (first to N points)** — its own initiative, not a phase here | 🚫 out of scope, see below |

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
(`MatchSettings.FromPlatform` → `ToJson`) precisely so retuning the platform cannot change a match in
flight. Speed rides that machinery.

🚨 **The client sends a preset NAME, never milliseconds.** `speed: "casual"`, resolved server-side
against an allow-list. The clock is an input to the money path — a longer clock changes when a staked
match times out — so a client-supplied number would be a client-supplied stake term. This is the whole
security content of the phase.

- `games_settings.clock` grows a `presets` map (operator-editable from `/admin/games`), with today's
  values as **Standard** so nothing changes for anyone who does not choose
- `QuickMatchRequest` / `ChallengeRequest` gain an optional `Speed`; **quick match ignores it** (see the
  flow note above) and challenges honour it
- an unknown/absent preset resolves to Standard rather than erroring — the safe direction
- tests: preset resolution, an out-of-list value refused, and the snapshot proving a match plays on the
  clock it was created with
- a live-DB rollback probe that a bogus preset cannot reach `settings`, **with a mutation test** — a
  validator that rejects everything and one that is dead look identical from outside

## Phase 5 — The share link, made impossible to miss

Ramin: *"من الان کلی گشتم تا پیداش کردم"* — he had to hunt for it. Today it is
`bgx-textbtn` inside the table's dock and nothing else.

- **LINK READY** step: the URL in a real field, a full-width **Copy link** button, confirmation on copy,
  and share targets from the icons we already ship (Telegram, WhatsApp, X)
- **in the table**: while the match is still an unclaimed link challenge, a persistent, visible
  copy-link affordance — not a text button in a dock
- the copy path must survive a refused clipboard permission (insecure origin, Safari) — show the URL
  selectable rather than failing silently, which is what it does today
- the "waiting for your friend" state should say *what happens next* and that nobody else can take it

## Phase 6 — The states nobody demos, plus the sweep

- every state drawn on purpose: loading, nobody waiting, you already have a challenge, staking closed,
  API unreachable, clipboard refused, challenge expired while the dialog was open
- a11y sweep of the whole flow (tab order, labels, contrast against the dark surface — the header
  already taught us what black-on-black costs)
- `data-tour` / `data-mtour` anchors re-checked: the first-run tour points into this area and a fixed
  step list breaks on a moved anchor
- `npm run i18n:check` green; **every phase ships its own 22 locales** — the lobby is already fully
  translated, so English-inline is not acceptable here the way it was during the original Phases 2–8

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
