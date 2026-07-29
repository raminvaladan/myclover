# Backgammon match play + the doubling cube — plan & status tracker

Turn a MY CLOVER backgammon match from **one game** into **a match to N points**, with **gammon and
backgammon scoring** and **the doubling cube**. Requested by Ramin 2026-07-29 from a reference
screenshot of a *Play a friend* dialog carrying a **Match length** slider (1 → 15) above the Speed row
we already ship.

**Workflow (strict, same as the games and lobby plans):** one phase at a time → update
`.lotto_context.md` + `README.md` → commit → push → deploy → **wait for Ramin's approval before the
next phase**. He tests himself and only once DEPLOYED — never end a phase asking him to test.

---

## ▶ START HERE — handoff as of 2026-07-29, **this plan is CLOSED**

**🎲 THE DOUBLING CUBE IS LIVE, AND ALL ELEVEN PHASES ARE DONE.** A MY CLOVER backgammon match is a
match to N points with gammon/backgammon scoring, the doubling cube and Crawford; the operator can set
both from `/admin/games`; and a cubed match has been corrupted on production and rebuilt by the real
recovery sweeper. **▶ NOTHING IS LEFT IN THIS PLAN. The remaining checks are Ramin's own play.**

### What is done

| # | What it delivers | Commit | State |
|---|---|---|---|
| 0 | Ground truth from the live DB | `3b9c55e` | ✅ |
| 1 | Series columns, inert (`match_to` default 1) | `55fe550` | ✅ applied to prod |
| 2 | `BackgammonMatchScore` — the engine scores a match | `949a018` | ✅ |
| 3 | The server plays a match through, one settlement | `86dae91` | ✅ deployed |
| 6 | Both replayers recompute a match's score | `afe218c` | ✅ deployed |
| 4 | The lobby's Match length rail, server allow-listed | `7f9104e` | ✅ deployed |
| 5 | The score on the table, the moment between games | `e5be9ce` | ✅ deployed |
| 🩸 | Live fix — the table drew the board from a **guessed seat** | `3642eee` | ✅ |
| 🩸 | Live fix — the hub ticket **expired mid-match, every match** | `fec70c2` + nginx | ✅ |
| 7 | The cube's rules in the engine — value, ownership, take/drop, Crawford | `1dd9448` | ✅ engine-only |
| 8 | The cube on the server, the transcript and both replayers | `c9e3dd6` | ✅ deployed |
| 9 | The cube on the board, and the switch turned **ON** | `149e144` | ✅ deployed |
| 10 | Recovery proved on prod · the clock-sweeper bug · grace + timing answers · admin knobs | `661d264` | ✅ deployed |

🏁 **Ramin played match play on the live site through Phase 6 and confirmed it: _«درست شد»_.**
⏳ **He has not yet played a CUBED match** — that is the outstanding end-to-end for Phases 7–10.

### What remains

**Nothing in this plan.** What is left is Ramin's own play of a cubed match on the deployed site, and
two things that were named rather than glossed:

- 🩸 **The TypeScript verifier's `drop` branch is never exercised by `games-verify-check.mjs`** — its
  cubed case is double+take only. The C# replayer covers drop and the production probe proved it, so
  the exposure is one-sided drift in the *public* verifier. A drop-ended fixture in the .mjs harness is
  the follow-up. See Phase 10 §1.
- The 20 AI-translated locales still await native review — Phase 9 added 31 keys to each of them.

**Deliberately NOT in this plan** (each is its own change, with its own reasons at the bottom of this
file): a money-multiplying cube · match-length choice on quick match · beavers, raccoons, the Jacoby
rule · Elo / match-equity ratings · **a provably-fair opening roll** (today each game's opener is
`RandomNumberGenerator`, recorded in the transcript; making it derive from the commitment must cover
every game at once, shifts which index the first real roll uses, and has to be taught to both
replayers).

### ⚠️ What anyone touching this again must not rediscover

1. **The cube is ON in production, so Phase 10 is the first phase whose bugs can cost a real match.**
   `games_settings.match.cube = true`, flipped at the end of Phase 9. It is snapshotted **per match**
   at creation, so setting it back to false only affects matches created afterwards — an in-flight
   cubed match keeps its cube. **"Turn it off" is therefore not a rollback.**
2. **A NEW PLY KIND IS A RECOVERY CHANGE BEFORE IT IS A FEATURE** (trap 12 below). `BackgammonReplay`
   refuses an unknown kind, and an unrebuildable transcript is *voided and refunded*. Nothing may
   write a ply kind the replayers have not shipped support for — and "the replayers" is always two,
   one of them in TypeScript.
3. 🩸 **While a double is pending the ANSWERER is on the clock, not the side on roll.** Everything
   routes through `OnClock(state, cube)` server-side and `snapshot.cube.answerer ?? snapshot.turn` on
   the table and in `MatchClockSweeper`. Any new code asking "whose turn is it" for a CLOCK purpose
   must ask the same question — **including code that asks a PROJECTION rather than the state.** That
   is exactly where Phase 8 missed one and Phase 10 found it: the sweeper reads a `MatchSnapshot`, so
   it never mentioned `state.Turn` and a grep for the thing being fixed could not see it.
4. **Trap 1 is dead and must stay dead.** Neither `BackgammonGame.CanonicalVersion` nor
   `BackgammonMatchState.Version` was ever bumped, because a bump is *retroactive*: `state_hash_after`
   is the hash of the emitted text, so new bytes for an old position invalidate every hash ever
   recorded, in both replayers at once. The series and the cube both live in COLUMNS for this reason.
   See the Phase 7 section for the full finding.
5. **The 12 cube veto tokens live in two places** — `VetoToken` in `GameMatchService` and
   `games.cube.veto.*` in 22 locale files — and nothing forces them to agree. Diff them by hand when
   either changes; a renamed token degrades to `veto.unavailable` rather than crashing.
6. ⚠️ **Ask whether anyone is playing before restarting anything.** Deploying during a live match is
   what mixed up the signals on both of the live bugs above. `select count(*) from game_matches where
   status = 'in_progress'` takes a second.
7. 🩸 **On the box, «✓ Compiled successfully» is NOT the end of `next build`.** Reloading pm2 on it
   put the site into a 502 crash-loop during Phase 9's deploy. Wait for `.next/BUILD_ID` to exist.
   Full write-up in the `production-server-launch` memory note.

### Where everything is

| Thing | Where |
|---|---|
| The cube's rules | `Clover.Core/Games/Backgammon/BackgammonCube.cs` |
| The series arithmetic + Crawford | `…/Backgammon/BackgammonMatchScore.cs` |
| The three cube actions, `OnClock` | `Clover.Api/Services/GameMatchService.cs` |
| What the client is told | `…/Services/MatchSnapshot.cs` — `CubeView`, `FinishedGameView` |
| Recovery replayer | `…/Backgammon/BackgammonReplay.cs` |
| Public replayer | `webapp/lib/games/backgammon-verify.ts` (+ `games-verify-check.mjs`) |
| The table | `webapp/app/(dashboard)/play/backgammon/PlayBackgammonClient.tsx` + `play.css` |
| The money proof | `supabase/probes/games_cube_money_proof.sql` (rolls itself back) |
| The recovery proof | `supabase/probes/games_cube_recovery_{proof,cleanup}.sql` + `…_gen.cs` (⚠️ **COMMITS** — the sweeper is another process) |
| The clock sweeper | `…/Games/MatchClockSweeper.cs` — `DeadlineOf`, and `MatchClockDeadlineTests` |
| Schema | `supabase/migrations/20260729160000_…p1_series_columns.sql`, `…20260729190000_…p8_cube.sql` |

Read, in this order, before touching anything: **Phase 0 — what the live DB actually says** below,
then this file's **Decisions** and **The traps** sections, then `docs/games-lobby-redesign-plan.md`
(the lobby this plugs into — CLOSED), then `docs/games-backgammon-plan.md` (the section itself).

🚨 **Migrations on this box are applied BY HAND.** There is no
`supabase_migrations.schema_migrations` table on the self-hosted DB — `supabase/migrations/` is the
record in git, not a queue something drains. A migration is applied with:

```
ssh -i ~/.ssh/clover_server root@54.37.99.20 \
  "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction" \
  < supabase/migrations/<file>.sql
```

`--single-transaction` + `ON_ERROR_STOP=1` is not optional: without them a half-applied migration is
a schema nobody has a name for.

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
| 0 | Ground truth: re-query the live DB, confirm the assumptions below | ✅ **done** 2026-07-29 |
| 1 | Schema — the match becomes a series, **inert** (`match_to = 1` everywhere) | ✅ **applied to prod** 2026-07-29 |
| 2 | Engine — a match, not a game: scoring, game boundaries, v1-compatible state | ✅ **done** 2026-07-29 (not deployed — no callers) |
| 3 | Server — playing a match through: next game, reserve reset, one settlement | ✅ **deployed** 2026-07-29 |
| 4 | Lobby — the **Match length** control, server allow-listed | ✅ **deployed** 2026-07-29 |
| 5 | Table — the score on screen, the between-games interstitial, the result card | ✅ **deployed** 2026-07-29 |
| 6 | Verifier — prove the **match**, not the game (both replayers + fixtures) | ✅ **deployed** 2026-07-29 |
| 7 | Cube — engine + rules: value, ownership, take/drop, Crawford | ✅ **done** 2026-07-29 (not deployed — no callers) |
| 8 | Cube — server + transcript: new ply kinds, endpoints, clock, realtime | ✅ **deployed** 2026-07-29 |
| 9 | Cube — the UI on the board | ✅ **deployed + switched ON** 2026-07-29 |
| 10 | Edge states, recovery, abuse windows, admin knobs | ✅ **deployed** 2026-07-29 |
| 💰 | The live money proof — a cube of 8 books what a cube of 1 books | ✅ **done in P8**, `supabase/probes/` |
| 🩸 | **Live fix** — the table drew the board from a guessed seat | ✅ `3642eee` |
| 🩸 | **Live fix** — the hub ticket expired mid-match (+ nginx hub location) | ✅ `fec70c2` |

### What exists today, in files (verified 2026-07-29, from code)

| Thing | Where |
|---|---|
| Match + transcript schema | `supabase/migrations/20260725120000_games_p0_registry_and_match_schema.sql` |
| Escrow, settlement, rake | `supabase/migrations/20260726120000_games_p5_escrow_settlement_rake.sql` |
| Rules engine (pure) | `backend-dotnet/src/Clover.Core/Games/Backgammon/BackgammonGame.cs` — `Evaluate()` already returns normal/gammon/backgammon |
| The in-flight turn | `…/Backgammon/BackgammonMatchState.cs` — `Version = 1`, **never bumped, and Phase 7 kept it that way** |
| The clock | `…/Games/MatchClock.cs` — `Version = 2`, per-move budget + reserve bank |
| The snapshotted terms | `…/Games/MatchSettings.cs` — `Version = 3` (P7 appended `Cube`), `SpeedsFrom` / `WithSpeed` / `MatchLengthsFrom` / `CubeEnabledFrom` |
| The series arithmetic | `…/Backgammon/BackgammonMatchScore.cs` — points, the target, and Crawford (P7) |
| The cube | `…/Backgammon/BackgammonCube.cs` — value, owner, offer, `CubeVeto`, take/drop (P7) |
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

1. ✅ **DODGED, not solved — `BackgammonMatchState.FromJson` THROWS on a version mismatch**
   (`…State.cs:131`), and a match whose state cannot be read is *voided and refunded* by design.
   Bumping the state blob would **void every match in flight at the moment of deploy**.
   **Phase 2 removed the need to bump it**: the series lives in the Phase 1 COLUMNS, so the blob is
   untouched by match play and Phases 2–3 cannot void anything. ✅ **Phase 7 CLOSED it** by storing the
   cube in columns too. Before deciding that it checked what a `CanonicalVersion` bump would actually
   cost, and found one consequence nobody had written down: **the bump is retroactive.**
   `state_hash_after` is the hash of the emitted canonical text, so new bytes for an old position
   invalidate every hash already in `game_moves` — `BackgammonReplay` stops rebuilding finished
   matches and the public verifier starts calling honest ones invalid. A tolerant reader cannot fix
   that; only not changing the writer can. **Nothing in this initiative may bump `CanonicalVersion` or
   `BackgammonMatchState.Version` without a written migration plan for every hash already recorded.**
2. ⚠️ **New columns are NOT covered by the existing grants** — `game_matches` carries a
   *column-scoped* `GRANT SELECT (…) TO authenticated` (`20260725120000_…sql:232`), and that
   migration's own header records the probe: once an ungranted column exists, `SELECT *` fails
   **outright** rather than returning the granted subset. **Phase 0 established this does not bite on
   `game_matches`/`game_moves`** — the browser reads neither, so Phase 1 grants nothing (finding ①).
   It bites in full on `games`, the registry, which the browser *does* read directly: any column
   Phase 4 adds there needs an explicit `GRANT SELECT (col)` and a place in every `.select('…')`
   list. Symptom if forgotten: "permission denied", not a missing field.
3. 🩸 **The server seed must stay gated on the MATCH being terminal, never on the game being over.**
   `FairnessView.ServerSeed` is the entire security boundary of that record. Revealing it after game 1
   of a 5-point match hands both players every roll of games 2–5. This is the single worst bug
   available in this initiative — Phase 3 changes exactly the condition that guards it.
4. ✅ **`game_moves.kind` already has `'pass'`**, and it means *"a turn with no legal move"*. The cube
   decline is **`drop`**. Done in Phase 8 — and note what the CHECK swap cost: the constraint's real
   name (`game_moves_kind_check`) was READ off the live database first, because adding a second
   constraint beside a mis-named one leaves the original still rejecting `double`.
12. 🩸 **A NEW PLY KIND IS A RECOVERY CHANGE BEFORE IT IS A FEATURE.** `BackgammonReplay.Rebuild`
    refuses an unknown kind, and an unrebuildable transcript is voided and refunded — so the first
    cube ply ever written would have destroyed that match unless both replayers learned it in the
    SAME change. Phase 8 did. The rule generalises: **nothing may write a ply kind the replayers have
    not shipped support for**, and "the replayers" is always two, one of them in TypeScript.
5. ⚠️ **`MatchSettings` fields are APPENDED, never inserted** (`MatchSettings.cs:203` says why: a v2
   blob must keep reading correctly). ✅ v3 appended `Cube` in Phase 7. `match_to` is a **column**, not a settings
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

## Phase 0 — what the live DB actually says ✅

Read **2026-07-29** from the production self-hosted box
(`ssh root@54.37.99.20 → docker exec supabase-db psql`, PostgreSQL 17.6). **Do not trust this section
— re-query it.** It is a photograph, and two of its findings changed the plan.

### The two findings that changed the plan

**① The browser never reads `game_matches` or `game_moves` at all — so Phase 1 grants nothing.**

`game_matches` carries **40 columns**; `authenticated` is granted **30**. The ten it is not granted:
`server_seed` (deliberate, it is the dice secret), `rake_sun`, `payout_sun`, `settled_at`,
`collect_tx_id`, `payout_tx_id`, `disbursed_at`, `adjudicated_by`, `visibility`, `invited_player`.
The last two arrived with Phase 9's challenge visibility and were **never granted — and nothing
broke**, which is the tell.

Chasing it down: there is no `.from('game_matches')` or `.from('game_moves')` anywhere in the webapp
outside `lib/admin/*` (which uses `createAdminClient()` ⇒ service_role, unaffected by these grants).
Every match byte a player sees arrives through the ASP.NET API's `MatchSnapshot` or the SignalR hub —
**including the public verifier**, which fetches `/api/v1/games/matches/{id}/verify` rather than the
table (`webapp/app/[locale]/verify/game/[id]/page.tsx:32`).

⇒ **Trap 2 is real but does not bite here.** The established posture on these two tables is *grant
only what the browser reads*, and the browser reads nothing. Phase 1 therefore adds columns and
**grants none of them**, following the P9 precedent rather than the P0 one. Widening a grant with no
consumer would be a security change disguised as a schema change. (On `games` — the registry — the
browser *does* read directly, so the rule still applies there.)

**② `game_settlement_audit` is a FUNCTION, not a table.** `select * from
public.game_settlement_audit()`. It returns `(match_id, status, stake_sun, locked_sun, disbursed_sun,
problem)`; **0 rows today = healthy**. Phases 3 and 10 say "the audit is empty" — that is how you ask.

### Confirmed as written

- **None of the new columns exist**, under any name. `game_matches` = 40 columns, `game_moves` = 10.
  Nothing in `public` matches `match_to|score_a|score_b|game_index|cube|crawford` — the six `points`
  columns that do exist are all loyalty/referral, unrelated.
- **Trap 4, exactly:** `game_moves_kind_check` = `roll | move | pass | resign | timeout | system`.
  `double`/`take`/`drop` need the migration.
- **`result_kind` needs no change:** the CHECK already allows
  `normal|gammon|backgammon|timeout|resign|forfeit_abandon|void`, and a match keeps the last game's
  kind — still a true statement about how the match ended.
- **`games_settings` has no `match` key** — Phase 4's insertion point is free.
- Registry: backgammon `live`, stakes **10 – 1000 TRX**, rake **500 bps**, `current_network` =
  **`nile`**. Clock 20/120/15/30 s, presets `speed` 10/60 and `casual` 30/180.
- Money is healthy: `game_ledger` = 6 `stake_lock` (60 TRX) vs 3 `payout` (57) + 3 `rake` (3).
  57 + 3 = 60. ✅

### Trap 1, sharpened by what is actually stored

Live `state` blobs are `{"v": 1, "game": "v1|pts=…", "played": []}` — note the key is lowercase
**`v`** (the camelCase policy), and **every single row is v1**. The state version has never been
bumped.

Meanwhile live `settings` blobs exist at **both v1 and v2** side by side — the v1 rows simply have no
`speed` key. That is the append-a-field pattern working in production, and it works because
`MatchSettings.FromJson` **tolerates** an unknown version and falls back field by field.

**`BackgammonMatchState.FromJson` does the opposite: it throws.** So the pattern that is proven safe
on `settings` is *not* proven on `state`, and Phase 2 is the first time anyone will bump it. That
contrast is the whole of Trap 1.

**No match is in flight right now** — 20 `finished`, 19 `cancelled`, **0 `in_progress`**. That is
convenient, not a licence: by the time Phase 2 deploys there may be one, and the v1-compat test is
what makes it safe either way.

### Noted for Phase 10 (a long match stresses these)

`daily_stake_cap_sun` 2 000 000 000 (2000 TRX/day/user) · `abuse_timeout_limit` 3 per
`abuse_window_hours` 24 · `abandon_matched_seconds` 300 · `challenge_expiry_seconds` 900 ·
`queue_timeout_seconds` 120. A 15-point match runs far longer than any of these windows were sized for.

✅ **Answered in Phase 10 §4, from code**: **none of the five can touch a match that is being played.**
Two of them only see `open_challenge`/`matched`, one is read by nothing, one counts matches and not
games, and the cap is charged once at creation. What a long match changes is the *duration of the
hold*, never the arithmetic of a window.

---

## Phase 1 — Schema: the match becomes a series, inert

One migration. `match_to smallint NOT NULL DEFAULT 1 CHECK (match_to >= 1 AND match_to <= 15 AND
match_to % 2 = 1)`, `score_a`/`score_b` smallint `NOT NULL DEFAULT 0 CHECK (>= 0)`, `game_index
smallint NOT NULL DEFAULT 0`; `game_moves.game_index smallint NOT NULL DEFAULT 0`.

**No grants** — Phase 0 finding ①: nothing outside `service_role` reads these two tables, the P9
columns were added ungranted for the same reason, and a grant with no consumer is a widening
pretending to be a schema change. Say so in the migration header, with the finding, so the next
person does not "fix" it.

Nothing reads them. `match_to = 1` ⇒ identical behaviour.

### ✅ Shipped — `supabase/migrations/20260729160000_games_match_play_p1_series_columns.sql`

Applied to production 2026-07-29. `game_matches` gained `match_to` (default **1**), `score_a`,
`score_b`, `game_index`; `game_moves` gained `game_index`. Metadata-only on both tables (PG 11+ keeps
the default in the catalog rather than rewriting), so the append-only trigger on `game_moves` was
never in the picture — DDL is not an UPDATE.

**"Inert" was proved, not assumed.** Before writing it, every reader of these tables was checked:
`LoadAsync` names its columns explicitly; `ListHistoryJsonAsync` does `select m.*` but only into a
CTE that is then projected through an explicit `json_build_object`, so a wider CTE reaches nobody;
`MatchRow` is a sealed class of init properties, **not** a positional record, so Dapper matches by
name and an unmapped column is ignored instead of shifting the mapping; and the browser reads
neither table. After applying, both of those service queries were **replayed against the live widened
table with literals** and returned the same shapes.

**Verified on production:** all 39 existing matches read `match_to = 1, 0–0, game_index 0`, all 265
plies read `game_index 0`; `authenticated` still holds exactly **30** column grants and **none** of
the four new ones; `game_settlement_audit()` still returns nothing; the migration **replays cleanly**
(15 statements, same state afterwards); pm2 all-online and the API answering 200.

🔬 **The constraints were mutation-tested**, in one rolled-back `DO` block: `match_to = 0` rejected,
`match_to = 100` rejected, `score_a = -1` rejected — **and a control row** with `match_to = 15,
score_a = 200, game_index = 40` accepted. The control is the half that matters: without it, three
rejections prove only that inserts fail, and it also proves the bounds are not over-tight for an
8-cube gammon.

**Two decisions inside the migration, both written into its header:**
- **No grants**, per Phase 0 finding ① — the migration explains why so the next person does not
  "fix" it.
- **No oddness CHECK on `match_to`.** Real matches are odd by *tradition*, not because an even one
  can tie: exactly one player scores per game and the match ends the instant someone reaches the
  target, so a tie is structurally impossible and an even length is perfectly playable. The bound is
  a sanity one (`1 … 99`); the product's `1,3,5,7,9,11,13,15` lives in the Phase 4 allow-list, where
  an operator can change it without a migration.

---

## Phase 2 — Engine: a match, not a game

`Clover.Core`, pure, no I/O, no database.

### ✅ Shipped — `Clover.Core/Games/Backgammon/BackgammonMatchScore.cs` (+ 39 tests)

**The plan said "serialization v2 that reads v1". That turned out to be the wrong design, and
dropping it removed this phase's entire headline risk.**

Phase 1 put the series in **columns** (`match_to`, `score_a`, `score_b`, `game_index`). Writing it
into the state blob *as well* would be two truths that can drift — precisely what
`BackgammonMatchState`'s own remarks warn about for the display board — and it would force a version
bump on the one blob whose reader **throws** on a mismatch. So the series stays in the columns, the
blob is untouched by match play, and **Trap 1 cannot fire in Phases 2–3**. The columns and the blob
are written in the same transaction, so there is no window for them to disagree.

What landed, pure and I/O-free:
- `BackgammonMatchScore` — `MatchTo`, `ScoreA`, `ScoreB`, `GameIndex`, with `New` / `Resume`.
- `PointsFor(result, cube)` → 1 / 2 / 3 × cube. **A game conceded by its loser is a `Normal` loss** —
  no extra enum value, because there is no extra arithmetic.
- `IsOver`, `Winner`, `Of`, `PointsToWin` (Phase 7 wants the last one: the Crawford game is the one
  played when it reaches 1), `IsMatchPlay`.
- `Award(winner, result, cube)` — refuses to score a decided match, and **does not clamp**: a gammon
  at 4–0 in a five-pointer ends it **6–0**, because by how much is a fact about the last game.
- Guards that refuse rather than repair: a cube that is not a power of two in 1…64 (it did not come
  from a legal double), a target outside 1…99, negative columns, and — the important one —
  **`Resume` throws when both scores reach the target**, which `Award` cannot produce, so the row is
  corrupt and belongs on the existing unreadable-match path. Picking a winner between two impossible
  numbers is how someone gets paid for a match they did not win.

**Verified:** 39 new tests, **824/824 green** across the whole suite (was 785).

🔬 **The tests were mutation-tested, because a green suite proves nothing on its own.** Gammon
scored as 1 instead of 2 → **4 tests failed**. `IsOver` changed from `>=` to `>` → **6 tests failed**,
including the exactly-reaches-five case and the every-match-terminates property. Both mutations
reverted; `grep MUTATION` clean before commit.

One test drives the **real engine** to a finished position and scores its `Winner`/`Result` through
this type, so the Phase 3 seam is proven against something the rules actually produced rather than a
hand-made enum value.

**Not deployed.** It is a type with no callers; restarting the API to ship it would buy a blip and
nothing else. Phase 3 carries it.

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

### ✅ Shipped — `GameMatchService` + `GameHub` + `MatchSnapshot`, deployed to api & worker

The turn pipeline now has **three** ways out instead of one, and the order matters: a **match** ending
(resign the match, a flagged clock) **awards no points** — it was not won on the board and the score
must not claim otherwise; a **game** ending awards, and only then is it asked whether that decided the
match. If it did not, `NextGameAsync` closes the game in the transcript and deals the next one **in
the same transaction**, so "game 2 is over" and "game 3 is dealt" cannot exist apart.

Decisions taken here, each of them a fork that could have gone quietly wrong:

- 🩸 **`roll_index` CONTINUES across games.** One commitment covers the whole match, so the dice stream
  must not restart — and if it did, game 2 would replay game 1's dice while the seed is still sealed,
  so **nobody would notice until the verifier ran**. Written explicitly in the next-game UPDATE with
  the reason beside it.
- 🩸 **The reserve refills each game, but `GraceUsed` is CARRIED.** A fresh clock per game would hand a
  fifteen-point match fifteen reconnection floors, which is exactly the drop-reconnect-drop exploit
  the once-per-match rule exists to prevent. (The plan had left this to Phase 10; Phase 3 is where the
  new clock is actually built, so it had to be decided here or be decided by accident.)
- **A flagged clock ends the MATCH, not the game** — otherwise abandoning a fifteen-pointer forces the
  opponent to sit through fifteen consecutive timeouts.
- **Resign split into two hub methods**, `Resign` (the match, unchanged meaning) and `ResignGame`.
  Two methods rather than an optional argument because **SignalR binds hub arguments positionally**,
  so adding a parameter to a method clients already call is a compatibility question nobody needs.
- **A conceded game is scored `Normal` and recorded `resign`** — two different questions about one
  event, and `result_kind` only sees the second if that game ends the match.
- ⚠️ **Deviation from this plan: the next game's opener is drawn with the same RNG as game one, not
  from the fairness stream.** The plan said the fairness stream, on the grounds that it is a roll. But
  **game one's opener is not provable either**, and making it so must change *all* games at once,
  shift which index the first roll uses, and be taught to both replayers. Doing it for games 2+ only
  would leave the inconsistency someone later "fixes" in the wrong direction. Recorded as a follow-up
  at the bottom of this file.

🩸 **Trap 3 was checked rather than assumed, in BOTH places the seed can escape.** `ProjectFairness`
and `GetVerificationJsonAsync` each gate on the **match's status** being outside
`open_challenge|matched|staking|in_progress` — and between games the match stays `in_progress`, so the
seed stays sealed. Note the snapshot's `Over` flag is about the GAME and is *not* the gate; had it
been, a five-point match would have published its seed after game one.

**Verified before and after the restart:** 824/824 tests green · box files hashed equal to HEAD before
shipping (CRLF-normalised) · `strings -e l` on the built dlls found `game_end`, `game_start`,
`score_a = @scoreA`, `m.match_to` and both new `Clover.Core` guards, **with a positive control**
(a known-existing literal, found) **and a negative control** (an invented marker, absent) — because a
grep that returns nothing for everything proves nothing · api process start **11:33:22** > dll build
**11:32:04** · worker **0 `tick failed`** · api **0** startup exceptions · `/api/v1/…` 401, local web
200, `https://myclover.win` 200.

🔬 **The SQL was replayed against the live schema with literals, in a rolled-back transaction** —
because Dapper's SQL is a *string*, the compiler never sees it, and a mistyped column would have
surfaced on the first game that ended, in production, mid-match. All four new/changed statements
(the widened `LoadAsync` select, the `game_index`-carrying ply insert, the next-game update and the
score-writing finish) executed and read back the exact values given. After `ROLLBACK`: 39 matches,
**0 touched**, audit still empty.

**Still Ramin's:** the live E2E, and it needs Phase 4 before a match longer than one game can even be
created.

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

### ✅ Shipped — the allow-list, the registry projection, the rail, and 22 locales

**A match longer than one game can now be created.** The control is a **rail of the lengths the server
offers**, not a slider: 1,3,5…15 are not evenly spaced, so a range input would have to lie about the
gaps, and every stop is a real radio the keyboard reaches. It sits **inside the existing settings
step**, above Speed — no new step, so `GameDialog`'s focus trap and the "a step that creates is its
branch's last press" rule are untouched (**Trap 8**).

- `MatchSettings.MatchLengthsFrom` / `ResolveMatchTo` — the allow-list, mirroring `SpeedsFrom` /
  `WithSpeed` exactly. **1 is always on the list**, for the same reason `standard` always is. An
  unoffered length is **refused, never rounded** to the nearest one.
- `GamesService` projects `match_lengths` beside `speed_presets`, so the lobby physically cannot offer
  a length the server would refuse — a control that only ever produces a 400 is worse than no control.
- `quick` is untouched and still takes no terms at all (**Trap 7**).
- The settings step now appears when **either** control has something to decide; skipping it because
  the speeds happen to be fixed would have hidden the match length too.
- Live settings seeded: `games_settings.match.lengths = [1,3,5,7,9,11,13,15]`, added with a guarded
  `jsonb_set` that cannot overwrite an operator's own ladder on a re-run.

**Verified:** 847/847 C# tests (18 new) · `i18n:check` green, 22 locales × 5 keys, +110 lines and no
reformatting · `tsc --noEmit` clean · on the live box `/api/v1/games` now returns
`match_lengths: [1,3,5,7,9,11,13,15]` · `strings -e l` found the refusal message, the `match_to`
insert and the CTE **with a positive and a negative control** · the built bundle carries the new copy
in English *and* Persian and the `gd-len-rail` class · `Clover.Core.dll` provably changed
(`3dc38224…` → `53816ff7…`) and the API process is newer than it.

🔬 **The SQL projection was run against the live DB before shipping**, with four blobs, and it agrees
with the C# resolver case for case: absent → the default ladder · `[1,3,5]` → `[1,3,5]` ·
`[]` → the defaults (an empty list is a mistake, not an instruction to offer one option) ·
`[3,"x",0,500,7,7]` → `[1,3,7]`. Those four cases are also pinned as C# tests, so the two
implementations are held to each other rather than each to itself.

⚠️ **`strings -e l` cannot see `[JsonPropertyName("lengths")]`** — a known trap here — so the Core side
was proven by its dll hash changing instead, not by a marker grep that would have read 0 either way.

**Done when** a friend challenge created at "first to 5" arrives at the table as a 5-point match, and
a hand-crafted request for `match_to = 4` or `999` is refused by the server. ✅ The refusal is unit-
tested and the message is in the deployed binary; the end-to-end create-and-play is **Ramin's E2E**,
and it is the first phase where he can actually see match play on screen.

---

## Phase 5 — Table: the score on screen

The running score (`3 – 2`, *first to 5*), the between-games interstitial that says what the last game
was worth and why (*"Gammon — 2 points"*), the game number, and a result card that reports the
**match** score with the per-game breakdown. Reduced motion honoured. No new page, so
`useDarkDashboard()` does not enter into it — but if that changes, it does (see the dark-header memo).

### ✅ Shipped — the score, the moment between games, and a result card about the match

**Web-only.** Every field this reads (`matchTo`, `scoreA`, `scoreB`, `gameIndex`, `matchOver`) shipped
with Phase 3, so no backend changed.

- **The header carries the score** in match play — `3 – 2` with *Game 6 · first to 5* under it,
  viewer-first. It *replaces the game's name*, not the stake line: which game of a first-to-five you
  are in is the thing a player loses track of, and nobody forgets they are playing backgammon.
  Tabular figures, so 11–9 does not shove the header sideways.
- 🩸 **`.bgx-brand` is `display: none` below 720px** — it only ever held the game's name and the
  stake. Left alone, **the score would have vanished on every phone**. A `:has(.bgx-brand-score)`
  rule brings exactly the match-play case back. The single-game header is untouched at every width.
- **The moment between two games.** When a game ends and the match continues, the server deals the
  next board *in the same transaction* — so without this the checkers just jump back to the opening
  position and nothing says who won anything. A card names the game, who took it, what it was worth
  and the new score. It is **not a modal**: it dims nothing and blocks nothing, because the next game
  is already dealt and a player who wants to roll must never dismiss an announcement first. Dismisses
  itself after ~5s, or on a tap.
- **The result card leads with the match** — the final score and the games played, above the money.
  The last game's result is only the final line of a longer story.

**How the panel knew what happened, and the debt it left. ✅ PAID IN PHASE 8.** The client compared the
incoming snapshot with the last one: `gameIndex` moved on ⇒ a game ended; the winner is whichever
score rose and the points are the delta. That needed **no extra query per move**, which a per-snapshot
lookup of the last `game_end` ply would have cost. But the result was *named* from the points (1/2/3 →
normal/gammon/backgammon), which is exact only while nothing multiplies them — and the cube made 2
mean either "a gammon" or "a normal game doubled once", which no arithmetic on the client can tell
apart. **Phase 8's `MatchSnapshot.LastGame` sends the kind, the cube and the points on the message
that announces the ending**, and the whole score-delta inference below — including the ref — was
deleted with it.

The original mechanism, kept because the reasoning is reusable: detected in the socket's event handler
against a ref, never derived during render — otherwise the
panel would re-fire on every unrelated re-render. Seeded on entering a match, so re-opening one that
is already several games in does not announce a game that ended while nobody was looking. And it is
suppressed when the match is over, because the result card owns that moment.

**Verified:** `tsc --noEmit` clean · `i18n:check` green, 22 locales × 8 keys · box build clean, new
`BUILD_ID` · the bundle carries the new copy in English **and Persian**, both new classes, and a
negative control reads 0 · site 200 · 8/8 pm2 online. Every addition is gated on `matchTo > 1`, so a
single-game match renders exactly what it rendered yesterday.

**Done when** both seats see the same score at the same moment over realtime, and a reload
mid-match restores it. ✅ The score is server state on every snapshot, so both hold and a reload
restores it; the panel is deliberately transient and a reload does not replay it. Seeing it happen
is **Ramin's E2E** — and it now needs two browsers and a real first-to-3.

---

## Phase 6 — Verifier: prove the match, not the game

`BackgammonReplay` and `backgammon-verify.ts` both learn game boundaries and scoring: replay the whole
transcript, reproduce every `state_hash_after`, **and independently recompute the final score** from
the recorded results. The `/verify/game/[id]` page shows the per-game breakdown and the match result.
New fixtures in `backgammon-fixtures.json` for a multi-game match; both replayers held to them
(**Trap 6**).

### ✅ Shipped — both replayers, the verify page, and a Phase 3 bug this phase caught

**Writing the tests found a real gap in Phase 3.** `game_end` was written only when the match
*continued*, so the final game's points never reached the transcript — and the verifier, which
recomputes the score from exactly those plies, would have called **every finished match short by its
last game**. Fixed here: the boundary is recorded for every game of a match, the one that ends it
included. A one-point match still writes none, so every transcript recorded before match play is
untouched and keeps verifying byte for byte.

What both replayers learned:
- `game_end` closes a game. Its points are recomputed **from the final position** — a game played out
  proves itself — and taken from the record only for a **conceded** game, where the board was still
  playable. The TS report marks which of the two happened rather than showing them as equally proven.
- `game_start` resets the board to a fresh game with the opener the ply names.
- ⚠️ Neither resets `expectedRollIndex` / the dice stream. One commitment covers the whole match, and
  restarting the index at a boundary is the mistake that would make every honest multi-game match
  look tampered. Asserted directly: the two-game check counts rolls straight through the boundary.

**The new claim on the page:** *the match score adds up*. The verifier recomputes it from the games
and compares against the record — so a score is now checkable rather than asserted. It also knows
that a match can end **without** the target being reached (a flagged clock, a resignation) and says
so instead of failing, which is the difference between a verifier and a rubber stamp.

`RecoverAsync` cross-checks too: if the transcript's arithmetic disagrees with the row's
`score_a`/`score_b` it **refuses the rebuild** and leaves the match for a human, because restoring a
position while the score behind it is disputed hands the settlement a number nobody can justify.

**Verified:** 829/829 C# tests (5 new replay tests) · `npm run games:verify-check` **78/78**, up from
62, with a two-game match and **four new tamper cases** — an edited running score, a game relabelled
a gammon to be worth double, a swapped game winner, and a match total the games do not add up to;
all four caught, each by the check that should catch it · `tsc --noEmit` clean.

🔬 **Both sides were mutation-tested.** C#: `game_start` stops resetting the board → **3 replay tests
fail**. TS: the same mutation → **3 checks fail**, including `the record says game 1 went to a, the
final position says b` — the cross-check working. Both reverted.

🩸 **A pre-existing red gate, found and fixed on the way in.** `npm run games:verify-check` was
already failing **60/62** before this phase touched anything: commit `9d9c232` reshaped
`registry.stakeTerms` to subtract a display-only chain-fee reserve, and the check still asserted on a
`transferSun` key that no longer exists — so it had been comparing against `undefined` ever since.
The money is unaffected (that constant is display-only, and the server's `StakeTerms.TransferSun`
deliberately does not subtract it), but the cross-language gate had been silently red. Rewritten to
pin what actually matters: pot/rake/payout against the server, and `netSun === payoutSun −
NETWORK_FEE_SUN` — the number on screen is the payout minus the display reserve and nothing else.

**Done when** a stranger can verify a finished 5-point match end to end, and a transcript with a
tampered `game_end` row fails. ✅ Both, in the harness. The live page needs a real multi-game match,
which needs Phase 4.

---

## ▶ WHAT REMAINS, in one place

**One phase.** The row below is kept alongside the finished ones because the "what will bite"
column is the record of what each phase actually cost.

| Phase | Shape | The thing that will bite |
|---|---|---|
| ~~**7**~~ | ✅ **DONE.** Pure `Clover.Core`: cube value + ownership, take/drop, Crawford, `MatchSettings` v3. No deploy — nothing calls it. | Both risks were real and both were caught: the cube stayed OUT of `Canonical()` (Trap 1 closed), and Crawford is three states with `CrawfordDone` read first. |
| ~~**8**~~ | ✅ **DONE + DEPLOYED.** Migration, the three actions, both replayers, the snapshot, the money proof. | The risk nobody had listed was the biggest: a cube ply made a transcript **unrebuildable**, and the sweeper voids and refunds those. `OnClock` was the second. |
| ~~**9**~~ | ✅ **DONE + DEPLOYED + SWITCHED ON.** The rail, Roll-and-Double side by side, the exchange, Crawford, 22 locales. | Web-only. The 12 veto tokens live in two places and nothing forces them to agree — diffed by hand. |
| **10** | Edge, recovery, abuse windows, admin knobs. ⚠️ **The live money proof is NOT part of it — Phase 8 did it** (`supabase/probes/games_cube_money_proof.sql`). | `RecoverAsync` has never met a real cubed transcript. And a 15-point match **outlives every timing window the section has** — `daily_stake_cap_sun`, `abuse_timeout_limit` 3/24 h, `abandon_matched_seconds` 300, `challenge_expiry_seconds` 900, `queue_timeout_seconds` 120. Say what each means for a long match rather than discovering it. |

Also still open, and deliberately not phases here:
- **A provably-fair opening roll.** Each game's opener is drawn with `RandomNumberGenerator` and
  recorded in the transcript — game one always was. Making it derive from the commitment must cover
  **every** game at once, shifts which index the first real roll uses, and has to be taught to both
  replayers. Its own change, with its own fixtures.
- **Ramin's own E2E of the cube.** 7–9 have landed and the cube is switched on, so this is now
  simply waiting on him playing a cubed match.

---

## Phase 7 — Cube: engine + rules ✅

Pure `Clover.Core`, no I/O. **Done 2026-07-29. Not deployed, and deliberately: nothing calls it.**
Same posture as Phase 2 — the code is on the box's next deploy, not on a restart of its own.

**What shipped**

| File | What it is |
|---|---|
| `Clover.Core/Games/Backgammon/BackgammonCube.cs` | **new** — the cube: value, owner, the pending offer, legality, take/drop, canonical text |
| `…/Backgammon/BackgammonMatchScore.cs` | `CrawfordDone` + `CrawfordStage` + `IsCrawfordGame`; `Award` spends Crawford, `Resume` reads the column |
| `Games/MatchSettings.cs` | **v3** appends `Cube`; `CubeEnabledFrom` reads `games_settings.match.cube` |
| `tests/…/BackgammonCubeTests.cs` | **new** — 51 tests. Suite: **907 green** |

`BackgammonCube` is immutable and **cannot be constructed in an invalid state**: one private
constructor checks every invariant, so "a cube at 3", "a cube at 8 owned by nobody", "a cube at 1 that
somebody owns" and "an offer B could not have made" are refused at the door rather than wherever
someone remembered to look. `Resume(value, owner, offer)` is the untrusted entry point — the three
columns, read back — and it throws `FormatException`, which is the unreadable-match path the platform
already has, never a repaired cube.

**Legality is a REASON, not a boolean.** `MayDouble` returns a `CubeVeto`
(`Disabled`, `SingleGame`, `MatchOver`, `GameOver`, `DecisionPending`, `CrawfordGame`, `NotOnRoll`,
`AlreadyRolled`, `NotYourCube`, `AtCeiling`) so Phase 9 can disable the affordance *with an
explanation* rather than hiding it. The check order is deliberate: match-level reasons first, because
those hold for a whole game and are what a disabled button should say — during Crawford **both**
players are told it is the Crawford game, rather than the one waiting being told it is not their turn.

**The three decisions inside this phase, each of which could have gone quietly wrong:**

- **A dropped double scores the value BEFORE the double.** A dropped 2 is worth 2, not 4. This is the
  classic cube bug and it hands out points nobody played for; `Double()` therefore does not change the
  value at all, it only records who offered — which makes the drop arithmetic true by construction
  rather than by an adjustment someone can forget.
- **Crawford is three states, not two** (`CrawfordStage.Inactive` / `Armed` / `Spent`), and the stage
  reads `CrawfordDone` **first**. The naive order — "is anybody one point short?" before "has the free
  game been played?" — arms a SECOND Crawford game in the very common position where the trailer later
  reaches match point too, handing the leader a free game the rules do not give them. That case is
  `Crawford_never_arms_twice_however_the_score_moves_afterwards`.
- **Crawford is spent by the game played under it**, read off the score *before* the points land
  (`Award`). Setting the flag when the score first reaches match point instead would spend Crawford on
  the game that armed it, and the free game would never be played at all.

**Verification.** 51 tests, and then **mutation-tested**, because a test written after the code proves
nothing until it has failed: reversing the Crawford check order, scoring a drop at the doubled value,
and making the settings reader version-strict failed exactly 7 tests, all of them the intended ones,
and no others. One thing that mutation testing corrected on the spot: the v1/v2 settings-blob test
does **not** police the "appended, never inserted" rule — System.Text.Json binds a record's
constructor parameters BY NAME, so reordering them is invisible to it. What it does police is a reader
that starts refusing old versions (which would silently revert a 250 bp rake to 0). The comment now
says that instead of the flattering version.

**Done when** — met: the cube is fully playable in unit tests, and `git status` shows nothing outside
`Clover.Core` and its test project.

---

## Phase 8 — Cube: server + transcript ✅

**Done and DEPLOYED 2026-07-29.** Migration applied by hand to production; api, worker and web
deployed. The cube is **switched off** and has **no UI**, so nothing changed for anybody playing.

**What shipped**

| Where | What |
|---|---|
| `supabase/migrations/20260729190000_…p8_cube.sql` | 4 columns + `kind` CHECK gains `double`/`take`/`drop`; no grants |
| `GameMatchService` | `DoubleAsync` / `TakeAsync` / `DropAsync`, the cube on every write path, `OnClock` |
| `MatchSnapshot` | `CubeView` + the transient `LastGame` |
| `GameHub` | `Double` / `Take` / `Drop` |
| `BackgammonReplay` + `backgammon-verify.ts` | both read cube plies and **recompute the multiplier** |
| `supabase/probes/games_cube_money_proof.sql` | the live money proof, mutation-tested |
| webapp | the interstitial reads `lastGame`; 2 keys × 22 locales |

**The four decisions worth carrying forward:**

1. 🩸 **A cube ply would have VOIDED A LIVE STAKED MATCH**, and this was found by asking rather than by
   testing. `BackgammonReplay.Rebuild` refuses an unknown ply kind — correctly — and an unrebuildable
   transcript is what the recovery sweeper voids and refunds. So the very first `double` ever written
   would have made that match unrecoverable. **The replayers had to be taught in the same change as the
   server that can write one**, which is the same ordering gate Phase 3 discovered between 4 and 6.
2. 🩸 **While a double is pending, the ANSWERER is on the clock, not the side on roll.** `state.Turn`
   still names the doubler — their turn is not over, and they will roll if it is taken — so every
   clock question had to move to a single `OnClock(state, cube)`: the mutation guard, `FlagTimeoutAsync`,
   `ListRunningDeadlinesAsync` (which now selects `cube_offer` for this one reason), `ArmGraceAsync`,
   the snapshot's clock projection and the table's `clockFor`. Half-applying it would flag the player
   who was waiting.
3. **A double freezes the board.** Roll, move and undo are refused while an offer stands
   (`allowWhileDoubling`), and `CanRoll` is false in the snapshot. Otherwise the doubler could roll
   while the answer was still being decided, and the answer would be about a position that had changed.
   Take, drop and both resignations are the exceptions — giving up is never something to be locked out of.
4. **The `game_end` cube is a claim both replayers CHECK.** Each recomputes the multiplier from the
   `double`/`take` plies before it and refuses a transcript whose claimed cube they do not support.
   Believing that one field would have made a doubled score asserted rather than verified — and it is
   the field that multiplies every other number in the payload.

**🚨 The money proof, run on production and mutation-tested.** Two staked matches, identical stakes and
rake: one an ordinary 1-point game, one a 5-point match at a **cube of 8 won by a gammon — 16 points**.
Both booked stake 100 TRX each, rake 10 TRX, payout 190 TRX, and **four identical `game_ledger` rows**;
`game_settlement_audit()` returned nothing for either. Mutating the probe to stake the cubed match at
2× — a money-multiplying cube, the thing this initiative refused — failed it with
`THE CUBE MOVED THE MONEY … 190000000 vs 380000000`. The probe is in the repo and rolls itself back.

**🩸 The cross-language contract earned its keep again.** `games-verify-check.mjs` caught a real bug in
this phase's own work: the cube was reset at a game boundary in C# and **not** in TypeScript, so the
public verifier would have carried game one's multiplier into game two and called honest matches
invalid. Found by the twin, not by review.

**Tests:** 918 xUnit (11 new replay cases) + 87 verifier checks (9 new), `tsc` clean, `next build` clean.

**Done when** — met, except the half that is Phase 9: a cube action is transcribed, both replayers
recompute it, the interstitial names the result by its kind, and the ledger is provably unmoved.
Nothing renders the cube yet, which is why it also ships switched off.

---

### What it looked like before (the original Phase 8 brief, kept for the reasoning)

Migration: `game_moves.kind` CHECK gains `double`, `take`, `drop` (**Trap 4**); `game_matches` gains
`cube_value`, `cube_owner`, **`cube_offer`** and `crawford_done` (**Trap 2** — and per Phase 0's
finding ①, these get **no grant**: the browser reads neither table).

⚠️ **`cube_offer` is the column this list was missing**, established by Phase 7. A pending double is
durable state — both players may reconnect while it sits on the table — and it must not go in the
state blob, because keeping the blob at `Version = 1` is what keeps Trap 1 closed.
`BackgammonCube.Resume(cube_value, cube_owner, cube_offer)` reads all three back and refuses a
combination no legal sequence of doubles could have produced; `.OwnerToken` / `.OfferToken` write
them. Defaults: `cube_value` **1**, the other two **null**, `crawford_done` **false** — which is what
every row already means, so this migration is inert like Phase 1's.

Endpoints for the three actions
through `MutateAsync`, so they are clocked, transcribed and broadcast like any other action — a cube
decision spends the offerer's turn time, and the answerer's clock runs while they think. Notifications
and realtime. `MatchSnapshot` gains the cube.

🚨 **The money does not move.** Part of this phase is a probe that plays a staked match through a
cube to 8 and shows `game_ledger` holds `stake` per player and nothing else — mutation-tested
(**Trap 9**).

**Also in this phase — Phase 5's debt comes due.** The between-games panel names the result from the
POINTS; the moment a double can be played, a 2-point win stops meaning "gammon". `MatchSnapshot` must
send the **kind** (`BackgammonGame.Result`) and the **cube** alongside the points. Both are already in
scope where the game is finished — this is a plumbing change, not a design one.

**Done when** a cube action appears in the transcript, both clients see it, the interstitial names the
result from the kind rather than the arithmetic, and the ledger is provably unmoved by it.

---

## Phase 9 — Cube: the UI ✅

**Done and DEPLOYED 2026-07-29. WEB-ONLY — 2 source files and 22 locale files; the server, the worker
and the wallet were not rebuilt or restarted.** And the cube was **switched ON** in `games_settings`
at the end of it, which Phase 8 said must not happen until this phase existed.

| Piece | What it does |
|---|---|
| `CubeChip` | the cube on the rail — **its POSITION is the information**: low = yours, high = theirs, centred = nobody's |
| `bgx-floatrow` | Roll and Double **side by side**, because you double *before* you roll — the same moment |
| the Double button | disabled **with a reason**, never merely missing; the reason is the server's `veto` token |
| `CubeOfferPanel` | the exchange: the answerer gets Take/Drop, the doubler gets "waiting" — both get *something* |
| the Crawford tag | beside the score, because otherwise its only sign is a button that will not press |
| result card | the cube of the last game, **only when it was turned** |

**The decisions worth keeping:**

- **The cube's position carries the ownership, not a label.** A real cube sits in front of whoever
  owns it and in the middle when nobody does; that is the part a player reads without looking. A
  labelled row of text would have been easier and would have thrown the whole idiom away. The chip
  flips with the board (`.rot`), so "low is mine" stays true from either seat.
- **Roll and Double share one row.** They are the same decision — you double *before* you roll — so
  putting them anywhere but side by side would make one of them look like the answer. The row is what
  is centred now; a match without a cube renders a single button in it and looks exactly as it did
  before, which is what let this replace the old absolutely-positioned Roll safely.
- **Disabled with a reason.** `cube.veto.*` in 22 languages, keyed off the server's token. The client
  **never recomputes legality** — `canDoubleA`/`canDoubleB` come from the engine. ⚠️ Those 12 tokens
  exist in two places (`VetoToken` in C#, `games.cube.veto` in the locale files) and nothing forces
  them to agree; they were diffed by hand, and a renamed token degrades to `veto.unavailable` rather
  than crashing.
- **The offer panel dims the board, and the between-games panel does not.** Opposite choices for a
  reason: the board really is frozen during a cube decision — the server refuses everything else — so
  a board that still looked playable would be inviting a click that can only fail.
- **The hint line puts the cube above whose turn it is.** "It is their turn" is true and useless while
  a double is on the table.

**Verified:** `tsc` clean, `next build` clean, the i18n gate green at 1628 keys, and the compiled CSS
found in `.next/static/chunks/*.css` **next to an existing sibling rule** — the check that stops a
"missing" grep from being believed (route CSS is code-split; it is not in `static/css/`).
⚠️ **The in-app browser pane would not open the page**, so the layout was checked by rendering the
real CSS block standalone rather than by driving the live table. **Ramin's own play is the E2E.**

**Done when** — met: a match can be doubled, taken and dropped entirely from the UI, on desktop and on
mobile (the ≤720px block moves the cube in and shrinks both buttons).

---

## Phase 10 — Edge, recovery, abuse, admin ✅

**Done 2026-07-29.** ⚠️ The money proof was NOT redone — Phase 8 did it, on production and
mutation-tested (`supabase/probes/games_cube_money_proof.sql`). Re-run it if the escrow path changes.

🚨 **This was the first phase whose bugs could cost a REAL match**, because the cube is switched on in
production. Everything before it was inert, off, or unreachable when it shipped. **It found one, and
it was in the one clock path Phase 8 did not touch** — see §2.

### 1. Recovery against a cubed transcript — proved on production ✅

**A real cubed match was planted on the live box, corrupted, and rebuilt by the production recovery
sweeper.** Nobody had done this: Phase 8 unit-tested the three ply kinds, but no cubed transcript had
ever been through `GameRecoverySweeper` on a running server.

`supabase/probes/games_cube_recovery_proof.sql` plants **two** free (`stake_sun = 0`) matches carrying
the **same** 27-ply transcript — two games, `double`/`take`/`double`/`drop`, a `game_end` at a cube of
2, a `game_start`, and a second game still in flight at a cube of 2 owned by A — and differing in one
column. Both states are corrupted the realistic way, `{"v": 2, …}`: a blob written by a build that
bumped the version, which is exactly what `ListUnreadableAsync` looks for.

The transcript is not hand-written. `supabase/probes/games_cube_recovery_gen.cs` is a .NET 10
file-based app that **references `Clover.Core` and plays the match through the real engine**, so every
`state_hash_after` and every `{"play": …}` is the byte the server itself would have written. It asserts
the replay before emitting anything, and mutation-tests itself four ways (unknown kind · forged
`game_end.cube` · a take by the doubler · a double while one is pending) — all four refused.

What production did, from `pm2 logs clover-api`:

```
Games: match …c10a has unreadable state — not being clocked
Games: match …c10b has unreadable state — not being clocked
Games: match …c10a rebuilt from its transcript (26 plies replayed)
Games: match …c10b rebuild REFUSED — the transcript scores 0–2 but the row says 0–1
```

- **…c10a rebuilt.** `state` went from `v2` to `v1`, the position was reproduced, `recovered_at` set —
  and **`cube_value = 2`, `cube_owner = 'a'` came through untouched**, which is the claim `RecoverAsync`
  makes by deliberately not rewriting them.
- **…c10b was refused, and deliberately NOT voided.** `score_mismatch` is not `unrebuildable`, so the
  sweeper leaves it for a human — the right verdict, because restoring a position while the score
  behind it is disputed hands the settlement a number nobody can justify. This is the mutation test:
  **a recovery that "worked" on both would not be checking the score at all.**
- 🔑 **An unreadable match is not clocked, and that is load-bearing.** `ListRunningDeadlinesAsync`
  skips it, so the clock sweeper cannot flag a match the recovery sweeper has not repaired yet.

Cleaned up with `games_cube_recovery_cleanup.sql`, which refuses to run if any `game_ledger` row exists
against either id. **Run it promptly**: the refused match logs "not being clocked" every minute for as
long as it exists, and a probe that keeps talking is one somebody will mistake for an incident.

🩸 **Not proved, and named rather than glossed:** the TypeScript verifier's `drop` branch exists
(`backgammon-verify.ts:415`) but `games-verify-check.mjs` never exercises it — its cubed case is
double+take only. The C# side covers drop (`BackgammonReplayTests`, and the probe above), so the risk
is one-sided drift in the public verifier. **A drop-ended fixture in the .mjs harness is the follow-up.**

### 1b. 🩸🩸 THE WORSE BUG — Phase 9 made the table unopenable, and `npm run lint` knew

Found by Ramin the moment he pressed **Go back to it**: the page died to
*"This page couldn't load"*. Not a Phase 10 regression — **Phase 9's**, live for hours, and it broke
**every** entry into the table, not just that button.

`PlayBackgammonClient` returns early twice — `if (!snapshot)` (the lobby) and `if (!seat)`. Phase 9
wrote `cubeAction`'s `useMemo` **below** them, beside the markup that consumes it. So a lobby render
called N hooks and the first table render called N+1, and React threw *"Rendered more hooks than
during the previous render"* straight into the error boundary. `cubeAction` was the **only** hook in
the file below those returns.

🎯 **The lesson is the gate, not the hook.** Phase 9 verified itself with `tsc`, `next build`, the i18n
key gate and a CSS-in-bundle grep — and **none of those run ESLint**. `next build` does not lint in
Next 16. The project already owned the rule that catches this exactly:

```
666:22  error  React Hook "useMemo" is called conditionally. React Hooks must be called in the exact
               same order in every component render. Did you accidentally call a React Hook after an
               early return?   react-hooks/rules-of-hooks
```

**`npm run lint` is not optional on a phase that touches a component.** A clean `tsc` says nothing
about hook order, and a clean `next build` says nothing at all about it. After the fix:
`react-hooks/rules-of-hooks` = **0 across the whole webapp**.

⚠️ **Nothing above the early returns may be conditional, and nothing below them may be a hook.**
`cubeAction` now sits with the other memos and recomputes `live` itself, because reaching for the
`live` defined in the table body is precisely what dragged it down there.

### 2. 🩸 THE BUG — the clock sweeper watched the wrong seat during a double

`MatchClockSweeper.DeadlineOf` computed the deadline from **`snapshot.Turn`** — the side on roll. With
a double on the table the side on roll is the DOUBLER; the one whose clock is running is the
**ANSWERER**. Fixed to `snapshot.Cube?.Answerer ?? snapshot.Turn`, with
`MatchClockDeadlineTests` (4 cases, mutation-tested: reverting the fix fails exactly 2 of them).

**Why Phase 8 missed it, and the lesson.** Phase 8 routed the mutation guard, `FlagTimeoutAsync`,
`ListRunningDeadlinesAsync`, `ArmGraceAsync` and the snapshot through one `OnClock(state, cube)`. This
sweeper reads a **`MatchSnapshot`, not the state** — so it never mentioned `state.Turn` and a grep for
the thing being fixed could not find it. 🔑 **"Everything that asks whose clock it is" includes the
code that asks a projection.**

Both directions cost something real, which is why the test asserts both:

| the doubler's reserve is… | what happens |
|---|---|
| **smaller** than the answerer's | the cached deadline is already past ⇒ the sweeper flags, the DB correctly refuses, `Observe` re-registers the same past deadline, and the two repeat **every 500 ms** for as long as the double sits unanswered |
| **larger** than the answerer's | the answerer is **never flagged on their own clock** — they get their opponent's bank as extra thinking time, on a staked match. `ResyncAsync` cannot correct it: it uses `TryAdd`, which only fills gaps |

The second is the expensive one: a player could sit on an unanswered double well past their own flag.

### 3. Disconnect and reconnect across a game boundary ✅ — kept as it is, and here is why

**`GraceUsed` stays carried across `NextGameAsync`.** The answer is written down rather than assumed:

- The reserve **refills** each game; the grace floor does **not**. That asymmetry is the design, and it
  is right: the reserve is what a long match needs, and a fresh reserve every game is already the
  generous half of the pair.
- `CanArmGrace` fires only when the dropped player is **on the clock** *and* their reserve is already
  under the trigger (15 s of 120 s). In a 15-point match that means they have burned nearly a whole
  reserve **in that game**. Per-game grace would therefore not be a free half-minute fifteen times —
  but it would be fifteen chances at one, and there is no evidence yet that one is too few.
- 🔑 **The boundary itself needs no grace.** There is no between-games state on the server —
  `NextGameAsync` deals the next board in the same transaction that closed the last one — so a socket
  dropping "between games" is dropping into a game with a **full** reserve, and `CanArmGrace` correctly
  refuses. The moment the panel shows is a client-side announcement, not a server state.
- ✅ **A drop while a double is pending arms for the ANSWERER.** `ArmGraceAsync` already asks
  `OnClock(state, CubeOf(row))`, so the seat with something to lose is the seat protected. Checked in
  code, not assumed.
- ✅ **The between-games panel blocks nothing.** `.bgx-gameend` is `pointer-events: none` with only the
  card clickable, and it self-dismisses after 5.2 s. That matters more than it looks: the next game's
  clock is **already running** while it is on screen, and on the `speed` preset 5.2 s is over half a
  per-move budget. Phase 5 got this right; Phase 10 confirms it because the cost of it being wrong
  changed when matches got longer.

**If it ever needs revisiting**, the number to change is `GraceUsed`'s carry in `NextGameAsync` — and
the evidence to look for first is matches where a player flagged with `graceUsed` already true.

### 4. The timing windows, against a long match ✅ — read from code, not from the seed

**None of the five can touch a match that is being played.** That is the headline, and it is a fact
about `expire_stale_game_matches`, not a hope:

| knob | default | what it actually bounds | a 15-point match |
|---|---|---|---|
| `challenge_expiry_seconds` | 900 | `status = 'open_challenge'` only, by `created_at` | **untouched.** Bounds how long an *unaccepted invitation* waits, which is the same question at 1 point and at 15 |
| `abandon_matched_seconds` | 300 | `status = 'matched'` only, by `updated_at` | **untouched.** Both statuses are provably stake-free — the escrow is locked in the transaction that deals the board — and the function's `NOT EXISTS (… game_ledger …)` refuses to touch one that somehow is not |
| `queue_timeout_seconds` | 120 | **nothing reads it.** Dead config, and `/admin` deliberately does not surface it | irrelevant: `quick` takes no length and is always `match_to = 1`, so a long match can never be in the queue |
| `abuse_timeout_limit` | 3 / 24 h | STAKED matches lost on time, counted by query | **one strike per match, not per game** — a flag ends the MATCH (`FinishAsync`, no points awarded). A 15-pointer is one row in `game_staked_timeout_count`, exactly like a 1-pointer. If anything it is *harder* to accrue three, since each takes longer |
| `daily_stake_cap_sun` | 2000 TRX | per user per 24 h, read **live at creation** and never snapshotted | counts the stake **once, when the match is created**, not per game. A long match therefore consumes the cap no faster — but it **holds** that stake for far longer, so the cap now behaves more like a concurrency limit than a daily volume limit. That is a product judgement, not a bug: nothing in it can be reached by playing more games |

🔑 **What a long match actually changes is duration of the HOLD, not the arithmetic of any window.**
The one thing that ends a running match is the clock, and the clock is per-turn — so wall-clock length
is bounded by the players, not by any of the five. That is why the bug worth finding in this phase was
in the clock sweeper and not in these.

### 5. Admin knobs ✅

`/admin/games` gained a **Match play & the doubling cube** panel, above the clock and deliberately not
inside it: the clock retunes a match, these two decide what a match *is*.

- **Match lengths** are the ladder as toggle chips, not a free list — a length nobody can express in
  the UI is a length nobody can mistype into production. **1 is always on and cannot be turned off**
  (both readers add it back regardless, so a switch that appeared to remove it would be a lie), and
  anything already configured outside the ladder is shown so saving cannot silently drop it.
- The normalisation is a **third** implementation of one allow-list (`MatchSettings.MatchLengthsFrom`
  in C#, the `match_lengths` CTE in SQL, `matchLengthsOf` in `lib/admin/games.ts`) and is written to
  match them field for field. The WRITE side is stricter on purpose: the readers are forgiving because
  they run on every lobby load and must not take the section down over a typo; `checkLengths` can
  return a sentence instead, so it does.
- **The cube toggle says what it does and what it does not.** The panel states outright that it is
  snapshotted per match, that turning it off is **not a rollback**, and how many matches are running
  right now that will finish under the old setting.
- It rides on the existing `game.save_settings` rather than a fourth action — "the rules the next match
  is played under" is one decision for an approver — but the approval description and the audit line
  **name the cube in words** instead of leaving `cubeEnabled` in a comma-separated key list.

**Done when** — met: a cubed match survived a forced recovery on production, the grace and timing
answers are written down above, the admin panel can set both knobs, and one real bug was found and
fixed. **Ramin's own E2E on the deployed site is the remaining check.**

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
- **A provably-fair opening roll** (follow-up, raised by Phase 3). Today the side that opens each game
  is drawn with `RandomNumberGenerator` and recorded in the transcript — game one has always worked
  this way. Deriving it from the commitment instead would make the opening as provable as the dice,
  but it must be done for **every** game at once, it shifts which roll index the first real roll uses,
  and both replayers have to be taught. Its own change, with its own fixtures.
- **Play vs AI, join by short code, rematch** — still the follow-ups listed in the lobby plan.
