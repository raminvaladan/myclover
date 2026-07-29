# Backgammon match play + the doubling cube — plan & status tracker

Turn a MY CLOVER backgammon match from **one game** into **a match to N points**, with **gammon and
backgammon scoring** and **the doubling cube**. Requested by Ramin 2026-07-29 from a reference
screenshot of a *Play a friend* dialog carrying a **Match length** slider (1 → 15) above the Speed row
we already ship.

**Workflow (strict, same as the games and lobby plans):** one phase at a time → update
`.lotto_context.md` + `README.md` → commit → push → deploy → **wait for Ramin's approval before the
next phase**. He tests himself and only once DEPLOYED — never end a phase asking him to test.

---

## ▶ START HERE — handoff as of 2026-07-29, nothing built yet

**State: Phase 0 not started.** This document is the plan and the decision record; no code, no
migration, no DB change has been made for it.

Read, in this order, before touching anything: this file's **Decisions** and **The traps** sections,
then `docs/games-lobby-redesign-plan.md` (the lobby this plugs into — it is CLOSED and its
"🚫 Match length is not a phase here" section is the reason this document exists), then
`docs/games-backgammon-plan.md` (the section itself).

**⏭️ NEXT IS PHASE 0.**

---

## Decisions taken by Ramin 2026-07-29 — do not re-open

- ✅ **The doubling cube IS in scope.** His words: *«تعداد فازها رو بیشتر کن که کامل با کیوب انجامش
  بدی»* — more phases, done properly with the cube. Hence 11 phases rather than the 6 a
  cube-less match play would need. Crawford comes with it: without the cube, Crawford is meaningless.
- ✅ **Staked and free from the start.** Not free-first. A Match length slider that appears on the free
  path and vanishes on the TRX path is a worse product than either option done fully.
- ✅ **Lengths 1 → 15**, exactly the reference: `1, 3, 5, 7, 9, 11, 13, 15`, operator-configurable.
- 🎯 **Match length 1 is the default and means today's game**, unchanged in every respect.

## The decision that makes all of this safe — read it before anything else

> **The cube and the score multiply POINTS. They never multiply MONEY.**

A stake buys a seat in the **match**. The pot is `2 × stake`, the rake comes off it once, and the
winner of the **match** takes `pot − rake` — which is *exactly what happens today*, because today a
match is one game. Gammon (2), backgammon (3) and the cube (×2, ×4, …) decide **how many points a
game is worth inside the match**, and points decide **who wins the match**. They do not decide how
much money moves.

Three consequences, and they are the reason an 11-phase plan is realistic at all:

1. **`settle_game_match`, `claim_game_stakes`, `refund_game_match` and `game_ledger` do not change.**
   Not one line. One hold at the start, one settlement at the end, the same invariant asserted by the
   same function. The money path this project is most careful about is *not on the table*.
2. **The old blocker dissolves.** `docs/games-lobby-redesign-plan.md` listed "the value of a game
   would change for the first time" and "a stake would have to cover a whole series" as reasons match
   play was deferred. Both were about *per-game money*. With money on the match and points inside it,
   neither exists.
3. **The cube's "max-exposure locking" problem disappears.** `docs/games-backgammon-plan.md` deferred
   the cube because "escrow interaction is non-trivial: needs max-exposure locking" — true only if a
   double raises the *stake*. It does not here, so there is nothing to lock beyond the stake already
   held. A cube at 64 moves the same coin a cube at 1 does.

What this costs: the cube is a **strategic** device here rather than a stake-raising one. That is
what it is in every real money **match** too — you bet on the match, the cube decides points inside
it — so nothing is being faked. Say it plainly in the UI copy: *"The cube doubles the points, not
your stake."*

---

## 📍 STATUS

| Phase | What it delivers | State |
|---|---|---|
| 0 | Ground truth: re-query the live DB, confirm the assumptions below | ⬜ not started |
| 1 | Schema — the match becomes a series, **inert** (`match_to = 1` everywhere) | ⬜ |
| 2 | Engine — a match, not a game: scoring, game boundaries, v1-compatible state | ⬜ |
| 3 | Server — playing a match through: next game, reserve reset, one settlement | ⬜ |
| 4 | Lobby — the **Match length** control, server allow-listed | ⬜ |
| 5 | Table — the score on screen, the between-games interstitial, the result card | ⬜ |
| 6 | Verifier — prove the **match**, not the game (both replayers + fixtures) | ⬜ |
| 7 | Cube — engine + rules: value, ownership, take/drop, Crawford | ⬜ |
| 8 | Cube — server + transcript: new ply kinds, endpoints, clock, realtime | ⬜ |
| 9 | Cube — the UI on the board | ⬜ |
| 10 | Edge states, recovery, abuse, admin knobs, **the live money proof** | ⬜ |

### What exists today, in files (verified 2026-07-29, from code)

| Thing | Where |
|---|---|
| Match + transcript schema | `supabase/migrations/20260725120000_games_p0_registry_and_match_schema.sql` |
| Escrow, settlement, rake | `supabase/migrations/20260726120000_games_p5_escrow_settlement_rake.sql` |
| Rules engine (pure) | `backend-dotnet/src/Clover.Core/Games/Backgammon/BackgammonGame.cs` — `Evaluate()` already returns normal/gammon/backgammon |
| The in-flight turn | `…/Backgammon/BackgammonMatchState.cs` — `Version = 1` |
| The clock | `…/Games/MatchClock.cs` — `Version = 2`, per-move budget + reserve bank |
| The snapshotted terms | `…/Games/MatchSettings.cs` — `Version = 2`, `SpeedsFrom` / `WithSpeed` |
| Recovery replayer (C#) | `…/Backgammon/BackgammonReplay.cs` |
| Public replayer (TS) | `webapp/lib/games/backgammon-verify.ts` + `backgammon-fixtures.json` |
| Turn pipeline | `backend-dotnet/src/Clover.Api/Services/GameMatchService.cs` — `MutateAsync` :1497, `TurnContext` :1569, `FinishAsync` :1650 |
| What the client is told | `…/Services/MatchSnapshot.cs` |
| Registry projection (speeds) | `…/Services/GamesService.cs` — the `speeds` CTE → `speed_presets` |
| Lobby step machine | `webapp/app/(dashboard)/play/backgammon/PlayBackgammonClient.tsx` — `Lobby()`, `step` :1280 |
| The dialog primitive | `webapp/components/games/GameDialog.tsx` |
| Public verifier page | `webapp/app/[locale]/verify/game/[id]/` |
| Engine tests | `backend-dotnet/tests/Clover.ContractTests/Backgammon*.cs` |

---

## The shape: no new table

`game_matches` **becomes the match**; the games inside it are numbered rows in the transcript it
already owns.

**Why not a `game_series` parent.** Everything in the section keys off `match_id`: `game_ledger`,
the SignalR hub and presence, the share link, notifications, history, the public verifier URL,
`RecoverAsync`, `game_settlement_audit`. A parent table means re-pointing every one of them, and the
money path is among them. Extending the row keeps the hold, the settlement and the audit **byte for
byte what they are today** — which is the whole safety argument above.

**New columns** — `game_matches`: `match_to` (smallint, default **1**), `score_a`, `score_b`,
`game_index`, and from Phase 7 `cube_value`, `cube_owner`, `crawford_done`.
**`game_moves`**: `game_index`, so the transcript slices per game. `ply` stays **match-wide and
monotonic** — the append-only `UNIQUE (match_id, ply)` and the update-blocking trigger are untouched.

**Default `match_to = 1` is the migration strategy.** Every existing row, and every code path that
has not been taught about matches yet, reads as "first to 1 point" — which is one game, which is
exactly today. The feature is **born inert** and each phase turns on one more piece of it.

---

## Rules this plan commits to

| Question | Answer | Why |
|---|---|---|
| Points per game | normal 1, gammon 2, backgammon 3, × the cube | `Evaluate()` already records which; the payout stays flat |
| Who starts game N | the fairness stream decides it, like every other roll | it is a roll; it must be provable like the rest |
| The clock between games | **reserve refills each game**, per-move budget unchanged | otherwise a 15-point match is decided by whoever had reserve left in game 1 |
| Timeout / flagging | **ends the MATCH**, loser = the flagged player | the alternative makes an abandoner's opponent sit through N consecutive timeouts |
| Abandonment | ends the MATCH, same as today | ditto |
| Resign | **two actions**: *resign game* (opponent scores it, match continues) and *resign match* (ends it) | conflating them means you cannot concede a hopeless game without conceding the money |
| Cube on a 1-point match | **not offered** | doubling cannot change a match already decided by one game |
| Quick match | **always `match_to = 1`, takes no length parameter** | the Phase 4 pairing guarantee: strangers cannot negotiate a 15-point commitment, and the `quick` endpoint must not learn to accept terms |
| Cube on/off | a **platform** setting, snapshotted per match — not a lobby choice | the reference dialog has no cube toggle, and one more control on a two-control step earns nothing |
| Crawford | in the game after either side reaches `match_to − 1`, no doubling; doubling resumes after it | standard, and without it the trailer doubles every game for free |

---

## The traps — each one already cost this project something, or will

1. 🩸 **`BackgammonMatchState.FromJson` THROWS on a version mismatch** (`…State.cs:131`), and a match
   whose state cannot be read is *voided and refunded* by design. Bumping the state to v2 without
   teaching it to read a v1 blob would **void every match in flight at the moment of deploy**.
   Phase 2 must accept v1 and default the new fields. There is a test for this or it is not done.
2. 🩸 **New columns are NOT covered by the existing grants.** `game_matches` carries a
   *column-scoped* `GRANT SELECT (…) TO authenticated`
   (`20260725120000_…sql:232`), and the migration's own header records the probe: once an ungranted
   column exists, `SELECT *` fails **outright** rather than returning the granted subset. So every
   new column needs an explicit `GRANT SELECT (col)`, and every browser query must add it to its
   column list. Symptom if forgotten: "permission denied", not a missing field.
3. 🩸 **The server seed must stay gated on the MATCH being terminal, never on the game being over.**
   `FairnessView.ServerSeed` is the entire security boundary of that record. Revealing it after game 1
   of a 5-point match hands both players every roll of games 2–5. This is the single worst bug
   available in this initiative — Phase 3 changes exactly the condition that guards it.
4. ⚠️ **`game_moves.kind` already has `'pass'`**, and it means *"a turn with no legal move"*. The cube
   decline is **`drop`**. New kinds are `double`, `take`, `drop` — and `kind` is a CHECK constraint, so
   it takes a migration (Phase 8), not just C#.
5. ⚠️ **`MatchSettings` fields are APPENDED, never inserted** (`MatchSettings.cs:203` says why: a v2
   blob must keep reading correctly). v3 appends `Cube`. `match_to` is a **column**, not a settings
   field — it is chosen per match and never retuned, so a column is already a snapshot.
6. ⚠️ **The two replayers must agree.** `BackgammonReplay.cs` (recovery) and
   `webapp/lib/games/backgammon-verify.ts` (the public verifier) replay the same stream through the
   same rules; `backgammon-fixtures.json` is what holds them to it. Same discipline as
   `ProvablyFairDraw.Canonical` ↔ `draw-verify.ts`. A match-play fixture and a cube fixture are part
   of Phase 6 and Phase 7, not an afterthought.
7. ⚠️ **`quick` takes no settings parameter** — established in the lobby redesign and load-bearing.
   Do not "improve" it into a queue that pairs a 1-point request with a 15-point one.
8. ⚠️ **A step that CREATES must be its branch's last press**, and `stepKey` must change on every step
   or `GameDialog`'s focus trap breaks (`GameDialog.tsx:56`). Phase 4 inserts a control into an
   existing step rather than adding a step, which sidesteps this — keep it that way.
9. 🚨 **Probe the LIVE DB from the box, over ssh.** A probe run from this machine reaches the
   rollback-only Supabase **cloud** project, not production. Production is self-hosted:
   `ssh … docker exec supabase-db psql`. And **mutation-test the probe** — a probe that passes after
   you break the thing it checks proves nothing.
10. ⚠️ **`next build` on the box detaches**; `strings -e l` is how you read SQL literals out of the
    built bundle, and it cannot see `[JsonPropertyName]`. `document.hasFocus()` is false in the
    headless pane.
11. ⚠️ **A grep returning 0 for both the old and the new string proves nothing** — the minifier
    rewrites `rgba()` as 8-digit hex, and it will do similar to anything else you were sure of.

---

## Phase 0 — Ground truth (no product change)

Everything below assumes things that were true when this was written and are cheap to re-check.
**Do not skip this because the tables above look authoritative.**

1. Query the **live self-hosted** DB over ssh: the `games` row for backgammon (status, stakes, rake),
   `games_settings` (clock, presets, enabled), `current_network`, and — the important one —
   `information_schema.columns` for `game_matches` and `game_moves`, to confirm none of the new
   columns already exist under a different name. These tables have a history of living outside
   migration history; the DB is the authority, not `supabase/migrations`.
2. Confirm no match is mid-flight when a schema phase deploys, or accept that Trap 1 governs.
3. Record the answers **in this file**, dated, marked "do not trust — re-query".

**Done when** the live state is written down here and contradicts nothing above, or the plan is
amended where it does.

---

## Phase 1 — Schema: the match becomes a series, inert

One migration. `match_to smallint NOT NULL DEFAULT 1 CHECK (match_to >= 1 AND match_to <= 15 AND
match_to % 2 = 1)`, `score_a`/`score_b` smallint `NOT NULL DEFAULT 0 CHECK (>= 0)`, `game_index
smallint NOT NULL DEFAULT 0`; `game_moves.game_index smallint NOT NULL DEFAULT 0`. Explicit
`GRANT SELECT (…)` for each new column on each table (**Trap 2**), and every `.select('…')` list in
the webapp updated in the same commit.

Nothing reads them. `match_to = 1` ⇒ identical behaviour.

**Done when** deployed, an existing match still plays and settles, and a probe shows `authenticated`
can read the new columns and `SELECT *` still fails (it should — that is the alarm working).

---

## Phase 2 — Engine: a match, not a game

`Clover.Core`, pure, no I/O, no database.

- Match-level state alongside the in-flight turn: `MatchTo`, `ScoreA`, `ScoreB`, `GameIndex`, and
  later the cube. Serialization **v2 that reads v1** (**Trap 1**).
- `PointsFor(result, cube)` → 1 / 2 / 3, multiplied.
- `MatchOver` ⇔ `max(ScoreA, ScoreB) >= MatchTo`. A game ending is no longer a match ending, and the
  two must be separately answerable — that distinction is the whole phase.
- `StartNextGame(firstMover)` → a fresh board, score carried, `GameIndex + 1`.

Tests: scoring for all three results, a 5-point match reaching exactly 5 and overshooting it (a
gammon at 4–0 in a 5-pointer ends it at 6), v1 blobs reading back as a 1-point match, and the
existing `Backgammon*Tests` still green.

**Done when** the engine can play a match to N in unit tests and nothing outside `Clover.Core` has
changed.

---

## Phase 3 — Server: playing a match through

`GameMatchService.MutateAsync` / `TurnContext` / `FinishAsync`.

- On game over **and match not over**: write a `system` ply recording
  `{event: "game_end", game_index, winner, result_kind, cube, points, score_a, score_b}`, reset the
  board, **refill the reserve** (`MatchClock.Start` with the snapshotted settings), keep the fairness
  stream and `roll_index` running, and **do not** call `FinishAsync`.
- On match over: `FinishAsync` exactly as today — one settlement, one hold released, one audit row.
- `resign` splits into *resign game* and *resign match*; `timeout` and abandonment end the match.
- `MatchSnapshot` gains `MatchTo`, `ScoreA`, `ScoreB`, `GameIndex`, `MatchOver`.
- 🩸 **Re-read the seed-reveal condition and prove it is match-terminal, not game-over** (**Trap 3**).

**Done when** a free 3-point match can be played to a result through the API, `game_ledger` shows
exactly one hold pair and one settlement for a staked one, and `game_settlement_audit` is empty.

---

## Phase 4 — Lobby: the Match length control

- `games_settings.match = {"lengths": [1,3,5,7,9,11,13,15], "cube": true}`, defaulted in code the way
  `MatchSettings.Defaults` is, so a missing blob plays the same game as a present one.
- Projected to the browser by `GamesService` beside `speed_presets`. The client sends a **number**;
  the server resolves it against the allow-list and **refuses** anything else — same posture as
  `WithSpeed` returning null for an unknown name.
- The control goes **into the existing settings step**, above Speed, exactly as the reference: a
  number rail, − / + buttons, and the caption (*Single game* at 1, *First to N* above). Not a new
  step (**Trap 8**).
- `quick` is untouched and takes no length (**Trap 7**).
- Copy in `games.lobby.*` across **22 locales**, through the `i18n:check` gate.

**Done when** a friend challenge created at "first to 5" arrives at the table as a 5-point match, and
a hand-crafted request for `match_to = 4` or `999` is refused by the server.

---

## Phase 5 — Table: the score on screen

The running score (`3 – 2`, *first to 5*), the between-games interstitial that says what the last game
was worth and why (*"Gammon — 2 points"*), the game number, and a result card that reports the
**match** score with the per-game breakdown. Reduced motion honoured. No new page, so
`useDarkDashboard()` does not enter into it — but if that changes, it does (see the dark-header memo).

**Done when** both seats see the same score at the same moment over realtime, and a reload
mid-match restores it.

---

## Phase 6 — Verifier: prove the match, not the game

`BackgammonReplay` and `backgammon-verify.ts` both learn game boundaries and scoring: replay the whole
transcript, reproduce every `state_hash_after`, **and independently recompute the final score** from
the recorded results. The `/verify/game/[id]` page shows the per-game breakdown and the match result.
New fixtures in `backgammon-fixtures.json` for a multi-game match; both replayers held to them
(**Trap 6**).

**Done when** a stranger can verify a finished 5-point match end to end, and a transcript with a
tampered `game_end` row fails.

---

## Phase 7 — Cube: engine + rules

Pure `Clover.Core`, no I/O.

`CubeValue` (1 → 64) and `CubeOwner` (null = centred, either may double). Legality: only by the side
on roll, only **before** rolling, only when they own it or it is centred, never in the Crawford game,
never at `match_to = 1`. Resolution: **take** → value doubles, ownership passes to the taker;
**drop** → the doubler wins the game at the value **before** the double. Crawford: armed when either
score reaches `match_to − 1`, spent by the game that follows, then post-Crawford doubling resumes.
State serialization v3 reading v2 and v1.

Tests: ownership transfer, drop scoring, "may not double when not on roll", "may not double after
rolling", Crawford armed/spent/expired, a cube that carries a gammon to 2 × 4 = 8 points, and a match
won mid-cube.

**Done when** the cube is fully playable in unit tests and nothing outside `Clover.Core` has changed.

---

## Phase 8 — Cube: server + transcript

Migration: `game_moves.kind` CHECK gains `double`, `take`, `drop` (**Trap 4**); `game_matches` gains
`cube_value`, `cube_owner`, `crawford_done` with grants (**Trap 2**). Endpoints for the three actions
through `MutateAsync`, so they are clocked, transcribed and broadcast like any other action — a cube
decision spends the offerer's turn time, and the answerer's clock runs while they think. Notifications
and realtime. `MatchSnapshot` gains the cube.

🚨 **The money does not move.** Part of this phase is a probe that plays a staked match through a
cube to 8 and shows `game_ledger` holds `stake` per player and nothing else — mutation-tested
(**Trap 9**).

**Done when** a cube action appears in the transcript, both clients see it, and the ledger is
provably unmoved by it.

---

## Phase 9 — Cube: the UI

The cube on the rail (value, which side owns it, centred when nobody does), the double affordance
where it belongs — next to Roll, disabled with a reason when illegal, never merely missing — the
offer/accept/decline exchange on the receiving side with its own clock, the doubled points in the
interstitial and the result card, the Crawford game labelled as such. Copy in 22 locales. Keyboard
reachable and announced; `prefers-reduced-motion` honoured.

**Done when** a match can be doubled, taken and dropped entirely from the UI on desktop and mobile.

---

## Phase 10 — Edge, recovery, abuse, admin, and the money proof

- `RecoverAsync` / `ListUnreadableAsync` against a transcript containing several games **and** cube
  plies; a match that cannot be rebuilt is still voided and refunded, not guessed at.
- Disconnect and reconnect **between** games, not just mid-game. Grace is per match, not per game —
  confirm that is still what we want at 15 points, and write down the answer.
- Abandonment and the daily cap: a longer match holds a stake longer. Check `claim_game_stakes`'s
  24-hour window and the abuse guard against 15-point matches and record the finding.
- Admin panel: match lengths and the cube toggle beside the speed presets.
- 🚨 **The live proof**: a staked 5-point match on the box, played through at least one gammon and one
  cube, showing one hold pair, one settlement, correct rake, `game_settlement_audit` empty — probed
  from the box, mutation-tested.

**Done when** the money proof passes and Ramin's own E2E on the deployed site passes.

---

## Deliberately not in this plan

- **Money-multiplying cube.** Covered at the top: it would require max-exposure locking of up to
  64 × stake and would make staked play unusable. If it is ever wanted, it is its own initiative with
  its own probe programme.
- **Match-length choice on quick match.** The pairing guarantee.
- **Beavers, raccoons, the Jacoby rule.** Jacoby (no gammons until the cube is turned) is a *money
  game* rule and does not belong in match play at all. Beavers are a stake-multiplier — same
  objection as above.
- **Elo / match-equity ratings.** The README's argument is that we do not print numbers a bot
  invented; a match-equity table is exactly that.
- **Play vs AI, join by short code, rematch** — still the follow-ups listed in the lobby plan.
