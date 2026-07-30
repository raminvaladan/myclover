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

🏁 **ALL FIVE PHASES (0–4) ARE DONE, DEPLOYED AND VERIFIED** (2026-07-30). **This plan is closed.**
Nothing in it is outstanding except the things listed under *Outstanding* below, every one of which is
Ramin's and none of which is a phase.

## 📋 State of the initiative — the handoff

### What is done and live

| phase | what it did | commit | deployed |
|---|---|---|---|
| **0** ✅ | Measurement only, no code. Moved three numbers the plan relied on and found two shipped bugs. | `f3f545b` | n/a — no code |
| **1** ✅ | The landing preview: a ghost checker in the exact arrival slot, in its own layer above the stacks. Red ring on a capture. | `62773d0` | ~09:28 UTC |
| **2** ✅ | The phone layout: one seat per strip, controls in the thumb band, counter-rotated labels. | `5ba207a` | ~10:14 UTC |
| **3** ✅ | Movement: the checkers travel, starting on the tap. They used to **teleport**. | `ed418ce` | ~11:07 UTC |
| **4** ✅ | Sound: modal bodies, per-event variation, two separate dice, a generated room, stereo that follows the board — and a mixer under all of it. Still synthesised, still fetches nothing. | `b170eba` | ~14:10 UTC |

BUILD_ID walked `Q3Ov2DJyssG3AEdIX1V1H` → `uGe2pjPHZcAoQgH6pB1DU` → `FGkdlcOwLFKy1cAN21Vw8` →
`79iAhT-3INragmB0DnIeA` → **`79R4tD7rpMQDTyizC4e5K`**. Rollbacks kept at
`/home/clover/deploy-backup-20260730-{092327,101128,110324,140501}`. Every deploy was **web-only**;
.NET, the worker and the Go wallet were never restarted.

### The four things Ramin named, and where each one stands

| his words | cause, as measured | status |
|---|---|---|
| the legal-move highlight is invisible on an occupied point | the glow is painted **under** the checkers; SVG has no z-index | ✅ P1 — a ghost checker in its own layer |
| «نام کاربر منوها» — can't see the name or the menus | the header was two seats + a score + three buttons in 390 px; and `align-items: flex-end` stopped the name's ellipsis from ever firing | ✅ P2 — one seat per strip, name fits, no overlap |
| «حرکت حلقه دور اسم» — can't see the turn ring | 2.6 px of stroke on a 52 px circle | ✅ P2 — the whole strip lights, ring hidden on phones |
| «پرشی … یک کوچولو دیلی» — jumpy and delayed | **no animation existed at all**, and the move waited for a round trip | ✅ P3 — CSS-transition travel, starts on the tap |
| «بهترین اپ های بک گامون» — sound like a real app | one sine per body, one stream of transients for two dice, no room, no stereo, no mixer — and the dice 11.7 dB under everything else | ✅ P4 — modal bodies, two separate dice, a generated room, stereo that follows the board |

### The numbers, before and after

checker ⌀ **23.8 → 27.0 px** at 390×664 (27.3 installed, which is the ceiling) · chrome **181 → 125 px**
(27.3% → 18.9% of the viewport) · point numbers **7.0 px sideways → 8.8 px upright** · header **two grid
rows → one** · the viewer's own name in a single game **0 px → fits** · nav buttons **41.6 px at
top+11…63 → 44×44 at bottom+25** · checkers **teleport → travel, on the tap** · cue levels **spread over
11.7 dB → inside 0.74 dB of target** · a checker's peak **0.06 → 0.17 of full scale**, worst instant
0.33 where the compressor starts working.

### ⏳ Outstanding, and whose each one is

**Ramin's** — the plan is closed; these are what is left of it:
- 🎯 **The live E2E on a real phone.** Everything above is verified statically, by measurement and by
  tests over the engine's fixtures; what no instrument here can reach is how it *feels*. In particular:
  the **frame rate** during a travel (the one clause of P3's Done-when that could not be tested),
  whether `EASE.travel`'s overshoot over 260 ms is right now that it is visible for the first time, and
  **whether the four cues read as wood, felt and weight** on a phone speaker and through headphones —
  which is the whole of P4's Done-when that a measurement cannot answer. The levels, the variation, the
  stereo and the headroom *are* measured, and they are green.
- **A volume, if the table now wants one.** P4 lifted the whole bus by ×2.2 (`MAKEUP_GAIN`, one
  constant) on the strength of two measurements. If it lands loud on his phone, that is the number, and
  it is one line — but it is a judgement about a room and an ear, so it is his.
- **A decision, if he wants it: grow `BOARD.labelBand`.** The point numbers are capped at 8.8 px because
  a counter-rotated label's height is its text *width* and the band is 22 units. Bigger needs the band to
  grow, which moves `PLAYFIELD` and therefore every point and checker — a **re-geometry**, ruled out of
  P2 on purpose. Nobody should start it without him asking.

**Known and deliberately not fixed** (each is recorded where it lives, none is a regression):
- **A point's tap target is 36 × 143 px** — the narrow dimension is the board's 78-unit column, not the
  layout. Under 44 in one axis; fixing it is the same re-geometry as above.
- **The board's aria strings are English-only.** It is a pure presenter with no `useTranslations`, and
  giving it one means giving it a prop, which is memo-critical. Pre-existing; P1 widened it by one string
  and said so rather than quietly.
- **The `rotated` first paint flashes the desktop layout for one frame**, because `rotated` comes from a
  `matchMedia` effect. Pre-existing — it already flipped the whole board a quarter turn — and fixing it
  properly means solving it for the board too.
- **`springTo` has no caller**, and as of P3 that is a decision: a spring earns its keep when a target can
  change mid-flight, which needs a finger dragging a checker, and drag-and-drop is out of this plan.

### 🔬 The instruments this initiative built — P4 should reuse them

1. **The chrome harness** (P0, rebuilt in P2): the real `play.css` + `board.css` beside a static copy of
   `.bgx-app`, shell forced to an exact device box by injected script. 🩸 **Generate it with the CSS
   INLINED, never `<link>`ed** — a 70 KB `file://` stylesheet silently does not apply its rules.
2. **The SVG renderer** (P1, reused in P2 and P3): load `BackgammonBoard.tsx` through **jiti**
   (`{ alias: { '@': webapp }, jsx: true }`), strip only its `import './board.css'`, prepend
   `import React from 'react'` (jiti's JSX transform is the classic runtime), and
   `renderToStaticMarkup` it over engine fixture positions. The copy must live **inside `webapp/`** or
   `react` will not resolve, and the HTML must be written **inside the project folder** or the pane loads
   it as a `data:` snapshot where scripts are refused.
3. **The fixture test harness** (P3): `backgammon-fixtures.json`'s recorded 70-ply game is a real test
   corpus — 140 single moves with 11 hits, 21 bear-offs and 11 bar entries. Drive pure logic through it
   with jiti. It is what found the React-key deadlock.
4. **`/admin/games/board`** can put a target on a board since P1 — it could not before, which is why it
   could not verify P1 at all.
5. ⚠️ **Screenshots in the pane stopped compositing during P2** ("the Browser pane is not displayed"). A
   **geometry + pairwise-overlap audit** replaced them and is the better instrument for a layout question
   anyway — it is what proved the name-overlap fixed.
6. 🔊 **The offline sound renderer** (P4): `npm run games:sound-check`. Renders the real grain list in
   plain JavaScript — the RBJ bandpass the Web Audio spec mandates, and the ramp semantics as
   specified — and measures the loudest 50 ms of every cue as power. 🎯 **The pattern is the same one
   P3 used and it is the one to reuse: make the risky part PURE DATA, then hold the data to a number.**
   It is what found the dice sitting 11.7 dB below the rest of the table, which listening would have
   diagnosed as "the roll feels weak".

### 🚨 What anyone touching the SOUND next needs to know

- 🔑 **The design and the player are two files, and the split is load-bearing.**
  `lib/games/table-sound-design.ts` is pure data — grains, levels, pans — and
  `components/games/backgammon/useTableSound.ts` is the only thing that knows Web Audio. Change a
  sound in the design module and `npm run games:sound-check` will tell you what it did to the levels.
  Change one by editing node graphs in the player and you have made it unmeasurable again.
- 🔑 **The cue fires when the checker LANDS**, through one code path for both seats — Phase 3 put it
  there. Before that the table sounded only the viewer's own move, after the server replied, so the
  opponent's checkers were silent.
- ⚠️ Under `prefers-reduced-motion` a flight lasts 1 ms, so a whole turn's cues can arrive together.
  That is what `REPEAT_MIN_GAP` and the design's `repeat` attenuation are for; do not remove them
  because "cues never overlap in practice" — under that setting they always do.
- ⚠️ **The README's zero-request claim is at `README.md:344`** — *"the sound … is synthesised rather than
  sampled, so nothing is fetched before the first click"*. Trap ⑥: P4 kept it, deliberately, and the
  room is a **generated** impulse response for exactly that reason. Embedded samples retire the claim
  and the README changes **in the same commit**.
- ⚠️ `LEVEL_TARGETS.tick` is a **measurement, not a target** — it pins the wood block Ramin approved.
  Every other entry is a target the design is tuned to meet.

🚨 **Phase 3 also found that this plan's finding ② was wrong about the live table** — there was no
animation to optimise. If you are reading the findings list for a diagnosis, read Phase 3 first.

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

### The findings that are already nailed down — do not re-derive these

①–③ came from reading the code when this plan was written; ④–⑤ were **measured** in Phase 0 and are the
two that answer Ramin's own words most directly.

1. 🩸 **The landing glow is painted UNDER the checkers, so an occupied point cannot show one.** It is
   not an opacity or colour problem. `BackgammonBoard.tsx:276` draws
   `<circle className="bgm-target-glow" … fill="url(#bgm-landing)">` inside the point's own `<g>`, and
   the stacks are rendered **later in document order** — in SVG that means on top. The code even
   computes the right *place* for it (`landing`, line 267, which correctly sits at the bottom of the
   stack when the arrival would hit a blot); it is simply covered. **The fix is a z-order and a design
   decision, not a tint.**
2. 🚨 **WRONG ABOUT THE LIVE TABLE — corrected in Phase 3.** The page never passed `animating`, so none
   of the loop below ever ran where a player could see it: a checker on a real match **teleported**. Read
   Phase 3 before using this finding for anything. The text is kept because it is accurate about the
   admin preview, which was the only caller.
   🩸 **Every animation frame is a React state update.** `AnimatedChecker` (`BackgammonBoard.tsx:568`)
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
4. 🩸 **The phone header does not fit, and it fails DIFFERENTLY in a match than in a single game.**
   `play.css:1043` drops to `grid-template-columns: 1fr auto` at ≤720px on the assumption that
   `.bgx-brand` is hidden — but match play re-shows it (`play.css:1041`, `:has(.bgx-brand-score)`), so
   **three items land in two columns and `.bgx-right` is auto-placed onto a second row.** In a single
   game the brand really is hidden, and then `.bgx-right` is `auto`-sized and eats 352 of 356 px,
   leaving the viewer's own chip **3.5 px**. Measured both ways in Phase 0. **Not a re-column — a
   redesign.**
5. 🩸 **The opponent's name paints ON TOP of the info button.** `play.css:142` gives
   `.bgx-right .tc-who { align-items: flex-end }`, and in a column flex container that sizes
   `.tc-name` to its CONTENT rather than to the container — so the `overflow: hidden` +
   `text-overflow: ellipsis` at `play.css:929` **never fires** and the name overflows its box to the
   left. Measured: 12.9 px over the shield icon for a 16-character name, and it paints on top because
   the chip is later in DOM order. The LEFT seat has no such rule and ellipsises correctly. **One
   line, and it is the literal thing Ramin reported.**

### Where everything is

| Thing | Where |
|---|---|
| The board (SVG, pure presenter) | `webapp/components/games/backgammon/BackgammonBoard.tsx` (896 lines) |
| Board geometry + coordinates | `webapp/lib/games/backgammon-board.ts` (`BOARD`, `pointGeometry`, `checkerCentre`) |
| Motion spec — every duration and curve | `webapp/lib/games/backgammon-motion.ts` (`DURATION`, `EASE`, `springTo`, `hitArcPoint`) |
| Sound — the DESIGN, as pure data | `webapp/lib/games/table-sound-design.ts` (`renderCue`, `boardPan`, `LEVEL_TARGETS`, `MAKEUP_GAIN`) |
| Sound — the PLAYER: bus, room, panners | `webapp/components/games/backgammon/useTableSound.ts` |
| Sound — the measurement | `webapp/scripts/games-sound-check.mjs` → `npm run games:sound-check` |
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
   is fetched before the first click"*. ✅ **P4 kept it**: the reverb's impulse response is generated
   from noise at runtime rather than loaded, which was the one part of that phase that could plausibly
   have needed a file. Anything that retires the claim retires it in the README in the same commit.
7. ⚠️ **The AudioContext is created lazily on the first gesture**, because a mobile browser will not
   start one for a socket message; it only grants the privilege on a real gesture. Do not "simplify"
   that into an eager context — it is why sound works on iOS at all. P4 kept the unlock listener and
   added the other half: a hidden tab **suspends** the context and **drops** cues rather than queuing
   them, so a backgrounded match does not fire a fistful of checkers when it comes back.
8. 🩸 **The in-app browser pane cannot open this page** (`document_idle` never arrives — the SignalR
   socket and the animations keep it busy). Both the built-in pane and the Chrome extension time out.
   ⇒ **`/admin/games/board` and a real phone are the verification, and ESLint is the substitute for the
   runtime check the pane cannot give.**
   🎯 **For chrome LAYOUT questions there is a third instrument, and it is better than either:** a
   **replica harness** — the real `play.css` + `board.css` beside a static HTML copy of `.bgx-app`,
   opened as `file://`, with the shell forced to an exact device box by script. Phase 0's numbers all
   came from it. Recipe and its two caveats are in Phase 0. It needs no server, no seat and no socket,
   and it measures a redesign before the redesign exists. ⚠️ A `file://` page in the pane is a *static
   snapshot* — inline `<script>` never runs, so the measuring code has to be injected.
9. ⚠️ **iOS safe areas and the URL bar.** The screenshot Ramin sent shows Safari's bottom bar eating the
   action row. `100vh` is a lie on iOS; use `100dvh` and `env(safe-area-inset-*)`, and check with the
   bar both shown and hidden.

---

## Phase 0 — Ground truth, and two questions for Ramin ✅ DONE 2026-07-30

**Nothing was built in this phase.** It existed because P2 is a redesign, and a redesign built on
guesses is rework. It earned its keep: it moved three numbers and found two shipped bugs.

### How these were measured, and why not on the deployed table

🩸 Trap ⑧ says no browser pane can open the live table, and that is still true. So the chrome was
measured on a **replica harness** instead, which turns out to be the better instrument anyway — it
measures the layout without a server, a seat or a socket:

> Copy `play.css` and `board.css` beside a static HTML file that reproduces `.bgx-app` → `.bgx-top` /
> `.bgx-stage` / `.bgx-dock` with the real class names and the real DOM order (match play, `compact`
> chips, four children in `.bgx-right`). Open it as `file://` and inject a measuring script: force
> `#app` to `position:absolute; width:390px; height:664px` so the device box is exact rather than
> whatever the pane is, and set `.bgx-stage`'s padding to the iOS-correct `clamp()` results by hand —
> `vh` resolves against the **large** viewport (844), so `1.4vh` is 11.82 px whatever Safari's toolbar
> is doing, while `100dvh` is the 664. Every ≤720px and ≤900px rule that matters is already active at
> the pane's own width, so forcing the element's width changes nothing about which rules apply.

Two caveats on the numbers below, both small: the harness has system fonts rather than Geist, so
text-driven heights carry roughly ±2 px, and `env(safe-area-inset-bottom)` was **modelled** at 0 and
34 px rather than read off a device. Everything else — the 44 px minimums, the 38 px avatar, the
paddings, the grid behaviour — is exact, because it is authored in pixels.

### ✅ Measurement 1 — the board's real rendered size

All rows are match play (so, the two-row header). `scale` is `boardWidth ÷ 800`, because when
`.bgm-rotated` is on it is the **800 axis** that maps to the wrapper's width (`board.css:87-94`).

| viewport | what it is | header | dock | chrome | board | scale | checker ⌀ | point col | point num | limited by |
|---|---|---|---|---|---|---|---|---|---|---|
| 390×844 | installed / no browser chrome | 118.4 | 96.8 | 215.2 | 374×524 | 0.47 | **27.1** | 36.5 | 8.0 | **width** |
| 390×745 | Safari, bar collapsed | 118.4 | 96.8 | 215.2 | 362×506 | 0.45 | 26.2 | 35.3 | 7.7 | height |
| **390×664** | **Safari, bar shown — iPhone 14** | 118.4 | 62.8 | 181.2 | **328×459** | **0.41** | **23.8** | 32.0 | 7.0 | height |
| 360×800 | Android, bar hidden | 118.4 | 96.8 | 215.2 | 346×484 | 0.43 | 25.1 | 33.7 | 7.3 | **width** |
| 360×640 | Android, bar shown | 118.4 | 62.8 | 181.2 | 312×436 | 0.39 | **22.6** | 30.4 | 6.6 | height |

🎯 **The correction this phase exists for: the checker is 23.8 px, not 28.** The `≈28 px` in Decision 1
is the **width-bound** figure — what the board gets when nothing but the screen's width limits it. The
real phone is **height-bound**: the chrome takes 181 px (27% of a 664 px viewport) and the board is
sized from what is left. Worst measured case is **22.6 px** on a 360×640 Android.

**The decision itself is unaffected and in fact reinforced** — upright would still be 1.4× worse, so
⌀ 16 px — but the gap to Apple's 44 pt is not 36%, it is **46%**, and P2's "what gets hidden rather
than shrunk" is now the difference between a 23.8 px and a 27.1 px checker.

⚠️ **A refinement to Decision 1's label note.** It says counter-rotate the point numbers, "full size
kept". Measured, full size is **7.0 px** (`.bgm-point-num` is `font-size: 17px` in user units at
`board.css:147`, × 0.41). Counter-rotating a 7 px label is not enough — **P2 must counter-rotate it
AND grow it.** The stack-count badge is worse: `fontSize="21"` → **8.6 px**.

### ✅ Measurement 2 — the chrome budget, which is the number P2 is designed against

The board is height-bound until the chrome gets small enough to hand it the full width. That
crossover is exact:

| chrome (header + dock) | board width | checker ⌀ |
|---|---|---|
| **181 px — today** | 328 | **23.8** |
| 160 | 343 | 24.9 |
| 140 | 357 | 25.9 |
| 120 | 372 | 27.0 |
| **116 px** | **374 (full width)** | **27.1** |
| 100, 80, … | 374 | 27.1 — **no further gain** |

🔑 **P2's budget is 116 px of chrome at 390×664**, and it buys +3.4 px of checker (+14%). Past 116 px
the board stops growing, so anything smaller is for the chrome's own sake, not the board's. Note what
116 px means against P2's own sketch of two seat strips plus an action band: **two 38 px strips and a
40 px band is 116 px exactly.** A seat strip cannot be taller than the avatar inside it.

Two things that fall out of the same arithmetic:

- **The dock grows by exactly `env(safe-area-inset-bottom)`** — 62.8 px → 96.8 px at a 34 px inset. On
  a device that reports one, the action band alone is **15% of the viewport**.
- 🔑 **Safari's bottom bar never collapses on this page, so there is only ONE state to design for.**
  The plan asked for the bar "shown and hidden"; the answer is that the hidden case does not occur.
  Bar minimisation is driven by scrolling, and `.bgx-app` is `position: fixed` with `overflow: hidden`
  and nothing inside it scrolls (`play.css:62-69`) — by design, from P2's own "nothing on this page may
  scroll". So **664 px is the state**; 745 and 844 are the installed-PWA and landscape cases.

### ✅ Measurement 3 — where the controls are, against where a thumb reaches

At 390×664, measured from the viewport edges:

| control | size | where |
|---|---|---|
| info (shield) | 41.6 × 44 | **top + 11** |
| menu (⋯) | 41.6 × 44 | **top + 63** — second header row |
| exit | 41.6 × 45.6 | **top + 62** — second header row, far right |
| auto-roll | 115.8 × **40** | bottom + 11 |
| leave / cancel | 45.3 × 44 | bottom + 9 |
| Roll (`.bgx-float`) | ≥ 56 tall, centred ON the board | mid-screen |

- **Every identity and navigation control is in the top 18% of the screen** — the hardest band to reach
  one-handed, and menu + exit are in the top-right corner, diagonally opposite a right thumb.
- **Three of the six are under 44 px in one dimension**: all three `.bgx-iconbtn`s are **41.6 px wide**
  (`height: 44px` is set at `play.css:152` but the width is left to `padding: 0 10px` + a 20 px icon at
  ≤900px), and auto-roll is **40 px tall** (`play.css:810`).
- 🎯 **Roll is the one control that is already right** — 56 px and mid-screen, the best-reachable point
  on the page. It is the model for the rest, not the exception.

### ✅ Measurement 4 — the frame-rate question, answered structurally

Device fps could not be measured: there is no phone on this machine and trap ⑧ blocks the pane. What
was measured instead is the **work per frame**, which is what finding ② actually needed — it turns
"most likely the cause" into "structurally cannot be otherwise":

Per animation frame, `AnimatedChecker` (`BackgammonBoard.tsx:568`) costs:
- **1 React render.** React 18 batches `setPos` with `setScale`/`setOpacity`/`setBlot`, so it is one
  render, not four — the count is smaller than finding ② implies, and it is still one render per frame
  inside the table's tree.
- **4 SVG geometry attribute writes** for a plain travel (`cx`/`cy` on two circles), 8 for a hit.
- 🩸 **1 offscreen filter raster.** The moving checker renders inside
  `<g className="bgm-checker-moving" filter="url(#bgm-checker-shadow)">` (`BackgammonBoard.tsx:638`) —
  an `feDropShadow stdDeviation="2.2"` over a region 190% of the group's bounding box. For a plain
  travel that is ~45×45 CSS px, so ~135×135 device px blurred every frame at DPR 3. **For a hit the
  same group also holds the arcing blot, so the bbox spans the whole arc** — up to ~330×205 CSS px,
  which is **~600 000 device pixels Gaussian-blurred per frame.**
- **0 compositor-only properties.** All of the above is main-thread.

🎯 **The file already states the principle this breaks, 500 lines earlier.** The comment at
`BackgammonBoard.tsx:139-144` is why all thirty static checkers share ONE filter: *"An SVG `filter` is
a raster pass: the element is drawn to an offscreen surface, blurred, and composited back."* The
moving checker was given its own — and it is the only element that moves.

⚠️ **A warning P3 must resolve before it writes a transition.** P3's plan says "hand it to the
compositor (a CSS transition or the Web Animations API)". The animated element is an **SVG child inside
a single `<svg>` paint layer**, and WebKit does not reliably promote SVG sub-elements to their own
compositing layer — a CSS `transform` on a `<g>` can still repaint on the main thread every frame, so
the transition would buy the React render back and nothing else. The two **certain** wins are
independent of that question: stop rendering React per frame, and get the moving checker out from
under a per-frame filter. The genuine compositor path, if it is wanted, is to animate an **HTML
element overlaid on `.bgx-board-box`** rather than an SVG node. **Decide which before starting 3a.**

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

⚠️ **These two rows are the WIDTH-BOUND ceiling, not what the device draws.** Measurement 1 above found
the real board is height-bound behind 181 px of chrome: **23.8 px rotated**, and ⌀ 16 px if it were
upright. The comparison — and therefore the decision — is unchanged, because both columns scale by the
same factor. The absolute numbers are the ones that moved.

**Decision 1 — the board STAYS ROTATED.** Upright costs 40% of every dimension (1120 ÷ 800 = 1.4) and
buys nothing back: at ⌀20 px a checker is not a target, and the point column drops to 27 px when Apple's
comfortable minimum is 44 pt. Rotation is not a compromise here, it is the only geometry in which this
board is playable on a phone at all.

🎯 **But the reason it FEELS wrong is now identified, and it is not the rotation — it is the LABELS.**
`.bgm-point-num` is plain SVG text inside the board (`board.css:146`), so in portrait the point numbers
are lying on their side. A real board seen from the side of the table looks exactly like the rotated
one; a board whose *numbers* are sideways looks broken. **Counter-rotate the labels and the orientation
stops reading as a bug** — natural reading restored. That is P2's first move and it is cheap.

⚠️ This said "full size kept". Measurement 1 priced "full size" at **7.0 px**, so the move is
counter-rotate **and grow** — see the refinement note in Measurement 1.

⚠️ Which makes trap ③ sharper rather than softer: text inside the board must be counter-rotated
*deliberately*, per element. It is not "avoid text", it is "text carries a counter-rotation".

**Decision 2 — portrait is first-class and the phone is NEVER asked to turn.** Landscape should work if
the player turns the device (the geometry already suits it), but no prompt, no nag, no blocking overlay.
A game that tells you how to hold your phone has decided its layout is your problem.

🔎 **And the re-read that redirected P2:** the three things Ramin actually named — *«نام کاربر منوها و
حرکت حلقه دور اسم»* — are **all chrome, none of them the board.** The board is the part that is
currently sized correctly. So P2 is a rebuild of the seats, the clocks, the turn indicator and the
action band, plus the label counter-rotation — not a re-geometry of the playfield.

### ✅ Done — and what it hands to the phases after it

All three measurements are in this file, above. What P1–P4 inherit:

| → | what Phase 0 hands it |
|---|---|
| **P1** | Nothing changed. The ghost checker is drawn in board coordinates and is independent of the chrome. ✅ done. |
| **P2** | A **116 px chrome budget**; two shipped header bugs to fix (findings ④ and ⑤) as its cheap first wins; labels must be counter-rotated **and grown** from 7 px; three `.bgx-iconbtn`s are 41.6 px wide and auto-roll is 40 px tall, all under 44. |
| **P3** | The per-frame cost is a React render **plus an offscreen filter raster**, and the filter is the part the plan did not know about. ⚠️ "Hand it to the compositor" may not be winnable inside the SVG — settle that before writing the transition. |
| **P4** | Nothing changed. |

⚠️ **Left unmeasured, deliberately:** real device frame rate, and `env(safe-area-inset-bottom)`'s actual
value on Ramin's phone. Both need hardware this machine does not have; neither blocks P1 or P2, because
the chrome budget is set by the 664 px viewport rather than by the inset, and P3's two certain wins do
not depend on knowing the starting fps. **If a phase ever needs them, they are Ramin's to read off a
device — do not invent them.**

---

## Phase 1 — The landing preview: show where the checker will go ✅ DONE 2026-07-30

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

### ✅ What was built

One `<g className="bgm-landing">` rendered **after** the checkers group and **before** the checker in
flight (`BackgammonBoard.tsx`), holding a translucent ghost checker in the mover's own colour at the
slot the arrival will occupy, plus a ghost slab in the tray for a bear-off. `landingSlot()` is now
shared by the glow under the pieces and the ghost over them, so the two cannot drift. **The glow was
left exactly where it was** — light on cloth belongs under the things standing on it, and on a bare
point the two read as one thing.

**No new props.** Whether a target is a hit is derived inside the board from `board` + `viewer`, so
trap ② never came up: a `hits: number[]` prop would have been a fresh array every render and would have
switched the page's memo off silently.

### 🩸 The trap this phase nearly walked into, which is not in the list above

**A layer drawn over the checkers is also drawn over the invisible hit rectangles inside each point.**
Paint order is hit-test order in SVG, so the ghost layer would have swallowed the tap on every square
it was advertising — a hint that makes its own target unclickable. `board.css` records that exact bug
happening once before, when the checkers were what received the tap. The layer therefore carries
`pointer-events="none"` as a **presentation attribute**, not only a stylesheet rule, because trap ④
applies with force here: if the rule arrives late, the board is unplayable precisely where the player
is trying to move.

### 🎯 Two things only looking at it could settle

1. **The dark backing stroke has to carry the same dash pattern as the gold one.** Drawn continuous it
   is naked in every gap, and a ghost over an ivory checker came out as a heavy two-tone rim — the
   checker read as a *different colour* rather than as one with a mark on it.
2. **The ring belongs OUTSIDE the checker, not inside it.** Inside, it lies on whatever is already
   there, and a full stack of the player's own ivory checkers is the one background gold cannot beat.
   At `r + 3` it is on cloth for every occupancy — the highest contrast the board has — and it says
   *this slot* rather than *this checker*, which is the more accurate claim anyway.

Also settled by arithmetic rather than taste: the gold is **3.2 board units**, because Phase 0's 0.41
phone scale turns 2.6 into 1.07 CSS px — a line that exists rather than one that tells you something.
And the dash count is **computed** so the ring closes exactly; a seam in a dashed ring looks like a
rendering fault, which is the last thing a hint should look like.

### Two adjacent faults fixed while in here

- **"Show possible moves" did not gate the tray.** With hints off the points went dark and the tray
  kept announcing that a bear-off was legal. Gated at the call site (`bearOffTarget={canBearOff &&
  prefs.showMoves}`) and deliberately **not** in `canBearOff`, which also guards the tray *click* and
  the hint line — a preference about highlights must not decide what a tap does.
- **The hint was colour-only for a screen reader.** `pointLabel` now says "you can move here" /
  "you can move here, hitting". ⚠️ In English, like every other aria string on this board — it is a
  pure presenter with no `useTranslations`, and giving it one means giving it a prop. Pre-existing gap,
  noted rather than quietly widened.

### 🔬 How it was verified, and the instrument that came out of it

🩸 **`/admin/games/board` could not verify this phase, because it never passed `legalTargets`,
`selectedPoint` or `bearOffTarget`** — the one instrument this plan names had no way to put a target on
a board. It does now: tap a point or the bar to pick it up, and the six squares a die could reach light
up, with a panel reporting what each ghost is sitting on. It does not consult legality and does not need
to — `legalTargets` is documented as presentational and the server re-decides on arrival regardless.

And a second, stronger instrument, which is the one that actually found the two design faults above:
**render the real component to static SVG and look at it.** The board is a pure presenter, so it can be
rendered outside Next entirely:

> Load `BackgammonBoard.tsx` through **jiti** (`{ alias: { '@': webapp }, jsx: true }`), stripping only
> its `import './board.css'`, and `renderToStaticMarkup` it over engine fixture positions. Write the
> SVGs into a page that links the real `board.css`, at **both** a desktop width and **328 px** — the
> width Phase 0 measured the board actually gets on an iPhone 14. Two gotchas: jiti's JSX transform is
> the **classic** runtime, so the copy needs an `import React from 'react'` prepended; and the copy must
> live **inside** `webapp/` or `react` will not resolve. To inspect one region, clone the rendered SVG
> and change its `viewBox` — magnifying the same output rather than rendering a second one.
> 🩸 **And the page must be written inside the project folder**: the pane loads a `file://` outside it as
> a `data:` snapshot where scripts are refused (Phase 0 hit the same wall).

**Verified against the acceptance list** — empty cloth, 3 of mine (slot 4), 4 of mine (slot 5), 5 of
mine (on top of a drawn checker), **14** of mine (the capped column, under its count badge), an enemy
blot (red ring, gold everywhere else), entering from the bar, and the tray with **6** and **9** slabs
already in it — from both seats, so the ghost is ivory for one and dark for the other. Reduced motion
needs no check and no rule: nothing in this layer animates.

`npx eslint` clean on all three touched files, `tsc --noEmit` clean, `next build` clean.

### 🚀 Deployed 2026-07-30 ~09:28 UTC — web only, verified green

Commit `62773d0`. Four files, so **scp'd** rather than `git archive`'d (small transfers survive the link
from Iran). Box was cleanly at `HEAD~1` for all four beforehand, CRLF-normalised, and matched `HEAD`
afterwards. Detached build → polled for `BUILD_ID` **and** `prerender-manifest.json` → rolling
`pm2 reload clover-web`, one atomic step. BUILD_ID `Q3Ov2DJyssG3AEdIX1V1H` → **`uGe2pjPHZcAoQgH6pB1DU`**.
Rollback: `/home/clover/deploy-backup-20260730-092327` (`next.tgz` + the four sources + ecosystem +
dump.pm2). .NET, worker and wallet untouched and not restarted.

Green: 8/8 PM2 online, `/` `/games` `/games/backgammon` `/how-it-works` all **200**, `:3001` 200,
0 `tick failed`, `.next` and all four sources still `clover:clover`.

🔬 **The marker probe, with the controls that made it mean something.** `bgm-ghost-hit`,
`you can move here` and `bgm-hit` are each in 7–8 files of the live `.next` and in **0** files of the
pre-deploy `.next` unpacked from the rollback tarball; `bgm-target-glow` is in 8 files of **both**, so
the probe is not simply reporting everything as new.
- ⚠️ **`bgm-landing` is NOT a valid marker** — it was already the landing gradient's `id`, so it reads 7
  files pre-deploy. The class and the gradient deliberately share the stem (both *are* the landing
  hint), which is fine functionally but means **a grep for `bgm-landing` hits both**. Only the control
  caught this.
- 🩸 **`pm2 logs clover-web` reaches back into YESTERDAY.** A grep for `Error:` returned 201 hits and
  none of them were mine: every one was dated `2026-07-29T18:13`, the "reloaded on Compiled
  successfully" incident. **Filter web-log greps by date** or a healthy deploy looks like a disaster.
  Today's lines are `✓ Ready in 367ms`, and today's error count is **0**.

---

## Phase 2 — The phone layout ✅ DONE 2026-07-30 (the big one)

### ✅ What it measures now, against what it measured before

| | before | after | |
|---|---|---|---|
| chrome (header + band) | 181.2 px | **125.5 px** | 30% less; 27.3% → 18.9% of a 664px viewport |
| checker ⌀ at 390×664 | 23.8 px | **27.0 px** | +13.5% |
| checker ⌀ at 390×844 | 27.1 px | **27.3 px** | width-bound — the ceiling |
| checker ⌀ at 360×640 | 22.6 px | **25.1 px** | width-bound |
| point numbers | 7.0 px, **sideways** | **8.8 px, upright** | band-limited, see below |
| the header in a match | **two grid rows** | one row | finding ④ |
| your own name, single game | **0 px** | fits | finding ④ |
| the opponent's name | **painted over the info button** | no overlap anywhere | finding ⑤ |
| nav buttons | 41.6 px wide, at top+11…63 | **44×44, at bottom+25** | the thumb zone |
| the turn indicator | a 2.6 px rotating ring | the whole strip + a 3 px gold edge | |
| the hint | sharing a row | its own **374 px** line | |
| scrolling | — | none at 844/745/664/640/568 | |

### The layout, and what moved

**The header is now ONE seat — the opponent's — with the whole width to say a name and a clock in.** It
was both seats plus a score plus three buttons in 390 px, which is why it spilled onto a second grid row
in a match and crushed the viewer's own name to 0 px in a single game. **The bottom band is your seat
and everything you can press**, because that is where a thumb already is.

- **The three nav buttons came down from the top of the screen.** Phase 0 measured them at top+11…63 —
  the hardest band to reach one-handed, with menu and exit in the corner diagonally opposite a right
  thumb. They are at bottom+25 now, and exactly 44×44.
- 🩸 **Auto-roll was deleted from the band, not hidden: the same switch is already in the menu sheet.**
  A duplicate permanent control was eating 116 px of the width the opponent's name needed.
- 🎯 **Whose turn it is became a property of where you look.** The rotating dashed ring is 2.6 px of
  stroke on a 52 px circle — at arm's length a shimmer, not a signal, and the exact thing Ramin
  reported. The ring is hidden on a phone and the live player's whole strip brightens and grows a 3 px
  gold bar on the outer edge of the screen.
- **The pip count comes back in the opponent's strip and stays out of yours.** Asymmetric on purpose:
  theirs is the one a player consults, and the band already carries three 44 px buttons.

### ▶ The label counter-rotation, and the honest limit on it

Every piece of text inside the board now carries a **deliberate counter-rotation** — the 24 point
numbers, the two off-counts, the two pip totals and the stack-count badge — via one `uprightText()`
helper, with `dominant-baseline: central` so a turned label can be placed by the band it has to fit.
Nothing else in the SVG needed it: rings, ghost checkers and dice are symmetric under rotation.

⚠️ **"And grow it" is band-limited, and the honest number is 8.8 px.** Turned, a label's height on the
board is its text *width*, so two digits need ~1.14× the font size inside a **22-unit** label band —
19 units is the ceiling, which is 8.8 px on a 390 px phone against 7.0 before. **A genuinely larger
number needs `BOARD.labelBand` to grow, which moves `PLAYFIELD` and therefore every point and checker
on the board.** That is a re-geometry, which Phase 0 ruled out of this phase; it is a separate decision
and it is Ramin's to ask for. What this phase fixes for certain is that the numbers are no longer *on
their side*, which is what made a correctly-sized board read as broken.

### 🎯 Two things measurement caught that reasoning had not

1. 🩸 **The hint stole the seat's width, and your own name measured 0 px again.** In one flex row with
   the seat and the buttons the hint took 131 px of a 356 px content width, leaving the seat 71 px —
   less than an avatar plus a clock. **That is finding ④'s single-game failure reappearing inside its
   own fix**: every item in the row was shrinkable and the longest content won. Giving the hint its own
   line costs ~15 px of chrome (0.5 px of checker) and hands it the whole 374 px — about 60 characters,
   more than it ever had in the dock.
2. **`.bgx-iconbtn` measured 46×46 on the exit link and 44×44 on its two neighbours.** Two of the three
   are `<button>`, which browsers give `box-sizing: border-box` by default, and the third is an `<a>`,
   which they do not. Over the minimum either way, but a row where one control is 2 px bigger is a row
   somebody notices without knowing why.

### Still under 44 px, stated rather than glossed

**A point's tap target is 36 × 143 px** — the invisible hit rect is 78 board units wide, so its narrow
dimension is set by the board's geometry, not by this layout. A tall strip is comfortable in practice,
but it is not ≥44 in both axes and re-geometry is out of scope. On a 320×568 screen (an old SE) your own
name ellipsises; that is the ellipsis working, not the 0 px crush.

### 🔬 How it was verified, and two instrument lessons

The **chrome harness from Phase 0**, rebuilt with the new DOM, driven at 390×664 / 390×844 / 360×640 /
320×568, plus the **jiti SVG renderer from Phase 1** for the rotated labels at the true phone width.

- 🩸 **A 70 KB `file://` stylesheet does not load its rules in the pane.** `board.css` (12 KB) applied
  and `play.css` (70 KB) silently did not — `.bgx-app` computed `position: static` and every number was
  nonsense. The sheet was in `document.styleSheets` and `cssRules` threw. **Inline the CSS into the
  harness with a generator** rather than `<link>`ing it; that removes the whole class of problem. It
  cost a confusing round, and the thing that identified it was injecting the one rule inline and
  watching it work.
- 🩸 **Screenshots stopped compositing mid-phase** ("the Browser pane is not displayed"), so the visual
  check became a **geometry + pairwise-overlap audit**: every chrome element's rect, plus an explicit
  assertion that no pair which must not overlap does. For a layout question that is the *more* rigorous
  instrument — it is what proved finding ⑤ fixed, and it does not depend on the pane rendering at all.

Desktop is untouched by construction: the JSX branches on `rotated`, the header keeps its original
child order (info, opponent chip, menu, exit), the CSS lives in a
`(max-width: 820px) and (orientation: portrait)` block, and `uprightText()` returns nothing when
upright — verified: the desktop board's labels carry no transform and stay at 17 px.

`npx eslint` clean, `tsc --noEmit` clean, `next build` clean.

### 🚀 Deployed 2026-07-30 ~10:14 UTC — web only, verified green

Commit `5ba207a`. Four files, scp'd (the two under `(dashboard)` via `/tmp` + `cp`, because scp cannot
address a Next route-group path). Box was cleanly at `HEAD~1` beforehand and matched `HEAD` after, all
CRLF-normalised. Detached build → polled `BUILD_ID` **and** `prerender-manifest.json` → rolling
`pm2 reload clover-web`. BUILD_ID `uGe2pjPHZcAoQgH6pB1DU` → **`FGkdlcOwLFKy1cAN21Vw8`**. Rollback:
`/home/clover/deploy-backup-20260730-101128`. .NET, worker and wallet untouched — wallet kept its 3-day
uptime through it.

Green: 8/8 PM2, `/` `/games` `/games/backgammon` `/how-it-works` **200**, `:3001` 200, **0** web errors
carrying today's date (220 older ones are yesterday's incident — filter by date), 0 `tick failed`, 0 API
exceptions, `.next` still `clover:clover`.

🔬 **Marker probe with three kinds of control.** New: `seat-live` 4 files live / **0** pre-deploy,
`bgm-rotated .bgm-point-num` 2/**0**, `grid-area:hint` 1/**0**. Unchanged, must be equal in both:
`bgm-target-glow` 8/8, `bgx-autoroll` 4/4 (the switch still exists — only the phone stops *rendering*
it). Never existed, must be zero in both: `seat-dead` 0/0, which is what proves the probe is not
matching everything.
- ⚠️ **`rotate(-90` is NOT a clean marker** — 12 live but **5** pre-deploy, because the string already
  occurred elsewhere. Second phase in a row where a marker that looked binary was not, and both times
  only the control caught it.

---

## Phase 2 — the brief this phase was built from ✅

### ▶ The order Phase 0 put this phase in

1. 🩸 **Fix finding ⑤ first — one line.** The opponent's name paints over the info button because
   `.bgx-right .tc-who { align-items: flex-end }` (`play.css:142`) stops the ellipsis from ever firing.
   It is the literal complaint, and it is cheaper than everything else here.
2. 🩸 **Then finding ④ — the header does not fit at any column split.** Measured three ways: two rows
   in a match (118 px), the viewer's own name crushed to 0 px in a single game, and the opponent's chip
   crushed to 0 px if the three columns are forced back. There is no arrangement of two seats + a score
   + three buttons that fits 390 px at these sizes. **This is what makes P2 a redesign.**
3. **Then the label counter-rotation** — and per Phase 0, counter-rotate **and grow**: the point numbers
   render at **7.0 px** and the stack badge at 8.6 px.
4. **Then the layout proper**, against the budget below.

### 🔑 The budget: 116 px of chrome

Phase 0 measured the crossover exactly. At 390×664 the board is height-bound until header + dock
reach **116 px**, at which point it takes the full width and stops growing — ⌀ 27.1 px, up from today's
23.8. Today the chrome is **181 px**. Two 38 px seat strips plus a 40 px action band is 116 px exactly,
which is the whole design constraint in one line: **a seat strip cannot be taller than the avatar in
it.** Going below 116 px is allowed but buys the board nothing.

And there is only **one viewport state** to design for — 664 px. Safari's bottom bar cannot collapse on
a page that does not scroll, so the "bar hidden" case does not occur here; 745 and 844 are the
installed-PWA and landscape cases.

The board's geometry itself is **not** in scope: it stays rotated, and it takes whatever the chrome
leaves.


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

## Phase 3 — Movement that reads as movement ✅ DONE 2026-07-30

### 🚨 The brief below was wrong about the live table, and that changed the whole phase

**There was no animation.** `BackgammonBoard` has taken an `animating` prop since Games Phase 2 and
**the live table never passed it** — a grep over every `.tsx` finds exactly one caller, the admin
preview. So on a real match every checker *teleported*, and `AnimatedChecker`, `springTo`,
`hitArcPoint`, `DURATION.checkerTravel` and `EASE.travel` all existed and ran nowhere a player could
see. `.bgm-checker`'s `transition: transform` could not have covered it either: a checker's position is
the `cx`/`cy` **attributes**, which a transform transition cannot touch.

⇒ **Finding ② is therefore wrong about the live table.** "Every animation frame is a React state
update… the most likely source of «پرشی»" describes code that only the admin preview ever executed. The
jump was not a bad animation; it was **no animation**. And 3a's "get it off the main thread" was an
optimisation of something that did not exist.

The delay, finding ③, was exactly right.

### ✅ What was built

| | |
|---|---|
| **the travel** | A **CSS transition** on a `<g>`'s transform — two style writes, the browser owns every frame in between. A transform on an SVG element is in user units, so the board's own coordinates go in directly. |
| **the hit arc** | The one motion no transition can express, so it keeps a rAF loop — but it writes `element.style.transform` and **never touches React state**. |
| **the delay** | Gone: the travel starts **on the tap**. `hit` still comes from the server's legal list, never from the browser. |
| **the filter** | **Removed from the flight.** It was an `feDropShadow` over 190% of the group's bbox re-rasterised every frame — on a hit, ~600 000 device pixels of blur per frame at DPR 3. A checker in the air casts no contact shadow anyway. |
| **the stagger** | Kept, and now produced by the network rather than a timer — see the fast-play rule below. |

### 🔑 The design, and the one decision everything else follows from

`lib/games/backgammon-flight.ts` is a new pure module holding a `Stage` — `{ target, drawn, flights,
landed, seq }` — and one transition, `advance`. The whole rule is: **if the gap between what is drawn
and what the server says is exactly one move, fly it; otherwise show the truth.**

🩸 **The moves are derived from the two POSITIONS, never from `snapshot.played`.** `played` looks like
the answer and is a trap: it is the *uncommitted* part of a turn, and `GameMatchService.MoveAsync`
commits in the same operation as a turn's last move — so the snapshot carrying **the final move of
every turn** arrives with `played` already `[]`. A diff on `played` animates the first move of a
two-move turn and teleports the second, which is half the moves in a game. `singleMoveBetween` reads
before-and-after instead and returns **null** the moment it is not exactly one checker, which is what
makes it safe: a reconnect, a new game, a batched turn and a bare roll are all null, and null means
show the position now.

🚨 **The rollback path the plan called "the whole risk" turned out not to exist.** An optimistic flight
is drawn **over a board that has not moved**, so a refused move never made the board disagree with the
server for a single frame. There is nothing to undo — only something to stop drawing. `act()` reports a
refusal through `onError` and sends no snapshot, so the signal is explicit rather than a timeout, and
the checker is already where it always was.

### 🎯 Three things only testing found

1. 🩸 **A React key built from the move deadlocks the board forever.** The first version made the
   flight's id out of `side:from>to`, so an optimistic flight and its confirming snapshot would be
   recognised as one. But a turn can play the same move twice — `3/off 3/off` on a double — and then
   flight two carries flight one's key. React reuses the component, the effect does not re-run because
   the id did not change, and **nothing ever fires `transitionend` or the backstop timer**: the board
   sits one move behind the server permanently. **Four plies of the fixture game hit it.** Ids are now
   unique per launch (`#seq`) and moves are matched with `sameMove`.
2. 🩸 **Snapping when the gap grows to two moves would mean the faster the game, the less you see.** A
   second move usually arrives while the first is still travelling — a round trip is ~200ms, a travel
   260ms. The fix is that a flight in the air **blocks everything**: the second move waits, then
   launches when the first retires. That is the plan's `moveStagger`, produced by the network.
3. 🩸 **ESLint refused the first implementation, and it was right.** Advancing the drawn position from
   inside a `useEffect` is a cascading render by construction (`react-hooks/set-state-in-effect`).
   Rewriting it as one state and a pure transition called from the four *events* that can change it — a
   snapshot, a landing, a tap, a refusal — removed the rule along with the effect, and made the whole
   thing testable. This repo has already paid once for trusting `next build`, which does not lint.

### Also in scope, and what happened to it

- **The overshoot** (`EASE.travel` over 260ms) is unchanged. It was never seen on the live table before
  today, so tuning it against argument rather than a device would be inventing a problem — it is now
  visible, and it is Ramin's to judge.
- **`springTo` still has no caller, and that is now a decision** rather than an oversight: a spring
  earns its keep when a target can change mid-flight, which needs a finger dragging a checker, and
  drag-and-drop is deliberately out of this plan. Noted in the motion module so the next reader does not
  wonder. `hitArcPoint` *is* called — from the one loop that survived.
- **The double blot is fixed as a side effect.** The old flight drew an arcing copy of the blot while
  the resting stacks still drew the original, so the admin preview showed **two** on every hit. Skipping
  is now a per-point tally rather than a boolean, which also handles two flights landing on one point.

### 🔬 How it was verified

The riskiest logic is pure, so it is tested — with the engine's own recorded 70-ply game as the fixture:

- **140 single moves derived and matched** (11 hits, 21 bear-offs, 11 bar entries), plus the null cases:
  identical positions, two and three moves at once, a fresh deal, an empty board. An **undo** correctly
  reads as a single move backwards.
- **The state machine simulated in every ordering a socket can produce**: a snapshot per move (140
  animated, 0 snapped); a whole turn in one snapshot (snaps, stays in sync); **fast play** with move 2
  arriving mid-flight (70 pairs, 140 animated sequentially, none snapped); three moves in flight
  (bounded — finishes the first, then snaps); the optimistic tap **in both orders** (land-then-confirm
  and confirm-then-land) plus never-flown-twice; **refusal** before and after landing, with the
  assertion that the drawn position is byte-identical to where it started; and that an unrelated error
  does not erase a real move.
- **The markup rendered and asserted** (jiti + `react-dom/server`, the Phase 1 instrument): the layer
  exists only with flights, carries `pointer-events="none"`, has a committed starting transform, is
  painted **after** the resting stacks and **outside** the shared filter group — and the circle count is
  identical with and without flights in five configurations, which is what proves nothing is drawn twice
  or lost.

⚠️ **What testing cannot cover, and it is the Done-when's first clause:** "a steady frame rate on a real
phone". No device here, and the pane cannot open this page. The compositor hand-off is also a hope
rather than a promise — WebKit does not reliably give an SVG sub-element its own layer, so the travel
may still repaint on the main thread. What is certain is that React no longer renders per frame and the
per-frame filter is gone. **The frame rate is Ramin's to see.**

`npx eslint` clean, `tsc --noEmit` clean, `next build` clean.

### 🚀 Deployed 2026-07-30 ~11:07 UTC — web only, verified green

Commit `ed418ce`. Six files, one of them new (`lib/games/backgammon-flight.ts`). BUILD_ID
`FGkdlcOwLFKy1cAN21Vw8` → **`79iAhT-3INragmB0DnIeA`**. Rollback:
`/home/clover/deploy-backup-20260730-110324`. .NET, worker and wallet untouched.

Green: 8/8 PM2, `/` `/games` `/games/backgammon` `/how-it-works` **200**, `:3001` 200, **0** web errors
carrying today's date, 0 `tick failed`.

🩸 **The link from Iran aborted mid-transfer** (`kex_exchange_identification: Software caused connection
abort`), so the whole tree was re-verified rather than just the files being sent — the known trap is that
a dropped pipe truncates a file at a block boundary and says nothing. **All 469 tracked webapp files
matched `HEAD` byte for byte** (CRLF-normalised, `LC_ALL=C` sorted). The box's one extra file is the
generated, gitignored `next-env.d.ts`, which must stay.

🔬 **The probe, and a new lesson about probes.** New markers: `bgm-flights` 4 files live / **0**
pre-deploy, `bgm-flight` 4/**0**. Removed: `bgm-checker-moving` **1** live (only board.css, which still
defines the rule) against **8** before — the class is gone from the JS. Null control: `flight-nonsense`
0/0.

- ⚠️ **A marker's FILE COUNT is not a stable quantity, and two untouched markers halved.**
  `bgm-target-glow` and `bgm-landing` — both Phase 1, both untouched — went 8 → 4, which read like a
  regression. It was not: adding a shared module re-chunked, and the board component's code was hoisted
  out of each page's bundle into a shared one (1 css + **6** js + 1 map became 1 css + **2** js + 1 map).
  What proved it rather than assuming it: the total file count is unchanged (2888 vs 2887), four
  unrelated markers (`bgx-cubeoffer`, `tc-ring-live`, `how-it-works`, `Provably fair`) are identical in
  both, and — the decisive one — **the new marker and the old marker from the SAME component report the
  same count**, which they must if that component is intact.
- 🎯 **So compare markers from the same component, and carry an unrelated control.** Three deploys in a
  row a marker has misled: a gradient id, a pre-existing `rotate(-90`, and now a count that moved for
  reasons that had nothing to do with the change.

---

## Phase 3 — the brief this phase was built from ⬜

Two separate problems that Ramin correctly heard as one:

**3a. The jump — get the animation off the main thread.** Finding ② has the diagnosis. A straight
travel is a transform between two known points: hand it to the compositor (a CSS transition or the Web
Animations API) instead of a `setState` per frame, and drive the arc — the one motion a transition
genuinely cannot express — by writing `element.style.transform` from the rAF loop **without** touching
React state. `springTo` already exists and is interruptible, which is what a retargeted flick needs;
today nothing calls it for ordinary moves.

🩸 **Phase 0 added a second cost to 3a that this paragraph did not know about: a per-frame filter.** The
moving checker renders inside `<g filter="url(#bgm-checker-shadow)">` (`BackgammonBoard.tsx:638`), so
every frame re-runs an `feDropShadow` over 190% of the group's bbox — and on a **hit** that group also
holds the arcing blot, so the bbox spans the arc: ~600 000 device pixels blurred per frame at DPR 3.
The file's own comment at `BackgammonBoard.tsx:139` is the argument against exactly this.

⚠️ **And settle the compositor question before writing the transition.** The element being animated is
an SVG child inside one `<svg>` paint layer, and WebKit does not reliably give SVG sub-elements their
own compositing layer — a CSS transform on a `<g>` can still repaint on the main thread, which would
win back the React render and nothing else. The two **certain** wins are: stop the per-frame React
render, and stop the per-frame filter. A genuine compositor hand-off probably means animating an **HTML
element overlaid on `.bgx-board-box`** instead of an SVG node — a bigger change than this paragraph
assumes, and one to decide deliberately rather than discover.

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

## Phase 4 — Sound worth turning on ✅ DONE 2026-07-30

**The fetch question was answered first, as the brief asked: it stays synthesised.** Nothing is
downloaded, the README's zero-request claim survives untouched, and the room below is an impulse
response *generated from noise at runtime* rather than a recorded one — which is the only part of this
phase that could plausibly have needed a file.

### ✅ What was built

| | |
|---|---|
| **the design, as data** | New pure module `lib/games/table-sound-design.ts`. A cue is a list of **grains** — filtered noise bursts and struck resonant modes, each with a time, a gain, a pitch, a stereo position and a reverb send. `renderCue()` produces the list; nothing in it touches Web Audio. |
| **the body** | Three inharmonic modes with **different decay rates** in place of one sine, so an impact gets darker as it fades, plus a downward pitch bend, which is most of what the ear reads as weight. |
| **two surfaces** | Every impact makes contact twice a few milliseconds apart — the face, then the rim. That gap is the difference between "an object landed" and "a click happened". |
| **variation** | Pitch ±6–9%, level ±14–18%, timings jittered, per event. 200 renders of a cue produce 200 different cues, and the check asserts it. |
| **the dice** | **Two dice, thrown separately**, at two pitches and two places in the stereo field — and the gaps between bounces **shrink**, because a bouncing object lands more and more often until it stops. Uniformly random gaps sound like a shaken box; shrinking gaps sound like something falling. |
| **the room** | A 260 ms convolution reverb on a per-grain send, its impulse response generated here from decaying noise, two independent channels so it is genuinely stereo. |
| **stereo** | `boardPan()` puts each cue where it happened on the **screen**, through the quarter turn a phone applies to the board. |
| **the mixer** | Everything used to connect straight to `ctx.destination`. There is now one bus: makeup → compressor → master, so overlapping cues get quieter together instead of clipping. |
| **the platform** | Lazy AudioContext kept. Hidden tab → context suspended **and cues dropped rather than queued**. Repeats spaced 28 ms apart and attenuated. |

### 🔬 The instrument, and the two things it caught

`npm run games:sound-check` renders the **real** design offline in plain JavaScript — the RBJ bandpass
the Web Audio spec mandates for `BiquadFilterNode`, and `exponentialRampToValueAtTime` exactly as
specified — and measures the loudest 50 ms of each cue **as power**, so a pan cannot flatter a cue. It
holds every cue to the level it declares in `LEVEL_TARGETS`. 56 checks; all green.

There is no second copy of the design for it to drift from: the player and the renderer read the same
grain list. What *is* a mirror is the DSP, and the two approximations are stated in the file — a naive
triangle where the browser's is band-limited, and no room or compressor, the latter deliberately,
because levels that only match after a compressor pulled them together do not match.

1. 🩸 **The dice were 11.7 dB below every other cue.** Not audibly broken, just quietly wrong: bounce
   grains are 15 ms and spread over 300 ms, so a 50 ms window catches one or two of them where a
   checker packs its whole body into the first instant. Nobody would have found that by listening —
   they would have found "the roll feels weak" and reached for the wrong knob.
2. 🩸 **The tick's target was a guess, and the measurement retired it.** It was written as −9 dB under a
   checker; measured, the untouched cue sits at −12.5. The **cue** is the thing Ramin approved, so the
   number moved to match it — and now pins it, so a later edit to the wood block has to be deliberate.

### ⚠️ One judgement call: the table is louder

The brief says *not louder, but material*, and this phase raised the whole bus by ×2.2 anyway. Two
measurements pushed it: a single checker peaked at **0.06** of full scale, so the compressor — whose
entire job is the four-checker double — sat 10 dB above anything that could reach it and did nothing;
and a 26 ms impact carries a fraction of the average energy of whatever the phone's volume was last set
for. After the lift a checker peaks at 0.17, the worst realistic instant (four checkers of a double
over a still-ringing roll) at **0.33**, which is where the compressor starts working. A single cue
keeps about four times its own headroom. It is one constant, `MAKEUP_GAIN`, and it is reversible.

### What Phase 3 had already put in the right place

The cue fires **when the checker lands**, through one code path, for both seats — Phase 3 moved it
there. Before that the table sounded a checker only for the viewer's own move and only after the server
replied, so the opponent's checkers were silent. Phase 4 therefore started from cues that already fire
at the moment of contact for every move on the board, which is the precondition for any of this
reading as physical. A refused move still makes no sound.

### 🔬 How it was verified

- **56 assertions**, over 1000 renders per cue for the grain sanity pass and 200 for the levels:
  every grain inside its cue, audible, in the audio band and in the stereo field; the four board cues
  within **±1.5 dB** of their declared levels (worst drift **0.74 dB**); nothing clipping alone or in
  the crowded case; 200/200 distinct renders per cue and the tick deliberately identical every time;
  the two dice **never** settling within 60 ms of each other over 2000 rolls; and `boardPan` proven
  through the rotation, including that the board's x axis moves nothing when the phone is turned.
- `tsc --noEmit` clean, `npx eslint` clean on every touched path, `next build` clean.

⚠️ **What no instrument here can reach, and it is the Done-when's own wording:** whether each cue
*reads as a physical event* on a phone speaker and through headphones. There is no device here and the
pane cannot open this page. What is measured is that they are level-matched, varied, spatial and
un-clipped; whether they sound like wood is **Ramin's to hear**.

### 🚀 Deployed 2026-07-30 ~14:10 UTC — web only, verified green

Commit `b170eba`. Nine files, two of them new (`lib/games/table-sound-design.ts`,
`scripts/games-sound-check.mjs`). BUILD_ID `79iAhT-3INragmB0DnIeA` → **`79R4tD7rpMQDTyizC4e5K`**.
Rollback: `/home/clover/deploy-backup-20260730-140501`. .NET, worker and wallet untouched.

Green: 8/8 PM2, `/` `/games` `/games/backgammon` `/how-it-works` **200**, `:3001` 200, `/faq` 200,
**0** web errors after the reload, 0 `tick failed`. Pre-flight: all four modified files were at
`HEAD~1` on the box and both new files absent; after the extract **all 471 tracked webapp files
matched `HEAD` byte for byte** (CRLF-normalised, `LC_ALL=C`), the one extra being the generated,
gitignored `next-env.d.ts`.

🔬 **The shipped module was made to prove itself on the box**: `npm run games:sound-check` run there
returns the same **56/56** with numerically identical levels. That is a better deploy marker than any
grep — it executes the artefact rather than looking for a string in it.

- Markers, with controls: `createStereoPanner`, `createConvolver`, `createDynamicsCompressor` all
  **4 files live / 0 pre-deploy**. Unrelated control `Provably fair` 2/2. Null control 0/0. Total
  files under `.next/{static,server}` **2888 / 2888**.
- ⚠️ **The re-chunking lesson from Phase 3 repeated exactly, and the rule caught it.**
  `clover.games.sound` — an untouched string in the very file being changed — went **6 → 4**, which
  reads like loss. It is not: `useTableSound.ts` was self-contained and now imports a shared module,
  so its code hoisted into a shared chunk. What settles it is the rule Phase 3 wrote: **the new
  marker and the old marker from the same component must report the same count**, and both read 4.
- 🩸 **One transient `ChunkLoadError` at 14:08:29, and it is the documented window made visible.**
  Between the build finishing and `pm2 reload`, the old workers were still serving a `.next` that had
  just been rewritten under them — a Japanese-locale chunk 404'd for one request. This is the failure
  mode the runbook warns about in the abstract; this is the first time the initiative has the actual
  log line for it. It cleared with the reload (`✓ Ready in 415ms` at 14:10:39, zero errors after),
  and `NEXT_LOCALE=ja` returns 200 eight times out of eight now. 🎯 **The narrower the gap between
  the build finishing and the reload, the smaller this window is — they really are one step.**

---

## Phase 4 — the brief this phase was built from ⬜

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

## ➕ After the plan closed — the REPLAY board stopped copying the table (2026-07-30)

Ramin, looking at `/play/backgammon/history/[id]` on his phone: *«فقط در این قسمت صفحه تخته افقی باشه به
نظرم بهتره فضای کافی داریم»*. He was right, and the cause is a straight copy that should never have
been one: the replay page ran the live table's quarter-turn rule (`matchMedia('(max-width: 820px) and
(orientation: portrait)')`), and copying it was the bug.

🔑 **The two pages are opposite cases and the reason is the box, not the phone.**

| | live table | replay |
|---|---|---|
| what the board is | **the screen** — chrome removed until it fits | **a slot** above the details panel |
| do you touch it | yes, you tap checkers ⇒ **the 44 pt argument** | never |
| box shape on a phone | tall (the whole viewport) | **wide** — measured ratio **1.04 → 2.56** |
| bigger board | rotated | **upright** |

**Upright is the bigger board whenever the BOX is wider than it is tall** — a rotated board in a wide
box is height-bound at 0.71 × the box height across, so it shrinks itself *and* leaves the rest empty.

Measured off the rendered board's own DOM (`circle[r=29]`), at 390 wide:

| dvh | rotated | upright |
|---|---|---|
| **664** (Safari, his screenshot) | 179×250, checker ⌀ **12.96 px**, **48%** of the box, **191 px** empty sideways | 350×250, checker ⌀ **18.15 px (+40%)**, **95%**, 20 px empty |
| **844** (installed) | 248×347, checker 17.99, 67%, 122 px empty | 370×264, checker **19.16 (+7%)**, 76%, **0 px** empty |

The one thing that gets smaller is the point number at the installed size (7.2 → 6.4 px), because
`.bgm-rotated .bgm-point-num` is 19 px against 17 upright. Accepted: nobody taps this board.

The change is a deletion — the `rotated` state, its `matchMedia` effect and the now-unreachable
`.md-board-box .bgm.bgm-rotated` rule.

### 🩸 Four harness lessons, and one of them nearly shipped a wrong number

1. 🩸 **`58 × min(rect.w/1120, rect.h/800)` IS WRONG FOR A ROTATED BOARD, and it is the trap that put
   invented figures into a code comment before they were caught.** `getBoundingClientRect()` returns
   the **post-rotation axis-aligned box**, so the 1120-axis is the rect's HEIGHT, not its width —
   computing the scale without swapping them said the rotated checker was 9.3 px when it is 12.96, and
   turned a real +40% into a fictional +98%. 🎯 **Measure the rendered element, not a scale you
   derived**: `circle[r=29]` is the checker and a circle's bbox is rotation-invariant.
   ⚠️ And pick the element by what it IS: "the biggest circle" first found `.bgm-target-glow`
   (`r=39`), which is **invisible** (`opacity: 0` until a point is a target).
2. 🩸 **A harness with no `<meta name="viewport">` measures a 980 px layout viewport.** `resize_window`
   then changes nothing CSS can see, `matchMedia('(max-width: 940px)')` answers **false**, and the
   whole run silently measures the **desktop two-column** layout at a phone width.
3. 🩸 **A `max-width` media query reads the VIEWPORT, not the container.** The first harness put the
   two orientations side by side inside one page to compare them under identical conditions — which
   guarantees the viewport is at least twice a phone wide, so neither shell got the phone layout. **The
   viewport itself has to be the device; the shells stack.** (A CSS `transform: scale()` on a rail is
   the way to see both at once afterwards — it does not affect layout, so the media query is untouched.)
4. 🩸 **Deleting a CSS rule deletes your own "before".** The harness inlines the live stylesheet, so
   the moment `.bgm-rotated`'s width cap was removed the BEFORE shell overflowed its box and stopped
   being what production did. Re-add the deleted rule **scoped to the before-shell**.
- ⚠️ Pane screenshots stopped compositing again (the P2 failure mode). Replacement: compose the
  before/after **as one SVG** from the real rendered board plus the measured geometry — deterministic,
  no browser, and the picture cannot disagree with the numbers. 🩸 That SVG must carry `board.css`
  inline: the board sets presentation attributes for anything that must survive without CSS, but
  `.bgm-point-num` takes its fill from the sheet, and an SVG `<text>` with no fill paints **black** —
  in exactly the picture whose job is to show the numbers are readable.

### 🚀 Deployed 2026-07-30 ~16:16 UTC — web only, verified green

Commit `a7150de`, four files, all deletions in the code. BUILD_ID `79R4tD7rpMQDTyizC4e5K` →
**`tYmu6vvIfh02jiPaH8g3n`**. Rollback: `/home/clover/deploy-backup-20260730-161007`. .NET, worker and
wallet untouched. All 471 tracked webapp files matched `HEAD` byte for byte after the extract.

Green: 8/8 PM2, `/` `/games` `/games/backgammon` `/how-it-works` `/faq` **200**, `:3001` 200, the
authed replay route **307** to login as it should, **0** web errors after the reload, 0 `tick failed`.

🔬 **The marker, and the control that made it mean something.** `"orientation: portrait"` went
**6 files → 3**, not to zero, because the live table legitimately still uses the same query — so on
its own the number proves nothing. What proves it: **none of the three surviving files carries
`md-board-box`**, the replay page's own class (all three are `PlayBackgammonClient` chunks), and
`md-board-box` itself is **4 live / 4 pre-deploy** — a marker from the same component, unchanged,
which is the Phase 3 rule for ruling out re-chunking. `bgm-rotated` 6/6 (the class still exists and
the live table still uses it), control `Provably fair` 2/2, total files 2888/2888.

---

## ➕ After the plan closed — the take-back came off the phone board (2026-07-30)

Ramin: *«دکمه undo مزاحمت ایجاد میکنه و میاد روی مهره ها مخصوصا رو نسخه موبایل و باعث میشه کاربر به
اشتباه انگشتش روی undo بره مرتب … نمیخوام حذف بشه فقط یه جور باشه که ایجاد مزاحمت نکنه»*.

The take-back floated at `left: 50%; top: 50%` of the board box — and **the centre of a rotated board
is the bar**. Measured on a faithful 390×664 harness (it reproduces P2's numbers: chrome 126.4,
checker 27.2, hint 374px):

| the 140×48 pill covered | |
|---|---|
| checkers | **4 of 30** |
| point 6's tap target | **27%** |
| point 19's tap target | **27%** |
| dice | **1 of 2** |

…and it appears **exactly when the player is mid-turn and tapping**. That is the whole report.

🔑 **There is nowhere on a phone board to move it to, and that is measured, not assumed.** The board
fills its container (376 of 378 px — no letterboxing to hide in), and the only checker-free region,
the band between the two rows of point tips, is **45 px** wide: under a 44 px target once you allow
any clearance, and narrower still on a 360 px phone. ⇒ **it leaves the board.**

It goes to the one line in the dock with width to spare: the hint had all 374 px and needs about
half. A 28 px pill, `flex: none`, with a **44 px finger** made by an `::after` rather than padding
(padding would grow the pill's own background into a lopsided slab). The target reaches **down** into
the dock's bottom padding and the home-indicator inset — the one region of the screen with nothing in
it — and only 3 px up, which stays inside the grid gap and never reaches Exit in the row above.

**On a wide screen nothing changed**: the pill stays centred on the board, which is far bigger, driven
by a mouse, and not what was reported. Verified — at 1280 px the dock is still `space-between`, the
hint row is content-sized to the left, the buttons are at the right edge, and the float is centred.

### The trade, stated

| | before | after |
|---|---|---|
| checkers covered | 4 | **0** |
| point tap targets blocked | 2 (27% each) | **0** |
| dice covered | 1 | **0** |
| finger target | 140×48 (in the wrong place) | 111×44 |
| chrome | 126.4 px | **139.6 px** |
| checker ⌀ | 26.62 px | **25.93 px (−2.6%)** |

⚠️ **The row reserves its 28 px whether the button is there or not.** Growing only when the button
appears would resize the board mid-turn, shifting every checker under the finger that is playing on
it — a worse bug than the one being fixed.

🩸 **The "this is free" arithmetic was wrong and the measurement caught it.** The board looked
width-bound at 390×664, so 13 px of chrome looked like nothing. It is not: `100cqh` is the stage's
**content** box, and the stage carries `clamp(6px, 1.4vh, 16px)` of vertical padding inside it. The
real cost is 0.69 px of checker. Phase 2 won +3.2 px here; this hands 0.7 back to stop the player
being punished for aiming at their own checkers. 🎯 **Same lesson as the rotated-rect bug earlier
today: a layout number you derived is a hypothesis, and the harness is what turns it into a fact.**

### 🚀 Deployed 2026-07-30 ~16:44 UTC — web only, verified green

Commit `3036113`. BUILD_ID `tYmu6vvIfh02jiPaH8g3n` → **`VGIywQyeEkd0NTUkzknvS`**. Rollback:
`/home/clover/deploy-backup-20260730-163841`. .NET, worker and wallet untouched. All 471 tracked
webapp files matched `HEAD` byte for byte.

Green: 8/8 PM2, five public routes **200**, `:3001` 200, `✓ Ready in 312ms`, **0** web errors after
the reload, 0 `tick failed`.

Markers: `bgx-undo-dock` **4 live / 0 pre-deploy**, `bgx-hintrow` **4 / 0**. Same-component control
`bgx-hint` **4 / 4** — unchanged, which is what rules out re-chunking. Unrelated control
`Provably fair` 2/2, total files 2888/2888. ⚠️ `bgx-undo` also reads 4/4 and is a **weak** marker
here: `bgx-undo-dock` contains it as a substring, so it cannot distinguish the two.

---

## Deliberately not in this plan

- **Drag-and-drop checkers.** Tap-to-select is the current interaction and it is a different design
  question; `springTo`'s interruptible retarget exists for the day it is asked for.
- **A native app.** `apps/mobile` (Expo) exists and does not include the games section. Making the web
  table good on a phone is the ask; porting it is not.
- **Any change to the engine, the money path, the transcript or the verifier.** Presentation only.
