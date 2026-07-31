# Backgammon tournaments — creator-hosted — plan & status tracker

Let a **creator host a backgammon tournament** the same way a creator hosts a lottery: a buy-in,
a prize pool, a provably-fair draw, and a public page where anyone — player or stranger — can watch
the field narrow from the first round to the final and verify that nothing was rigged. Same brand
promise as everything else on MY CLOVER: **provably fair, transparent, verifiable**.

Planned and approved by Ramin **2026-07-31**. **Phases 0, 0b, 1 and 2 are built and deployed**; the
next session begins at **Phase 3**.

**Workflow (strict):** phase-by-phase; at the end of EACH phase → update `.lotto_context.md` +
`README.md` → commit → **wait for Ramin's approval before the next phase**. Ramin tests himself and
ONLY once DEPLOYED — never end a phase asking him to test. Deploys follow
`docs/…` runbook conventions (build + `pm2 reload` are ONE step; `npx eslint app lib` before every
webapp deploy).

> ## 📍 STATUS — 2026-07-31
>
> **✅ Phases 0–2 DEPLOYED — the surface is DARK.** A creator can host, publish, take registrations,
> seal (commit + anchor) and draw a provably-fair bracket; anyone can recompute it at
> `/verify/tournament/[id]` with no account. **No engine and no money**: nothing PLAYS a round (P3)
> and `max_buy_in_sun` is 0 (P4). Admins see it; nobody else does yet.
>
> Migrations `…p0_schema.sql`, `…p0b_byes.sql`, `…p1_settings.sql`, proven by the probes in
> `supabase/probes/` (42/42, 12/12, 17/17 + a two-connection capacity race, 17/17 for the draw) —
> all mutation-tested. Cross-language: `npm run tournament:verify-check` (61/61).
>
> **To open it for testing:**
> ```sql
> update public.platform_settings
>    set value = jsonb_set(value, '{tournaments,enabled}', 'true'::jsonb, true)
>  where key = 'games_settings';
> ```
>
> **Next step: Phase 3** (the engine: TournamentSweeper, pre-matched rounds, presence window,
> walkovers, round advance — the part that actually PLAYS the bracket). Start at
> **[▶ Handoff — where Phase 3 begins](#-handoff--where-phase-3-begins)** below.

---

## 🗂 What exists today — the inventory

Everything below is **built, deployed and verified** unless the line says otherwise. A new session
should not have to rediscover any of it.

### Database (applied by hand to the self-hosted stack; nothing tracks migrations — see the runbook)

| Migration | What it did |
|---|---|
| `20260731120000_games_tournaments_p0_schema.sql` | `game_tournaments`, `game_tournament_entries`, `game_tournament_matches`; five tournament kinds on `game_ledger` (+ its `match_id` made nullable, `tournament_id` added, unique index rebuilt); grants, RLS, `game_tournaments_guard()` terms lock |
| `20260731140000_games_tournaments_p0b_byes.sql` | the `bye` node status + `bye_shape` / `played_shape` constraints |
| `20260731160000_games_tournaments_p1_settings.sql` | `games_settings.tournaments` — the allow-lists and the two safety switches |

Live state at handoff: **0 tournaments, 0 entries, 0 bracket nodes**; `tournaments.enabled = false`,
`max_buy_in_sun = 0`.

### Backend (`backend-dotnet`)

| File | Role |
|---|---|
| `Clover.Core/Games/TournamentSettings.cs` | the allow-lists (capacities, prize splits, fees, windows), the ladder, `BracketSizeFor` |
| `Clover.Core/Games/TournamentDraw.cs` | 🔒 the provably-fair derivation. **Pure. Mirrored in TypeScript — never change one side alone** |
| `Clover.Api/Services/TournamentService.cs` | create / publish / register / withdraw / cancel / read |
| `Clover.Api/Services/TournamentDrawService.cs` | seal / draw / the public proof |
| `Clover.Api/Controllers/TournamentsController.cs` | all ten routes |

**Routes** (all under `/api/v1/games/tournaments`): `GET /` · `GET /options` · `GET /{idOrCode}` ·
`GET /{id}/entries` · `GET /{id}/verify` *(anonymous)* · `POST /` · `POST /{id}/open` ·
`POST /{id}/seal` · `POST /{id}/draw` · `POST /{id}/register` · `POST /{id}/withdraw` ·
`POST /{id}/cancel`.

### Webapp

`/play/backgammon/tournaments` (list + host form) · `/play/backgammon/tournaments/[id]` (detail,
register/withdraw, publish/seal/draw/cancel) · `/verify/tournament/[id]` (public, no login) ·
`lib/games/tournaments.ts` (client) · `lib/games/tournament-verify.ts` (🔒 the mirror).

### The checks, and what each one is for

| Command / file | Proves |
|---|---|
| `dotnet test …ContractTests` (**984**) | the engine, the allow-lists, the draw arithmetic |
| `npm run tournament:verify-check` (**61**) | C# and TypeScript derive the **same** bracket, against one shared fixture file |
| `npm run tournament:live-e2e` (**20**) | the deployed endpoint's JSON **keys** match what the browser verifier reads |
| `supabase/probes/games_tournaments_p0_schema.sql` (42) | the schema's constraints, mutation-tested |
| `supabase/probes/games_tournaments_p0b_byes.sql` (12) | bye shapes + the bye arithmetic over every field size |
| `supabase/probes/games_tournaments_p1_service_sql.sql` (17) | the service's own SQL against the real schema |
| `supabase/probes/games_tournaments_p1_capacity_race.sh` | 🩸 the last seat cannot be sold twice — **two live connections**, `--mutant` to see it fail |
| `supabase/probes/games_tournaments_p2_draw_sql.sql` (17) | seal → draw → proof, including the seed-reveal gate |

---

## ▶ Handoff — where Phase 3 begins

**Phase 3 is the engine: the part that PLAYS the bracket.** Everything before it produces a drawn
tree that then sits there. Nothing about the money, the draw or the schema needs revisiting.

### What P3 has to build

1. **A `TournamentSweeper`** — a sibling of `MatchClockSweeper` / `GameSettlementSweeper`
   (`Clover.Api/Games/`), registered the same way in `Program.cs`. It advances every tournament on a
   timer: seal at the registration deadline → draw once the beacon block is final → create round-1
   matches → walkovers when a presence window expires → build the next round when a round is
   terminal → finish. **Seal and draw already exist as service methods** (`TournamentDrawService`)
   and are idempotent by status; the sweeper only has to call them on a clock instead of a button.
2. **Creating the `game_matches` row for a bracket node** — with `stake_sun = 0`, the node's frozen
   `match_to`, the tournament's `speed` and `cube_enabled`, both players, status `matched`. Then
   write its id into `game_tournament_matches.match_id` and move the node to `ready`.
3. **The presence window** — Type A gives a pairing ~5 minutes to show up; a no-show is a
   **walkover** (`status = 'walkover'`, `walkover_reason` set). ⚠️ Not a `bye` — see the correction
   above; the two statuses exist precisely so the bracket page can tell them apart.
4. **Round advance** — when every node in round *r* is terminal (`finished` | `walkover` | `bye`),
   write each winner into round *r+1*: node (r, s) feeds (r+1, s/2), **even slot → `player_a`, odd
   slot → `player_b`**. The draw already does exactly this for byes; reuse the rule, do not re-derive
   it.
5. **A "your next match" card** on the tournament page, and the final flipping the tournament to
   `finished` with `placement` written on the entries.

### What P3 must NOT do

- **Do not touch the table, the rules engine, the clock or the settlement path.** A tournament match
  is an ordinary free match; if P3 needs a change there, something has gone wrong with the plan.
- **Do not re-derive a pairing.** `TournamentDraw` owns that, and it is under a cross-language
  contract. P3 reads `game_tournament_matches`.
- **Do not open the surface.** `tournaments.enabled` stays false until the engine can carry a
  tournament from registration to a champion.

### Live gotchas P3 will meet

- 🩸 **One seat per player, platform-wide — and it will refuse to create a tournament match.**
  Verified in `GameMatchService`: *"You are already at a table in {game}. Finish or leave that match
  first."* So a player sitting in a casual game when their round-1 pairing is created cannot be
  seated. **This is the first real design question of P3** and it has to be answered deliberately —
  candidates: hold the node at `ready` and retry (a tournament should not evict someone mid-game),
  refuse to enter a tournament while at a table, or start the presence window only once both players
  are free. Whatever is chosen, the clock must not start against a player the server would not seat.
- 🩸 **`game_tournament_matches` is `REPLICA IDENTITY default (PK only)` — checked, not assumed.**
  A `postgres_changes` subscription filtered by `tournament_id` will silently drop every UPDATE until
  it is `FULL`. The bracket page (P5) is the consumer, but the migration is cheap and belongs to
  whichever phase first subscribes.
- ⚠️ `MatchClockSweeper` already forfeits an abandoned match. A tournament match that forfeits must
  produce a bracket walkover, not a stuck node — the sweeper has to notice `game_matches` reaching a
  terminal state and reflect it upward.
- ⚠️ The worker process reads `DOTNET_ENVIRONMENT`, not `ASPNETCORE_ENVIRONMENT`.

---

## ✅ The undersubscribed field — DECIDED: byes

Two lines of the original plan could not both be true, because single elimination needs a
power-of-two field: *"undersubscribed → cancel + full refund **(no byes)**"* and *"cancel below
`min_players`"*. So what happens when 13 people pay into a 16-slot bracket with `min_players` 8?
Ramin asked for the standard answer on 2026-07-31. **It is byes**, and the reasoning is worth keeping
because it is the same test every future format question should be put through.

| | Rule | Why not |
|---|---|---|
| (a) | Run only on a **full field** (`min_players = capacity`) | On a platform this young almost every early tournament dies at 15/16 and refunds a field that wanted to play |
| (b) | **Shrink** the bracket to the largest power of two ≤ entries, refund the surplus | Refuses people *after* taking their money, and scales the wrong way — a 31-entry field turns 15 payers away |
| **(c)** ✅ | **Byes**, assigned by the provably-fair draw | Nobody who paid is turned away. This is what every real tournament does |

The usual objection to a bye — whoever hands them out can steer the bracket — does not apply here:
the byes fall out of the **same commit-reveal + future-TRON-block permutation** as the pairings, so
neither the creator nor the platform can choose who gets one and a stranger can recompute every one.
That is stronger than the real world, where byes go to top seeds by a committee's ranking.

**The rule, for P3 to implement:**

```
N = entries `confirmed` at registration close
N < min_players  ⇒  cancel + full refund          (unchanged — the target-lottery shape)
otherwise  bracket_size B = the SMALLEST power of two ≥ N     (never the largest ≤ N)
           byes = B − N, placed in round 1, one per slot, chosen by the fair permutation
```

Two properties that are provable rather than hoped for, checked for **every field size from 4 to
1024**:

- **`B − N < B/2` always.** B is the smallest power of two ≥ N, so N > B/2. Byes are therefore always
  fewer than the round-1 slots, which means **no round-1 node is ever empty** — every node has at
  least one real player and there are no phantom matches. The tightest case is N = 513: 511 byes into
  512 slots, i.e. exactly one real round-1 match, which is precisely the standard "play-in round"
  shape arrived at by arithmetic rather than by a special case.
- **Nobody who paid is ever turned away.**

> ### 🩸 Correction (Phase 2): two byes CAN meet in round 2
>
> The Phase 0b migration's header, this section as originally written, and a test name all claimed
> that *"two byes can never meet in round 2"*. **That is false**, and it was an overreach from the
> true statement above — "every bye gets its own round-1 slot" does not imply "no two of those slots
> feed the same round-2 node".
>
> The counterexample: **11 players in a 16 bracket**. Byes go to seeds 1–5, and the nodes holding
> seeds 4 and 5 are adjacent, so their winners meet in round 2 with neither having played. Phase 2's
> live probe reproduced it on the box's own 10-user field: **2 round-2 nodes where two byes meet**.
>
> This is ordinary — every real tournament with a small field does it — and Phase 3 needs no special
> handling for it. It is written down because a comment claiming a guarantee that does not hold is
> worse than no comment: somebody eventually relies on it. Pinned as
> `TournamentDrawTests.TwoByesCanMeetInRoundTwo` so it cannot be un-learned. The applied migration's
> comment is left as-is (never edit an applied migration); `TournamentDraw.FirstRound` carries the
> correction where the code is.

🚨 **A bye is not a walkover.** A walkover is "both players were known and one did not show"; a bye is
"there was never an opponent". Same outcome, opposite facts, and only one of them is somebody's
fault. They are separate statuses on `game_tournament_matches` and must stay that way.

*Seeding note for later:* the world standard gives byes to the **top seeds**. MY CLOVER has no rating
system, so the draw is uniform and so are the byes — the fairest thing available without ratings, and
the only one that stays verifiable. Revisit if ratings ever ship.

---

## The one idea everything hangs on

**Tournament matches carry no stake (`stake_sun = 0`). The money lives only at the edges:**

1. **Entry (buy-in)** — a real on-chain payment at registration, exactly like buying a lottery
   ticket, counted only on **confirmation finality** (never on broadcast — see
   `docs/ticket-confirming-lifecycle.md`).
2. **Prizes** — paid from the games wallet at the end with the **pending + retry** machinery the
   draw-fee payouts already use.

Everything in between — dice, clocks, forfeits, the cube, recovery, disputes — is the existing
match engine, unchanged. No per-match escrow, no holds spanning days, no new settlement math inside
a match. A cancelled/undersubscribed tournament refunds exactly like a target-based lottery refunds.

## What is reused as-is (none of this is touched)

| Piece | Where |
|---|---|
| Server-authoritative rules — illegal moves impossible | `Clover.Core/Games/Backgammon/BackgammonRules.cs` |
| Provably-fair dice: commit-reveal + future TRON block anchor | games P4 migration + `BackgammonFairness.cs` |
| Match to N points, doubling cube, Crawford | match-play initiative (all 11 phases live) |
| Clocks; **only the clock takes a game away**; reserve → forfeit | games P6 + `MatchClockSweeper` |
| `void_game_match` / `award_game_match` — the ONE settlement path | games P6 migration |
| Dispute queue + admin adjudication + approval workflow | games P6 + admin panel |
| One seat per player, platform-wide | match-play initiative |
| Replay viewer + public match verify page | games P7–P9 |
| Creator gating (only creators may host) | Creator Access initiative |
| On-chain entry with finality + refund machine | lottery ticket lifecycle |
| Payout pending + retry | draw-fee payout retry-fix |

## Grounding in the real world (researched 2026-07-31)

- Live tournament standard (WBGF/USBGF/UKBGF): clock reserve **2 min × match length + 12 s
  delay/move**; early rounds 7–11 pts, big events start 13–15 and add 2 pts per round; a festival
  runs 3–5 days with 32–128 players.
- Online, two established modes: **one-sitting real-time events** (an afternoon, short matches,
  16–64 players) and **deadline-per-round events** (USBGF Online Tournament Series: 2 weeks per
  round, Rapid 5 days; miss the window → walkover). Large fields are ALWAYS run as deadline rounds —
  nobody plays 1000 players in one sitting.

## Product shape — two tournament types, chosen at creation

**Type A — Live (one-sitting).** Capacity 8/16/32/64, rounds back-to-back with a short break,
matches 1–5 pts on the existing speed presets. Whole event ≈ 1–3 hours. **This is the launch type.**

**Type B — Scheduled (deadline rounds).** Capacity up to 256/512/1024. Creator picks a round window
(12 h / 24 h / 48 h). Each pairing gets a default start time inside the window; the two players may
agree on an earlier one. No-show or expired window = walkover via the existing clock — no new
adjudication logic. A 1024 field at 24 h/round ≈ 10 days. Ships **after** the live type, on the same
schema (`tournament_type` + deadline columns exist from Phase 0).

**Format:** single elimination first (Swiss / double-elim later on the same skeleton). Match length
ladder per round — early rounds short (3–5), semifinal 7, final 7–11 — mirroring the worldwide
"longer as you go deeper" custom.

### Defaults Ramin approved implicitly — all three are now BUILT as described

1. **The creator cannot play in their own tournament** — the draw is provably fair, but perceived
   trust matters as much as actual trust.
2. **Below `min_players` at the registration deadline → cancel + full refund** — exactly the
   target-based-lottery refund shape. ✅ *Refined 2026-07-31:* the original "(no byes)" is **reversed**
   — above `min_players` the field always plays and a non-power-of-two count is filled out with byes
   from the provably-fair draw. See *The undersubscribed field* above; nobody who paid is ever turned
   away.
3. **Creator fee** — a percentage of entries, capped, locked at creation, like the lottery's
   per-lottery fee split. Platform rake alongside it, also locked at creation.

## Anti-cheat layers

1. **Dice** — already provably fair per match.
2. **Moves** — server-authoritative; the client only proposes.
3. **The bracket draw itself is provably fair** — the same commit-reveal + future-TRON-block
   mechanism the dice use, so neither the creator nor the platform can steer pairings, and a public
   verify page (Live-Glass-Draw style) lets a stranger recompute the seeding.
4. **Creator excluded from their own event** (default #1 above).
5. **Multi-accounting** — one platform-wide seat already; one entry per user per tournament;
   same-IP/device pairs get **flagged to admin** (never auto-blocked).
6. **Collusion / bots** — full transcripts + replays already exist; a later phase adds a
   move-quality + timing report feeding the adjudication queue. Stated honestly: perfect bot
   detection is unsolved everywhere; deterrence = entry cost + public transcripts + adjudication.

## Schema sketch (Phase 0 makes this concrete)

- **`game_tournaments`** — creator, game, title/cover, `tournament_type` (`live`|`scheduled`),
  status (`draft` → `registration` → `drawing` → `running` → `finished` / `cancelled`),
  `buy_in_sun`, capacity, `min_players`, network, match-length ladder (jsonb), cube on/off, speed
  preset, registration window, `starts_at`, round window (Type B), prize split (jsonb, locked),
  creator-fee/rake bps (locked), draw commit/reveal + beacon columns, `prize_pool_sun`.
- **`game_tournament_entries`** — tournament, user, status
  (`pending_payment` → `confirmed` / `refunded`; then `eliminated` / `winner` / `runner_up`…),
  payment tx ref, seed position (written by the draw).
- **`game_tournament_matches`** — tournament, round, slot, → `game_matches.id`, walkover flag.
  Bracket topology is derivable from (round, slot); matches are created **pre-matched** with both
  players and `stake_sun = 0`.
- **`game_ledger`** gains entry kinds: `tournament_entry`, `tournament_prize`,
  `tournament_refund`, `tournament_creator_fee`, `tournament_rake` — games money stays separate
  from lottery money in accounting.
- **Grants:** the standing recipe — **REVOKE FIRST**, then column-scoped GRANT; RLS for public
  reads only; draw secret column service-role-only like `server_seed`.

## Engine

A **TournamentSweeper** (sibling of `MatchClockSweeper` / `GameSettlementSweeper`) advances every
tournament state: close registration (or cancel+refund below `min_players`) → execute the draw →
create round-1 matches as `matched` → presence window (Type A ~5 min; Type B the round window) →
walkovers via the clock → when a round's matches are all terminal, build the next round → final
settles → payouts. Players play on the existing table at `/play/backgammon/...` — **zero table
changes**.

## Phases — FINAL

- **P0 — Schema. ✅ DONE, applied to the live DB, inert.** The three tables + the five ledger kinds +
  grants/RLS, `tournament_type` and deadline columns from day one. Status CHECKs, indexes, comments.
  Three judgement calls worth carrying forward:
  - **Payment state and tournament progress are two columns, not one.** The sketch ran
    `pending_payment → confirmed → eliminated | winner` through a single `status`; written that way,
    knocking a paid player out erases the record that they paid. `status` is now the money lifecycle
    alone (`pending_payment → confirming → confirmed | refunded | withdrawn`, the lottery ticket's
    names) and `placement` / `eliminated_in_round` carry progress.
  - **"Locked at creation" is enforced, not described.** `game_tournaments_guard()` freezes the
    advertised terms — buy-in, fees, split, capacity, type, clock, ladder — the moment a tournament
    leaves `draft`, and refuses a prize split that does not sum to exactly 10000 bps.
  - **The `game_ledger` unique index had to be rebuilt.** It was
    `UNIQUE (match_id, kind, user_id) NULLS NOT DISTINCT`; with `match_id` NULL on every tournament
    row it would have read one user's buy-in in two different tournaments as the same entry and
    refused the second — permanently, and looking like a duplicate payment. It now carries both
    subjects. This is mutation-tested in the probe (restore the old index ⇒ the check goes red).
- **P0b — Byes. ✅ DONE, applied, still inert.** `20260731140000_games_tournaments_p0b_byes.sql` adds
  the `bye` status and pins the shape of every node: a bye is one player and no opponent, and
  anything played (or walked over) has two. See *The undersubscribed field* for the decision.

### Both networks, always

A tournament stores its `network` and the terms lock freezes it at creation, exactly like a match.
The platform network switch (`platform_settings.current_network`) only decides what a **new**
tournament defaults to — it never moves an in-flight one's money, and testnet and mainnet
tournaments coexist without either being aware of the other. So the current testnet setting is just
where the platform is standing today; nothing in this initiative needs revisiting when it moves to
mainnet.
- **P1 — Create, register, refund. ✅ DONE + DEPLOYED, dark.** Creator-only creation form, public
  tournament pages at `/play/backgammon/tournaments[/id]`, registration under a row lock, withdraw,
  and cancel-with-release. `TournamentService` + `TournamentsController` + `TournamentSettings`.
  - 🚨 **The money gate is a SETTING, not an `if`.** `games_settings.tournaments.max_buy_in_sun` is
    **0**, and the API refuses any buy-in above it. Expressing "money may not enter a system that
    cannot pay it out" as an operator-visible ceiling means P4 lifts one row rather than hunting a
    condition in C#, and nobody deletes it in a refactor without knowing what it was.
  - 🚨 **The surface ships DARK** (`tournaments.enabled = false`, admins bypass). P1 has no engine,
    so a filled bracket would sit there; opening it before P3 would advertise a race with no track.
  - **Every term is an allow-list, including the prize split.** A creator sends the NAME `top_3`,
    never basis points — the same discipline the clock and the match length already follow, applied
    to the one term that divides other people's money. A split may pay at most **half** the field:
    paying someone knocked out in round one is a partial refund with extra steps.
  - 🩸 **Registration is decided under `SELECT … FOR UPDATE` on the tournament row.** Count-then-insert
    lets two simultaneous registrations both read 15-of-16 and both take the last seat. Proven with
    two live connections (`games_tournaments_p1_capacity_race.sh`): with the lock, B dies on
    `lock timeout … while locking tuple in relation "game_tournaments"`; with `--mutant` (lock
    removed) **both take the same seat and a 4-seat bracket ends up with 5 players**.
  - **Withdraw DELETES an entry that never cost anything** (so the player can change their mind
    twice — the unique index would otherwise block re-entry) and never touches one that did. The
    condition is written as "nothing was ever paid", not "the tournament is free", so it stays
    correct in P4.
  - 🔬 **`TournamentSettingsTests` carries its own control, and the control is the point.** The
    migration seeds exactly the values `TournamentSettings.Defaults` holds — deliberately, so an
    unconfigured platform behaves like a configured one — which means a reader that silently fell
    back to the defaults would pass a test that just asserts the production blob's values. It was
    verified: with `FromPlatform` mutated to always return `Defaults`,
    `ReadsTheLiveProductionBlob` stayed **green** and only
    `TheBlobIsActuallyRead_NotSilentlyFallenBackFrom` — which mutates a value away from the default
    and requires the change back — went red. Keep that test when editing this file.
- **P2 — Provably-fair bracket draw + verify. ✅ DONE + DEPLOYED, still dark.** `TournamentDraw`
  (pure, in Core) + `TournamentDrawService` + `POST seal` / `POST draw` / `GET verify` + the public
  page at `/verify/tournament/[id]`.
  - **Seal and draw are separate calls, and that separation IS the mechanism.** Seal publishes
    `SHA256(seed)` and a hash of the field, and commits to a TRON height **not yet produced**. Draw
    refuses until that block is final and says so. Doing both at once would let the platform generate
    a thousand seeds, look at the bracket each produces, and keep the friendliest.
  - **The draw re-derives the entries hash before seeding and refuses if the field moved** since the
    seal. A commitment nothing checks is decoration.
  - 🔒 **Golden vectors are a cross-language CONTRACT.** `webapp/lib/games/tournament-fixtures.json`
    is generated from the C# and **both** sides are held to it — `TournamentFixtureTests` and
    `npm run tournament:verify-check` (61 checks). A golden generated per language only proves each
    equals itself. The check includes a mutation: swap two players in the proof and the *bracket*
    check must go red while the *commitment* check stays green.
  - **The seed is revealed by the QUERY, not by a branch**:
    `case when t.drawn_at is not null then t.server_seed end`. Before the draw the value is not
    selected at all, so no code path exists that could be edited into leaking a sealed bracket.
  - Byes advance into round 2 at draw time — a bye's winner is known the moment the bracket exists,
    and leaving it to the engine would render an incomplete tree for no reason.
  - 🎯 **`npm run tournament:live-e2e` closes the last gap.** The fixtures prove both languages derive
    the same bracket; the contract tests prove the C# does. Neither proves the thing *in between* —
    that the JSON the API actually serves carries the KEYS the browser verifier reads. A renamed
    field there fails silently and renders "does not check out" over an honest draw, which is the
    worst failure this feature has. So the script writes a real drawn tournament to the live DB, asks
    the deployed endpoint for its proof, runs `verifyTournamentDraw` on exactly that response, and
    deletes everything. 20/20 at 8 players (no byes) and at 5 (three byes) — including that a SEALED
    tournament's endpoint publishes the commitment and **not** the seed.
- **P3 — Tournament engine, live type end-to-end.** TournamentSweeper, pre-matched rounds,
  presence window, walkovers, round advance, match-length ladder, "your next match" card. Free
  live tournaments fully playable start → champion.
- **P4 — Prize settlement.** Payouts pending+retry from the games wallet, creator fee + rake per
  the locked split, ledger rows, admin visibility. Flip paid tournaments ON.
- **P5 — The public live bracket page.** `/tournaments/[id]`, no login: the tree from first round
  to final, one column per round, live scores (`score_a`/`score_b`), status colours
  (upcoming / 🔴 live / finished / walkover), realtime (⚠️ REPLICA IDENTITY FULL for filtered
  subs), round selector + player search + "highlight this player's path" for big fields,
  mobile-first, links to finished-match replays and the draw verify page. SEO (JSON-LD event, the
  two public-page Next traps respected) + 22 locales.
- **P6 — Scheduled (deadline) type.** Round windows, default match times, mutual-agreement
  rescheduling inside the window, reminders/notifications, walkover at window expiry. Capacities
  to 1024.
- **P7 — Polish & fair-play.** Notification suite, i18n sweep, same-IP/device flags for admin,
  move-quality + timing report into the adjudication queue; **stretch:** live read-only board
  spectating for bracket viewers (replay board fed by the live state stream — leaks nothing the
  players don't already see; `server_seed` stays hidden until terminal).

## Traps this initiative must respect (from the project's scar tissue)

- Book entries on **finality**, never broadcast; make every money mutation assert that it mutated.
- Write the claim row **before** the side effect on every payment path.
- New tables: **REVOKE first**, then column-scoped grants; new functions: revoke EXECUTE from
  `anon, authenticated`.
- Filtered realtime UPDATE subs need **REPLICA IDENTITY FULL**.
- `pm2 reload` does not refresh an open tab; a silent `.subscribe()` dies forever.
- `npx eslint app lib` before every webapp deploy; `next build` + `pm2 reload` are one step.
- Authed play routes live under **`/play/…`**; public marketing under `/games`; new public pages
  hit the two Next traps recorded in the SEO initiative.
- Dark pages in `(dashboard)` need `useDarkDashboard()`.
- The dev box must never probe the rollback-only cloud stack — the live DB is
  `db.myclover.win` (self-hosted).
