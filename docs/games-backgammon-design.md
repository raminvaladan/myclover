# Backgammon — table design system

The written direction for the play surface, agreed before any of it was drawn. Phase 2 of
[`games-backgammon-plan.md`](games-backgammon-plan.md).

The board is the product. Everything after this phase — realtime play, the fairness show, the
public landing page — renders on what is specified here, so the decisions below are made once and
then obeyed rather than re-litigated per screen.

---

## 1. The idea in one line

**A jeweller's case, not a pub table.** Photo-real wood and felt would fight the rest of MY CLOVER,
which is ivory, forest green and gold with soft glass depth. So the board is a *premium object
rendered in this brand's material language* — recognisably backgammon at a glance, unmistakably
this product on a second look.

Two things follow from that and are worth stating because they rule out most of the obvious moves:

- **No brown wood, no beige felt, no drop-shadowed skeuomorphism.** Those read as a 2009 mobile game.
- **No flat design either.** A game board with no depth reads as a diagram. Depth comes from
  gradients, inset highlights and contact shadows — the same vocabulary the Live Glass Draw already
  uses for its countdown tiles.

## 2. Renderer: SVG, and why not the alternatives

**Chosen: inline SVG for the board and checkers, GPU-composited CSS transforms for motion.**

| Option | Why not |
|---|---|
| **Canvas 2D** | Everything becomes pixels: no DOM nodes to hit-test, focus or label, so keyboard play and screen readers have to be rebuilt from nothing. Text stays blurry unless redrawn per DPI. Nothing gained here — a board is 30-odd static shapes, not a particle field. |
| **WebGL / three.js** (already in the repo for the landing) | Real 3D would look striking and costs the most of everything else: a second renderer to keep alive on low-end phones, no accessibility story, a much larger interactive surface to get wrong, and a board that cannot be dropped into a marketing page as a crisp still. The playing surface is flat; simulating a camera over it buys atmosphere and loses clarity. |
| **HTML/CSS shapes** | Triangles via border tricks, curves via border-radius — fragile at arbitrary aspect ratios and impossible to give a proper gradient along a point's axis. |

SVG wins on every axis that matters here: crisp at any DPI and any zoom, every point and checker is
a real element that can take a class, a focus ring, an `aria-label` and a pointer handler, colours
come from CSS custom properties so theming and the reduced-motion variants are free, and the exact
same markup renders as the hero image on the Phase 8 landing page without a screenshot.

**Textures are procedural, not raster.** The felt grain is an SVG `feTurbulence` filter; the frame
and points are multi-stop gradients. That is sharper than any bitmap at 3× DPI, weighs nothing, and
recolours with the theme. The image generator at `C:\Ramin\Create_image` stays reserved for Phase 8
marketing art — it is the wrong tool for a surface that must be crisp and themeable.

**Nothing structural lives in CSS** — learned the hard way while building this. Two rules:

1. Every colour is written `var(--bgm-x, #literal)`. The variable still wins when `board.css` is
   loaded, so theming works; the literal means the board is correct on its own. Without the
   fallbacks the markup is only a board *in this app* — exported, printed, or rendered before the
   stylesheet arrives, it is a grey rectangle. The fallback costs nothing and makes the "same asset
   is the marketing hero" claim above actually true.
2. The invisible hit-areas over each point set `fill="transparent"` as a **presentation attribute**,
   not a CSS class. An SVG `<rect>` with no fill paints **black** — so with the fill in a stylesheet,
   a missing or late `board.css` turns the entire playfield into a black slab. That is not a
   hypothetical: it is exactly what the first render of this board did.

## 3. Dependencies: none added, and why that is the right answer here

Ramin pre-approved installing whatever the quality bar needs. Having designed the motion, it needs
nothing — and that is a conclusion, not a reflex.

The animations that give this table its feel are all **bespoke**: a dice tumble that settles on a
known face, a hit arcing to the bar, a checker leaving for the tray. No library authors those; it
would only host them. The single thing a motion library genuinely provides is an *interruptible
spring* — an animation that retargets mid-flight instead of snapping, which is what separates a
board that feels alive from one that feels stiff. That is roughly forty lines of Verlet-ish
integration, written in `lib/games/backgammon-motion.ts`, where its constants can be tuned by hand
against the actual board.

Trading ~34 KB and a version-coupling to React 19 / Next 16 for those forty lines is a bad deal on a
page whose whole job is to feel instant on a phone. This repo has already lost a build to a font
package; the fewer runtime dependencies on the hot path, the better.

Sound is the same story: the Web Audio API synthesises every cue below directly, so there are no
audio assets to load, nothing for the CSP to allow, and nothing to fetch before the first click
lands.

## 4. Palette and materials

All values are CSS custom properties in `components/games/backgammon/board.css`, prefixed `--bgm-`
so they cannot collide with the global brand tokens.

| Surface | Treatment |
|---|---|
| **Frame** | `#12291B → #1C3F2A` vertical gradient, 1px gold inner hairline (`#C79226` at 38%), outer shadow. The case the board sits in. |
| **Felt** | `#17492F` field with a low-opacity turbulence grain; a soft radial vignette so the centre lifts and the corners recede. |
| **Bar** | The frame gradient, darker, with the gold hairline on both edges — a channel, not a wall. |
| **Points — light** | Ivory `#F6F4ED → #E4DFCF`, base to tip, so the point has an axis instead of being a flat triangle. |
| **Points — dark** | `#20573A → #17402A`, same axis. |
| **Point hairline** | 1px gold at the base of every point, at 22% — the detail that reads as inlay rather than print. |
| **Checker A (ivory)** | Radial `#FBF8F0 → #DED8C6`, a concentric inner groove, a 1.5px gold rim, contact shadow beneath. |
| **Checker B (forest)** | Radial `#2E6B50 → #14301F`, same groove and rim. |
| **Dice A / B** | Ivory die with forest pips / forest die with ivory pips — whose roll it is, readable without a label. |
| **Highlight (legal target)** | Gold ring at 55% + a 12% gold fill wash. Never a colour swap: the point keeps its identity. |
| **Selected checker** | Lifted 6px with a longer shadow and a full-strength gold rim. |

Contrast was checked for the two things that carry meaning: ivory checkers on light points (rim +
contact shadow carry it, not fill) and forest checkers on dark points (the groove and rim do).

## 5. Motion spec

One table, so the whole board moves like a single object rather than a collection of independently
tuned widgets.

| Motion | Duration | Curve |
|---|---|---|
| Checker lift (pick up) | 120 ms | `ease-out` |
| Checker drag | — | follows the pointer exactly, no easing, no lag |
| Checker settle (drop / snap) | spring — stiffness 420, damping 34 | interruptible: a new target retargets mid-flight |
| Checker travel (a move you are watching) | 260 ms | `cubic-bezier(.34, 1.12, .64, 1)` — a slight overshoot so it lands rather than stops |
| Hit → bar | 420 ms | quadratic arc, `ease-in-out`; the blot rises over the board before dropping onto the bar |
| Bear-off | 360 ms | `ease-in`, scaling to 0.72 and fading into the tray |
| Turn hand-off | 600 ms | `ease-in-out` glow sweep along the active player's edge |
| Dice tumble | 520 ms | multi-keyframe rotation, settling with one small bounce on the known face |
| Clock urgency | 1000 ms loop | `ease-in-out` pulse, starts only under 10 s |

**Staging:** when a turn contains several moves they play in sequence with a 90 ms gap, not all at
once — you must be able to *read* what the opponent did. A hit interrupts the sequence with its own
arc before the next move starts.

**`prefers-reduced-motion`** collapses every entry above: positions change in 1 ms, the dice show
their final face immediately, the urgency pulse becomes a static colour, and the glow sweep becomes
a plain border. Nothing is removed — the same information is conveyed, without the movement.

## 6. Sound

Off until the player turns it on, and remembered after that. Every cue is synthesised at play time.

| Cue | Synthesis |
|---|---|
| Checker on felt | 42 ms filtered noise burst + a 140 Hz sine thump — a click with a body |
| Dice roll | 4–6 short noise transients at randomised gaps, then two settle clicks |
| Hit | The checker click, pitched down, plus a short dissonant fifth |
| Bear-off | Two-note rising chime (660 → 880 Hz), gentle |
| Low clock | A soft 880 Hz tick per second under 10 s |

The `AudioContext` is created lazily on the first real gesture — mobile browsers refuse to start one
otherwise, and a muted board that silently fails is worse than one that never claimed to make noise.

## 7. Layout and responsiveness

The SVG is authored once in a `0 0 1120 760` viewBox and scaled; there is no separate mobile board.

- Quadrants follow the standard arrangement from the **viewer's** seat: home board bottom-right
  (their points 1–6), then 7–12 bottom-left, 13–18 top-left, 19–24 top-right. Both seats are
  rendered from their own perspective, so neither player is ever asked to think upside-down.
- Points are 78 units wide, the bar 56, the trays 72.
- Beyond five on a point the top checker carries a count badge, which is how a real board is read
  anyway.
- Up to five checkers stack at full size — and the spacing is **derived from the point**, not fixed:
  the last checker's far edge lands exactly on the tip whatever the count. Five 64-wide checkers do
  not fit in a 300-long point, so a hard-coded "five at full size" simply overflowed the triangle.
  Deriving it means the geometry and the rule cannot disagree.
- **Phone portrait** rotates the *board* a quarter turn rather than shrinking it — a 1120×760 board
  squeezed into a 390 px width leaves ~22 px checkers, under the thumb and under any sane touch
  target. Rotated, the same checkers are ~33 px and the board fills the tall screen instead of
  fighting it. It is a CSS transform on the wrapper (`.bgm-rotated`), so the browser maps pointer
  coordinates through it and hit-testing keeps working with no coordinate maths of our own — which
  is the entire reason to do it that way rather than re-laying-out the board.
- `touch-action: none` on the board only, so dragging a checker never scrolls the page — and
  nowhere else, so the page still scrolls normally around it.

## 8. Accessibility

Not a later pass; it is why the renderer is SVG.

- Every point is a focusable element with a label naming the point and its contents.
- Keyboard play: arrow keys move focus between points, Enter picks up and drops.
- The board carries an `aria-live` region announcing rolls and moves in words.
- Colour never carries meaning alone — legal targets get a ring *and* a wash, the active player is
  named in text as well as glowing.

## 9. What Phase 2 deliberately does not do

Named so the next phase does not have to guess where the seam is: no server, no socket, no clock
that counts down for real, no stakes, no matchmaking. The board is driven entirely by a position and
a callback. Phase 3 supplies a live game behind the same props — and if the board needs changing to
accept one, this phase got its interface wrong.
