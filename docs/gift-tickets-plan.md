# MY CLOVER — Gift a ticket (buy a lottery ticket for another user)

A buyer may pay for a ticket that belongs to **someone else**. The recipient is identified by their
**username** or their **referral code**. The recipient holds the ticket; the payer holds the receipt.

> 🎯 **The one rule everything else is built around: only the ticket's OWNER can win.** The person who
> paid gets no entry, no points, and no draw weight. That is not a policy we enforce in a check — it is
> what the schema says, because the draw reads `lottery_tickets.user_id` and nothing else.

---

## The model

| Fact | Column | Who |
|---|---|---|
| Who holds the ticket / can win | `lottery_tickets.user_id` | **recipient** |
| Who paid | `lottery_tickets.purchased_by` (NULL = bought for self) | **payer** |
| Whose balance moved | `transactions.user_id` + `wallet_id` + `balance_before/after` | **payer** |
| Whose loyalty points / merit weight | `users.points`, `lottery_tickets.points_at_purchase` | **recipient** |
| Who gets refunded if the lottery misses its target | grouped by `transactions.user_id` | **payer** |

Two properties fall out of that table for free, and both are load-bearing:

* **The draw needs no change at all.** `DrawService.FairDraw` freezes its participant line from
  `select t.id, t.user_id … from lottery_tickets t where status='active'`. Put the recipient in
  `user_id` and the payer is simply not in the draw. There is no "exclude the gifter" branch to get
  wrong later.
* **The refund needs no change at all.** `RefundService` sums `transactions` **grouped by `user_id`**,
  which is the payer. Money returns to the wallet it left. A design that had attributed the ledger row
  to the recipient would have refunded a gift to the person who never paid for it.

`purchased_by` is **nullable, and NULL means "bought for myself"**. Every one of the 18 rows already in
the live table means exactly that, so there is no backfill and no migration-day ambiguity; and
`purchased_by IS NOT NULL` is a single, un-get-wrong-able predicate for "this was a gift". A CHECK
forbids `purchased_by = user_id` — gifting yourself is a normal purchase, not a gift with extra steps.

### 🩸 The trap this design creates, and how it is paid for

`transactions` is protected by `transactions_select_own` — `user_id = auth.uid()`. Attributing the
ledger row to the payer therefore makes it **invisible to the recipient**, and the dashboard's tickets
query embeds it:

```
lottery_tickets … transactions!lottery_tickets_transaction_id_fkey(tx_hash, amount, confirmed_at, …)
```

A LEFT-joined embed under RLS does not error — **it returns NULL**. The recipient's gifted ticket would
have silently rendered with no hash, no explorer link and a half-built receipt, and it would have read
as a UI bug rather than a permission one. (Same shape as the `sealed`-missing-from-a-policy incident.)

It is **not** fixed with an RLS policy on `transactions`: a row policy grants the whole row, and that
row carries the payer's `balance_before` / `balance_after`. Letting a recipient read their gifter's
wallet balance to show them a tx hash is not a trade worth making.

Fixed instead with a `SECURITY DEFINER` set-returning function, `my_ticket_purchases()`, which projects
**exactly five columns** of the purchase (`tx_hash, amount, currency, network, confirmed_at`) for
tickets the caller either owns *or* paid for. One round trip, an explicit ACL, and no balance columns
in reach.

---

## Phases

### Phase 1 — the gift path, end to end ⬅️ *this batch*

The money moves correctly and the recipient really receives a ticket. The only new UI is the step that
asks the question.

* **DB** — `purchased_by` + CHECK + index + the `purchased_by = auth.uid()` RLS policy;
  `reserve_lottery_tickets` gains an owner/payer split; `record_confirming_ticket_purchase` books the
  ledger row against the **payer**; `finalize_confirmed_ticket_purchase` snapshots the **owner's**
  points; `my_ticket_purchases()`; the `ticket_gifted` notification value (its own file — see below).
* **Backend** — recipient lookup endpoint (username *or* referral code, scoped to a lottery so the
  "that's the host" and "that's you" answers arrive before payment); `reserve` / `tickets/pay` carry the
  recipient; the status poll accepts the payer as well as the owner; points to the owner; the recipient
  gets a `ticket_gifted` notification and the payer's own receipt notification says who it was for.
* **Frontend** — a new **first** step in the buy popup: *for myself* / *for someone else* → enter
  username or referral code → a confirmed recipient card; the recipient's ticket in **My Tickets**
  carries a "🎁 gifted by @x" line so an unexplained ticket never appears.

### Phase 2 — "Gifts I sent" ✅ *shipped*

A second view beside My Tickets, reached by a segmented control, listing every ticket bought for someone
else: recipient (face and handle), lottery, amount in the settlement coin, date **and** time, the ticket
numbers, and three ways onward — the receipt, the payment's own row in `/transactions`, and TronScan.
Search and filters: free text (person, lottery, ticket code, hash), amount range, period, sort, and
lottery — the last populated from the union of *every* lottery the member has bought into, for
themselves or for anyone else, which is what that filter was asked to mean.

**A row is one PAYMENT, not one ticket.** A gift of three tickets is a single on-chain transfer at a
single price; three rows would invent three purchases and print the amount three times. The rows collapse
on `transaction_id` — the same grouping the ticket receipt already uses. A still-`reserved` ticket was
never paid for and will be released, so it is not a gift and is excluded outright.

Two things it needed underneath:

* `my_ticket_purchases()` now also returns each party's **display name and avatar** — `users` is own-row
  under RLS, so a recipient's face cannot come from an ordinary join, and a list of people with no faces
  is a list of strings. Phase 3 needs exactly these two columns as well.
  ⚠️ Adding columns to a `RETURNS TABLE` changes the return type, which `create or replace` refuses
  ("cannot change return type of existing function") — so it is `DROP` then `CREATE`, **with the grants
  restated**, or Supabase's default privileges hand `EXECUTE` straight back to `anon`.
* `/transactions` now reads `?search=` from the URL, so "Transaction" on a gift row lands on that one
  payment instead of dropping the reader into a full history to search by hand.

The controls follow the scars rather than reinventing them: `Listbox` for the two dropdowns (a native
`<select>`'s open list is drawn by the OS and takes no CSS), `type="text"` + `inputMode="decimal"` for
the amount bounds with the raw string kept, never prefilled with `0`, and validity **reported** rather
than corrected — an inverted range says so and stops applying itself instead of silently swapping ends.
Period is preset pills, not a native calendar.

### Phase 3 — the lottery page's transaction card ✅ *shipped*

A gift shows **both** faces, overlapped so neither is hidden, and says who bought for whom:
`Salina → Arash Farshidfar 🎁 gift`, both names linking to their profiles.

**Why this belongs on the transparency card rather than being decoration.** On the chain a gift and an
ordinary purchase are the *identical* transfer — coin leaves a wallet, arrives at the lottery's — so a
card built from the chain cannot tell them apart, and left alone it renders "@payer bought a ticket".
For a gift that is **actively wrong**: it presents the payer as a participant when they cannot win.
Naming both parties is not a softening of the transparency claim; it is what makes the row true.

`/api/lottery-wallet` resolves `tx_hash → recipient` in three narrow reads — the lottery's ticket
purchases, then the ones whose tickets carry `purchased_by`, then those owners' identities.
⚠️ **Scoped by `lottery_id`, never by a list of hashes**: `in(tx_hash, […])` puts one 64-character hash
per on-chain transfer into the request URI, and a busy ledger's few hundred transfers become a
multi-kilobyte query string nginx eventually refuses. The lottery id is one value, already paid for while
validating the address, and selects the same rows.

Measured on a replica: the discs overlap by 14 px with the recipient's **60 % visible** and ringed in
gold (of the two, they are the one holding the ticket); the avatar box is the same height as an ordinary
row's, so nothing shifts. At desktop the gift row is **exactly** the height of an ordinary row; on a
phone the name line wraps to two and the row grows 24 px — the honest cost of naming two people.

Three things folded in because the change surfaced them: both parties now enter the Pro-badge lookup (the
recipient's tick was the one that would have gone missing); the full-history page searches the recipient's
name too (it is *their* ticket, so searching only the sender would hide their own row from them); and
`LotteryDetailClient`'s **private duplicate of `OnChainTx` was deleted** in favour of the shared type —
the copy went stale the moment the row gained fields, and a second declaration of one API's payload has
no way to notice it has drifted.

### Phase 4 — admin ✅ *shipped*

Ramin's brief was *"if it needs a special admin tool, add it; if not, no need at all"* — so this is the
smallest thing an operator actually cannot work without, and nothing else.

**Lottery detail.** The Participants table gains a **Paid by** column: `self`, or 🎁 + the payer's name
linking to their admin user page. The USER column is who *holds* the ticket and who can win, which for a
gift is not who spent the coin — without this column an operator reading that table cannot tell the two
apart at all. A `Gifted` stat and a `· n gifted` count in the panel header give the same fact at a glance.

**User detail.** `Gifts sent` and `Gifts received`, beside the existing lifetime figures.

Two corrections the feature forced, both in the admin's own numbers:

* **`Spent on tickets` was counting gifted tickets against the person who was given them.** They spent
  nothing. Gifts are now excluded from `spentUsdt` (per-lottery too). It is a money figure an operator
  acts on, and it would have inflated silently.
* **`Tickets bought` → `Tickets held`.** A gifted ticket is theirs and is a full entry in the draw — the
  draw reads the owner — but they did not buy it. With `spent` corrected, the two figures would otherwise
  contradict each other.

And a pre-existing bug the column surfaced: the Participants table was keyed on `userId`, so a
multi-ticket buyer produced **duplicate React keys**. Now keyed on `userId-ticketNumber`.

⚠️ **`lottery_tickets` references `users` TWICE now** (owner and payer), so every embed of `users` from
that table must name its FK. An unhinted `users(...)` is not a warning — PostgREST answers **300
`PGRST201`**, the whole query fails, and it surfaces as an empty participants table rather than an error.
Proven both ways against live PostgREST: hinted → 200 with both embeds, unhinted → 300.

No i18n: the admin panel is English-only.

---

## 🏁 All four phases shipped (2026-08-15/16)

`4a2e106` P1 · `14129b8` proxy fix · `7c6cb48` P2 · `649a9f1` P3 · P4 in this batch.

**Deliberately not done, and why.** A *gifter/recipient free-text search* across the admin was on the
original sketch; it is not here. The two places an operator arrives from — a lottery, or a user — now
both state the relationship, and each name is a link to the other party, so the relationship is already
walkable. A third search box over the same two facts is a surface to maintain, not a capability.

**The one open product question**, unchanged since Phase 1: a host may not gift into their own lottery
(`CREATOR_CANNOT_GIFT`). The conservative answer shipped because funding your own pool is exactly how
fake volume is manufactured — but a host giving tickets away to promote a lottery is a real thing to
want. It is a decision for Ramin, not a bug.

## Notes for whoever picks this up

* ⚠️ **`notification_type` is an ENUM and `NotificationService.SendAsync` swallows DB errors.** A value
  that does not exist yet means the insert is refused, the exception is eaten, and *nobody is ever
  told anything*. The value ships in its **own migration file**, applied **without**
  `--single-transaction` (`alter type … add value` cannot run inside a transaction block).
* ⚠️ **`create or replace function` with a new parameter creates an OVERLOAD, it does not replace.**
  Both arities then match a 3-argument call and Postgres raises 42725. `reserve_lottery_tickets` is
  therefore `DROP`ped and recreated, with the grants re-stated for the new signature.
* ⚠️ **A new column on `lottery_tickets` is readable by `authenticated` the moment it exists** — that
  table carries a *table-level* SELECT grant, not column-scoped ones. `purchased_by` is a user id and is
  meant to be visible to the two parties; the RLS policy, not the grant, is what scopes it.
* The creator still cannot end up holding a ticket in their own lottery (`OWN_LOTTERY` now tests the
  **recipient**), and — deliberately, pending Ramin's call — a creator may not *gift* into their own
  lottery either. It costs them nothing to promote a lottery by funding its pool with their own coin,
  but it is also exactly how fake volume would be manufactured, so the conservative answer ships first.
