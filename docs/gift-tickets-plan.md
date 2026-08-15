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

### Phase 2 — "Gifts I sent"

A new tab beside My Tickets listing every ticket bought for someone else: recipient, lottery, amount in
the settlement coin, date **and** time, the transaction detail and a TronScan link. Search and filters —
by amount range, by recipient, by date, and by lottery across *every* lottery the user has bought into
(for themselves or for others).

### Phase 3 — the lottery page's transaction card

A gift purchase shows **both** avatars, overlapped so neither is hidden, and states who bought for whom.
Needs `/api/lottery-wallet` to resolve `tx_hash → (payer, recipient)`, because that card is built from
the chain, where a gift and an ordinary purchase are the same transfer. Applies equally to
`/lottery/[id]/transactions`.

### Phase 4 — admin + polish

Gift visibility in the admin lottery detail (who paid for whose ticket), gifter/recipient search, and
the i18n sync across all 22 locales.

---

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
