# Backgammon tournaments — creator-hosted — plan & status tracker

Let a **creator host a backgammon tournament** the same way a creator hosts a lottery: a buy-in,
a prize pool, a provably-fair draw, and a public page where anyone — player or stranger — can watch
the field narrow from the first round to the final and verify that nothing was rigged. Same brand
promise as everything else on MY CLOVER: **provably fair, transparent, verifiable**.

Planned and approved by Ramin **2026-07-31**. **Phase 0 is applied**; the next session begins at
**Phase 1**.

**Workflow (strict):** phase-by-phase; at the end of EACH phase → update `.lotto_context.md` +
`README.md` → commit → **wait for Ramin's approval before the next phase**. Ramin tests himself and
ONLY once DEPLOYED — never end a phase asking him to test. Deploys follow
`docs/…` runbook conventions (build + `pm2 reload` are ONE step; `npx eslint app lib` before every
webapp deploy).

> ## 📍 STATUS — 2026-07-31
>
> **✅ Phase 0 (schema) APPLIED to the live DB — inert.** `game_tournaments`,
> `game_tournament_entries` and `game_tournament_matches` exist; `game_ledger` takes the five
> tournament kinds. Nothing reads any of it: no route, no UI, no engine, no money.
> Migration `supabase/migrations/20260731120000_games_tournaments_p0_schema.sql`, proven by
> `supabase/probes/games_tournaments_p0_schema.sql` (42/42, mutation-tested).
>
> **Next step: Phase 1** (create / register / refund). ⚠️ Phase 1 must first answer the one open
> product question Phase 0 deliberately left open — see *The undersubscribed field* below.

---

## ⚠️ The undersubscribed field — the one thing Phase 0 would not decide for you

Two lines of this plan cannot both be true as written, so Phase 0 built a schema that supports every
answer and left the choice to Ramin rather than freezing one in a CHECK constraint:

- *"Undersubscribed at the registration deadline → cancel + full refund **(no byes)**"*, and
- the sweeper *"close registration (or cancel+refund **below `min_players`**)"*.

Single elimination needs a power-of-two field. So what happens when 13 people pay into a 16-slot
bracket whose `min_players` is 8 — more than the minimum, not a bracket?

| | Rule | Cost |
|---|---|---|
| **(a)** | It only runs on a **full field**: `min_players = capacity`. Below it, everyone is refunded. | Simplest and cleanest; a 15/16 tournament never happens. |
| **(b)** | The bracket **shrinks** to the largest power of two ≤ confirmed entries; the entries the fair permutation places last are refunded in full. | Runs more often, but it cuts players who paid. Verifiable — the same provably-fair draw decides who is cut — yet still a refusal after payment. |
| **(c)** | **Byes**, assigned by the same provably-fair draw. | The real-world answer everywhere; contradicts "no byes" but nobody is turned away. |

The schema is neutral: `capacity` and `bracket_size` are separate columns, both power-of-two, and
`min_players` is only bounded by `4 ≤ min_players ≤ capacity`. **Phase 1 picks one and writes it
here.**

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

### Defaults Ramin approved implicitly (may still override before P1)

1. **The creator cannot play in their own tournament** — the draw is provably fair, but perceived
   trust matters as much as actual trust.
2. **Undersubscribed at the registration deadline → cancel + full refund** (no byes). Clean, and it
   is exactly the target-based-lottery refund shape.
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
- **P1 — Create, register, refund.** Creator-only creation dialog (mirrors the lottery form),
  basic tournament page (public read), on-chain buy-in with finality, cancellation + auto-refund
  machine. ⚠️ Until P4 deploys, the creation UI allows **free tournaments only** (`buy_in = 0`) —
  money may not enter a system that cannot yet pay it out.
- **P2 — Provably-fair bracket draw + verify.** Commit published at registration close, seeding
  derived from server seed + future TRON block hash, public verify page that recomputes it.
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
