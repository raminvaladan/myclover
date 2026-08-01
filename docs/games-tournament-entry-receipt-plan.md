# Paid tournament entry — a purchase, and a receipt — plan & status tracker

Make **entering a paid tournament feel like buying a lottery ticket**: a purchase flow that shows the
money moving, and a receipt the player keeps as proof they paid and are in. Today the same money
moves, on the same rails, with the same finality guarantee — but the player sees a button, a spinner
and then a slightly different page. There is nothing to save, nothing to show, and nothing that names
the transaction on-chain.

Planned 2026-08-01. **Nothing below is built yet.** Read the ▶ START HERE block, then Phase 0.

---

## ▶ START HERE — what is already true, and what is missing

**Do not rebuild the money.** The buy-in path is complete and has been live since Phase 4 of the
tournaments initiative. Verified on the live box on 2026-08-01:

| Thing | State | Where |
|---|---|---|
| Charge the buy-in | ✅ built | `TournamentMoneyService.ChargeAsync` |
| `transactions` row, `tx_type='tournament_entry'` | ✅ built | inserted `pending`, then `confirming` with `tx_hash` |
| Entry lifecycle `pending_payment → confirming → confirmed` | ✅ built | `game_tournament_entries.status` |
| Booked on **finality**, not broadcast | ✅ built | the reconciler sweeps `confirming` + `tx_hash`, then `ConfirmAsync` |
| Failure deletes the entry | ✅ built | `delete … where transaction_id = @txId and status = 'confirming'` |
| Network follows the platform switch | ✅ verified | `game_tournaments.network` defaults to `active_network_dbvalue()`; every wallet, tx row and gas reserve reads `t.network` |
| A creator can set a buy-in | ✅ shipped 2026-08-01 | the host wizard's free/paid fork |

**What is missing is the SEEING, not the paying:**

1. The API never hands the client the entry's transaction. `RegisterAsync` returns the *tournament*;
   `viewer.entry_status` is a word, with no hash, no amount, no network, no timestamps.
2. There is no per-entry status endpoint. Tickets have `GET ticket/{id}/status`, which is what the
   purchase modal polls.
3. Registration is one button press behind a confirm dialog. There is no purchase flow.
4. There is no receipt.

**The pattern to copy, exactly:** `components/lottery/BuyTicketModal.tsx` (335 lines) and
`components/lottery/TicketReceiptModal.tsx` (396 lines). The ticket modal polls
`GET ticket/{id}/status` every 1.5–2 s for up to 180 s, reveals the explorer link the moment
`confirming` carries a `tx_hash`, opens the receipt on `active`, and — this is the part worth
stealing — **when the poll window runs out while still `confirming` it opens the SAME receipt with a
PENDING pill** rather than an error. The receipt composes an SVG, renders it to PNG, offers download
and print, and carries a QR to the explorer transaction. `qrcode.react@^4.2.0` is already a
dependency.

---

## 🩸 Findings this plan exists to respect

**1. The seat IS held while paying — but the page shows a different number.**
The capacity gate in `RegisterAsync` counts `status in ('confirming','confirmed')`, so a player
mid-payment does hold their seat and cannot be sniped. **But `entries_confirmed` in `TournamentJson`
counts `'confirmed'` alone.** Those are two different sets. With one payment in flight the page can
read "6 / 8 seats" while the gate already sees 7 taken — and at the boundary a player looking at a
seat that appears free is told the tournament is full. Phase 0 must decide which number the surface
shows and say so; this plan does **not** assume the fix is to change the gate. *Whatever is decided,
one number must answer both questions or the page has to show both.*

**2. A failed payment DELETES the entry row.**
`game_tournament_entries` is deleted where `transaction_id = @txId and status = 'confirming'`. So a
receipt or status poll keyed on the entry will stop finding it. That is not an error and must not be
rendered as one: **entry gone + transaction failed = "the payment did not go through"**, which is a
complete, honest answer. A client that treats a 404 as a bug will show a spinner forever.

**3. Never infer the meaning of a payout from `tx_type`.**
Recorded in Phase 7 of the tournaments initiative and still true: prize, host fee and refund are all
inserted as `tx_type = 'tournament_prize'`. The kind comes from the **ledger** row. This plan touches
only `tournament_entry`, but if Phase 3 grows a refund receipt it walks straight into this.

**4. The explorer link resolves from the ROW's network, never the platform's current one.**
`explorerTxUrl(hash, networkFromDbValue(tx.network))`. A tournament entered on Nile keeps pointing at
`nile.tronscan.org` after the platform moves to mainnet, because that transaction only ever existed
there. Same rule the tournament verify page follows.

**5. Money is booked on FINALITY.** The receipt must be able to say *pending* truthfully and later
say *confirmed*, and it must never call a broadcast a payment. This is the whole point of
`confirmation-finality-initiative`; the ticket receipt's PENDING pill is the pattern.

---

## The phases

| Phase | What it is | Ships |
|---|---|---|
| 0 | **The read** — expose the entry and its transaction; a status endpoint | api |
| 1 | **The purchase** — a modal with the ticket's state machine | web |
| 2 | **The receipt** — SVG/PNG/QR, network-aware, downloadable | web |
| 3 | **The loose ends** — where else the receipt belongs, refunds, i18n | api + web |

Phase-by-phase, with `.lotto_context.md` + `README.md` + a commit at the end of each, and Ramin's
approval before the next. He tests only once DEPLOYED.

---

### Phase 0 — the read

**Add `viewer.entry` to `TournamentJson`**, beside the `entry_status` that is already there:

```
'entry', (
  select json_build_object(
           'id',              e.id,
           'status',          e.status,
           'seed',            e.seed,
           'placement',       e.placement,
           'joined_at',       e.created_at,
           'amount_sun',      tx.amount,
           'transaction_id',  e.transaction_id,
           'tx_hash',         tx.tx_hash,
           'tx_status',       tx.status,
           'network',         tx.network)
    from public.game_tournament_entries e
    left join public.transactions tx on tx.id = e.transaction_id
   where e.tournament_id = t.id and e.user_id = @userId::uuid
)
```

- `left join`, not `join`: a **free** tournament's entry has no transaction, and the object must
  still exist so the client can tell "entered, nothing to pay" from "not entered".
- Scoped to `@userId` throughout, exactly like `next_match`. This is never another player's money.
- ⚠️ **`amount_sun` comes from the TRANSACTION, not from `t.buy_in_sun`.** The tournament's advertised
  price and what a given player was actually charged are two facts, and a receipt must state the
  second. (They agree today. A receipt that reads the advertised figure would keep agreeing right up
  until the day they diverge, and would then be a false document.)

**Add `GET /games/tournaments/{id}/entry`** — the poll target. Returns the same object, `404` when
there is no entry. Anonymous callers get `401`; a stranger asking about someone else's entry gets
their own (the query is `@userId`-scoped, so there is nothing to leak).

**Decide the seat-count question from finding #1** and write the decision into the code as a comment.

**Proofs:** replay the SQL with literals on the live DB against the existing paid tournament
(`939f9899…`, 10 TRX, `registration`); assert the object is null for a non-entrant, populated for an
entrant, and that a free tournament's entry has `amount_sun: null` rather than a missing key.
`dotnet test` green. Probe the deployed route **with a control** — remember a 401 says nothing about
whether a route exists, so prove it from the built dll's metadata or the route table.

---

### Phase 1 — the purchase

`TournamentEntryModal.tsx`, modelled on `BuyTicketModal`. Three steps, but the first two are
lighter than a ticket's because there is nothing to choose — the terms are frozen:

1. **Review** — what you are entering, what it costs, what the field is playing for, and the one thing
   a player must be told: **below the minimum the tournament cancels and you are refunded in full.**
2. **Processing** — press, then poll `GET …/entry` every 1.5–2 s for up to 180 s. Reveal the explorer
   link the moment `tx_hash` appears. Statuses map: `pending_payment` → working, `confirming` →
   on-chain, settling, `confirmed` → done, **entry gone** → the payment failed (finding #2).
3. **Receipt** — Phase 2.

Replaces the current `ConfirmDialog` on the register button **for paid tournaments only**. A free
tournament stays one press: a purchase flow with no purchase in it is ceremony.

⚠️ **Closing the modal mid-payment must not cancel anything.** The money is already moving; the modal
is a window onto it. `BuyTicketModal` already handles this (`paidRef`) — copy the posture, and make
the tournament page show the pending state so a player who closed the window is not lost.

---

### Phase 2 — the receipt

`TournamentReceiptModal.tsx`, in the `TicketReceiptModal` mould. What it must carry:

- The tournament: title, host, format, field size, the clock, the match ladder's final
- The money: **amount charged** (from the transaction), the platform + host cut, what the field plays for
- The chain: network label, `tx_hash`, and a QR to `explorerTxUrl(hash, networkFromDbValue(network))`
- The player: their username, and their **seed once the draw has happened** (null before it)
- The state: CONFIRMED, or a PENDING pill while `confirming` — never a claim of finality that has not
  happened
- Download PNG + print, same as the ticket

🎯 **The receipt is a document, so every figure on it must be a fact that was recorded, not one this
component computed.** The prize projection belongs on the tournament page, where it is clearly a
projection; a saved receipt that says "you are playing for 72.8 TRX" becomes wrong the moment the
field ends up smaller.

---

### Phase 3 — the loose ends

- **Where else the receipt belongs**: the tournament page (a host and a player both want it back
  later) and the wallet/transactions history, which today shows a `tournament_entry` row with no way
  through to what it bought.
- **The refund receipt** — when a tournament cancels below its minimum, every entry is refunded. Does
  that produce a second document? It should, and it walks into finding #3: the kind must come from the
  ledger, not from `tx_type`.
- **i18n** — every string, ×22, into the shared `tournaments` namespace. Run the pre-flight that
  validates every locale **before writing any**: an i18n script that stops half-way leaves the repo in
  a state nobody has a name for (it happened twice on 2026-08-01).

---

## Open questions for Ramin

1. **The seat count** (finding #1): should the page show seats-held (including in-flight payments) or
   seats-paid? Showing paid is more honest about money; showing held is more honest about
   availability. Showing both is possible and is the only option that never surprises anyone.
2. **Does a free entry get a receipt?** There is nothing to prove — no money moved — but there is
   still "you are in, here is your seed". A confirmation rather than a receipt may be the better
   answer.
3. **Refund receipts** — a separate document, or the same one restamped REFUNDED?

---

## The standing must-nots

- **Do not book money on broadcast.** The reconciler and finality already exist; the UI reports them.
- **Do not read the buy-in from `t.buy_in_sun` for a receipt.** Read what was charged.
- **Do not treat a vanished entry as an error.** It is how a failed payment is recorded.
- **Do not build the explorer URL by hand.** `lib/network.ts` owns it, resolved from the row.
- **Do not put a projection on a saved document.**

Related: [`docs/games-tournaments-plan.md`](games-tournaments-plan.md) ·
`components/lottery/BuyTicketModal.tsx` · `components/lottery/TicketReceiptModal.tsx` ·
`backend-dotnet/src/Clover.Api/Services/TournamentMoneyService.cs`
