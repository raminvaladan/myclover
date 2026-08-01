# Paid tournament entry — a purchase, a receipt, and an honest refund

**Plan & status tracker.** Written 2026-08-01, decisions taken by Ramin the same day.
**Nothing below is built.** A new session starts at Phase 1.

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

## 🩸 The three traps this plan exists to respect

**1. `tx_type` cannot tell a refund from a prize.**
The ledger has three kinds — `tournament_prize`, `tournament_creator_fee`, `tournament_refund` — but
all three leave as `tx_type = 'tournament_prize'`. The **notification** layer was fixed in Phase 7 to
read the kind from the ledger. **The wallet transactions page was not**: it labels rows with
`txLabel(tx.type)`, so a refund is shown to the player as a prize. Any receipt reading `tx_type`
would inherit the same lie. **The kind comes from the ledger. Always.**

**2. A failed payment DELETES the entry row.**
`delete … where transaction_id = @txId and status = 'confirming'`. A status poll keyed on the entry
will stop finding it, and that is not an error: **entry gone + failed transaction = "the payment did
not go through"**, a complete answer. A client that reads 404 as a bug shows a spinner forever.

**3. Two different seat counts are live right now.**
The capacity gate counts `status in ('confirming','confirmed')`; `entries_confirmed` in
`TournamentJson` counts `'confirmed'` alone. With one payment in flight the page can read 6 / 8 while
the gate already sees 7 taken — so at the boundary a player looking at a free seat is told the
tournament is full. Phase 1 resolves this per Ramin's decision.

---

## The phases

| Phase | What it is | Ships | Depends on |
|---|---|---|---|
| **1** | **The truth the client is missing** — the entry, its transaction, the payout kind, the seat count | api | — |
| **2** | **The purchase** — a modal that shows the money moving | web | 1 |
| **3** | **The receipt** — the document, for an entry and for a refund | web | 1, 2 |
| **4** | **Where the receipt lives** — the wallet history and the tournament page | web | 3 |

Phase by phase. At the end of each: `.lotto_context.md`, `README.md`, a commit — then Ramin's
approval before the next. He tests only once DEPLOYED.

---

## Phase 1 — the truth the client is missing

**Ships:** `Clover.Api`. No migration expected.

### 1a. `viewer.entry` on `TournamentJson`

Beside the `entry_status` that is already there, scoped to `@userId` exactly like `next_match`:

```
'entry', (
  select json_build_object(
           'id',             e.id,
           'status',         e.status,
           'seed',           e.seed,
           'placement',      e.placement,
           'joined_at',      e.created_at,
           'amount_sun',     tx.amount,
           'transaction_id', e.transaction_id,
           'tx_hash',        tx.tx_hash,
           'tx_status',      tx.status,
           'network',        tx.network)
    from public.game_tournament_entries e
    left join public.transactions tx on tx.id = e.transaction_id
   where e.tournament_id = t.id and e.user_id = @userId::uuid
)
```

- **`left join`**, not `join`: a free entry has no transaction and the object must still exist, so the
  client can tell "entered, nothing paid" from "not entered".
- ⚠️ **`amount_sun` comes from the TRANSACTION, never from `t.buy_in_sun`.** What the tournament
  advertises and what this player was charged are two facts. They agree today, and a receipt reading
  the advertised figure would keep agreeing right up until the day they diverge — and would then be a
  false document.

### 1b. `GET /games/tournaments/{id}/entry`

The poll target for Phase 2. Returns the same object; `404` when there is no entry — which is also
how a failed payment reads (trap 2). Anonymous → `401`. Nothing to leak: the query is `@userId`-scoped.

### 1c. The seat count

Per the decision: the surface shows **seats held**. Add both numbers so the page never has to guess:

- `entries_held` — `status in ('confirming','confirmed')`, the number the gate decides on. **This is
  what "6 / 8" means from now on.**
- `entries_paying` — `status = 'confirming'`, so the page can add a quiet "1 payment confirming".
- Keep `entries_confirmed` as it is. It is read by the room's cards, the public bracket page and the
  admin inspector; changing its meaning under three surfaces is a separate decision from adding a
  clearer one beside it.

⚠️ **Then go and look at every reader of `entries_confirmed`** and decide, one at a time, which of the
two it should now show. Do not leave that as "the API has both now".

### 1d. The payout kind on the transaction

So a refund can never again be read as a prize (trap 1). Expose the ledger's kind wherever a
tournament payout transaction is served to a client — at minimum on whatever the wallet page and the
receipt read. The shape is a judgement call for the session that builds it; the rule is not:
**the kind comes from `game_ledger.kind`, not from `tx_type`.**

### Proofs Phase 1 must produce

- Replay the SQL with literals on the live DB against the existing paid tournament
  (`939f9899…`, 10 TRX, `registration`). Assert: null for a non-entrant · populated for an entrant ·
  a free tournament's entry has `amount_sun: null` rather than a missing key.
- `entries_held` and `entries_confirmed` **differ** for a row forced to `confirming` in a rolled-back
  transaction — a probe that cannot tell them apart has not tested the fix.
- `dotnet test` green.
- Probe the deployed route **with a control**. 🩸 A 401 proves nothing about whether a route exists —
  auth runs before routing, so a bogus path answers identically. Prove it from the built dll's
  metadata against the rollback backup, the way the `UpdateDraftAsync` deploy was proven.

---

## Phase 2 — the purchase

**Ships:** `webapp`. `TournamentEntryModal.tsx`, modelled on `components/lottery/BuyTicketModal.tsx`.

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

## Phase 3 — the receipt

**Ships:** `webapp`. `TournamentReceiptModal.tsx`, in the `TicketReceiptModal` mould (SVG → PNG,
download, print, QR).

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

## Phase 4 — where the receipt lives

**Ships:** `webapp`, possibly a small api read.

- **The wallet transactions page.** Today it labels by `txLabel(tx.type)`, so a tournament refund
  reads as a prize. Fix the label from the ledger kind, and make a tournament row **clickable through
  to its receipt** — the same affordance a lottery ticket already has.
- **The tournament page.** A player who paid should be able to get their receipt back later, and a
  refunded player should be able to get the refund's.
- **Verify the refund notification end to end.** The code is already right (Phase 7 reads the ledger
  kind); this is a check, not a build.
- **i18n** — every string, ×22, into the shared `tournaments` namespace. 🩸 Run a pre-flight that
  validates **every locale before writing any**: an i18n script that stops half-way leaves the repo in
  a state nobody has a name for. It happened twice on 2026-08-01.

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
