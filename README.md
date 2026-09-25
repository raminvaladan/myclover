# MY CLOVER 🍀

> **Host Lotteries. Build Fortune.**

MY CLOVER is a crypto‑native, creator‑hosted lottery platform. Verified creators launch
transparent, provably‑fair lotteries; entries and prizes settle **on‑chain in the network's native
coin** (TRX on TRON today), with the blockchain — not a database — as the source of truth. Ticket
prices are set in USD and charged in the native coin at the live rate at purchase.

Live at **[myclover.win](https://myclover.win)**.

![Next.js](https://img.shields.io/badge/Web-Next.js_16-000?logo=nextdotjs&logoColor=white)
![.NET](https://img.shields.io/badge/API-ASP.NET_Core_10-512BD4?logo=dotnet&logoColor=white)
![Go](https://img.shields.io/badge/Wallet-Go-00ADD8?logo=go&logoColor=white)
![Supabase](https://img.shields.io/badge/DB-Supabase-3FCF8E?logo=supabase&logoColor=white)
![TRON](https://img.shields.io/badge/Chain-TRON%20native-EF0027?logo=tron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![i18n](https://img.shields.io/badge/i18n-22_languages-6A5ACD)

> **Legal notice.** Paid‑entry lotteries and raffles are regulated in many jurisdictions.
> Operating with real funds may require licensing and compliance review. Ensure you meet
> local regulatory requirements before enabling paid entry in production.

---

## Why MY CLOVER

- **Creator‑hosted** — the platform provides the rails; it is not the operator. Hosting is a
  **verified privilege**, not a default: see [Creator Access](#creator-access).
- **Crypto‑native** — deposits, entries, and payouts in each network's native coin, through
  internal custodial wallets with on‑chain settlement. A native transfer pays its own gas from
  the same balance — no separate token to acquire or fund.
- **Provably fair, and watchable** — a commit‑reveal draw anchored to a **future** blockchain
  block, revealed as a live show, and independently re‑checkable in the browser by anyone.
- **Transparency‑first** — public per‑lottery wallet, on‑chain transaction history, and live
  platform statistics at `/api/stats`. No hidden mechanics, no fabricated numbers.

---

## Features

### Creator Access

Regular users **cannot** host lotteries. There are two doors in, and both are audited:

| Path | How it works |
|---|---|
| **Application** | A public channel with a real following applies, posts a promo carrying a unique `CLVR-XXXXXX` code, submits the post link + screenshot, and an admin approves or rejects with a reason. |
| **Invitation** | An *established* creator invites an existing user — **free** (instant grant) or **paid in native TRX** (an invoice the invitee pays from their own wallet; 100% goes to the inviter). The target must match on **both** email and their own referral code (anti‑spam). |

Once a creator, monthly hosting capacity comes from a plan:

| Plan | Lotteries / month | Price (USD) |
|---|---|---|
| **Starter** | 5 | free — every creator has it |
| **Growth** | 50 | $20 |
| **Pro** | 200 | $35 |
| **Elite** | 500 | $50 |
| **Unlimited** | ∞ | $85 |

Prices are USD stickers charged in native TRX at the live rate; yearly billing discounts 20%
(30% on Unlimited). Plans, prices, and caps are admin‑editable at `/admin/creators`.

**Bonus lotteries** stack on top of a plan: an admin can gift a creator extra one‑off lotteries
(or gift a plan outright) from their user page, and an optional **welcome bonus** fires
automatically the first time anyone becomes a creator — on all four grant paths, once per user
ever. The plan cap is always spent first, so a gift is never quietly absorbed by quota the
creator already had.

### Lottery hosting
- Guided three‑step creation (basic info → prize configuration → cover image)
- Draws execute automatically at the scheduled moment, in the **creator's own timezone**
- **Up to 50 winners**, with a creator‑set prize split that must sum to 100% and never pay a
  lower place more than a higher one
- **Target‑based lotteries** — miss the target and every buyer is automatically refunded
- **Product‑prize lotteries** — the prize is a real object rather than coin. The draw pays nobody:
  the pot goes into escrow, the winner gives a shipping address, and the creator is paid only once
  delivery is confirmed. One winner, because there is one parcel. The public page shows the item
  itself — photos, worth, condition, where it can be sent, and the seller's delivery record
- Optional ticket caps, categories, cover images, and shareable referral codes
- `draft → active → sealed → drawing → completed` (plus `refunding` / `cancelled`)

### Accounts

- **Country is mandatory**, and enforced in three layers — the form, the onboarding API, and a
  database trigger that refuses to mark an account complete without one and refuses to let a country
  be cleared afterwards. It is what makes a product lottery's shipping rule answerable: a member with
  no country could neither be admitted nor excluded honestly. Half‑finished OAuth accounts are exempt
  by design — they have not been asked yet, and `/onboarding` is where they are.

### Tickets
- **Multi‑ticket purchase** — up to 100 per transaction, each its own draw entry
- **Buy one for someone else** — the first thing the buy flow asks is who the ticket is for; name the
  person by username or referral code and they receive it
- **A physical prize can only be entered from a country it can reach.** The rule is enforced in the
  database, on the *ticket holder's* country rather than the buyer's — a gift is bought by one person
  for another, and only the holder can win. The page says so before anyone chooses a quantity, and the
  recipient search says so before anyone chooses a person
- **16‑digit ticket codes**, collision‑checked and unique
- **Shareable PNG + printable PDF receipts** with a QR code — and they fit the phone they are read on:
  every receipt and money modal sits above the app's own header and bottom bar rather than under them,
  is bounded by the *visible* viewport rather than by `vh` (which ignores a mobile browser's collapsing
  URL bar), and scrolls from its own top when it is longer than the screen
- **One click, one charge** — a batch is settled by whichever job wins a single atomic claim

A purchase is one on‑chain transfer for the whole batch, and exactly one attempt may ever make it.
Deciding that with a read followed by a write is not enough — two jobs both read "not yet paid", both
proceed, and the buyer is charged twice — so the right to charge is won with a single conditional write
under a row lock: the second job re‑checks under the lock, wins nothing, and sends nothing. The same
write re‑checks that the lottery is still open, because a reservation and its settlement are minutes
apart, and in between a lottery can fill up, seal, or refund.

Like a deposit or a withdrawal, a purchase settles in **two steps, not one**. The batch is recorded
*confirming* the instant the transfer is broadcast — the ticket shows "processing" for about a minute —
and only once the chain buries it ~19 blocks deep does a reconciler activate the tickets, grow the prize
pool, and (for a target‑based lottery) seal the draw. So the pool only ever counts coin that has actually
landed, and a ticket that shows as bought is one the chain has confirmed. A transfer whose outcome is
unknown is never treated as a failure: if its hash is known it is recorded confirming and the chain
settles it; only a hashless "no reply" is held for a human, because undoing a transfer that actually
landed would take the buyer's coin *and* their tickets. A purchase that reverts on‑chain charges nobody —
the coin never left the buyer's wallet.

**Buying for someone else** splits one purchase between two people, and the split is a schema fact rather
than a rule enforced somewhere: the ticket's owner is the recipient, and the payment's owner is whoever
paid. Two consequences follow without a line of code asking for them. **Only the recipient can win** —
the draw freezes its participant line from the ticket's owner column, so the person who paid is simply not
in it. And **a refund goes back to whoever paid** — refunds are grouped by the payment's owner, so a
lottery that misses its target returns the coin to the wallet it came from, not to the person who was
given a present. Loyalty points follow the ticket, because points are draw weight. The host of a lottery
can neither receive a ticket in it nor buy one for anybody else in it.

Both people see the purchase, and each sees the half that is theirs: the payer gets the receipt and a
transaction on their ledger naming who it was for, and the recipient gets the ticket, a notification of
its own type, and a receipt that names who gave it. Nothing about the payer's wallet — least of all its
balance — is visible to the recipient in the process.

**My Tickets has two views**, because "what I can win" and "what I spent on other people" are different
records. **Gifts I sent** lists every ticket bought for somebody else — their face and handle, the
lottery, the coin paid, the date and the time, the ticket numbers, and three ways onward: the receipt,
that payment's own row in the transaction history, and the chain explorer. A row is one *payment*, not
one ticket: a gift of three tickets is a single transfer at a single price, and listing it three times
would invent three purchases. It searches by person, lottery, ticket number or transaction hash, and
filters by amount range, period and lottery — that last list drawn from every lottery the member has
bought into, for themselves or for anyone else.

**On the lottery's own ledger a gift shows both people.** That card is built from the chain, where a gift
and an ordinary purchase are the same transfer — so left alone it would say "@payer bought a ticket",
which presents as a participant somebody who cannot win. A gift row instead carries both avatars,
overlapped so neither is hidden and the recipient's ringed in gold, and reads *payer → recipient*, with
both names linking to their profiles.

### The Live Glass Draw

The draw is a two‑phase commit‑reveal, presented as a live show:

1. **Seal** — entries freeze, weights snapshot, and the platform publishes
   `commitment = SHA256(server_seed)` while committing to a TRON block **20 blocks in the
   future**. Nobody — including the platform — can know that block's hash yet. The **prize terms**
   (how many places pay, and each one's share) are sealed in here too: they are hashed into
   `participants_hash`, so restating them after the countdown starts — even straight in the
   database — breaks the hash and the public verifier turns red.
2. **Countdown** — 5 minutes, admin‑tunable.
3. **Reveal** — the now‑final block hash lands, and
   `master_seed = SHA256(server_seed | block_hash | participants_hash)` deterministically selects
   the winners. The show paces each place in turn — reels spin, then lock — with the **grand
   prize revealed last**. Seeds stay withheld until the draw completes, so nothing is precomputable.

Weighting: each ticket is one entry; **points multiply weight up to 2×** on a saturating curve
(0 pts → 1×, ∞ → 2×), locked at purchase rather than read at seal. Weight is **linear in spend** —
an earlier per‑user cap was deliberately removed, because a concave curve paid people to split
into multiple accounts and a public verifier cannot tell N user IDs from one person. **One user
can win at most one place**; on a win, all their remaining tickets leave the line.

**Anyone can verify it.** `/verify/[id]` re‑runs the whole draw **in your browser** against a
dependency‑free port of the engine (`webapp/lib/draw-verify.ts`) and checks the commitment, the
participants hash, every weight, the master seed, and the winner selection. The bundle also ships
the on‑chain purchase transaction behind each entry — commit‑reveal proves the *output* wasn't
steered, but only the chain can attest the *input* set was honest.

A lottery's terms are writable **only while it is a draft**. Once it is published there is no path —
API or otherwise — that moves the ticket price, the deadline, the number of prizes or the split.

### Fees & payouts
- Split per lottery: **80% winners · 10% creator · 10% platform** (set at creation)
- Split per paid tournament: the **same 80 / 10 / 10** — both cuts fixed by the platform, snapshotted
  onto the event at creation and frozen the moment it is published

**Those numbers are a setting, and the reason that is safe is worth stating.** Every split on the
platform is managed in one admin console rather than scattered through the code — and each lottery,
tournament and auction records *its own* split at the moment it is created, with settlement reading
that stored value. So a fee change reaches only things created after it. Nobody who has already
bought a ticket, entered a bracket or placed a bid can have their terms changed underneath them,
which is the only version of an adjustable fee that belongs on a platform whose pitch is that you
don't have to trust it. The console refuses a split that doesn't total 100%, and refuses a tournament
host fee above the platform ceiling rather than saving a number the engine would quietly ignore.
- Automatic on‑chain payouts; a payout that *fails* falls back to a claimable record and retries
- Native fees come out of each participant's own balance — no platform gas pool to drain
- A prize counts as **paid only once the chain confirms it** — never merely because it was sent

**A payout is recorded in two steps, not one.** "The node accepted the broadcast" and "the winner has
the money" are different facts: a transfer can still revert in its block, or be dropped and never
mined. So a broadcast payout is recorded as *sending* — the transaction hash is stored, but nothing is
marked paid — and a reconciler asks the chain what actually happened. Confirmed, it is stamped paid.
Reverted, the money provably never moved, so the record is cleared and the prize is re‑owed and paid by
a **new** transfer. Until the chain answers, no code will send that prize again.

The rule that falls out of this: **an unresolved payout is never re‑sent on a guess.** A transfer that
has not been mined is indistinguishable, from its hash alone, from one that is merely slow — and the
price of guessing wrong is paying a prize twice. So a payout stuck beyond half an hour raises an alert
for a human instead of retrying itself. Nothing is at risk while it waits: the coin is still in the
lottery wallet, and the residual sweep refuses to touch a balance that still looks like it holds a
prize.

The same reasoning governs a lost broadcast reply. The wallet service knows a transfer's hash before it
ever broadcasts it, so when the reply goes missing it reports *"outcome unknown, here is the hash"*
rather than *"failed"* — which is what previously caused a landed transfer to be sent again. A node
that answers and **rejects** a transfer is a different, honest answer: nothing was broadcast, and it is
retried cleanly.

**What a payout records, it records first.** The paragraph above was true of prizes and, until recently,
not of platform and creator fees: a fee was broadcast and *then* written to the ledger, while the retry
that guards against double-paying decided by reading that same ledger row. Anything that failed in
between — and on this platform it was a foreign key, after a data migration removed the internal account
those rows are booked against — left the retry blind, and it sent the money a second time. The general
form is worth stating because it outlives the particular bug: **a gate that reads a row written after
the side effect cannot guard the side effect.** So the row is written first and *is* the claim. If it
cannot be written, nothing is sent; if it is written, nothing sends it twice; and a transfer whose
outcome was never learned keeps its unfinished row, refuses to re-send, and asks for a human. The
automatic retries are also bounded now — an unbounded retry loop looks exactly like a working one from
the outside, which is the real reason the original fault went unnoticed for five days.

### Wallets & payments
- Custodial HD wallets managed by an isolated Go service — **private keys never leave it**
- One wallet per user per network, plus a dedicated wallet per lottery
- Deposits, balances, and withdrawals verified directly against the chain
- Treasury exit is **sweep‑only**, to a pre‑registered cold address
- Keys are derived on demand from a mnemonic encrypted at rest, never stored. Before signing, the
  service re‑derives the key and checks it actually controls that wallet's recorded address, so a
  drifted derivation input **fails closed** instead of paying out from an address nobody owns

**A deposit is never skipped because the scanner had a bad moment.** Incoming coin is credited by a
scanner that polls each deposit address, and the interesting question is not what it does when things
work — it is what it does when they don't. The rule is that its bookmark only ever moves past a transfer
it has actually read and settled. If the chain rate‑limits it, or the database is briefly unreachable,
the bookmark stays where it is and that address is simply read again on the next pass. Rereading is
free, because a deposit is identified by its transaction hash and the database refuses to record the
same one twice; skipping is not, because a window that goes unread once would never be looked at again.
The bookmark is written down rather than held in memory, so an outage — of a minute or of a day — does
not quietly swallow the deposits that arrived during it.

Each pass reads **forward** from the bookmark, oldest first. That sounds like a detail and is the whole
safety argument: an address with a long backlog returns as much as fits in one response, and reading
forward means the part left out is the newest — the part the scanner has not reached yet — rather than
the oldest, which is exactly the part it is about to move past. The bookmark stops where the reading
stopped and the next pass continues from there.

The window is measured by **block time** — when the network accepted the transfer — never by the
timestamp inside the transaction, which is a number the sender chooses and nothing on the chain checks.
A depositor whose device clock is wrong still gets their coin.

And a deposit is credited only once the chain has made it **irreversible** — buried roughly the same 19
confirmations a prize payout waits for. An incoming transfer that is merely sitting in a block, which a
short reorg could still undo, is real but not yet settled, so it is held and re‑examined each pass until
the network has buried it deep enough. Crediting on sight is precisely how a platform ends up having told
a user their coin arrived when the transfer that carried it never finally landed. If the node cannot even
tell us the current chain height, the scan fails closed and waits — an unknown depth is never treated as
a deep one.

Sub-dust transfers — the 1–6 sun sprays that TRON address-poisoning is built on — are read but never
booked, so a scammer cannot litter a user's ledger with phantom "+0.00" deposits to bait a future
copy-paste mistake.

**The chain's number is a ceiling, not a balance.** There is no internal balance here: your money *is*
the coin in your own custodial wallet, which means anything already committed out of it is still sitting
there in plain sight — a stake held by a match you are still playing, a withdrawal that has been signed
but not yet mined, an amount frozen by an admin. Every one of those is a row somebody has to remember to
subtract, and for a while every spend path remembered separately: the same formula was hand‑copied into
five places, and two had already drifted apart. That is not untidiness — a hold only some paths respect
is not a hold, and the way you find out is a match winner who cannot be paid because the loser spent the
stake mid‑game. So the subtraction list is now **one function in the database**, and buying a ticket,
entering a tournament, upgrading a plan, accepting an invitation, starting a staked match and withdrawing
all ask it the same question. A new kind of hold is added in one place and is respected everywhere at once.
Your dashboard asks it too: when something is committed, the wallet card stops calling the whole balance
"available" and tells you how much is on hold and why.

**A withdrawal cannot be signed twice against the same balance.** Coin leaves only after the request has
*won the right to send it*: one statement locks the account, re‑reads its admin controls, subtracts every
withdrawal already signed for but not yet visible on the chain, and writes the ledger row — before the
signer is called at all. This matters because a blockchain balance is always slightly out of date: ten
requests fired at once all read the same figure, and a lock alone would not help, since the loser would
simply wake up and read that same figure again. So the question itself changed — not *"what does the chain
say?"* but *"what does the chain say, minus what we have already committed to send?"* The reservation
lapses on the chain's own terms: a TRON transfer expires if it is not mined within about a minute, after
which it is either already deducted or can never happen, and holding it back any longer would only strand
the owner's money.

And a withdrawal is recorded the same **two‑step** way as a payout: broadcasting it is *sending*, not
*sent*. The hash is stored and the ledger row stays **pending** until the very reconciler that finalizes
prizes has confirmed the transfer ~19 blocks deep — only then is it marked done, or, if it reverted,
marked failed and its reservation freed. So you are never told a withdrawal succeeded before the chain
made it irreversible. The genuinely‑unknown case — the wallet service signed the transfer but the reply
was lost — is just one more reason a row sits pending rather than failed: money that may be in flight is
never described as money that stayed put, because the natural response to "failed" is to try again.

**The signer will not sign a transaction it cannot read.** A transfer is assembled with the help of a
blockchain node, and the easy mistake is to let that node describe its own work: it hands back a
transaction and a hash, and signing the hash is one line. But then nothing connects the two, and a node
that lied — because it was compromised, or something in between was — would be holding a valid signature
over a transaction nobody here ever saw. So the signer is told, separately, what the transfer is *meant*
to be, and it checks: exactly one payment, from this wallet, to this recipient, for this amount. Then it
rebuilds the transaction's bytes itself and signs the hash of **those** — never the hash it was given.
Anything it does not recognise, at any level, stops the signature rather than riding along inside it. The
node's only remaining job is to say which block to reference.

**A recipient address is checked against the chain's own arithmetic, not its shape.** Each chain here has
its own way to tell a real address from a mistyped one — TRON's base58 carries a checksum, EVM addresses
have EIP‑55, and a Solana key has to be a point on the curve it claims to come from. Each is a question
the chain answers, not a pattern a string matches. This matters because a well‑formed address that nobody
holds the key to accepts coin exactly like a real one: the transfer succeeds, and the money is gone. There
is no support ticket for that, so the check runs before a key is touched — and every chain answers for its
own format, since one chain's rule says nothing about another's.

### Accounts & auth
- Email + password, **Sign in with Google**, and email confirmation on signup
- **Two‑factor auth** (TOTP / Google Authenticator) with recovery codes
- **18+ only, enforced at signup** — registration asks for a date of birth through the
  platform's own calendar (three taps to any date in the last 120 years, no OS date field
  in sight) and refuses to complete under 18, saying so the moment the date is picked
  rather than after the password is chosen. The rule is enforced again in the signup
  trigger inside Postgres, so a client that never loads the form cannot create the row
  either. The declared date is stored and readable only by the account that gave it — we
  do not check it against identity documents, and the Terms say so
- **Consent is recorded, not just collected** — registration cannot complete without
  agreeing to the Terms and the Privacy Policy, and the moment of agreement is stamped
  on the account, so "when did this user accept?" has an answer instead of a shrug. The
  two links open in a new tab, in the reader's own language, so a half‑filled form is
  never lost to a click
- **Guided onboarding for new Google sign‑ups** — Google gives us no username, name,
  country, or date of birth, so first‑time Google users complete a one‑time step to
  choose them (the 18+ gate and the consent record apply here too, since this is where
  that path finishes registering), plus an optional nudge to turn on two‑factor auth
  (skippable, set up anytime later)
- **First‑run dashboard tour** — a new user's first dashboard visit opens a one‑time guided
  tour that leads with two‑factor auth (a nudge to turn it on, or a ✓ if it is already on),
  then spotlights each menu section in turn to explain what it's for — the sidebar on desktop,
  the bottom nav on mobile. Shown once per user (tracked by a server‑side flag); a floating
  “?” button replays it anytime
- **Device & session management** — see every signed‑in device and terminate any of them
- Password reset, account suspension states

### Social
- Public profiles with avatars, bios, follower graphs, and Active/Closed hosted‑lottery tabs
- Real‑time notifications, direct messaging (with blocking + bulk deletion), per‑lottery comments
- Points and referral rewards

### Support
- Full helpdesk: user tickets with attachments, an admin queue with triage and assignment, and
  admin‑only internal notes hidden from the reporter

### Admin control panel (`/admin`)
- **Dashboard** — users, volume, fees, prizes, trends
- **Users** — roles, moderation, fund freeze, withdrawal locks, sessions, lottery packages
- **Lotteries** — edit (title, description, price, draw time and the **cover image**), pin, hide,
  force‑draw, cancel. A cover set here goes through the same resize‑and‑store pipeline as the creator's
  own upload, lands at the creator's path, and is audited with the image it replaced
- **Draws** — monitor in‑flight draws, audit provably‑fair inputs, force‑reveal, retry payouts,
  retune the draw knobs
- **Creators** — plan catalog, intake/invite policy, welcome bonus, and a **review desk** built
  around what a reviewer actually has to do before approving: open the channel, open the promo post
  carrying the applicant's code (one click to copy it), and view the proof screenshot full size.
  Approving is not a status change — it writes the creator role and sends a notification that cannot
  be unsent — so it asks for confirmation, and an audience figure that disagrees with the number
  written in the applicant's own letter is lifted out as an advisory instead of being left buried in
  the prose
- **Support** — ticket queue, triage, categories
- **Social** — its own section rather than a row under Communication, because everything in it reaches
  an audience *outside* the platform on posts that cannot be unsent. **Telegram post** composes and
  publishes to the public channel; **Creator directory** keeps the founding‑creator channel list and
  the recurring weekly roundup composed from it; **Groups** carries the bot's house rules for each group
  it administers, as six switches: no bot may post, remove bots that members add, no links from
  members, lock the group name, clear join and leave notices, and members may add nobody at all.
  Each is described by what it can actually do rather than by what was asked for. Telegram does not
  let a bot see another bot's messages — even an admin bot, which otherwise receives everything — so a
  post made *directly* by a third-party bot never reaches ours. What that switch does catch is bot
  content a person pushes into the chat through an inline bot, which is what most group ad-spam is,
  since a plain account cannot attach the buttons those posts carry; and since a bot that cannot be
  silenced can still be thrown out, the second switch bans one the moment a member adds it — there is
  no "members may invite people but not bots" permission to use instead. The name lock is likewise two
  halves, because the permission that stops members does not bind administrators: members get
  `can_change_info = false` pushed to Telegram, and an admin rename is undone from the name captured
  when the lock went on. Spam from an account holding *admin* rights is nobody's bot to stop, and the
  link rule exempts admins on purpose so moderators can still post one. It also exempts **MY CLOVER's own
  site**: a member's message survives when every link in it points at `myclover.win`, because members
  sharing their own lottery and match links is the traffic the group exists to carry. One foreign link
  still takes the message with it, since wrapping a payload in a legitimate link is the shape spam takes
  the day an allowlist exists. The destination is compared as a parsed **host**, never as the start of a
  string — `https://myclover.win.evil.com/` begins with our address and belongs to somebody else — and a
  link written behind other words is judged by where it actually goes rather than by the words, which is
  the ordinary shape of phishing rather than an edge case. Four of the six arrive **on** —
  the three bot/link/name rules and the ban — because a group that has just been handed to the bot is
  exactly the one nobody is watching; the two that arrive **off** are the ones with a cost a house rule
  should not decide for an owner: clearing join and leave notices rewrites history, and "members may add
  nobody" is the airtight answer to bot-adds only because it also stops ordinary people being invited.
  Throughout, the bot can tell a
  bot's post from a person's without reading their conversation — though that guarantee is now narrower
  than it was, and narrower honestly: allowing our own links is a rule about where a link *points*, and a
  guard that cannot see a destination cannot implement one. Message text is therefore modelled, read by a
  single function that returns only the spans Telegram itself marked as links, and never logged, stored or
  acted on beyond them. What used to be a promise kept by a missing field is now kept by tests: one feeds a
  sentence carrying a name and a phone number through that function and asserts only the address comes
  back. Posting is gated on its own capability, so it can be set to **approval** and queued
  for a senior admin independently of in‑app broadcasts.
  The composer is a **highlighted source editor**: the field holds the exact characters the server
  sanitizes, toolbar buttons wrap the selection in Telegram's own tags (and unwrap it on a second
  press), and a layer painted underneath colours each tag family in its own hue so it is obvious which
  words a tag actually covers. Markup that is *not* a complete pair is flagged rather than hidden,
  because the server posts it as the literal text it is. Nothing is translated between what is edited
  and what is sent, so there is no preview that can drift; the recogniser and the server's sanitizer
  are pinned to one shared corpus checked from both languages
- **Finance** — platform wallet registry, on‑chain sweeps, gas top‑ups, and native‑coin P&L accounting
  (all figures in TRX, scoped to the active network). Per‑game wallets appear here too, each showing
  what the platform owns versus what it owes settling winners, with its own sweep threshold and
  destination. The ≈USD figures come from the **live price oracle** — the same one that prices tickets
  — and fall back to a stored rate only when it cannot be reached, saying so when they do
- **Comments** — global feed, bulk delete, timed mutes, content filter
- **Alerts** — system‑generated feed (health, low gas, treasury, failed payouts, payments whose
  outcome is unknown, network mismatch) with severity, de‑duplication, and acknowledge/resolve
- **System health** — the machine, the tiers and the database, in that order. CPU (overall and
  per‑core, with the sampled split between user, system, I/O wait and steal), memory and what it is
  actually spent on, every mounted filesystem with its inode headroom, live network traffic and the
  totals since boot, and the kernel's own pressure‑stall figures — the honest answer to "is this box
  suffering", which a load average cannot give. Then each tier that can fail on its own (the API, the
  wallet service, Redis, Postgres) with its response time, and the wallet's answer carries the chain
  head it can currently see. The host figures are read straight from `/proc` on the machine serving
  the page, so there is no metrics service to be down and no credential to expire; they match what
  `df` and `free` report on the same box, deliberately, because a dashboard that disagrees with the
  shell is a dashboard nobody believes. Every non‑obvious number carries a tooltip saying what it
  means and what a healthy value looks like
- **Games** — the section master switch, each game's status and per‑group visibility, stake bounds,
  rake, the clock/fair‑play knobs, the two choosable speed presets, the match lengths the lobby offers
  and whether the section plays with the **doubling cube**; a live‑match monitor with real
  connection state; a match
  inspector showing the position, the transcript and the money; the disputed‑match queue with its
  verdicts; the escrow ledger and settlement audit; and usage metrics
- **Marketplace** — the control room for the product line that holds other people's money: both
  escrow wallets with **whose** money is in them (sellers awaiting payout and buyers awaiting refunds,
  separated from the platform's own commission — a wallet balance shown on its own is how a pot of
  customer funds gets mistaken for profit), the settlement audit run live, every escrow with the clock
  running on its delivery, and the auction console. Read‑only by design: the one screen that could
  offer to re‑send a stalled payment deliberately does not, because a payment whose outcome could not
  be read might still have landed, and a button knows no more about that than the machine did
- **Fee splits** — one console for every cut the platform takes: lottery, product lottery, auction
  commission, match rake and tournament fees. Its own capability, separate from treasury settings —
  moving funds to cold storage and changing what creators earn are different powers.
- **Network** — switch the platform between testnet and mainnet
- **Access** — per‑admin capabilities in three states (**allow / approval / block**). An
  `approval` capability queues the request for a senior admin instead of running it; only raw
  inputs are queued, and executors re‑resolve balances and recipients at approval time so a stale
  payload can never be replayed. Capabilities gate *reading* as well as doing: a section an admin
  is not granted is refused at the page itself, not merely dropped from the sidebar — a hidden link
  is a tidier menu, not a permission.
- **Audit log** — append‑only record of every administrative action

### Games — live, and staked play has settled a real match end to end

A second surface alongside the lottery: skill games playable free or for native‑TRX stakes, starting
with **backgammon**. It follows the same promise as the draw — dice from a commit‑reveal seed
anchored to a TRON block, a full move transcript, and a public page where anyone can re‑check a
finished match.

**Any signed‑in member can play a full match against another person right now** — live, with clocks
and provably‑fair dice, as a single game or as a match to 3, 5, 7 … up to 15 points, **with the
doubling cube**. The game's status is *live*, the lobby offers TRX stakes, and a **staked
match has completed the whole money path**: both stakes held, the result and the accounting booked in
one transaction, the loser's stake collected on‑chain, the winner paid on confirmation, and the
settlement audit clean afterwards. Each game has **its own wallet** (`backgammon_wallet`), so a second
game's money is never mixed with the first's. What exists today:

- the registry, match and transcript tables, and a visibility framework that lets an admin hide the
  whole section — or one game — from guests, ordinary members or creators independently;
- a complete backgammon **rules engine** in `Clover.Core` — deterministic, no I/O, and the sole
  authority on what a player may do. It generates the whole turn rather than one move at a time, so
  "use both dice when you can" and "play the higher die when only one will go" are decided by
  construction. Tests cover it, including random games played to completion that check the board's
  invariants after every single ply.
- Positions and moves serialize to a canonical byte string that is hashed into the transcript, and a
  committed fixture file pins those exact bytes, so the public verifier — written in a different
  language — is held to the same contract rather than to a reimplementation of it.
- the **table itself**, which takes over the screen. Once a match exists the dashboard's sidebar,
  header and bottom bar step aside and the board fills the viewport with nothing to scroll — a board
  you have to scroll to is a board whose clock you can lose a match to. The cloth is one flat
  emerald, the points are translucent light and dark washes over it, and there is no outline on
  anything: what is playable is **lit** instead, with a soft same-hue glow at the exact slot the
  checker would occupy — and, over the top of every stack, **a translucent ghost of your own checker in
  that slot**, ringed on the cloth around it. The glow answers *this square is live*; the ghost answers
  the question a beginner actually has, *where does mine end up* — and when the square holds a lone
  enemy checker the ring turns red, because that arrival sends it to the bar. It is drawn in its own
  layer above the pieces, which is the whole point: the glow alone is painted **under** them, and SVG
  has no z-index, so for a long time any point holding even one checker quietly covered its own hint.
  Stacks never overlap, because the checker is sized to the point rather than the
  spacing squeezed to fit, and a column past five states its count instead of growing.
  The dice are thrown with a spin‑and‑settle in the board's own SVG. Whose turn it
  is never shows on the board, which is where the player's eyes already are: on a desktop it is a dashed
  ring rotating around that player's avatar, and **on a phone it is the whole seat** — the live player's
  strip brightens and grows a gold edge along the outside of the screen, because a 2.6 px ring around a
  38 px avatar is a shimmer at arm's length rather than a signal. Animations are bespoke rather than borrowed from a motion
  library, and the sound — checkers, dice, hits, bear-offs, and a thin tick under the last five
  seconds — is synthesised rather than sampled, so nothing is fetched before the first click. That is
  not a shortcut. A checker is a struck body of several partials that decay at different rates over two
  contacts a few milliseconds apart, and every one of them is a few percent off the last in pitch and
  level, so twenty checkers sound like twenty checkers rather than one recording played twenty times.
  A roll is two dice, in two places, whose bounces get closer together as they settle and which never
  come to rest at the same moment. The board sits in a small room whose impulse response is generated
  from noise at load rather than downloaded, and each cue is placed in the stereo field where it
  actually happened on screen — through the quarter turn the board takes on a phone, so the sound
  never ends up at right angles to the picture. Because the design is data rather than a graph of audio
  nodes, it can be rendered offline and measured: `npm run games:sound-check` holds every cue to within
  1.5 dB of the level it declares, which is how the dice were caught sitting almost 12 dB under
  everything else. Auto-roll, auto-move on a forced
  play, sound and move hints are per-device switches in the table menu; none of them can affect the
  game, because each one only asks the server for something the server had already decided was legal.
  Every point is a real focusable element with a label, and `prefers-reduced-motion` is honoured
  throughout.
- **match play and the doubling cube.** A match is played to N points: a game is worth 1, a gammon 2
  and a backgammon 3, and either player may turn the cube to double what the *game* is worth. Taking a
  double doubles the value **and hands the cube to the taker**, who alone may turn it next — that
  transfer is the whole strategic content of it. Dropping ends the game at the value *before* the
  double, so a dropped 2 is worth 2 and not 4. **Crawford** is honoured: the one game after either side
  reaches match point has no doubling, or the trailer would double for free every game.
  **The cube multiplies points, never money.** A stake buys a seat in the *match*: the pot is both
  stakes, the rake comes off once, and a match won at a cube of 64 moves exactly the coin a match at 1
  does. That is why adding all of this changed the escrow, the settlement and the ledger by **zero
  lines** — and it was proved on production rather than argued, with a probe that books a 5‑point match
  won by a gammon at a cube of 8 and asserts it pays what a single game pays.
- a **live match** over a SignalR hub at `/play/backgammon`: matchmaking, a server‑authoritative
  clock, reconnect, and an append‑only transcript. Every roll and move is decided by the engine on
  the server — the browser renders and requests, and a client that asks for something impossible is
  refused rather than trusted. The clock is enforced by a sweeper as well as by play, so an
  abandoned game ends on time instead of hanging forever, and the transcript cannot be rewritten:
  the database refuses an `UPDATE` on a recorded ply.
- **provably‑fair dice, and a page that proves it.** When two players are matched the server
  publishes `SHA256(seed)` and commits to a TRON block height that has not been produced — so it
  cannot generate seeds until one of them wins, because you cannot simulate what depends on a block
  nobody has mined. Each player contributes their own seed. Every roll is an HMAC over those inputs,
  with bytes that would skew the die discarded rather than reduced. There is deliberately **no
  fallback**: a match without a commitment refuses to roll at all.
  When it ends the seed is published and **[`/verify/game/{id}`](https://myclover.win)** recomputes
  the whole match in the reader's own browser — every roll re‑derived, every move replayed through a
  TypeScript port of the same rules engine, every position hash rebuilt. The two implementations are
  pinned to one shared fixture file so they cannot drift, and `npm run games:verify-check` runs the
  real verifier against it.
- **one table at a time, and the stake is held the moment it starts.** A player who is losing cannot
  slip away and empty their wallet before the settlement reaches it, and that is enforced twice rather
  than hoped for. First, a player may be seated at **one match on the whole platform** — not one per
  game — because every table is a claim on the same wallet; a second one is refused, naming where they
  already are. Second, the stake is a **hold** recorded the instant the board is dealt, and *every*
  path that can spend coin subtracts it: withdrawals, lottery tickets, creator plans and invitations,
  tournament buy‑ins, and joining another match. A hold only some paths respect is not a hold — the
  failure mode is not a refused transfer, it is a winner who cannot be paid. That sentence used to be
  an intention repeated in five hand‑copied formulas, two of which had already drifted; it is now a
  single SQL function every one of those paths calls (see *Wallets & payments*). The hold is taken as a **write under a row
  lock**, both players locked in a deterministic order, so two matches racing for the same last coin
  serialize instead of both succeeding; and it is released when the collection **confirms on‑chain**,
  not when the match ends, because that gap is exactly the window in which the chain still shows coin
  that is already spent.
- **staking, escrow and settlement.** This platform has no internal balance — a user's money is the
  on‑chain balance of their own custodial wallet — so a staked match does not move anyone's coin
  while it is being played. It takes a **hold**: a ledger row that reserves the stake where it sits,
  and that every path able to spend that wallet subtracts, including the withdrawal path. When the
  game ends, the result and the money are booked in the *same database transaction* that writes the
  final move, so there is no window in which a match is over but unsettled. Then exactly one transfer
  happens — from the loser's wallet, because the winner's own stake never left theirs, and sending it
  out and back would only burn network fees. The winner is paid once the chain confirms that
  collection, not when it is broadcast; the table says which of those two is true rather than
  blurring them. A voided match costs no transfers at all: nothing had moved. Every match satisfies
  `Σ(stakes held) = Σ(paid out + rake + refunded)`, and that is *asserted before each write commits*
  rather than checked by a report afterwards — an unbalanced ledger cannot be written in the first
  place.
- **a mixed wallet that can say which part is whose.** A game's wallet is the one treasury wallet
  whose balance is not all the platform's: between a settlement's two legs it holds a loser's stake
  that is owed to the winner, and the platform's rake is simply what does not leave. That made it
  unsweepable for a while, which was safe and left real revenue with no exit. It is sweepable now —
  but only down to what it owes. The admin panel shows the balance split three ways (the platform's,
  owed to settling winners, operating reserve), and a sweep recomputes that split *at the moment it
  runs* from the same match rows the settlement path writes, refusing anything larger. So a match that
  settles between pressing the button and the transfer going out makes the sweep send **less**, never
  take a player's stake. The destination is registered in advance and is never part of the request,
  exactly like every other treasury exit.
- **fair play: only the clock takes a game away.** Losing your connection pauses nothing — the reserve
  absorbs it, and coming back inside it costs you no penalty. The one kindness is a **grace floor**:
  drop while it is your turn and your reserve is nearly gone, and the flag cannot fall for another
  thirty seconds. Once per match, spent the moment it is armed, so drop‑reconnect‑drop buys nothing.
  Everything else is machinery for the same promise — that a match holding money can always reach an
  end. Challenges nobody took expire; a match whose stored position becomes unreadable is **rebuilt
  from its own append‑only transcript**, replayed through the same rules engine and accepted only if it
  reproduces the recorded position hash; and only what cannot be rebuilt is voided, with both stakes
  returned and a human told. That is not a claim on paper: a multi‑game match carrying real cube
  actions has been corrupted **on the production database** and rebuilt by the running server, while a
  second copy of the same transcript whose recorded score had been altered by one point was **refused**
  — because a position restored under a score nobody can justify is worse than a match left for a human. Anything genuinely ambiguous parks for an admin verdict with the stakes
  still held, and awarding or voiding it is an approval‑gated action that moves the money through the
  same settlement path ordinary play uses.

- **an admin control room for all of it.** Visibility is three independent switches — is the section
  live at all, is this game ready, and which kinds of visitor may see it — and every one of them is
  now a control rather than a SQL statement, alongside the stake bounds, the rake and the clock.
  Beside them sit a live‑match monitor, an inspector that draws any match's stored position from its
  transcript, the disputed‑match queue, the escrow ledger with its settlement audit, and usage
  metrics. The verdict buttons call the same database functions ordinary play settles through, so
  there is exactly one implementation of ending a match that holds money. One thing there is
  deliberately *not* a row for: whether a player is actually connected. That is the API process's own
  socket table, and a database row claiming "both connected" would survive the restart that made it
  false — so the panel asks the API, and shows "we have not been told" as its own state rather than
  colouring a silent answer red.

- **a public face that stays invisible until it is opened.** `/games` and `/games/backgammon` explain
  the section to logged‑out visitors and to search engines: the game's own artwork as a hero, how the
  dice are proven fair with a link to a real finished match, a rules primer, a worked stake example
  computed by the same function that pays the winner, and an activity strip that reports counts and
  never names anyone. Visibility is not re‑implemented there — the pages ask the API with no
  credentials at all, exactly as a crawler does, so a hidden section comes back empty and every one of
  them 404s. The same read gates the sitemap, the AI‑crawler guide and the link from the lottery
  browser, so a section that has not been launched is silent everywhere rather than merely unlinked.
  The public **tournament** pages are gated the same way and by the same rule: while the tournament
  switch is off, `/tournaments` shows nothing, no nav anywhere offers it, the sitemap and `/llms.txt`
  do not mention it, and a direct link to a bracket answers "not available" with `noindex`.

- **a showcase you arrive in, not a table you are dropped at.** Signed in, **Games** opens `/play`: a
  card per game — artwork, what it costs, the house cut, and whether anybody is waiting for an
  opponent right now — and clicking one opens that game's lobby, where the stake and the opponent are
  chosen. It exists because the menu used to point straight at the backgammon table, which is correct
  for exactly as long as there is one game. **The same card component draws the public hub**, so the
  tile someone clicks before registering is the tile they meet again afterwards. The picture itself is
  registry data (`games.cover_image_url`), which means **a second game arrives with its own artwork by
  being a row** — no component to edit, no deploy — and a game with no picture yet gets a designed
  fallback rather than a hole.

- **a lobby that asks the money question first.** The opening choice is two buttons — play for free, or
  play for TRX — and the amount picker is something the staked branch reveals. It used to be inferred:
  a *Free* chip sat in the same row as 10 / 20 / 50 / 100 TRX, so the only decision on the page with
  consequences outside the game looked like the smallest of five amounts. The page also uses its width
  now, with the list of people waiting for an opponent beside the choice rather than below it.
  Pressing either button opens a guided dialog — quick game, or play a friend by link or by username —
  which is a **bottom sheet on a phone**, traps focus, closes on Escape and hands focus back to the
  button that opened it. Closing it at any step creates nothing, because every branch makes its
  challenge on its last press.
  The staked branch opens on an amount **table** rather than a row of chips: every row carries the live
  dollar value and **what the winner is actually left holding** once the rake and the chain have taken
  theirs — computed by the same function that pays them — with the full terms restated underneath
  whenever the amount changes. Whether you can *afford* an amount is deliberately not re-checked in the
  browser: the server's own check subtracts your admin freeze, in-flight withdrawals, existing game
  holds and the chain's fee reserve, and refuses with the exact figures. A looser copy of that rule in
  the page would say yes and then be overruled.
  Inviting a friend adds one more step — the **terms**: a **match length** (a rail of the lengths the
  server offers, 1 to 15 points, where 1 is the single game this section has always played) and the
  **clock**: Speed, Standard or Casual, with the seconds spelled out beside each name. The browser sends the preset's *name*, never a number of milliseconds,
  and the server resolves it against its own list; anything else is refused rather than quietly played
  as Standard. That is not ceremony — the clock is what decides when a staked match times out, so a
  clock chosen in a browser would be one player setting a term of the bet. The seconds on screen are
  the server's own, published from the same list it enforces, so the invitation cannot advertise a game
  it would not play. **Quick match never offers the choice, and the endpoint does not even accept
  one**: it posts a challenge whoever presses play next can claim, and two strangers cannot have agreed
  a clock between them. A speed is choosable exactly where somebody accepts it by taking the invitation.

- **a lobby that knows who a challenge is for.** Pressing "find a game" still takes whoever is
  waiting, but a challenge can now also be addressed: to one player by username, or to whoever holds
  a link you send. Those are not the same thing as an unlisted match id — the claim path stores who
  may take a challenge, so the friend you sent a link to cannot have it sniped by a stranger's quick
  match thirty seconds before they open it. The lobby that lists all this is authenticated and names
  the challenger, because "play @someone" and "rematch" cannot mean anything otherwise; what it never
  shows is a user id, a balance, or somebody else's private challenge.
  Once you have made one, **the invitation is the screen** — not a text button beside a settings
  toggle. The waiting board carries the link in a real field, a full-width Copy button, Telegram,
  WhatsApp and X, and two lines saying what happens next and that nobody else can take it. If the
  clipboard refuses — an insecure origin, Safari outside a gesture it trusts, a denied permission — the
  whole URL is selected for you and the page says so, instead of a button that appears to do nothing.
  A challenge addressed to one person shows no link at all: it is already at the top of their lobby,
  and nobody else could take it holding the id.

- **the states nobody demos, drawn on purpose.** Whether this game takes stakes at all is a question
  with three answers — still loading, no, and *we could not ask* — and they used to render as the same
  page, so a player whose connection had dropped was quietly told the platform does not do stakes. Each
  one now says which it is, the unreachable case offers a retry, and the stake button's place is held
  while the answer arrives so nothing moves under a thumb that was already reaching for it. The text on
  these dark surfaces was measured rather than eyeballed: the quietest tier — the one that draws the
  stake terms, the dollar value and the clock — was at **3.4:1** against its real composited backdrop,
  under the 4.5:1 that WCAG AA asks for text that size, and is now comfortably over it. Every control
  in the flow is a 44 px target, and opening the setup dialog puts the caret on what the step is *for*
  rather than on the way back out of it.
- **your own record, and a match you can take apart.** A history screen with the tally that matters —
  played, won, win rate, and what staked play did to your balance, computed by the server rather than
  re‑derived in the browser — and a **match‑details screen** for any finished game: the move list
  beside the board, a gold arrow over the position showing where the checkers came from, and filters
  for the turns worth finding again (hits, doubles, bear‑offs). Every figure on it is counted from the
  transcript rather than asserted.
  **What it deliberately does not have is an opinion.** The obvious thing to copy here is a
  performance rating, an error count, a blunder count, and for every turn the moves you could have
  made ranked by win probability — all of which come from a bot evaluating positions. There is no such
  bot here, so none of those numbers appear. What replaces them is the thing a bot cannot do: expand
  any turn and it shows the exact message that was HMAC'd to produce those dice, re‑derives them from
  the published seeds **in your own browser**, and tells you whether the result matches what was
  recorded. The replay itself is not a second implementation of the rules either — it runs the same
  verifier the public proof page runs, so a position it cannot reproduce stops the replay and says so
  instead of drawing a board nobody played. A voided match is drawn as its own outcome rather than
  folded into losses, because a player who was refunded did not lose.
- **the whole surface in 22 languages**, through the same gate the rest of the app passes — the table,
  the lobby, the pot, the fairness panel, the history and the replay. The app's own navigation grows a
  Games entry, and the first‑run tour a step to match, but only when the API says this viewer actually
  has a game to play: the menu asks rather than knowing the rule, so closing the section removes the
  entry with nothing to deploy.

- **match play — a match is no longer one game.** Inviting a friend offers a **match length** beside
  the clock: first to 3, 5, 7 … up to 15 points, where a **gammon is worth 2 and a backgammon 3**. The
  table carries the running score, names what each game was worth as it ends, and reports the match on
  the result card. The server plays the games through as **one match, settled once at the end**, and
  the public verifier **recomputes a match's score from its own transcript** instead of repeating what
  the record claims — so the score is checkable rather than asserted.

  The stake buys a seat in the **match**. Points and the cube multiply the *score* and never the
  stake: the pot stays flat and settles once, so the escrow and settlement path is exactly what it was
  before any of this.

- **the doubling cube.** A match is played with a cube on the rail: offer a double before you roll,
  and your opponent either **takes** it — the game is now worth twice as much and the cube becomes
  theirs to turn next — or **drops** it, ending the game at what it was worth before. The **Crawford
  game**, the one game after either player reaches match point, is played without it. Where the cube
  sits *is* the information: low is yours, high is theirs, centred is nobody's. When you may not
  double the button says why rather than disappearing, in all 22 languages.

  **The cube multiplies POINTS, never money.** The stake buys a seat in the match, the pot stays flat
  and settles once — so a game worth 16 points moves exactly the coin a game worth 1 moves. That is
  checked rather than claimed: a probe on the live database plays both through the same escrow and
  shows they book identical ledger rows. Both replayers — the one that rebuilds a crashed match and
  the public one a stranger runs — **recompute the multiplier from the doubles rather than believing
  what the record says about itself**, so a doubled score is verifiable, not asserted.

Progress and the phase plans live in
[`docs/games-backgammon-plan.md`](docs/games-backgammon-plan.md) (the section),
[`docs/games-lobby-redesign-plan.md`](docs/games-lobby-redesign-plan.md) (the entry flow, closed) and
[`docs/games-match-play-plan.md`](docs/games-match-play-plan.md) (match play and the doubling cube —
live).

**Creator-hosted tournaments.** A creator hosts a backgammon tournament the same way they host a
lottery: an on-chain buy-in, a provably-fair bracket draw anchored to a TRON block, and a public live
bracket page from the first round to the final. The one idea it all hangs on is that a **tournament
match carries no stake** — money lives only at the two edges (the buy-in, counted on confirmation
finality, and the prizes, paid with the same pending+retry machinery as the draw fees), so everything
in between is the existing match engine untouched.

**All seven phases are built and deployed, and the section is now open.** A creator hosts a tournament, publishes it, and
takes registrations. At the deadline the platform's own clock closes them and publishes the
commitment — the hash of a secret seed, a hash of the field, and a TRON block height that has not
been produced yet, so nobody can generate seeds until one produces a bracket they like. Once that
block exists its hash is folded in and the pairings fall out; anyone can recompute the whole thing at
`/verify/tournament/[id]`, with no account, in their own browser, from published data. **Then the
bracket plays itself:** a round opens, every pairing gets a board on the ordinary table with no stake
on it, winners are carried into the next round, and the final crowns a champion.

**And you are told what happened to you, as it happens.** A tournament is the one place on this
platform where something can happen to a player who is not looking: a round opens without anyone
pressing anything, and in a scheduled event the gap between winning a match and hearing anything else
can be two days. So each player is told when their board exists and how long they have to take it,
when their next appointment is and again before it arrives, that they are through and how much of the
field is left, and that they are out and where they finished. **The message that says the money
arrived is a separate one**, sent when the chain confirms the transfer and never when the result was
booked — a prize, a host fee and a refund each say plainly which of the three they are, because a
cancelled tournament's entry coming back is not a win.

**And the app carries that obligation onto every page, not just the tournament's own.** Being told is
not the same as being reachable. Somebody signs up, sees the event has not started, and closes the
page — which is the ordinary thing to do — and comes back later with no idea where the thing they
joined lives. Meanwhile the round can open without them. So every signed-in page now asks one small
question on load, on every return to a backgrounded tab, and after every notification: **where is this
player expected right now?** The answer is a single ranked row across all their tournaments, because a
list of five would make the reader do the triage — a board under way outranks a forfeit clock, which
outranks an appointment, which outranks anything merely informative, and the nearest deadline wins a
tie. Nothing is owed to somebody already knocked out. When the answer is quiet it is a pill beside the
notification bell — what you are in, and when it starts. When a board is actually dealt it becomes a
**red bar fixed to the bottom of the screen at every width**, counting the forfeit window down to the
second, naming the round and the opponent, with one button that goes to the table — and it
**collapses but cannot be dismissed**, because a close button on a forfeit clock is a control whose
only purpose is to help someone lose a match they paid to enter. While that clock runs the **browser
tab itself becomes the countdown**, title and icon, which is what reaches a player whose attention is
in another tab. It goes silent at the table: a banner telling you to go where you already are is
noise, and on a phone it would be noise sitting on top of the board.

**And a published tournament tells its host where it now lives.** Publishing used to move a pill from
*draft* to *registration* and stop there, which answers the wrong question: the host's next move is to
send people to it, and the only mention of the public address was a quiet link at the very foot of the
page, below the terms. A published tournament now carries a share card directly under its controls — a
QR code, the link, the short code behind it, and a copy button on each. The link is built from that
short code rather than the tournament's id, because the API resolves either and ten characters survive
being pasted into a chat message where thirty-six do not; the public page still declares the id as its
canonical, so only one of the two is ever indexed. It is deliberately not called a *referral* link,
unlike the lottery's: nothing pays a host for bringing somebody in, and a label promising otherwise
would be a promise the settlement code has never made. Everyone sees it rather than the host alone — a
field fills faster when the players already in it can invite too. A **draft** never shows it, because
nobody but its creator can open a draft and the link would 404 for every person the host sent it to;
neither does a cancelled one, there being nothing left to invite anybody to.

**And anyone can watch, in their own language, without an account.** `/tournaments/[id]` is the public
bracket: the tree round by round, live scores that refresh themselves while a round is being played,
a round selector that shows one round at a time on a phone and the whole tree on a desktop, and a
player search that lights up one person's path through a field of hundreds. **The tree itself shows
the route, before anyone searches for it:** each match draws one rounded connector into the match it
feeds, and the connector leaving a decided match is lit — so a winner's way through the rounds is a
line you follow with your eye. A match is not a box, deliberately. The two seats are the cards and
everything between them is air, because the layout that keeps the tree aligned also makes a later
round's slot several times taller than an early one, and painting that slot marooned two names in the
middle of an enormous rectangle. On a phone, where the connectors would point at columns that are not
on screen, a rail down the left of each pairing says the same thing instead. Every finished match links
to its own replay page, and the draw links to the page that re-derives it. It is a **reader** and
nothing else — the tree comes from the server that drew it, never recomputed, because a page that
worked out its own pairings would be a second opinion about who is playing whom. It carries
`SportsEvent` structured data and the same 22-language URL cluster as the rest of the public site.
Two things it deliberately does **not** do: it never subscribes to the database directly (an anonymous
subscription would need a grant that no row policy could scope to the on/off switch, so the page asks
the API instead), and it never caches a tournament — switch the section off and the very next request
says so, because a page that outlived the thing it described would be publishing something the
operator had already withdrawn.

**And the money is divided.** An entry fee leaves the player's own wallet when they register and is
counted only once the chain calls it final — a payment that has merely been broadcast never occupies
a seat, never counts toward the host's minimum, and never enters the draw. At the end the pool is
split by the shares the host locked in when they published, the platform's 10% and the host's 10%
come off the top, and every prize goes out with the same retry-until-confirmed machinery the lottery
payouts use. If the tournament is called off, or never reaches its minimum, every entry comes back in
full. **Whatever came in is exactly what goes out** — the database refuses to record a division that
does not add up, so an unbalanced tournament cannot exist rather than merely being reported later.
The largest entry fee the platform will accept is a number an operator can see and change, not a
condition buried in code.

**Players who go out in the same round finish level, and share.** Both semifinalists are third —
neither did better than the other — so the third and fourth prizes are pooled and split equally
between them. Paying one of them more because a random draw had seeded them lower would be paying out
on a coin flip, and playing extra matches to separate them is not the tournament anybody entered.
Rounding never favours the house: leftover fractions go to the champion. The public prize table says
this out loud rather than quietly picking one of them: a shared place lists **every** player who holds
it, and the amount beside them is labelled as the band's rather than any one person's. The table wears
its podium: gold, silver and bronze for the first three places and a cup for every place below them,
keyed to the place itself rather than to the row's position, so a split written in any order still
hands each medal to the place that earned it.

**Nobody is put on a clock they were not told about, and nobody is thrown out of a game they are in
the middle of.** A pairing gets a fixed window to take its seat; the platform announces it, and a
player who does not show forfeits that match — a *walkover*, which is not the same thing as a *bye*
and is never called one. Because a player may only be at one table at a time anywhere on MY CLOVER, a
player who owes a tournament round is refused a casual game rather than being seated into a conflict,
and one who is still finishing a casual match when their round opens simply keeps their board until
the window runs out. If the window ever closes on a pairing the platform failed to seat for its own
reasons, nobody is forfeited at all: the window is extended and an operator is alerted. Everyone
knocked out in the same round shares a placement, because two players who lost their semifinal did
exactly as well as each other.

**Two formats, and the difference is when your board is dealt.** A *live* tournament runs in one
sitting: rounds back to back, a few minutes to take each seat, up to 64 players. A *scheduled* one
gives each round a window of 12, 24 or 48 hours and reaches **1024** — and because a whole day is a
long time to be told to sit still, the board is **not** dealt when the round opens. Each pairing gets
an appointment, defaulting to the round's own deadline, and the two players may agree an earlier one
between themselves; nobody may push a match back, because a round the rest of the field is waiting on
is not two players' to extend. Both are told when their appointment is and reminded before it, which
is the only thing that makes an automatic time fair. That design is not a preference: a dealt board
holds both players' seat everywhere on this platform, so dealing one at the start of a 24-hour window
would lock two people out of every table for a day.

A field that is not a power of two is filled out with **byes drawn by the same provably-fair
mechanism as the pairings**, so nobody who paid an entry is ever turned away, and neither the host
nor the platform can choose who sits out a round — anyone can recompute it. Below the host's minimum
the tournament cancels and refunds in full, the same way a target-based lottery does. Tournaments
record the network they were created on, so testnet and mainnet events are independent and the
platform's network switch only affects new ones.

**Two accounts in one bracket is a different question from two accounts in one match.** In a free
one-off game, two people sharing a home connection is a housemate playing a housemate and means
nothing. Inside a bracket it can mean something else: one account throwing a match to push the other
toward a paid place, funded by everybody else's entry fee. So the operator's view of a tournament
reports pairs of entrants who share a login address or a device **and whether the draw actually put
them against each other** — and, when it did, whether that match was played or conceded without a
move. It is a flag for a person to read and nothing else: sharing an address is ordinary, and no
result, placement or payment is ever changed by it automatically. Everything else an operator needs —
the frozen terms, the published commitment, the whole tree, and **who was paid what** rather than only
a total that balances — is on the same page.

**And there is a way in — now a top‑level one.** Tournaments began life reachable only from inside
backgammon, which was correct while backgammon was the only game and wrong the moment the section was
meant to hold more than one. So the app's own navigation now carries **Tournament** as its own entry,
beside Games rather than inside it, leading to `/play/tournaments` — a room that belongs to the
section rather than to any single game. It appears on exactly the same condition Games does: if this
viewer has no playable game, there is no tournament to host either and no entry is drawn.

**And that room is ivory, because the dark cloth belongs to the game.** The games hub, the backgammon
lobby and the board are deep forest for one reason: a player is sitting at a table. Everything else on
this platform — the dashboard, the wallet, the lotteries — is the ivory theme, and a tournament is an
appointment you make rather than a game you are in. So the room takes its colours from the app's own
tokens rather than declaring a palette, and it is the one page in `(dashboard)` that deliberately does
**not** call `useDarkDashboard()` — on an ivory page that hook would invert the header icons to
white‑on‑ivory and cause the exact bug it exists to fix.

It carries three tabs, and each is a different question answered by the server rather than by a
filter in the browser: **Tournaments** (everything this viewer may see), **Hosted by me**
(`mine=true`, applied in SQL — and it fails closed, so an anonymous caller asking gets nothing rather
than everything), and **Top players**. A creator also gets **Host a tournament**, which opens the
existing wizard re‑skinned ivory rather than a second copy of it: that form carries fixes invisible in
a diff, and a duplicate would be a duplicate of the bugs too.

**A card's badge shows one icon, never two.** Finished, cancelled and live say it with a mark alone —
the word is dropped from the badge but kept as its accessible name, because an icon that says nothing
to a screen reader has been broken rather than simplified. Everything still ahead of itself shows its
*format* instead (one sitting, or deadline rounds), which is what a reader is actually choosing on;
a terminal state outranks the format because it is the newer fact. Amounts carry the TRON mark on the
number itself rather than in a corner of the card, so it appears exactly when coin is involved and
stays attached to the figure it describes once a second chain settles.

**The leaderboard counts; it does not rate.** Titles, podiums, tournaments played and prize won, all
computed from **finished** tournaments and from the placement the bracket itself recorded — a
cancelled tournament counts for nobody, and prize money is the third sort key rather than the first,
because ranking by prize ranks by the buy‑in somebody could afford instead of by how they played.
There is deliberately no rating number: this platform's whole claim is that a stranger can recompute
what it shows, and a score derived from a formula nobody can check would be the one screen that
cannot be checked.

The URL is `/play/tournaments` and not `/tournaments` for a reason worth stating, because the
tempting fix is the dangerous one. `/tournaments` is the **public** bracket surface, matched by prefix
in `proxy.ts` and returned *before* the auth check — an authed page under it would be served to
anybody, logged out, with no guard. Nor can it be repaired by protecting `/tournaments`: that list is
tested with a plain `startsWith`, so protecting it would put a login wall in front of the one page the
whole section exists to be seen on. `/play` is already guarded and contains no public route.

Signed in, the backgammon lobby's right‑hand rail also carries a tournaments
card under the open challenges: what a tournament is, in the destination page's own words and in all
22 languages, and one button through to the room. It sits in the rail rather than the main column
because the rail is the part of the lobby about other people — who is waiting, and what else is being
played here — while the main column has already answered "how do I start a game". It is gold rather
than the rail's emerald on purpose: a challenge is somebody at a table right now, a tournament is an
appointment, and a player who joined one expecting an immediate game is exactly who this section
cannot afford to confuse.

**The room itself is built for a table that grows.** It is a grid of cards with a search box and a
country filter, and **every one of those narrowings happens in SQL** — the page holds exactly the
twelve rows it is showing and asks for the next twelve when you want them. The shape it deliberately
avoids is the easy one: fetch every tournament once and filter the array in the browser. That is less
code and it feels instant, and its cost is not the loop but the *fetch*, which has to grow to the size
of the whole table for the filter to be correct. Search matches the title **or the host's name**,
because someone looking for "a tournament by @someone" is as often searching for the person as for the
event. The country filter offers only countries that actually host something, and the list of them is
computed from what the *search* matched rather than from what the country filter left — otherwise
choosing one country collapses the dropdown to that single option with no way back.

Each card names its host with their **flag**, from a two‑letter country code: the API ships the code
and the browser turns it into both the flag and the country's name *in the reader's own language*, so
no country name ever travels the wire in one language to be shown to a reader of another. The status
is coloured by what it means rather than by rotating a palette — emerald for the one you can still
enter, gold while the bracket is being drawn, a live red with a pulsing dot for one being played right
now, and a cool filled slate for a finished event, because a washed‑out grey beside a live tournament
reads as broken rather than as done. Cancelled is the only rose one, so the two ways a tournament can
stop are never the same colour.

**A tournament's own page leads with the bracket, and the bracket is a tree.** It used to be columns
of small boxes with nothing between them, which asks a reader to reconstruct who played whom by
counting rows — the one thing a bracket exists to save them from. It now draws the edges: each
pairing is two seats with an avatar, a flag and a score, the winner is marked, and a line runs from
every decided match to the one it feeds. The geometry is not computed from measured elements; it
falls out of the layout, because every round distributes its matches over one shared height, which
puts round N's match exactly on the midpoint of the two that feed it — true at eight players and at
a thousand and twenty‑four. Below 900px the tree becomes one round at a time, since an edge drawn
toward a column that is off screen is a line to nowhere.

The rest of the page took colour with it. It had been six identical panels, so the prize pool — the
reason anyone opens a tournament at all — carried exactly the weight of the registration deadline.
Each section now owns a hue on a thin rail: emerald for what you can act on, gold for the prizes
(with the podium's own three colours), blue for the bracket, violet for the draw, slate for the
terms. And **the page that proves the draw now ends at the chain rather than mentioning it.** The
anchor block is the single input on that page that neither the reader nor the platform could
influence — everything else there is arithmetic their own browser just performed — so it gets a card
with the block height, the network, the hash being checked and a button through to TronScan, instead
of the footnote it used to be.

**Hosting one asks the money question first.** The form is three steps — what it is, what it costs,
who plays — and the middle step is a fork rather than a field. A free tournament genuinely has no
buy‑in, no pool and no split to argue about; it plays for the title. So choosing "free" does not grey
those controls out, it removes them: a disabled field still asks to be read. Choosing "paid" brings
back the entry fee and the prize split, and shows what a full field would actually be playing for
once both cuts are taken out — before publishing terms that a database trigger is about to freeze
forever.

**The host does not set their own fee, and never should have.** A lottery here has always paid
**10% to the platform and 10% to the creator**, leaving 80% for the winners. A tournament used to
take 5% and then ask its host to invent their own cut somewhere between nothing and a tenth — the
same product answering the same question two different ways depending on which thing you were
hosting. Both numbers are now the platform's, they are the lottery's numbers, and the form **states**
them instead of asking: a bar showing where every entry fee goes, and the note that both shares are
fixed. The server does not read a host fee out of the request at all. They are still settings an
operator can see and change rather than constants buried in code, and every tournament records the
pair it was created with, so retuning the platform never touches an event already advertised.

**The public bracket is a tree, not three lists side by side.** Anyone can watch a tournament without
an account, and that page stays dark like the rest of the public Games section — but what it drew was
three independent columns that happened to be adjacent: a semifinal sat beside round one's *second*
match rather than on the midpoint of the two feeding it, with no line between them. Now every round
distributes its matches over the same height and takes an equal share each, so round two's match
lands exactly on the midpoint of its two feeders — no measurement, correct at eight players and at a
thousand — and real connectors are drawn between them, brightening once a match is decided so a
player's path reads backwards as well as forwards. Below the width where the whole tree fits, one
round shows at a time and the connectors disappear rather than pointing at columns that are not
there.

**The whole section is the app's own ivory, and the dark cloth stays with the game.** A player at a
board is at a table — the lobby and the board itself are deep forest for that reason. A tournament
page is not a table: it is terms, money, a field list and a bracket you read, which is paperwork and
belongs on the same ivory every other page of the app uses. The tell was walking from the ivory
tournaments hub straight into a near-black tournament page one click later: same product, two skins.
Every colour on it is now checked rather than chosen — the bright accents a dark ground needs
(a pale gold, a light blue) read at 2-3:1 on ivory and are simply invisible as text, so a hue used as
a *fill* and the same hue used as *text* are two separate values, and the whole page is verified at
4.5:1 or better before it ships.

**A draft says what it is.** A `DRAFT` chip in the corner is a label, not an answer, and the two
questions a creator actually has are whether anyone else can see it and what happens when they press
Publish. Both are answered on the page now. And rather than showing a row of prizes against `0 TRX`,
a draft shows what a full field *would* play for — marked as an estimate, computed from that
tournament's own frozen fees, and never confused with money that has actually arrived.

**And the controls are the platform's own, all the way down.** A form that looks like the app right
up until you click it is arguably worse than one that never did — and that is what a native
`<select>` and a native `datetime-local` give you, because the option list and the calendar are drawn
by the *operating system* in its colours, at its size, with its blue selection bar. No amount of CSS
reaches either of them. So the wizard has a real listbox — a button, a popup, arrow keys, Home/End,
type-ahead, and the ARIA a screen reader needs — and it shares the lottery's calendar rather than
carrying a second one. Both popups position themselves in viewport coordinates, because the panel
they live in clips its own contents to round the accent rail down its left edge, and a dropdown on
the last row of a step would otherwise be cut in half. A dropdown also matches its trigger's width
without ever being *starved* by it: on a control as narrow as the picker's hour box, the list's own
padding, the tick column and a scrollbar between them left nothing for the text, so every hour read
as an ellipsis. It now takes whichever is wider — the trigger, or what the options actually need.

**And the split itself is the host's to draw.** Choosing between four named presets was the other
place a tournament asked less than a lottery does. Now it asks the same thing: how many winners, and
what each of them gets — medals, a running total that has to reach exactly 100%, and a cap of half
the field, because paying somebody knocked out in round one turns a tournament into a partial refund
with extra steps. The four old splits survive as starting points. **No numeric field on that form
starts at zero or rewrites what was typed** — both are bugs that have bitten here before: a prefilled
`0` a creator does not notice ends up in front of the number they meant, and a stepped numeric input
will quietly turn a typed 20 into an 18. Every one of them keeps the raw string exactly as entered
and *reports* whether it is valid.

**And no press ever does two things.** For a while the third step could not be reached: leaving the
money step created the tournament outright, so every draft carried a field nobody had been asked
about. The cause was that the rail's "Continue" and its "Create as draft" were the same button —
identical markup in the same slot, which React keeps as one element and merely re-labels — so
advancing to the last step rewrote, mid-press, what the button being pressed *was*, and the browser
finished that same click by submitting the form. The two are now separate elements that mount and
unmount, a press can only ever complete on the control it began on, and the form itself refuses to
create from any step but the last, so the Enter key means "go on" everywhere it is not the end.

**Everything with money on it follows the network the platform is switched to.** A tournament records
its network the moment it is created, from the same setting the admin flips, and every wallet lookup,
transaction row and gas reserve on its money path reads that value rather than a global — so a
testnet tournament pays testnet prizes and a mainnet one pays real ones, and the two never mix. The
explorer links follow the same rule but per row: a tournament drawn on Nile keeps pointing at the
Nile explorer after the platform moves to mainnet, because its anchor block only ever existed there.

**A draft is a draft, so it can be changed.** Creating a tournament leaves it unpublished, and until
it is published every term is editable — the same three‑step form reopens with everything filled in.
That is what makes the extra press worth making: previously a creator could only publish or start
over, which turned a typo in the title into a cancellation. The database has always allowed it; the
terms lock fires the moment a tournament *leaves* draft, not while it is one. Publishing itself asks
in a dialog that names what is about to be frozen, rather than the browser's own grey box — which
speaks the browser's language rather than the reader's, cannot say what "OK" is agreeing to, and on
some mobile browsers is suppressed entirely.

**Entering a paid tournament is a purchase, and it now looks like one.** The money always moved the
way a lottery ticket's does — charged on registration, booked only once the chain confirms it,
refunded in full if the tournament never reaches its minimum. What a player never saw was that it
moved: they pressed a button, watched a spinner, and were left with nothing to look at.

Now a paid entry opens a window on it. You see what you are entering and what it costs, and before
any coin leaves you are told the one thing that matters: **below the minimum the tournament is called
off and your entry fee comes back in full, on‑chain, to the wallet it left.** Then you watch it
happen — first the wallet being asked to send, then the honest second state, *the coin has left and
the network is confirming it*, with the transaction linked the moment it exists. Closing that window
cancels nothing, because by then there is nothing to cancel; the tournament page shows the payment
still settling and hands the window straight back, resuming where it was. If the chain rejects the
transfer, the entry says so plainly and says the thing a player actually needs to hear — **nothing was
charged** — rather than showing a spinner forever. And a payment that simply outruns the wait is
reported as still settling, never as a failure.

The figure it shows is **the amount actually charged, read from the transaction rather than from the
advertised price**: those agree today, and a receipt built on what a tournament advertises stays right
only until the two diverge. Anything paid back out carries the kind the *ledger* recorded, since a
prize, a host fee and a refund all leave as the same transaction type and the transaction genuinely
cannot tell them apart.

A free entry is still one press. A purchase flow with no purchase in it is ceremony.

The seat count is also honest now. It is three numbers for the three questions that exist — how full
it is, how big the confirmed field is, and how many buy‑ins are still settling — because the page and
the capacity gate had been answering the first two with one number, and at the boundary that showed a
player a free seat and then refused it.

**And it leaves a receipt.** The same paper a lottery ticket gets: one branded document you can save
as an image, print as a PDF, or hand to someone, with a QR that opens the payment on the block
explorer. It records what you paid, which tournament, the host, the field you entered, your seed once
the draw has published one, and the transaction that settled it — and it is stamped CONFIRMED only
once the chain has said so, PENDING while it has not.

Every figure on it is a fact that was recorded rather than one the page worked out. The prize
projection deliberately is not on it: that belongs on the tournament page where it is visibly a
projection, and a saved document promising a prize pool becomes a false statement the moment the
field comes in smaller.

A refund gets the same document, restamped **REFUNDED**, carrying the refund's own transaction. It
shows three figures, because three things are true: what came back to your wallet, what was booked
back, and the network fee between them — printing one as the other would be wrong by a fee every
time. Both receipts stay reachable from the tournament page for as long as your entry exists.

**And your wallet history agrees with all of it.** A tournament row there now says what it actually
was — an entry, a prize, a host fee, or an entry refunded — read from the ledger rather than from a
transaction type that calls all three payouts the same thing. It also *counts* the right way: these
rows had been rendering as money leaving, in red, and exporting to CSV as negative numbers, so an
accounting export said a credit was a debit. Pressing a tournament row opens the same receipt the
tournament page does — built from the same recorded facts, so the two can never disagree.

The whole flow is built and live, and the first real paid entry has now run on it. That run found two
things worth naming, because both are the kind of fault that stays quiet: the reconciler that resolves
lottery payouts was also picking up tournament buy-ins, confirming them and leaving the tournament's
own bookkeeping undone; and the treasury sweep, which may only ever move what a game wallet does not
owe, did not count entry fees collected before a tournament settles — so a full field's stakes read as
the platform's own money. Both are fixed, the affected entry was repaired, and a test now fails the
build if any future transaction type ends up with two owners. The phases, and every trap they found,
are in
[`docs/games-tournament-entry-receipt-plan.md`](docs/games-tournament-entry-receipt-plan.md).

The plan, the phases and what is left are in
[`docs/games-tournaments-plan.md`](docs/games-tournaments-plan.md).

### Native mobile app — **parked, and kept on purpose**
- iOS / Android client built with Expo (React Native), sharing the same backend and auth
- 🅿️ **Half-finished and deliberately not being worked on.** A lottery app cannot be listed on the
  App Store or Google Play, so shipping this one was not going to end anywhere — it was stopped
  rather than finished. The code stays in the tree to be picked up later; it is not dead code and
  is not a candidate for deletion

### Languages (i18n)
- **22 languages live.** Public pages carry the locale in the URL (`/fa/browse`, `/de/lottery/…`;
  English stays unprefixed, so every existing link keeps working), each with a self‑canonical and a
  full `hreflang` cluster (+ `x-default`) so search engines index and serve the right language. The
  logged‑in app switches in place via a cookie — no URL change. Languages:
  English · فارسی · العربية · עברית · Deutsch · Français · Italiano · Română · Türkçe · Español ·
  Português (BR) · Português (PT) · Русский · Українська · Български · Ελληνικά · 简体中文 ·
  华语 (Singapore) · 日本語 · 한국어 · ไทย · हिन्दी
- Built on **next‑intl** with ICU MessageFormat (correct plurals per language) and a frozen
  per‑language glossary + tone guide. Every locale carries the full **1,695‑key** UI, held in sync
  with English by an automated parity gate (`npm run i18n:check`).
- **LTR throughout** — RTL languages are translated in place, without layout mirroring.
- Non‑Latin scripts ship their own self‑hosted webfont (Vazirmatn, Heebo, Noto Sans SC/JP/KR/Thai/
  Devanagari/Greek), with Cyrillic and Latin‑Extended covered by the base typeface.
- The admin panel is intentionally **English‑only**.

---

## Architecture

```
        Web (Next.js · :3001)          Mobile (Expo · React Native)
                  │                                 │
                  └──────────────┬──────────────────┘
                                 │  Supabase JWT (ES256)
                                 ▼
                   ┌───────────────────────────┐        ┌──────────────────────────┐
                   │  API — ASP.NET Core :5080 │        │   Supabase (Postgres)    │
                   │  Clover.Api + Clover.Worker│ ─────▶ │  Auth · RLS · Storage    │
                   └──────────────┬─────────────┘        └──────────────────────────┘
                                  │  internal key
                                  ▼
                   ┌───────────────────────────┐
                   │ Wallet service — Go :8080 │ ─────▶  TRON (native TRX)
                   │   custodial HD wallets    │
                   └───────────────────────────┘
```

| Service | Path | Stack | Port |
|---------|------|-------|------|
| Web app | `webapp/` | Next.js 16 (App Router), React 19, TypeScript | `3001` |
| API | `backend-dotnet/` | ASP.NET Core (.NET 10), C# — `Clover.Api` + `Clover.Worker` | `5080` |
| Wallet service | `crypto-wallet-service/` | Go, TronGrid | `8080` |
| Cache / rate‑limit | — | Redis, loopback‑bound (systemd, not PM2) | `6379` |
| Mobile | `apps/mobile/` | Expo, React Native | — |
| Database | `supabase/` | Supabase stack (Postgres 17, Auth, RLS, Storage, Realtime) — **self‑hosted via Docker in production** | — |

- **Auth** — Supabase Auth issues JWTs; the API verifies them via Supabase OIDC/JWKS discovery.
  That discovery fetch goes to `https://db.myclover.win`, which the box resolves to **itself** and
  answers with a Cloudflare *Origin CA* certificate — so the box's **system trust store** must hold
  the Cloudflare origin roots (`/usr/local/share/ca-certificates/cloudflare-origin-*.crt`). Node is
  covered separately by `NODE_EXTRA_CA_CERTS`; .NET is not, and without the system roots every
  authenticated API call answers `401` with an empty body while anonymous routes keep working.
  Token failures are logged at *Information* under `Microsoft.AspNetCore.Authentication` (set in
  `appsettings.json`), so a rejected token now leaves an `IDX…` line in the API log instead of nothing.
- **Storage** — uploads (lottery covers, avatars, product photos, support attachments) sit on the
  box's disk under `/opt/supabase/volumes/storage`, and the file backend keeps each file's content
  type and cache policy in **extended attributes** (`user.supabase.*`), not in the database. A copy
  that drops them (plain `scp`, or `tar`/`rsync` without `--xattrs`/`-X`) keeps every byte and turns
  every download into a `500 ENODATA`. That is how the 2026‑09‑03 server move blanked every image
  uploaded before it, until 2026‑09‑25, when the attributes were restored from
  `storage.objects.metadata` after checking each file against its recorded MD5.
- **Money** — the Go wallet service is the only component holding private keys; the API reaches it
  over an internal key, and on‑chain balances are the source of truth.
- **Realtime** — two independent channels, one per tier. Supabase Realtime carries row changes
  (chat, notifications, wallet) straight to the browser. The **SignalR hub** in `Clover.Api` carries
  live game state, and is mounted under `/api/v1/hubs/` so the same reverse‑proxy rule that routes
  the API also routes the socket. It needs no Redis backplane while the API runs as a single fork.
  Realtime is treated as the **fast path, never the only path**: a `postgres_changes` stream has no
  replay, so anything that happens while a socket is down is simply lost. Every user‑facing
  subscription — chat, the notification bell, the wallet's transaction feed, a support ticket — goes
  through `webapp/lib/supabase/useRealtimeChannel.ts`, which re‑authenticates and re‑subscribes on
  channel error (forcing a token refresh when the server rejects the JWT, since realtime closes a
  channel the moment its token expires) and refetches from the REST API on every reconnect, on tab
  focus and when the network returns. Every write renders from its own API response, never the echo.
- **Async work** — `Clover.Worker` drains a **pgmq** queue (draws, payouts, ticket buys, plan and
  invite payments) with idempotent handlers and crash recovery, plus interval schedulers. It runs
  as **exactly one instance** — it is the sole consumer. One of those schedulers is the payout
  reconciler, which is the **only** thing that marks a prize paid: settlement is not complete until
  it has confirmed the transfer against the chain.
- **Rate limiting** — two tiers, because they are two processes on two ports:
  - **API (`:5080`)** — ASP.NET `PartitionedRateLimiter` in `Clover.Api`: 180 req/min per user (or
    per client IP when anonymous), with tighter buckets stacked on top of it — register (5), login
    (10), forgot‑password (3), buy‑ticket (10), and on the auction routes bid (20), affordability
    (25) and the auction writes (10). The auction numbers are argued against the 300‑second
    anti‑snipe window rather than picked, because a limit that refuses a genuine last‑second bid
    does the same harm sniping does. The polled routes — the live bid board, watch/unwatch — carry
    no bucket of their own on purpose: the board is read every two seconds while an auction is
    closing, and throttling that is throttling *watching an auction end*. Buckets are
    **per‑process**, which is only correct because the API runs fork ×1 — scaling it out requires
    backing them with Redis via `Clover:RedisUrl`.

    > The anonymous bucket is keyed on the client address nginx puts in `X‑Real‑IP`, not on the
    > connection's own address. That distinction is load‑bearing rather than pedantic: the API binds
    > loopback behind nginx, so keying on the connection made *every anonymous caller on the
    > platform share one bucket* — "ten logins a minute" was ten for the whole internet. It had
    > never fired, because the site has never carried enough anonymous traffic to reach it.
  - **Web (`:3001`)** — `webapp/proxy.ts` limits `/api/*` to 120 req/min per IP, and `/api/withdraw`
    to **5**. Both answer **429 + `Retry-After`**. These buckets are per‑process too, and the web tier
    runs fork ×4, so the real ceiling is ~4× — deliberate, since the thing it chiefly protects (each
    instance's own heap) is per‑process as well.
- **Security** — Row‑Level Security on every table; admin routes are guarded server‑side and
  service‑role access is strictly server‑only. Every write to the money tables (`users`, `wallets`,
  `lotteries`, `transactions`, `withdrawal_requests`, `lottery_tickets`, `platform_wallets`) goes
  through a server route, the API, or the wallet service: **no permissive write policy exists for the
  browser roles on any of them**, verified by simulating a real logged‑in user — self‑escalation on
  `users`, crediting a wallet, inserting a fake deposit, approving a withdrawal and hijacking a
  lottery are all refused. `wallets.encrypted_seed` is not readable by any client role.
  Underneath RLS the browser roles also hold **no write grant** on those tables: the only
  INSERT/UPDATE/DELETE they keep anywhere is the handful a policy actually backs — posting a comment,
  following, messaging, starting a conversation, marking a notification read — each scoped to
  `auth.uid()`. A write to a money table is therefore refused twice, which matters because RLS scopes
  *rows* and never *columns*.
- **Discoverability** — `robots.txt` and a dynamic `sitemap.xml` (every non‑draft lottery, creator
  profile, and verify page, plus each public game and — once the section is switched on — each public
  tournament) plus site‑wide Open Graph / canonical metadata make the public surface
  crawlable and link‑previewable. The public pages (`/lottery/[id]`, `/u/[username]`, `/verify/[id]`)
  render an above‑the‑fold block server‑side with per‑page metadata so crawlers and link unfurlers get
  real content. A public **`/browse`** page (server‑rendered, no auth, paginated) lists every open and
  recently‑drawn lottery as real `<a>` links, and the landing page links to it — so a crawler can walk
  `/` → `/browse` → each lottery → its creator and verify pages instead of every lottery being an
  orphan. Two server‑rendered **explainer pages** — **`/how-it-works`** and a **`/faq`** — give crawlers
and people plain‑language content on the provably‑fair model, fees, and refunds; they are localized, in
the sitemap, and cross‑linked from the landing and each other. **Structured data** (schema.org JSON‑LD) is emitted server‑side — `Organization`/`WebSite`
  on the home page, `Event` (with an `Offer` for the ticket price and the creator as `organizer`) on
  each lottery, `ProfilePage`/`Person` on creators, `FAQPage` on the FAQ, `SportsEvent` (with the
  champion as `winner` once there is one) on a public tournament, and `BreadcrumbList`/`ItemList` throughout — so
  search engines and AI crawlers get machine‑readable facts. A root **`/llms.txt`** describes the
  platform and its key URLs for LLM crawlers, and the backend pings **IndexNow** on lottery publish and
  draw‑completion (best‑effort, from the .NET API) so participating engines recrawl new and updated
  pages within minutes. Traffic is measured with a **self‑hosted, cookieless
  [umami](https://umami.is)** instance at `stats.myclover.win` (its own Postgres, behind nginx) —
  privacy‑friendly, so no consent banner is needed; the tracker is opt‑in via a build‑time env var.
  Full roadmap: `docs/seo-implementation-plan.md`.

### Chain support

The wallet service ships three adapter families — **TRON**, **EVM**, and **Solana** — and the
registry seeds 13 chains. Only **TRON** (`tron_nile`, `tron_mainnet`) is active.

The other 11 (BSC / Base / Arbitrum / Polygon / Ethereum mainnets + Base Sepolia, Arbitrum
Sepolia, Polygon Amoy, and Solana mainnet/devnet) are **dormant behind a deliberate dual gate**:
a chain must be `is_active` in the `chains` table **and** have its `EVM_RPC_<CODE>` /
`SOLANA_RPC_<CODE>` env var present. Neither is set, so those adapters are compiled but never
registered.

> ⚠️ Before activating an 18‑decimal chain (ETH / BNB / POL), the `long`‑bounded smallest‑unit
> arithmetic must move to `BigInteger` — 18 dp overflows `long`.

One chain and one coin per lottery. No bridges, no cross‑chain ledger.

### Currency model

**Native coins only.** Lottery creation resolves the chain's single native coin and **ignores any
token choice outright** — the parameter survives only for signature stability — so USDT and USDC
cannot be selected no matter what a caller sends. Ticket prices are stored in **micro‑USD** and
converted to native at the live CoinGecko rate at purchase (60 s cache, 30‑minute stale fallback,
then fail‑closed). Prizes are decided by native **coin count**, not USD value, so the native
amount per ticket varies with the market — that is intended.

> The `tokens` registry still carries active non‑native rows: the `native_p1_deactivate_tokens`
> cutover migration is written but **not yet applied** to the live project. Those rows are inert —
> the code path above never reads them — but the registry is not the enforcement point, the
> resolver is.

> Note for API consumers: several draw payload keys still carry legacy `_usdt` names
> (`prize_usdt`, `collected_usdt`, …). They carry **native** amounts. The names are historical.

---

## Repository layout

```
lottery-app/
├─ webapp/                 # Next.js web app — public site, creator dashboard, admin panel
│  ├─ public/email/        #   branded auth email templates — served over HTTPS because
│  │                       #   self-hosted GoTrue fetches them by URL (docs/email-templates.md)
│  └─ public/game-art/     #   game card + link-preview artwork, pointed at by games.cover_image_url
│  │                       #   (deliberately NOT /games/, which is a route)
├─ backend-dotnet/         # ASP.NET Core (.NET 10)
│  ├─ src/Clover.Api/      #   HTTP API
│  ├─ src/Clover.Core/     #   pure domain (the provably-fair draw engine, the backgammon rules
│  │                       #   engine, the match clock) — no I/O anywhere in it
│  ├─ src/Clover.Worker/   #   pgmq consumer + schedulers
│  └─ tests/               #   xUnit — draw engine, backgammon engine + clock + stakes, rate limits
├─ crypto-wallet-service/  # Go service — custodial wallets & on-chain transfers
├─ apps/mobile/            # Expo (React Native) iOS/Android app
├─ supabase/
│  ├─ migrations/          #   versioned Postgres schema migrations
│  └─ functions/           #   Deno Edge Functions (wallet-signer: address verification)
├─ docs/                   # per-initiative plans and status trackers
└─ tests/                  # design assets + a k6 load probe (NOT a test suite)
```

---

## Getting started

### Prerequisites
- **Node.js 20+** (production runs 24 LTS as of 2026-09-03; not pinned in-repo)
- **.NET 10 SDK**
- **Go 1.26.5+** (wallet service) — `go.mod` pins `toolchain go1.26.5`, which closes three Go
  standard‑library vulnerabilities the service actually calls. With the default `GOTOOLCHAIN=auto`
  an older Go fetches it for you; `GOTOOLCHAIN=local` will silently build against your own,
  possibly vulnerable, standard library.
- A Supabase stack — **self‑hosted via Docker**, as in production (Postgres + Auth + Storage). A managed
  cloud project is not an alternative here: the platform left Supabase Cloud at the 2026‑07‑29 cutover,
  nothing in the codebase points at a `*.supabase.co` origin any more, and pointing a local environment
  at one is how a session ends up reading a database that has not been production for months
- TRON access — Nile **testnet** for development

### Configuration
Each service reads its own configuration. **Never commit secrets.**

| Service | File | Key values |
|---------|------|-----------|
| Web app | `webapp/.env.local` | Supabase URL & keys, `NEXT_PUBLIC_API_URL`, wallet‑service URL & internal key, optional `REDIS_URL` |
| API | `backend-dotnet/src/Clover.Api/appsettings.Development.json` | Supabase service‑role key, JWKS, wallet‑service URL & internal key, CoinGecko key, `ALLOWED_ORIGINS`, optional `Clover:RedisUrl` |
| Wallet service | `crypto-wallet-service/config.yaml` | database URL (direct self‑host Postgres, or pooler), TRON network, internal key, encryption key |
| Wallet service | `crypto-wallet-service/.env` | `EVM_RPC_*` / `SOLANA_RPC_*` — only needed to wake a dormant chain |
| Mobile | `apps/mobile/.env` | `EXPO_PUBLIC_*` (built from the web app's env) |

### Run (development)
```bash
# 1) Wallet service (Go) — http://localhost:8080
cd crypto-wallet-service
go build -o wallet_service.exe ./cmd/server
./wallet_service.exe

# 2) API (.NET 10) — http://localhost:5080
#    Clover.Api serves HTTP; Clover.Worker drains the queue (separate terminal).
#    NOTE the different env var per process — the worker reads DOTNET_ENVIRONMENT, not ASPNETCORE_.
cd backend-dotnet
ASPNETCORE_ENVIRONMENT=Development dotnet run --no-launch-profile --project src/Clover.Api
DOTNET_ENVIRONMENT=Development     dotnet run --no-launch-profile --project src/Clover.Worker

# 3) Web app (Next.js) — http://localhost:3001
cd webapp
npm install
npm run dev

# 4) Mobile (Expo) — PARKED, half-finished; see apps/mobile/README.md before running
cd apps/mobile
npm install
npm start
```

### Checks
```bash
cd webapp
npx tsc --noEmit        # types
npm run i18n:check      # locale key parity — 2,593 keys × 22 locales
npm run games:verify-check  # the C# engine and the public match verifier must agree, byte for byte
npm run games:sound-check   # renders the table's cues offline and holds each to the level it declares
npm run games:admin-probe   # runs the games admin data layer against a real database (prints the host)
node scripts/i18n-merge.mjs <dir>  # deep-merge per-locale fragments into messages/*.json (never en.json)
npx next build          # the real gate (Next 16 does NOT run eslint during build)
npx eslint app lib      # lint is a separate, currently-non-blocking step

cd backend-dotnet
dotnet test Clover.slnx # 1,232 xUnit tests — draw engine, backgammon engine + clock + speed presets + match scoring + the doubling cube + fair dice + stakes + replay, rate limits + bucket keying

cd crypto-wallet-service
go test ./...           # 57 tests — deposit scanner, HD derivation, signing, chain adapters
```

### Production build
```bash
cd backend-dotnet        && dotnet build Clover.slnx -c Debug
cd webapp                && npx next build
cd crypto-wallet-service && go build -o wallet_service.exe ./cmd/server

pm2 start ecosystem.config.js   # from the repo root (first time)
pm2 reload clover-web           # zero-downtime (cluster mode)
pm2 restart clover-api clover-worker
```

PM2 topology: `clover-api` (fork ×1, :5080) · `clover-worker` (fork ×1) · `clover-web`
(cluster ×4, :3001) · `clover-wallet` (Go, fork ×1, :8080). **The API and worker are singletons by
design** — the worker is the sole queue consumer, and the API's rate‑limit buckets and heartbeat
monitor assume one process. Run `pm2 save` after any topology change. Redis is *not* a PM2 process:
it runs on the host under systemd (`redis-server.service`, loopback‑bound), so `pm2 list` will not
show it.

---

## Database

The schema is managed through versioned SQL migrations in `supabase/migrations/`, applied to the
self‑hosted Postgres that backs production — on the box, by piping the file into the container:
`docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction < supabase/migrations/<file>.sql`.
Connect as **`postgres`, not `supabase_admin`**: every money function on this database is owned by
`postgres`, so a `CREATE OR REPLACE` from the other role fails on ownership. `ON_ERROR_STOP` and
`--single-transaction` are not optional — without them a failure leaves a half‑applied schema nobody
has a name for. **Nothing tracks what has been applied**: there is no `schema_migrations` table here,
so a file sitting in `supabase/migrations/` is *not* applied until somebody runs it, and the way to
find out is to ask `pg_proc` / `information_schema` on the box.
There is no remote path in: production Postgres is bound to localhost, and the Supabase management API
reaches only the retired cloud project, so a migration "applied" through it lands nowhere real.
**Row‑Level Security is enabled on every table.**
Core groups:

| Area | Tables |
|---|---|
| Identity | `users`, `profiles`, `user_public_profiles`, `follows`, `user_blocks` |
| Money | `wallets`, `transactions`, `platform_wallets`, `withdrawal_requests`, `prize_claims`, `refund_claims`, `fee_claims`, `deposit_scan_cursors` |
| Lotteries | `lotteries`, `lottery_tickets`, `lottery_winners`, `lottery_categories`, `lottery_comments`, `lottery_referrals` |
| Draw | `lottery_draw_entries`, `lottery_draw_transcript`, `lottery_draw_events` |
| Creators | `creator_plans`, `creator_applications`, `creator_invitations`, `creator_subscriptions`, `creator_lottery_grants` |
| Support | `support_tickets`, `support_messages`, `support_categories`, `support_attachments`, `support_internal_notes` |
| Games | `games`, `game_matches`, `game_moves`, `game_ledger` |
| Tournaments | `game_tournaments`, `game_tournament_entries`, `game_tournament_matches` |
| Marketplace | `products`, `product_images`, `escrows`, `fulfillments`, `fulfilment_reminders`, `disputes`, `dispute_evidence`, `marketplace_strikes`, `lottery_redraws`, `lottery_redraw_entries`, `escrow_refunds`, `auctions`, `auction_bids`, `auction_ledger`, `auction_watchers`, `auction_second_chances`, `marketplace_reviews`, `auction_questions`, `auction_saved_searches` |
| Admin | `admin_access`, `admin_action_requests`, `admin_alerts`, `audit_logs` |
| Platform | `chains`, `tokens`, `platform_settings`, `key_manager` |
| Social | `conversations`, `messages`, `notifications`, `points`/`point_transactions`, `referrals` |
| Auth | `mfa_recovery_codes` |

The `creator_*` family, `platform_settings`, `deposit_scan_cursors` and the marketplace's nineteen tables
are **service‑served**: RLS denies all client access, and the API, admin panel and wallet service read
them with the service role. On the marketplace tables the closed door is the *grant* rather than the
policy — the browser holds no privilege on any of them, so a future phase that wants one has to name
the columns it opens, and every column added after it stays denied by default. Auditing that means
**three** counts and not one: table privileges, *column* privileges, and function `EXECUTE`. The
third is the one that rots quietly — this database grants `EXECUTE ON FUNCTIONS` to the browser roles
by default, so every function is born reachable and each revoke is load‑bearing. That matters most on
`fulfillments`, which holds a postal address: "the seller sees it only once the winner has given it"
is a rule about a **column**, and row‑level security cannot express one, so it is enforced where it
can be — in the code that projects the row.

> `subscriptions` is a **parked legacy table** from the retired USDT "Pro" purchase. Nothing reads
> it for quota; creator capacity comes from `creator_subscriptions` + `creator_lottery_grants`.

---

## Security & fairness

- Custodial keys are isolated inside the Go wallet service and never reach the API or clients. Each
  wallet carries its own mnemonic, encrypted at rest; the wallet service holds the key that opens
  them. Moving that capability off the host is in progress: the derivation and the signer are now
  independently reproduced inside Supabase and checked against the chain itself — every live
  wallet's on‑chain address, and signatures that match the ones TRON already accepted. Until the
  cutover lands the wallet service is still what signs, and the Edge Function **cannot** sign by
  design: it is deployed deliberately inert.
- A signer only ever signs what it can account for. It rebuilds the transaction body itself and
  signs its own hash of it, after checking that body against the transfer that was actually
  requested — so a node that answers with a different recipient, a second contract, an unknown
  field, or an unexpectedly long‑lived transaction gets no signature at all.
- Row‑Level Security on every table; privileged operations run through a server‑only service role.
- Draws are commit‑reveal, anchored to a future block, and verifiable by anyone in‑browser.
- Money‑moving admin actions run through the capability gate and can require a second admin's
  approval; every administrative action is written to an append‑only audit log.
- Treasury funds exit only via sweep to a pre‑registered cold address.
- A prize counts as paid only once the chain confirms it — broadcasting a transfer is not payment.
  A transfer that reverts re‑owes the prize as a claim and is retried as a new transfer, and a
  balance the chain cannot answer for is reported as an error, never as a zero.
- The web tier loads **no third‑party scripts** — everything it executes is served from its own
  origin — and sets its security response headers from `webapp/next.config.ts`, so they are
  versioned with the app rather than living only on the server. `X-Frame-Options`,
  `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy` are enforced, and the
  Content Security Policy is **enforcing** as of 2026-09-03 (it spent a long time as
  `Report-Only`, which reports and blocks nothing). Be precise about what it buys: the policy
  still carries `'unsafe-inline'` and `'unsafe-eval'` — Next inlines its hydration bootstrap, and
  11 of the 109 Lottie files under `public/lottie` compile expressions through `new Function()` —
  so it is not a complete XSS defence. What it does enforce is origin discipline: `connect-src`,
  `form-action`, `base-uri`, `object-src` and `default-src` all pin to `'self'` plus the two
  first-party subdomains, which is what stops an injected script from shipping a session or a
  withdrawal form to somebody else's host. **HSTS is set by the origin's nginx**, not Cloudflare
  — the code used to claim Cloudflare owned it, and a live check of the response headers found
  no `Strict-Transport-Security` at all, so in practice nobody did.

---

## Project status

**Live in production at [myclover.win](https://myclover.win)** — Next.js web, .NET API + worker,
the Go wallet service, and a self‑hosted Supabase stack, all behind Cloudflare on a single dedicated
host. The native mobile app is **parked half-finished** — the store policies that govern lottery apps
made a listing unreachable, so it was stopped rather than shipped, and it is kept for later rather
than deleted. The **Games** section (backgammon first) is **open**: the
section master switch is on and backgammon's status is *live*, so any signed‑in member can sit down at
a table and the public pages, the sitemap and the AI‑crawler guide all list it. Staked play is
working — a real staked match has run the whole money path and settled with a clean audit. Each game
holds its money in its own wallet, so a game wallet must exist **on the network in use**; without one a
staked match refuses to start rather than dealing a board it could not settle, which is fail‑closed by
design and leaves free play unaffected. Creator‑hosted **tournaments** are **feature‑complete** on top
of that section: a bracket can be hosted, drawn provably fairly, **played through to a champion and
paid out**, with entry fees accepted up to an operator‑visible ceiling, and **watched by anyone at a
public live bracket page**. It comes in two formats — one sitting, or **deadline rounds spread over
days for fields of up to 1024**, where a pairing may agree its own earlier start time. Every surface
of it, players' and public alike, is in **all 22 languages**; players are told what happens to them as
it happens; and an operator has a read‑only inspector covering the terms, the tree, who was paid what,
and same‑address flags between entrants who actually met. The section was **opened to members on
2026‑07‑31**, and the tournaments that ran during the testnet period were test events by the
operator's own accounts; they were removed when the platform moved to mainnet, so the first
tournaments a member sees will be real ones.

**A ticket can now be bought for someone else, and the money half of it is done.** The buy flow opens by
asking who the ticket is for; a recipient is named by username or referral code and confirmed by face and
handle before anything is committed. The recipient holds the ticket and is the only one who can win it;
the payer holds the receipt and is who a refund would go back to. Both of those are properties of which
column the draw and the refund engine already read, not rules added on top of them — so neither had to
change. Deployed: that path end to end, the notifications on both sides, and a **"Gifts I sent"** view
in My Tickets — one row per payment, with the recipient, the coin, the time, the receipt, the
transaction and the explorer link, searchable and filterable by amount, period and lottery; and the
**lottery's own on-chain card names both people on a gift**, with the two faces overlapped and an arrow
between them. The admin sees who paid for whose ticket on a lottery, and gifts sent/received on a user —
and its "spent on tickets" figure now excludes tickets somebody was given, which it would otherwise have
counted against the person who never paid. Plan and the traps it had to pay for:
[`docs/gift-tickets-plan.md`](docs/gift-tickets-plan.md).

**The phone table was measured rather than guessed at, and three of its four problems are fixed — the
layout, the landing hint and the movement; what is left is the sound.** The
chrome around the board took 181 px on an iPhone 14 in Safari — 27% of the viewport — which left the
board height‑bound and the checker at 23.8 px against Apple's 44 pt comfortable minimum. It now takes
**125 px**, and the checker is **27 px**. Three faults each had a single cause and a single line: in
match play the header spilled onto a second grid row, in a single game the viewer's own name was crushed
to zero width, and the opponent's name was painted on top of a button because a `flex-end` alignment
stopped its ellipsis from ever firing. The header is now one seat — the opponent's, with the whole width
to say a name and a clock in — and the bottom band is your seat plus every control, moved down out of
the top corner that a one‑handed thumb cannot reach. Point numbers no longer lie on their side.
**And the checkers move now, which they did not.** The board had taken the prop for it since the section
was built and the table never passed it, so every checker on a real match teleported: it is a CSS
transition on the board's own coordinates, it **starts on the tap** rather than after a round trip to
France, and the drop‑shadow filter that was being re‑rasterised on every frame of a capture is gone. The
logic that decides which checker moved is derived from two positions rather than from the server's
half‑finished turn — which matters, because the snapshot carrying the last move of every turn has already
forgotten it — and it is tested against the engine's own recorded 70‑ply game, 140 moves of it. What
remains is the sound. Plan, measurements and the honest limits:
[`docs/games-mobile-table-plan.md`](docs/games-mobile-table-plan.md).

**Lotteries are now filed under categories, and each one is its own crawlable page.** Seventeen
categories — the platform's original themes (Music, Travel, Art & Design) merged with the product
types a physical prize needs (Phones, Watches & Jewelry, Home & Kitchen) — named in all 22 languages,
with English slugs so a category has one URL rather than twenty‑two. A creator picks one while
creating (optional; it decides which browse page the lottery lands on), visitors filter by chips on
`/browse`, and every category has a server‑rendered `/browse/[category]` page carrying `CollectionPage`
structured data, hreflang and a sitemap entry.

**A marketplace — product‑prize lotteries and an auction house — is being built underneath the running
product. Thirteen phases are live: as of 2026‑08‑22 both halves are complete machines — a creator can
raffle a real object or auction it, a stranger can see it and buy in or bid, and at the end the money
is collected, held in escrow and released only against a confirmed delivery.** The auction half is
built and switched **off**, waiting on a hardening pass rather than on any missing piece. Both features
rest on being able to
reserve money that has not moved, so the
first thing built was the answer to *how much of this wallet is actually spendable* — one database
function replacing five hand‑copied formulas, two of which were already wrong. Then the admin
primitives every new operator screen is built from, the fee console, the seventeen categories, and the
product model: what a physical prize *is*, with a six‑photo gallery and a shipping‑coverage list that
decides who may enter at all.

On top of that sits the part that has to be trustworthy. **A product draw pays nobody.** It is the
same engine, the same commitment and the same beacon as a cash draw — `/verify` cannot tell them
apart — but instead of three transfers out there is one transfer in: the pot moves to a dedicated
escrow wallet, and an `escrows` row records that the seller is owed 90% and the platform 10%, neither
of which is paid until a parcel arrives. A delivery then runs on deadlines — address, postage,
confirmation — where **silence always resolves, and not always the same way**: an overdue *shipment*
fails and compensates the winner, while an overdue *confirmation* counts as delivered and pays the
seller, because a seller who did everything asked of them must not be held hostage by a winner who
never clicks. The one exception is a dispute, which deliberately stops the clock, because *did this
parcel actually arrive?* is a question no timer can answer; it goes to a human arbiter whose verdict
moves the escrow through the same settlement path an ordinary delivery uses.

The third kind of silence is a winner who never appears at all, and there **the lottery is drawn
again** rather than the pot going to anybody — so the prize reaches a real participant and nobody
profits from somebody else's silence. It is automatic and deliberately not a button: a creator who
would rather keep the item could simply never press one, and a hold that nothing releases is
indistinguishable from taking the money. Each re‑draw carries **its own commitment, its own beacon
block and its own participant hash**, and publishes who was excluded, so a second round is exactly as
checkable by a stranger as the first — the original draw is never rewritten, because it is the thing
`/verify` proves. After three rounds the ticket buyers are refunded, one payment per person who
actually paid.

And a prize is never taken from somebody the platform failed to reach. Reminders go out on days one,
three and six, each one recorded as its own row — and **the forfeit reads those rows and refuses to
run without them**. If a reminder that was due never went out, the deadline is extended and an alert
is raised instead: the platform failed, not the winner. It resolves itself on the next sweep, so the
escrow always moves; the failure mode of a broken reminder is a visible backlog rather than a quietly
forfeited prize.

Between the draw and all of that sits the thing a buyer sees first: **the item, and whether it can
reach them.** A product lottery's page carries the gallery, the estimated value, the condition, the
category and the seller's own fulfilment record — and it states plainly whether the prize can be sent
to the country the reader is signed in from. The refusal itself lives in the database, in the same
function that reserves a ticket, because that endpoint is callable without ever loading the page; and
it asks about the **ticket holder's** country rather than the payer's, since a gift is bought by one
person for another and only the holder can win. Gating the payer instead would have let a phone be
gifted into a country the seller cannot post to — the one route into this failure that looks like a
favour. The page and the recipient search are advance warnings, so nobody meets the rule at a payment
step. Coverage is stated once as a rule, not copied: *ships worldwide* overrides the country list
rather than being merged with it, and the list is deliberately kept when the switch is on, so anything
reading the list alone would refuse every buyer of every worldwide item. The seller is asked it once,
too: the shared product form draws the coverage picker itself, and both wizards used to draw a second
one under it, bound to the same state — two identical country lists on one screen. The lottery wizard
likewise asks the category on step 1 only; when it has an answer, the product half folds it in rather
than asking again from the same list.

Underneath all of that, the auction house has begun — with the money, because that is the part that
has to be right before anything else is worth building. **On a platform with no internal balance,
"bidding" cannot mean "we took your money."** It means the coin has been checked and written down as
spoken for: a row that the one balance function subtracts, released by stamping a timestamp. Nothing
moves on chain until an auction is won.

Two rules shape everything above it. **Only the top bidder holds funds** — a higher bid takes the new
reservation and frees the previous one in the same transaction, so an outbid member's coin is available
again before they have finished reading the notification. And **a proxy bid reserves the maximum it
authorises, not the price on the board**, because the ceiling is what the platform may actually be
asked to collect; reserving the visible price would let somebody authorise ten times what they hold and
push the failure past the point where a seller has been told their item sold. The last seconds are
guarded too: a bid placed inside the closing window extends the auction, and a bid cannot be withdrawn
inside that same window — otherwise running the price up and pulling out at the end is a way to hand an
item to a partner cheaply.

That engine now has a face and, since 2026‑08‑22, a till. An auction has a public page — photographs, condition, where it can be
sent, the seller's delivery record, a clock that counts against the *server's* time rather than the
reader's, and a price board anyone can watch without an account. The bid box asks for a **maximum**
and says so plainly, because the reservation covers the ceiling rather than the visible price, and a
bidder who does not know that will go looking for coin that is merely spoken for. **The price board is
public; the people on it are not** — a bidder appears as "bidder 2" for the life of that auction and
nowhere else, since naming losers beside what they were willing to pay would publish somebody's budget
permanently. The seller is named, because you are buying from a person. The reserve is reported only as
met or unmet, never as a number — except to the seller, who typed it and is shown how far the board
still has to travel. One bidder's standing maximum is never shown to another.

A seller may also name an **instant price**, and taking it ends the auction there and then. That is
deliberately not a bid: a bid reserves money and waits for a clock, while an instant purchase owes
payment immediately, so it runs through the same collection path a won auction does rather than
becoming a second way to close a sale. When it survives is a rule the seller is told before they set
the number — with no reserve the option disappears the moment somebody bids, and with a reserve it
lasts until the bidding reaches it. Buyers can also **ask the seller a question**; it stays private
between the two of them until the seller answers, and answering publishes the question and the answer
together, with the asker unnamed, for the same reason bidders are unnamed.

A verified creator can now list one. The create‑auction wizard reuses the same item model the lottery
wizard uses — photographs, condition, shipping coverage — and adds the terms: an opening price, a bid
increment, a duration, an optional reserve, and an optional instant price. Everything that could later drift is copied onto the
listing at that moment: the commission and the anti‑snipe window are **snapshots**, because a seller
and every bidder agreed to the rules the listing showed them, and an operator turning a knob must not
retroactively change how a running auction ends. `/auctions` browses what is running, by category,
search and four orders, entirely server‑rendered so it works without JavaScript and a crawler can
follow it.

When the clock stops, the winner's payment is collected from their own wallet into the auction escrow
wallet, and only then is their reservation released — until the transfer is inside a block their coin
is still visibly theirs, so freeing it earlier would let the same money be spent twice and freeing it
later would freeze money they no longer have. A collected payment opens an escrow and hands it to
**the same delivery machinery a product lottery uses** — address, postage, confirmation, disputes,
compensation, every deadline — with no separate path of its own, which is the whole point of having
built that core once.

A payment can also fail, and the honest answer to that is not to punish the seller. If the winner's
wallet cannot pay, the item is offered down the book to the next bidder at *their own* authorised
maximum — never more, and never more than the item actually made, so an item cannot get dearer as it
runs out of buyers. That is an **offer**, not a fallback: only the top bidder ever had coin reserved,
so the underbidder is being asked for money that is genuinely theirs to refuse, and being short of it
does not cost them the offer. Each member can be asked once per auction, which is what stops the chain
from circling — and the item is never offered back to the bidder who just failed to pay for it, which
took a fix, because a bidder who raises their own ceiling leaves an earlier bid behind and the chain
was reading it as somebody else's. A sale that nobody takes returns the item to its seller, unsold and
relistable.

Once a parcel arrives, the buyer can **rate the seller** — once per delivery, only on one that actually
arrived, and only by the person it arrived for. The rating sits beside the record the platform computes
for itself rather than in place of it, because a new seller and a seller who failed everything both have
delivered nothing, and stars alone cannot tell those two apart.

**What a member can do today**: file a product‑prize lottery from the create wizard, and have anyone
who can actually receive the item buy a ticket for it, see the object they are entering for, and watch
it draw into escrow with the delivery clock running. Operators can see all of it: what each escrow wallet
owes and to whom, every delivery and the clock on it, and any payment parked waiting on a person.
**What is still owed**: sweeping the
platform's own commission out of the escrow wallets — the split it would need is now computed, but
moving coin out of a wallet holding customer money is its own job and has deliberately not been built
on the strength of a number being available. The auction has since been put under load: three storms against the deployed
database — a hundred and eighty contending transactions on a single auction row, an anti‑snipe storm,
and forty simultaneous races between an instant purchase and a bid — left the invariant that matters
intact every time, with no deadlocks and nothing half‑written. **The auction surface is switched off
again as of 2026‑09‑25** (`auctions_enabled` in `platform_settings.marketplace_settings`). It opened
on 2026‑09‑08 with no auction and no bid on the books, so that the first capture against a real wallet
would be run by a person rather than discovered by a stranger; the first real listing went up that day
and ended unsold, and the operator closed the surface again with **zero bids, zero escrows and zero
ledger rows** — the one moment switching it off costs nothing. While it is off, the two sidebar doors
(**Create Auction** under Create Lottery, **My auctions** above Support) are not drawn, `/auctions`
shows its empty state, and every auction route answers `404` to everybody except an admin, who keeps
the surface for testing. Product‑prize lotteries run on their own switch (`products_enabled`) and are
unaffected. The admin's three rooms (auctions, escrows, disputes) stay listed under **Marketplace** in
the admin sidebar. *My auctions* opens with the seller's own listings — what the public sees under their
name, so scheduled and live ones; an ended listing leaves that list when it stops taking bids, and a
seller's history of sold and unsold items is a reader that does not exist yet — then the saved searches
and the watchlist. Turning the switch off hides the pages but does not stop the sweeper or the
settlement: once somebody has bid, closing that auction and collecting that payment are obligations,
not features.
The eighteen‑phase plan: [`docs/marketplace-plan.md`](docs/marketplace-plan.md); the current state,
what remains, and the traps each phase already paid for:
[`docs/marketplace-handoff.md`](docs/marketplace-handoff.md).

TRON is the live settlement chain, and **the platform settles on TRON mainnet as of 2026‑08‑03**;
the admin switches it between the **Nile testnet** and **mainnet** from `/admin/network`. The .NET
API, worker, and webapp resolve the active network **per request** (`active_network_dbvalue()`), so
they follow the flag immediately. The Go wallet service is the exception: it binds one network at
startup and is guarded by `NetworkGuard`, so a switch only takes effect there **after
`clover-wallet` is restarted** — until then it refuses the new network outright (`network not
supported: …`) rather than serving the old one.

**A platform wallet is per‑network, and that is the thing a cutover forgets.** Treasury and game
wallets are registered against the network they were minted on, so switching to mainnet does not
carry a testnet wallet across — the money path that needs it fails closed and says so, rather than
paying out of the wrong chain. On this cutover the fee and pro wallets were already minted on
mainnet, but the **game escrow wallet existed only on testnet**, so staked play and tournaments
refused to start; its mainnet counterpart has since been generated, and the admin panel gained the
control that was missing — a game with no wallet on the active network is now listed with the gap
stated and a button to mint one, where before it simply vanished from the screen. Pre‑launch
secret rotation is
**partially** done — one credential is still outstanding. Mainnet sign‑off rests on that, on
funding the mainnet treasury wallets with real TRX, and on the owner's live create→draw / deposit /
withdrawal E2E.


---

## License

Proprietary — all rights reserved. © MY CLOVER.
