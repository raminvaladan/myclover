# Telegram channel posts

The exact copy of every post published to [@mycloverwin](https://t.me/mycloverwin), in the order it went
out. Kept here because **a channel post cannot be edited into history and cannot be unsent** — once it is
out, the only durable record of what was actually claimed in public is the one we keep ourselves. The
channel is the live copy; this is the archive.

A post sent from `/admin/telegram` also writes an `audit_logs` row (who, when, the text). These files are
the companion record for the copy itself — what we said, not just that we said something.

| # | File | Message | Image | Published |
|---|------|---------|-------|-----------|
| 001 | [`telegram-001-launch.txt`](telegram-001-launch.txt) | [676](https://t.me/mycloverwin/676) | `/social/launch-lottery.png` | 2026-08-04 |
| 002 | [`telegram-002-backgammon.txt`](telegram-002-backgammon.txt) | [677](https://t.me/mycloverwin/677) | `/social/launch-backgammon.png` | 2026-08-04 |

Both carry an inline button: **🍀 Open MY CLOVER** → `https://myclover.win`

## Writing the next one

- **Caption limit is 1024 characters, counted in UTF-16** — an emoji outside the BMP costs 2, not 1.
  A text post (no image) gets 4096. Post 002 sits at 990, so it has very little room left.
- **Telegram collapses a caption after ~3 lines on mobile.** Whatever matters has to be in the first two.
- Formatting is a small allowlist (`<b> <i> <u> <s> <code> <pre> <blockquote> <tg-spoiler>` and
  `<a href="https://…">`). Anything else is published as literal text, so a stray `<` or `&` is safe.
- Images live in `webapp/public/social/` — Telegram fetches the photo by URL, so it must be public.
  ⚠️ `next start` snapshots public/'s directory list at build time; a new file in `social/` serves at
  once, but a brand-new subdirectory needs a rebuild.
- **Every factual claim gets checked against the code before it goes out.** The draft of 001 said "you
  can host your own lottery" — regular users cannot, hosting needs creator access by application or
  invitation, and a few hundred people would have signed up and hit that wall.
