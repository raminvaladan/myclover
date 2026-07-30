# The backgammon table on a phone — plan & status tracker

Make the table feel like the best backgammon apps **on a phone**, because that is where nearly every
player will meet it. Requested by Ramin 2026-07-30, in four parts and in his own framing:

> «بازی روی حالت موبایل اصلا بهینه نیست در صورتی که بیشترین تجربه کاربری با موبایل هست … نام کاربر
> منوها و حرکت حلقه دور اسم رو کاربر خوب نمیتونه ببینه … میخوام کاربر همون تجربه ای رو در بازی داشته
> باشه که بهترین اپ های بازی بک گامون دارن»

**Workflow (strict, same as every other plan here):** one phase at a time → update `.lotto_context.md`
+ `README.md` → commit → push → deploy → **wait for Ramin's approval before the next phase.** He tests
himself and only once DEPLOYED; never end a phase asking him to test.

---

## ▶ START HERE

Nothing in this plan is built yet. **▶ START AT PHASE 0**, which is half a day of measurement and two
questions for Ramin — and it exists because Phase 2 is a redesign and building the wrong layout costs
more than asking.

🚨 **This plan touches the screen a live staked match is played on.** The engine, the money and the
transcript are not in scope anywhere in it: every phase below is presentation. If a phase finds itself
reaching for `GameMatchService`, something has been misunderstood — except P3's optimistic start, which
is explicitly a client-only bet that the server re-decides.

### What Ramin asked for, in the order this plan does it

| # | His words | Phase |
|---|---|---|
| 3 | the legal-move highlight is invisible when the point already has checkers | **P1** |
| 1 | the whole mobile layout — names, menus, the turn ring, thumb reach | **P2** |
| 2 | checker movement is jumpy and slightly delayed; he wants to see it travel | **P3** |
| 4 | better sounds — "the kind a user only experiences on an iPhone" | **P4** |

His item 3 goes first because it is the one already diagnosed to a line, it is independent of the
layout, and it is the one a beginner is hurt by every single turn. His item 1 is the biggest and comes
second because it needs a decision from him first. Item 2 comes after the layout **on purpose**: it
consumes board geometry, so doing it first means doing it twice.

### The three findings that are already nailed down — do not re-derive these

1. 🩸 **The landing glow is painted UNDER the checkers, so an occupied point cannot show one.** It is
   not an opacity or colour problem. `BackgammonBoard.tsx:276` draws
   `<circle className="bgm-target-glow" … fill="url(#bgm-landing)">` inside the point's own `<g>`, and
   the stacks are rendered **later in document order** — in SVG that means on top. The code even
   computes the right *place* for it (`landing`, line 267, which correctly sits at the bottom of the
   stack when the arrival would hit a blot); it is simply covered. **The fix is a z-order and a design
   decision, not a tint.**
2. 🩸 **Every animation frame is a React state update.** `AnimatedChecker` (`BackgammonBoard.tsx:568`)
   runs a `requestAnimationFrame` loop whose body calls `setPos` — plus `setScale`, `setOpacity` and
   `setBlot` on the moves that need them. That is a render per frame, on the main thread, inside the
   table's tree. On a phone that is the most likely source of "پرشی" (hoppy). The motion module's own
   header already says the right thing — *"Everything else is CSS, where the compositor can run it off
   the main thread for free"* (`backgammon-motion.ts:17`) — and a straight travel is exactly that case.
   Only the **hit arc** genuinely needs per-frame JS.
3. 🩸 **The "small delay" is a network round trip, not an easing curve.** The animation is driven by the
   move the SERVER confirms, so the checker does not begin to move until the snapshot comes back from
   France. Nothing in the easing can fix that; only starting the animation on the tap can, and that is
   a real bet with a real rollback path. **P3 owns it, and it is the riskiest thing in this plan.**

### Where everything is

| Thing | Where |
|---|---|
| The board (SVG, pure presenter) | `webapp/components/games/backgammon/BackgammonBoard.tsx` (896 lines) |
| Board geometry + coordinates | `webapp/lib/games/backgammon-board.ts` (`BOARD`, `pointGeometry`, `checkerCentre`) |
| Motion spec — every duration and curve | `webapp/lib/games/backgammon-motion.ts` (`DURATION`, `EASE`, `springTo`, `hitArcPoint`) |
| Sound — synthesised, no files | `webapp/components/games/backgammon/useTableSound.ts` (261 lines) |
| The table page, chrome and clocks | `webapp/app/(dashboard)/play/backgammon/PlayBackgammonClient.tsx` (2482 lines) |
| Table + lobby stylesheet | `…/play/backgammon/play.css` (2152 lines) |
| The chrome around the board | `webapp/components/games/backgammon/TableChrome.tsx` |
| A board with no server attached | `/admin/games/board` → `BoardPreviewClient.tsx` — **the fastest way to iterate** |

### ⚠️ Traps this plan must not rediscover

1. 🩸 **`npx eslint app lib` before every deploy.** A hook below an early return passes `tsc` AND
   `next build` and then breaks the page at runtime — it made this exact table unopenable for hours on
   2026-07-29. `next build` does not lint. Every phase here edits components.
2. 🩸 **The board is MEMOIZED and the memo is load-bearing.** The page repaints ~5×/s because it owns a
   clock; the board does not depend on the clock. `BackgammonBoard` is `memo`'d and every prop crossing
   into it is stabilised — *"an inline `{ … }` or `() => …` in that JSX silently switches the memo off
   and the table goes back to re-rendering ~300 nodes … twenty times a second"*
   (`PlayBackgammonClient.tsx`, the derivation comment). **Any new prop must be memoized at the call
   site.**
3. ⚠️ **The board ROTATES 90° in portrait** (`.bgm-rotated`, set from a `matchMedia` in the page, not in
   CSS). Anything added in board coordinates rotates with it — fine for a ring or a ghost checker,
   **wrong for anything with text or an arrow**, which would land sideways. Point numbers already live
   inside the SVG and already rotate; that is a known cost, not a licence to add more.
4. ⚠️ **Structure that must be right without CSS does not live in CSS.** An SVG `rect` with no `fill`
   attribute paints **black**, so the board sets presentation attributes and uses classes only for
   things that may fail soft (`BackgammonBoard.tsx:293`). Keep it that way.
5. ⚠️ **`prefers-reduced-motion` is honoured throughout** and must stay so: `motionDuration()` returns
   **1ms, not 0**, because a zero-length transition fires no `transitionend` in some browsers and would
   strand a staged turn halfway through.
6. ⚠️ **The sound engine deliberately fetches NOTHING.** The README's claim is that the homepage and the
   table make **zero external requests** and that sound is *"synthesised rather than sampled, so nothing
   is fetched before the first click"*. P4 must either stay synthesised or consciously retire that claim
   — and if it retires it, the README says so in the same commit.
7. ⚠️ **The AudioContext is created lazily on the first cue**, because a mobile browser will not start
   one for a socket message; it only grants the privilege on a real gesture. Do not "simplify" that into
   an eager context — it is why sound works on iOS at all.
8. 🩸 **The in-app browser pane cannot open this page** (`document_idle` never arrives — the SignalR
   socket and the animations keep it busy). Both the built-in pane and the Chrome extension time out.
   ⇒ **`/admin/games/board` and a real phone are the verification, and ESLint is the substitute for the
   runtime check the pane cannot give.**
9. ⚠️ **iOS safe areas and the URL bar.** The screenshot Ramin sent shows Safari's bottom bar eating the
   action row. `100vh` is a lie on iOS; use `100dvh` and `env(safe-area-inset-*)`, and check with the
   bar both shown and hidden.

---

## Phase 0 — Ground truth, and two questions for Ramin ⬜ START HERE

**Nothing is built in this phase.** It exists because P2 is a redesign, and a redesign built on guesses
is rework.

**Measure, on the real deployed table:**
- The board's rendered size in portrait at 390×844 (iPhone 14/15) and 360×800 (common Android), with
  Safari's bottom bar **shown and hidden** — the screenshot shows the action row half-eaten.
- Checker diameter in CSS pixels. Apple's minimum comfortable touch target is 44pt; a checker below
  that is the whole "hard to use" complaint in one number.
- Where the thumb actually reaches on a 6.1" screen held one-handed, against where Roll/Double, the
  menu and Cancel currently are.
- Frame rate during a checker move — Chrome DevTools remote-debugging a real phone, not the emulator.
  This is the number that turns finding ②'s "most likely" into "measured".

### ✅ The two questions are ANSWERED — decided 2026-07-30 by arithmetic, not taste

Ramin was asked to choose between "keep the board rotated" and "go portrait-native", and answered — 
correctly — that the question was too technical to choose from: *«نمیدونم این دو حالتی که گفتی چه
خصوصیاتی دارند و چه معایبی»*. So it was settled from the board's own geometry instead. **Do not
re-open either decision without new measurements.**

`BOARD` is **1120 × 800** with `checkerRadius: 29` (⌀58 board units), and `play.css:214` caps the drawn
board at the container's width either way. On a 390 px-wide phone:

| | the board axis mapped to 390 px | scale | checker ⌀ | point column |
|---|---|---|---|---|
| **rotated** (today) | the **800** axis | 0.49 | **≈28 px** | ≈38 px |
| **upright** (portrait-native) | the **1120** axis | 0.35 | **≈20 px** | ≈27 px |

**Decision 1 — the board STAYS ROTATED.** Upright costs 40% of every dimension (1120 ÷ 800 = 1.4) and
buys nothing back: at ⌀20 px a checker is not a target, and the point column drops to 27 px when Apple's
comfortable minimum is 44 pt. Rotation is not a compromise here, it is the only geometry in which this
board is playable on a phone at all.

🎯 **But the reason it FEELS wrong is now identified, and it is not the rotation — it is the LABELS.**
`.bgm-point-num` is plain SVG text inside the board (`board.css:146`), so in portrait the point numbers
are lying on their side. A real board seen from the side of the table looks exactly like the rotated
one; a board whose *numbers* are sideways looks broken. **Counter-rotate the labels and the orientation
stops reading as a bug** — full size kept, natural reading restored. That is P2's first move and it is
cheap.

⚠️ Which makes trap ③ sharper rather than softer: text inside the board must be counter-rotated
*deliberately*, per element. It is not "avoid text", it is "text carries a counter-rotation".

**Decision 2 — portrait is first-class and the phone is NEVER asked to turn.** Landscape should work if
the player turns the device (the geometry already suits it), but no prompt, no nag, no blocking overlay.
A game that tells you how to hold your phone has decided its layout is your problem.

🔎 **And the re-read that redirected P2:** the three things Ramin actually named — *«نام کاربر منوها و
حرکت حلقه دور اسم»* — are **all chrome, none of them the board.** The board is the part that is
currently sized correctly. So P2 is a rebuild of the seats, the clocks, the turn indicator and the
action band, plus the label counter-rotation — not a re-geometry of the playfield.

**Still to measure in this phase** (the numbers above are arithmetic; these need a device):
- The board's real rendered size at 390×844 and 360×800, with Safari's bottom bar **shown and hidden** —
  the screenshot shows it eating the action row.
- Where the thumb reaches one-handed, against where Roll / Double / menu / Cancel are now.
- Frame rate during a checker move, over remote debugging on a real phone — the number that turns
  finding ②'s "most likely" into "measured".

**Done when** those three measurements are written into this file.

---

## Phase 1 — The landing preview: show where the checker will go ⬜

**The problem, stated exactly:** the glow marking a legal destination is drawn under the checkers, so
the moment a point has anything on it the hint disappears — and a beginner, which is precisely who the
hint is for, is left guessing. Finding ① above has the line.

**The shape of the answer, and it is not "move the glow on top".** A glow over a checker is a smudge; it
says *"something is here"* and not *"your checker lands here"*. Draw the thing that actually answers the
question:

- **A ghost checker** in the player's own colour, translucent, at the exact slot the arriving checker
  would occupy — the position is already computed (`landing`, line 267) and it is already correct for
  the blot case. A beginner learns the rule by watching where the ghost appears; that is worth more
  than any tooltip.
- **The ghost sits in its own layer ABOVE the stacks**, one `<g>` rendered after them, so occupancy
  cannot hide it. One layer, not a per-point tweak.
- **A capture reads differently from an arrival.** Landing on a lone enemy checker sends it to the bar;
  the ghost should say so — the blot beneath it marked, and the sound cue already distinguishes `hit`
  from `checker`. This is the moment a beginner most needs telling.
- **The empty-point case must not regress.** Today's soft glow on a bare point is good and Ramin said
  so; the ghost should read as its natural extension rather than replacing it with something louder.
- **The bar and the trays are targets too** (`bgm-tray-target`, and entering from the bar) and have the
  same occlusion problem. One layer covers all of them or the fix is half-applied.

⚠️ **No text and no arrows** — see trap ③, the board rotates. A ghost checker and a ring survive
rotation; a label does not.

**Done when** a legal destination is unmistakable on a point holding 1, 2, 5 and 8 checkers, on a
capture, on the bar and on the tray — verified in `/admin/games/board`, and with reduced motion on.

---

## Phase 2 — The phone layout ⬜ (the big one)

▶ **Start with the label counter-rotation** — Phase 0's decision. Sideways point numbers are why a
correctly-sized board reads as broken, and fixing them costs nothing and changes the whole impression.
The board's geometry itself is **not** in scope: it stays rotated, at full size.


Ramin's own list of what a player cannot see: **the opponent's name, the menus, and the ring that
travels around whoever is on roll.** The screenshot shows why — the chrome is a desktop header squeezed
onto 390px, and the action row is fighting Safari's bottom bar.

Not a list of tweaks. The questions to answer, each of which has a "best apps do X" answer worth
copying:

- **Where does identity live?** Two avatars, two names, two clocks and a score currently share one
  strip. On a phone the answer is usually: opponent at the top, you at the bottom, each with clock and
  pip count on their own line — so "whose turn is it" is a property of *where you look*, not of a ring
  you have to find.
- **The turn indicator.** A rotating dashed ring around a 28px avatar is invisible at arm's length.
  The best apps move the whole seat: the active player's strip lifts, brightens, and owns the clock.
- **The action zone.** Roll, Double, Take/Drop, Undo and the menu belong in one thumb-reachable band at
  the bottom, above the safe-area inset, with 44pt+ targets — not scattered around a board.
- **Board size.** Whatever the geometry decision in P0, the board should take every pixel left after
  the two seat strips and the action band, and **nothing on this page may scroll** — *"a board you have
  to scroll to is a board whose clock you can lose a match to"*, which the desktop layout already
  states and the phone layout currently breaks.
- **What gets hidden rather than shrunk.** Pip counts, point numbers and the stake line are candidates.
  Shrinking everything is how a phone layout becomes unreadable; deciding what is not on screen is the
  actual craft.

**Done when** a match is comfortably playable one-handed on a 390×844 screen with Safari's bars in both
states, no scrolling, every control ≥44pt, and the opponent's name and clock readable at a glance.

---

## Phase 3 — Movement that reads as movement ⬜

Two separate problems that Ramin correctly heard as one:

**3a. The jump — get the animation off the main thread.** Finding ② has the diagnosis. A straight
travel is a transform between two known points: hand it to the compositor (a CSS transition or the Web
Animations API) instead of a `setState` per frame, and drive the arc — the one motion a transition
genuinely cannot express — by writing `element.style.transform` from the rAF loop **without** touching
React state. `springTo` already exists and is interruptible, which is what a retargeted flick needs;
today nothing calls it for ordinary moves.

**3b. The delay — start on the tap, not on the reply.** Finding ③. The client already holds the server's
list of legal moves, so it can begin the travel the instant the point is tapped and reconcile when the
snapshot lands. 🚨 **The rollback path is the whole risk**: a move the server refuses must return the
checker honestly rather than leaving a board that disagrees with the transcript. The reconciliation, not
the animation, is what this phase must get right — and the existing "the server re-decides on arrival
regardless" contract is the thing that must survive.

Also in scope, cheaply:
- **The overshoot.** `EASE.travel` is *"a slight overshoot, so a checker lands rather than merely
  stops"* over `DURATION.checkerTravel = 260ms`. Read against a real phone, that pairing may be
  exactly what "پرشی" describes. Tune the two together, on the device, not by argument.
- **Multi-move turns** already stagger by `moveStagger: 90` so the opponent's turn can be read. Keep
  that; a turn that plays as one blur is worse than a turn that hops.

**Done when** a checker visibly travels its path at a steady frame rate on a real phone, the movement
starts on the tap, and a refused move returns the board to the server's truth without a flicker.

---

## Phase 4 — Sound worth turning on ⬜

Today's engine is 261 lines of honest WebAudio: filtered noise bursts for contact plus sine bodies
underneath (`useTableSound.ts` — `noiseBurst`, `tone`, `render`). Ramin wants what an iPhone user
recognises: not louder, but **material** — wood, felt, weight.

- **Decide the fetch question first** (trap ⑥). Richer synthesis keeps the zero-request promise; small
  embedded samples would break it and the README must change in the same commit if so. **Recommendation:
  stay synthesised** — the promise is worth more than the last 10% of realism, and layered synthesis
  gets most of the way there.
- **What actually makes these sounds read as physical:** a resonant body with a short decay rather than
  a pure sine; **per-event variation** in pitch and level so twenty checkers do not sound like one
  sample twenty times; two dice that never land together; and a very short room reverb so the board has
  a place.
- **Stereo follows the board.** A checker landing on the left of the board should sound slightly left.
  Cheap with a `StereoPannerNode`, and it is a large part of why good apps feel three-dimensional.
- **Respect the platform.** Keep the lazy AudioContext (trap ⑦), duck to silence when the tab hides, and
  never let a cue queue up while suspended — the file's own header records that bug being fixed once
  already.

**Done when** dice, checker, hit and bear-off each read as a physical event on a phone speaker **and**
through headphones, at a level that does not need the volume changed between them.

---

## Deliberately not in this plan

- **Drag-and-drop checkers.** Tap-to-select is the current interaction and it is a different design
  question; `springTo`'s interruptible retarget exists for the day it is asked for.
- **A native app.** `apps/mobile` (Expo) exists and does not include the games section. Making the web
  table good on a phone is the ask; porting it is not.
- **Any change to the engine, the money path, the transcript or the verifier.** Presentation only.
