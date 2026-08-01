# Paid tournament entry — a purchase, a receipt, and an honest refund

**Plan & status tracker.** Written 2026-08-01, decisions taken by Ramin the same day.
**🏁 ALL FOUR PHASES BUILT AND DEPLOYED (2026-08-01). The planned scope is COMPLETE.**

**🩸 AND THEN THE FIRST REAL PAID ENTRY RAN, AND FOUND TWO MONEY BUGS NEITHER PHASE HAD.** Read
[§ What the first live entry found](#-what-the-first-live-entry-found-2026-08-01) before touching any
of this. Both are fixed and deployed; the stranded entry is repaired.

Make entering a paid tournament feel like buying a lottery ticket. The money already moves exactly
the way a ticket's does; what a player never sees is that it moved. They press a button, watch a
spinner, and are left with nothing to keep and no way back to the transaction on-chain.

---

## ▶ START HERE

### The money, as it actually works — verified, not assumed

This was the open question and it is now settled. Read from `TournamentMoneyService` and confirmed
against the live chain on 2026-08-01:

```
player's wallet  ──── real on-chain transfer ────▶  backgammon_wallet  ────▶  prize
                                                    (TCL1XQG8AJ…2LFmDU        ────▶  host fee
                                                     on tron_nile)            ────▶  refund
```

**The coin LEAVES the player's wallet.** It is not held, blocked or reserved. `backgammon_wallet` is
the same wallet that already holds match stakes in transit and accrues match rake, which is why
`game_wallet_accounting()` had to learn about tournaments in Phase 4 — the treasury sweep may only
move what that wallet does not owe.

Proof: all four real `tournament_prize` payouts on the live database have
`from_address = backgammon_wallet`, real hashes, status `completed`.

**Three consequences that decide this whole plan:**
1. A refund is a **second real transfer back**, not the release of a hold. It deserves everything a
   lottery refund gets: a notification, a clickable transaction, and its own receipt.
2. A receipt is **meaningful** — it is proof of a payment that happened, not of an intention.
3. A free entry has **no transaction at all**, so there is nothing to receipt.

**One subtlety worth keeping:** the entry row is written `pending_payment` first, and that status
deliberately holds **no seat**. Only once the coin has actually gone does it become `confirming`, and
`confirming` does hold a seat. So a payment that never happens cannot occupy a place in the field.

### Ramin's decisions — treat these as settled

| Question | Decision |
|---|---|
| Free entry | **No receipt.** No money moved, so there is nothing to prove. A plain confirmation — "you are in, here is your seed" — is the honest equivalent. |
| Refund | **Exactly like the lottery.** A notification, a transaction the player can click in their wallet, and a receipt of its own. |
| The seat number | **Show seats HELD** (confirming + confirmed) — the number the capacity gate actually decides on — with a quiet second line naming any payments still confirming. |

### What already exists, and must not be rebuilt

| Thing | State |
|---|---|
| Charging the buy-in, on-chain, to the game wallet | ✅ `ChargeEntryAsync` |
| `transactions` row `tx_type='tournament_entry'` | ✅ inserted `pending`, then `confirming` with `tx_hash` |
| Entry lifecycle `pending_payment → confirming → confirmed` | ✅ |
| Booked on **finality**, never on broadcast | ✅ the reconciler + `ConfirmAsync` |
| A failed payment deletes the entry | ✅ |
| Refund **notification** naming the right kind | ✅ fixed in tournaments Phase 7 — `AnnouncePayoutAsync` reads `game_ledger.kind` |
| Network follows the platform switch | ✅ verified |
| A creator can set a buy-in | ✅ shipped 2026-08-01 |

**What is missing is the seeing, not the paying.**

---

## 🩸 What the first live entry found (2026-08-01)

Ramin entered a paid tournament for real: 10 TRX left his wallet, TronScan confirmed it, and the site
sat on a spinner for two minutes. He reported the spinner. **The spinner was the least of it.**

### 1. The LOTTERY reconciler was eating tournament buy-ins

`DrawService.ReconcileConfirmingPayoutsAsync` claims every `confirming` transaction except the types
it is explicitly told to skip. Tournaments Phase 4 minted `tournament_entry` and `tournament_prize`
and **never added them to that list**. So at 18:45:21 the lottery reconciler confirmed a backgammon
buy-in, ran none of its own branches — neither type is a prize or a fee — logged
`Payout confirmed on-chain: tournament_entry` and moved on.

`TournamentMoneyService.ReconcileAsync` looks for `status = 'confirming'`, so it never saw the row
again. Consequences, all silent:

- the entry stayed `confirming` **forever** — the player never entered the field;
- **no `game_ledger` row**, so 10 TRX sat in the game wallet with nothing recording it was owed;
- no notification;
- and the same race would have swallowed every **prize, host fee and refund confirmation**. Phase 4
  "verified the refund notification" — it proved the *lookup* reads the ledger, but never that
  anything reaches it. **It did not.**

🎯 The rule was already written, in a comment, directly above the line that broke it: *"a money path
gets exactly one owner."* A comment cannot fail a build. **`ReconcilerOwnershipTests`** now reads both
reconcilers' real SQL and fails if a type is claimed twice — mutation-checked both ways.

> ⚠️ **A new `tx_type` belongs in `DrawService`'s exclusion list in the same commit that starts
> writing it.** This is the second time (Games Phase 5 was the first).

### 2. The treasury sweep would have taken the field's stakes

`game_wallet_accounting()` counts tournament money as owed only once it has been **booked out** as a
prize, host fee or refund. A tournament still taking entries has booked nothing — so the field's
collected buy-ins read as the platform's own revenue. Auto-sweep is **ON**, threshold **50 TRX**, and
the live tournament is 8 seats × 10 TRX = **80 TRX**. The sweep would have moved the players' stakes
to cold storage before a single prize was paid, and settlement would then have tried to pay out of an
emptied wallet.

Fixed by `supabase/migrations/20260803090000_sweep_gate_counts_collected_buyins.sql`: the gate adds
`Σ(entry) − Σ(prize + host fee + rake + refund)` per tournament, floored at zero. That is the whole
collected amount before settlement and exactly zero after it, so it never overlaps the existing term
and the platform's rake still sweeps. Proved on the live DB: **10 TRX owed where the old gate said
0**, and after a simulated settlement only the unsent prize is owed.

### The repair

Rehearsed in a rolled-back transaction, then applied: the entry is `confirmed`, its `game_ledger` row
written with the real on-chain confirmation time, nothing else touched. `stranded = 0`.

### And the two things he actually reported — both real

- **The Pay button was invisible until hover.** The modal `createPortal`s to `document.body`, outside
  `.tn` where the `--t-*` tokens are declared, so `tn-btn-primary`'s `background` was invalid at
  computed-value time and fell back to near-transparent while its *literal* near-black text stayed.
  Only the `:hover` rule used a literal colour, which is why it appeared on hover. Measured: label-vs-
  fill contrast **14 outside, 154 inside**. The tokens are now declared on the portal roots too.
- **The two-minute wait.** Finality is 19 confirmations (~65 s measured) and this product will not
  book money before it, so *that* cannot honestly be shortened. But the **receipt does not depend on
  finality**: a broadcast transaction with a hash is already a recorded fact. The document is now
  handed over the instant `register()` returns, stamped **PENDING**, and the poll keeps running behind
  it so the stamp upgrades to CONFIRMED in place.

---

## 🩸 The three traps this plan exists to respect

**1. ~~`tx_type` cannot tell a refund from a prize.~~ ✅ CLOSED 2026-08-01.** *(It still cannot — but
nothing reads it for the kind any more.)*
The ledger has three kinds — `tournament_prize`, `tournament_creator_fee`, `tournament_refund` — but
all three leave as `tx_type = 'tournament_prize'`. The **notification** layer was fixed in Phase 7 to
read the kind from the ledger. **The wallet transactions page was not**: it labels rows with
`txLabel(tx.type)`, so a refund is shown to the player as a prize. Any receipt reading `tx_type`
would inherit the same lie. **The kind comes from the ledger. Always.**
→ Phase 1 served the kind (`GET /games/tournaments/my-transactions`, and `entry.payouts`); **Phase 4
fixed the label, the DIRECTION and the CSV sign.** The page had been worse than mislabelled: with no
`TX_META` entry, every tournament payout was drawn as money leaving and exported as a negative.

**2. A failed payment DELETES the entry row.**
`delete … where transaction_id = @txId and status = 'confirming'`. A status poll keyed on the entry
will stop finding it, and that is not an error: **entry gone + failed transaction = "the payment did
not go through"**, a complete answer. A client that reads 404 as a bug shows a spinner forever.

**3. ~~Two different seat counts are live right now.~~ ✅ CLOSED 2026-08-01.**
The capacity gate counts `status in ('confirming','confirmed')`; `entries_confirmed` counted
`'confirmed'` alone, so with one payment in flight the page read 6 / 8 while the gate already saw 7
taken — and at the boundary a player looking at a free seat was told the tournament was full. Phase 1
shipped `entries_held` and `entries_paying`; **Phase 2 switched every seat reader onto them** (the
table below). Field, bracket and money questions keep `entries_confirmed`, which is what `SealAsync`
counts.

---

## The phases

| Phase | What it is | Ships | Depends on |
|---|---|---|---|
| **1** | ✅ **The truth the client is missing** — the entry, its transaction, the payout kind, the seat count | api | — |
| **2** | ✅ **The purchase** — a modal that shows the money moving | web | 1 |
| **3** | ✅ **The receipt** — the document, for an entry and for a refund | web | 1, 2 |
| **4** | ✅ **Where the receipt lives** — the wallet history and the tournament page | web + a small api read | 3 |

Phase by phase. At the end of each: `.lotto_context.md`, `README.md`, a commit — then Ramin's
approval before the next. He tests only once DEPLOYED.

---

## Phase 1 — the truth the client is missing ✅ SHIPPED 2026-08-01

**Shipped:** `Clover.Api` only. No migration — the schema already held everything.

### What Phase 2 can now call

| Surface | Shape |
|---|---|
| `viewer.entry` on every tournament payload | the object below, or JSON `null` for a non-entrant / logged-out visitor |
| `GET /games/tournaments/{id}/entry` | the same object alone. **The poll target.** Signed-in only; `404` = no entry |
| `GET /games/tournaments/my-transactions` | the caller's tournament buy-ins AND payouts (widened in Phase 4), **keyed by `transaction_id`**, each carrying the LEDGER's kind |
| `entries_held` · `entries_paying` | beside the unchanged `entries_confirmed` |

```jsonc
"entry": {
  "id", "tournament_id", "status", "seed", "placement", "joined_at",
  "amount_sun",      // ← from the TRANSACTION. null on a free entry, and the key is still there.
  "transaction_id", "tx_hash", "tx_status", "network", "paid_at",
  "payouts": [ { "kind",        // ← game_ledger.kind: prize | creator_fee | refund
                 "amount_sun",  // owed, per the ledger
                 "sent_sun",    // what actually left, less the network fee reserve
                 "transaction_id", "tx_hash", "tx_status", "network", "booked_at", "paid_at" } ]
}
```

`sent_sun` was not in the plan and is here because the two genuinely differ: `PayOneAsync` sends the
booked amount **minus the chain's fee reserve**. A receipt that printed the ledger figure as the amount
received would be wrong by a fee, every time.

### 🩸 What Phase 1 found that the plan did not know

**1. `entries.refund_transaction_id` and `prize_transaction_id` are never written by anything.** They
are declared in the Phase 0 schema, carry foreign keys to `transactions`, and are granted to the
browser — and no code path in this repository sets either. They are the most convincing wrong answer
available to Phases 3 and 4: reading them reports "no refund" for every refund ever paid, silently.
**The ledger is the only source.** Guarded by a test and by the probe's mutant 6.5.

**2. The wallet page is worse than "shows a refund as a prize".** `TX_KEY` in
`components/wallet/TxIcon.tsx` has no entry for `tournament_entry` or `tournament_prize`, and
`txLabel` falls through to rendering the raw type string. So today a player sees the literal,
untranslated text **`tournament_prize`** on their buy-in refund. Phase 4 owes both halves: the right
kind *and* a translated label in 22 locales.

**3. The live paid tournament never took a single entry.** `939f9899…` (10 TRX) is **cancelled**, not
`registration`, and has **zero** entries; all 8 live entries belong to the free finished tournament.
`game_ledger` holds **zero** tournament rows. So the buy-in **charge** has still never executed
against a real wallet — which matters before mainnet, and is exactly what the tournaments tracker
already lists as owed.

### 1c — every reader of `entries_confirmed`, decided one at a time

The rule is not a preference; it is two lines of existing code. **`RegisterAsync` decides capacity on
`confirming + confirmed`; `SealAsync` builds the field from `confirmed` alone.** So:

| Question | Field | Why |
|---|---|---|
| How full is it — the bar, `n / capacity`, "is it full" | **`entries_held`** | it is literally what the gate refuses on |
| Is the field big enough — `min_players`, "needs n more", the seal confirmation | **`entries_confirmed`** | it is literally what the seal counts |
| Bracket size and byes | **`entries_confirmed`** | the draw is taken over confirmed entries |
| Collected so far, prize projection | **`entries_confirmed`** | unproven coin is not collected coin |
| Public JSON-LD `entriesConfirmed` | **`entries_confirmed`** | a payment in flight is not yet a participant |

Applied file by file:

| Reader | Line | Now shows |
|---|---|---|
| `lib/games/tournament-display.ts` `collected` | 35 | confirmed — money |
| `[locale]/tournaments/[id]/SsrTournamentHero.tsx` field | 44 | **held** |
| `[locale]/tournaments/[id]/PublicBracketClient.tsx` field | 190 | **held** |
| `[locale]/tournaments/[id]/page.tsx` JSON-LD | 95 | confirmed |
| `[locale]/tournaments/page.tsx` card field | 96 | **held** |
| `play/…/TournamentsClient.tsx` bar · field · seatsTaken | 331, 377, 406 | **held** |
| `play/…/TournamentsClient.tsx` byes · bracket · needsMore · collected | 332, 345, 409–413 | confirmed |
| `play/…/[id]/TournamentDetailClient.tsx` full · field · bar · seats | 226, 266, 421, 499 | **held** |
| `play/…/[id]/TournamentDetailClient.tsx` bracket · byes · collected · confirmSeal · needsMoreLong · inSoFar | 227–234, 359, 424, 468 | confirmed |
| `/admin` tournament inspector | — | untouched. It reads Supabase directly, counts `confirmed` itself, and already lists every entry with its status |

✅ **All of it applied in Phase 2**, which is the phase that ships web. It was deliberately not done
inside Phase 1: a webapp reading `entries_held` before this API was live would have rendered
`undefined / 8`.

### How Phase 1 was proved

- **`supabase/probes/games_tournament_entry_p1_service_sql.sql`** — 20/20 green on the live DB,
  everything rolled back, verified to have left nothing. The SQL in it was **dumped from the built
  assembly by reflection**, not retyped, so it is the projection Dapper actually sends.
- **It is built to be able to fail.** Three different numbers are available to get wrong —
  `t.buy_in_sun` = 10 TRX, `e.buy_in_sun` = 7 TRX, `tx.amount` = **4.2 TRX** — and the assertion is on
  4.2. The field is one confirmed and one confirming, so `entries_held` (2) and `entries_confirmed`
  (1) *cannot* be equal. A refund is booked against a transaction whose own `tx_type` says
  `tournament_prize`. Five mutants at the end assert each wrong query gives a wrong answer.
- **`TournamentEntryProjectionTests`** — 11 tests over the emitted SQL, mutation-tested three ways
  (amount from the buy-in, held collapsed onto confirmed, kind from `tx.type`); each mutant goes red.
- `dotnet test` **1103/1103**.

### The rules it was built to, kept because Phases 2–4 inherit them

- **`viewer.entry` is `left join`ed to its transaction, not `join`ed.** A free entry has no
  transaction and the object must still exist, or the client cannot tell "entered, paid nothing" from
  "not entered".
- ⚠️ **`amount_sun` comes from the TRANSACTION, never from a `buy_in_sun`.** What a tournament
  advertises and what this player was charged are two facts. They agree today; a receipt reading the
  advertised figure would keep agreeing right up until the day they diverge, and would then be a false
  document.
- **`404` on the entry route means "you have no entry", not a fault** — which is also how a reverted
  buy-in reads, because the entry row is deleted (trap 2). It is also the one read on the controller
  that is **not** behind the dark-surface gate: it is polled while a player's coin is in flight, and a
  surface flip mid-payment must not tell them their payment failed.
- **`entries_held`** = `status in ('confirming','confirmed')`, the number the gate decides on.
  **`entries_paying`** = `status = 'confirming'`, so a page can name the difference out loud rather
  than leave a number that moves for no visible reason. **`entries_confirmed` is unchanged.**
- ⚠️ **The payout kind comes from `game_ledger.kind`, never from `tx_type`** — all three payouts are
  written as `tournament_prize` and the transaction row genuinely cannot tell them apart.

---

## Phase 2 — the purchase ✅ SHIPPED 2026-08-01

**Shipped:** `webapp` only — zero backend files, so api/worker/wallet were not restarted.
`app/(dashboard)/play/backgammon/tournaments/TournamentEntryModal.tsx`.

### What Phase 3 drops into

The last step of the modal is a **confirmation, not a document** — deliberately. It shows the state,
the amount charged and the explorer link, and it is the seam `TournamentReceiptModal` replaces. The
modal already holds everything that receipt needs: `entry.amount_sun`, `tx_hash`, `network`,
`status`, and `entry.payouts` for the refund.

Two shapes worth reusing rather than re-deriving:
- **`resume`** — the modal takes an entry that is already paying and starts at the spinner instead of
  the review step. That is what makes the page's pending strip a live window rather than a dead end.
- **`requestOrNull`** in `lib/games/tournaments.ts` — resolves 404 to `null` once, in the client, so
  no caller ever parses an error message to work out whether an entry exists.

### 🩸 What Phase 2 found

**The modal could not be styled like the ticket's.** `BuyTicketModal` is built for the IVORY
dashboard and the tournaments section is dark; copying its surface colours would have put a bright
card on a near-black page. It follows `ConfirmDialog` instead — portal to `<body>`, the `tn-` tokens,
`.tem-*` classes in `tournaments.css`.

**A `<b>{a}/{b}</b>` does not appear in the served HTML as `<b>8/8</b>`.** React SSR separates
adjacent expressions with `<!-- -->`, so a deploy probe grepping `<b>[^<]*</b>` reports the number as
MISSING on a page that renders it perfectly. Two probes disagreed and the grep was the wrong one.

**The replica harness lied until it was given the app's own reset.** It first reported the card 2px
wider than the viewport at every phone width. The cause was `app/globals.css:37`'s
`* { box-sizing: border-box }`, which the harness did not load — proved by adding it and re-measuring,
not by assuming. *A harness that omits the global stylesheet measures a different product.*

### How Phase 2 was proved

- `tsc` clean · `eslint` clean on every touched file (the 16 remaining are a pre-existing `<a href>`
  on a line this phase never touched) · `i18n:check` green on **2002** keys · `next build` green.
- **Geometry at seven widths in a replica harness**: 16px gutters throughout, never wider than the
  viewport, the body scrolls and the header stays pinned on 320/360/375, capped at 440px above 472px.
- **Deploy markers with controls**: six new markers *n*/0 against the rollback backup, the two removed
  keys **47 → 0**, positive controls equal in both (`cfd-go-danger` 4/4, `tn-meter-fill` 7/7),
  negative control 0/0. `tn-btn-primary` moved 9 → 10 and that has a cause: the new modal uses it, so
  it appears in one more bundle.
- **The seat-count fix, live**: the public list serves `<b>8/8</b>` and `<b>0/8</b>` from
  `entries_held`, matching the API's `held=8` / `held=0` exactly, with a negative control finding
  nothing.

### The original spec

Modelled on `components/lottery/BuyTicketModal.tsx`.

**Paid tournaments only.** A free entry stays one press with a light confirmation — a purchase flow
with no purchase in it is ceremony.

Three steps, the first lighter than a ticket's because nothing is chosen — the terms are frozen:

1. **Review** — what you are entering, what it costs, what the field plays for, and the one thing a
   player must be told before paying: **below the minimum the tournament cancels and you are refunded
   in full.**
2. **Processing** — press, then poll `GET …/entry` every 1.5–2 s for up to 180 s. Reveal the explorer
   link the moment `tx_hash` appears. Map the states honestly:
   - `pending_payment` → working
   - `confirming` → **on-chain, settling** (the money has left; this is not "maybe")
   - `confirmed` → done
   - **entry gone** → the payment did not go through (trap 2)
3. **Receipt** — Phase 3.

**Copy two postures from the ticket modal:**
- **Closing mid-payment cancels nothing.** The coin is already moving; the modal is a window onto it.
  `BuyTicketModal` handles this with `paidRef` — and the tournament page must then show the pending
  state, so a player who closed the window is not lost.
- **Running out of poll window is not an error.** The ticket opens the same receipt with a PENDING
  pill. Do that.

---

## Phase 3 — the receipt ✅ SHIPPED 2026-08-01

**Shipped:** `webapp` only. `TournamentReceiptModal.tsx` — SVG → PNG / print / QR, the
`TicketReceiptModal` mould.

### What it is

One exported mapping, `entryReceipt` / `refundReceipt`, is **the only place a tournament and an entry
become a receipt** — two mappings would let the printed document and the page disagree about
somebody's money. `entryReceipt` returns **null for a free entry**: nothing moved, so there is
nothing to prove.

**The refund prints three numbers, because three things are true**: what arrived (9.10), what was
booked back (10.00) and the network fee between them (0.90). The ledger says what was owed; the chain
says what landed; a document printing the first as the second is wrong by a fee every time. It is
stamped **REFUNDED**, never CONFIRMED — those are opposite outcomes and one must not reassure about
the other.

### ⚠️ Reachability was pulled forward from Phase 4 — deliberately, and only this much

A refund receipt openable only *during a purchase that had already ended* is a document nobody could
ever see. So the tournament page now opens both, for as long as the entry exists. **The rest of
Phase 4 is untouched**: the wallet history, the `TX_KEY` label fix and the notification check.

### 🩸 What Phase 3 found

**The refund promise was printed inside the QR panel.** It was drawn at `footY - 44`, and `footY` is
already `panelBottom + 34` — so the line landed 10px above the panel's bottom edge, straight through
`Receipt ID: MC-T-…`, on **every entry receipt that has a hash**, which is every real one. Found by
reading the arithmetic, confirmed by putting the bug back and watching the overlap check go red on
both entry variants. Anything drawn between the panel and the footer must **advance** `footY`, never
be offset backwards from it.

### How Phase 3 was proved

`buildReceiptSVG` is **exported** so the document can be rendered and read outside a browser session
that needs auth — the page it opens from is behind login, and a printed receipt whose only proof is
"it compiled" is a document nobody has read. Four variants (entry confirmed / entry pending / entry
with no hash yet / refund) were rendered to SVG and measured in a browser for:

- text painted outside the paper — **none**
- overlapping text pairs above 30% of the smaller box — **none**
- the promise line intersecting the QR panel — **below it**, and the mutant proves the check bites
- what the paper actually SAYS about the money, read back off the rendered text: entry `10.00 TRX`
  stamped CONFIRMED/PENDING; refund `9.10` + `10.00` + `0.90`, self-consistent, stamped REFUNDED

`tsc` clean · `eslint` clean · `i18n:check` **2004** · `next build` green. Deploy: seven markers
*n*/0, three positive controls equal (4/4 each), negative control 0/0, file count unchanged.

### The original spec

**The entry receipt carries:**
- The tournament — title, host, format, field size, clock, the final's match length
- The money — **the amount charged**, from the transaction
- The chain — network label, `tx_hash`, and a QR to
  `explorerTxUrl(hash, networkFromDbValue(tx.network))`
- The player — username, and their **seed once the draw has happened** (null before it)
- The state — CONFIRMED, or a PENDING pill while `confirming`. Never a claim of finality that has not
  happened.

**The refund receipt** is the same document restamped **REFUNDED**, carrying the refund's own
transaction and hash. Its kind comes from the ledger (trap 1).

🎯 **A receipt is a document, so every figure on it must be a fact that was recorded — never one this
component computed.** The prize projection belongs on the tournament page, where it is visibly a
projection. A saved receipt saying "you are playing for 72.8 TRX" becomes a false statement the
moment the field comes in smaller.

---

## Phase 4 — where the receipt lives ✅ SHIPPED 2026-08-01

**Shipped:** `webapp` + one widened api read. api/worker restarted **before** the web reload, because
the webapp calls the renamed route.

### 🩸 The live bug was worse than "a refund reads as a prize"

Both tournament types were **absent from `TX_META`**, so they fell through to the unknown-type
default `{ positive: false }`. A player's tournament **prize, host fee and refund were every one of
them drawn as money LEAVING** — red, minus sign, raw untranslated `tournament_prize` where a label
should be — **and exported to CSV as a NEGATIVE number.** Their own accounting file said a credit was
a debit.

This is the identical scar `TxIcon.tsx` already carried for `game_payout`, and the note there had
already written down the lesson: *a ledger that renders an unknown type as a loss is worse than one
that renders it as nothing.* The table now states what is true of all three tournament payouts —
money IN — so a surface that cannot know the kind is never WRONG, only less specific.

### What the route grew, and why

A `tournament_entry` transaction **names its tournament nowhere** — not a column, not its note — so
the wallet history had no way to open the receipt for the row a player is most likely to click.
`GET /games/tournaments/payouts` therefore became **`GET /games/tournaments/my-transactions`** and
returns `{ entries, payouts }`, both keyed by `transaction_id`. It had no consumers yet, so the
rename cost nothing. Both halves carry only enough to IDENTIFY the tournament; the document is then
built through `entryReceipt`/`refundReceipt`, the same mapping the tournament page uses.

**A prize and a host fee open the ordinary on-chain wallet receipt**, because this initiative built
no document for those, and a page pretending one exists would be the same class of lie the phase
exists to remove.

### 🩸 And the receipt could not have opened from the wallet page at all

Its `.trc-*` styles lived in `tournaments.css`, which only the tournament pages import — so the same
component would have rendered completely unstyled anywhere else. It now owns `receipt.css` (its own
keyframes, buttons and close control) and imports it itself. **It must never depend on
`tournaments.css` again.**

### 🔬 On this controller, 401-vs-404 DOES discriminate

The standing scar says a 401 proves nothing about whether a route exists. On `TournamentsController`
it does, and the reason is worth keeping: the catch-all `{idOrCode}` is `[AllowAnonymous]`, so an
unmatched path **falls through to it and answers 404**. A literal route that requires auth answers
**401**. Measured after the deploy: `my-transactions` **401**, `options` (known authed literal)
**401**, `payouts` **404**, `nope-nope` (control) **404**. The rename is proven in both directions.

### How Phase 4 was proved

- **The refund notification, verified rather than assumed** — a rolled-back probe on the live DB:
  the reconciler's filter selects a refund's transaction (1.1), `AnnouncePayoutAsync`'s lookup
  returns `tournament_refund` from the ledger (2.1), and the mutant reading `tx.type` returns
  `tournament_prize` (3.1) — so 2.1 discriminates. All four notification strings are in the running
  binary. 🩸 The probe's first run was rejected by `game_tournaments_cancelled_stamped`: the schema
  refuses a cancelled tournament with no `cancelled_at`.
- **Deploy markers, both tiers.** API: the new names 3/0 and 6/0, **the removed names 0/3 and 0/3**,
  the new SQL literal `entered_at` 1/0, controls equal (3/3, 5/5). Web: `my-transactions` 9/0,
  `tournamentHostFee` and `tournamentRefund` 50/0 each, `trc-btn-primary` 5/0.
  ⚠️ `trc-back` and `trc-stamp` went **4 → 5** and that is the feature, not drift: the receipt now
  appears in the transactions page's bundle too. The genuinely untouched control is `tem-promise`,
  equal at 4/4.
- `dotnet test` **1103** · `tsc` clean · `i18n:check` **2009** · `next build` green. The one eslint
  error on the transactions page is a pre-existing effect, red at `HEAD` too.

### The original spec

- **The wallet transactions page.** Today it labels by `txLabel(tx.type)`, so a tournament refund
  reads as a prize. Fix the label from the ledger kind, and make a tournament row **clickable through
  to its receipt** — the same affordance a lottery ticket already has.
- ~~**The tournament page.**~~ ✅ done in Phase 3 — a refund receipt with no way to open it would have
  been a document nobody could ever see.
- **Verify the refund notification end to end.** The code is already right (Phase 7 reads the ledger
  kind); this is a check, not a build.
- **i18n** — every string, ×22, into the shared `tournaments` namespace. ✅ `scripts/i18n-merge.mjs`
  now HAS the pre-flight (added in Phase 2): every locale present, every fragment parseable, identical
  key sets, all checked before the first byte is written. Use it; do not hand-edit 22 files.
  ⚠️ **The receipt DOCUMENT is deliberately English-only** — the same decision the ticket and wallet
  receipts took. Only the app's own chrome gets translated.

---

## The standing must-nots

- **Do not book money on broadcast.** Finality already decides; the UI only reports it.
- **Do not read the buy-in from `t.buy_in_sun` for a receipt.** Read what was charged.
- **Do not read a payout's kind from `tx_type`.** It comes from `game_ledger.kind`.
- **Do not treat a vanished entry as an error.** It is how a failed payment is recorded.
- **Do not build an explorer URL by hand.** `lib/network.ts` owns it, resolved from the ROW's network.
- **Do not put a projection on a saved document.**
- **Do not give a free entry a receipt.** There is nothing to prove.

Related: [`docs/games-tournaments-plan.md`](games-tournaments-plan.md) ·
`backend-dotnet/src/Clover.Api/Services/TournamentMoneyService.cs` ·
`components/lottery/BuyTicketModal.tsx` · `components/lottery/TicketReceiptModal.tsx`
