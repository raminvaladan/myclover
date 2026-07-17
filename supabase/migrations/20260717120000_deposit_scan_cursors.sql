-- Phase 2 — the deposit ledger (findings #15 + #16 + #25).
--
-- The deposit monitor kept its scan watermark in a Go struct field (`lastChecked`), seeded on every
-- boot to `now - 1h`, and advanced it unconditionally at the end of each pass — including for an
-- address whose scan had just errored. Three consequences, all of which lose a real user's money:
--
--   #25  the watermark dies with the process. Any outage longer than an hour silently drops every
--        deposit in the window: on restart the monitor simply never looks that far back.
--   #15  one TronGrid 429 on one address and that address's whole [since, now] window is skipped
--        FOREVER — the pass `continue`s past the error, then advances the watermark anyway.
--   #16  the window was compared against the SENDER's clock (raw_data.timestamp), so a depositor
--        whose wallet clock runs slow was filtered out and never credited.
--
-- This migration adds the one piece of durable state the fix needs: the watermark itself.

-- ── The watermark, per address, on disk ─────────────────────────────────────
-- Keyed by (address, network), not address alone: a TRON address is byte-identical on Nile and
-- mainnet, and the admin network switcher (platform_settings.current_network) rebinds this service
-- at restart. Sharing one cursor across both chains would let a mainnet watermark hide Nile
-- deposits, and vice versa. A network flip should start clean, and this key is what makes it.
--
-- last_block_time is milliseconds of BLOCK time (TronGrid's `block_timestamp`) — the chain's clock,
-- the same one `order_by=block_timestamp,desc` sorts by. It is never written from a local clock:
-- the service advances it only to the block time of a deposit it has actually accounted for, which
-- is what collapses "did we look?" and "how far did we get?" into one question. An address whose
-- scan failed keeps its old cursor and is retried on the next tick, instead of being skipped
-- forever.
create table if not exists public.deposit_scan_cursors (
  address         text        not null,
  network         text        not null,
  last_block_time bigint      not null,
  updated_at      timestamptz not null default now(),
  primary key (address, network)
);

comment on table public.deposit_scan_cursors is
  'Per-(address,network) deposit scan watermark, in block-time ms. Written only by the Go wallet '
  'service. Advances only past deposits actually accounted for — never on a scan error, never from '
  'a local clock. See docs/security-phases-post-p0.md Phase 2.';

-- Service-role only. This table is not part of any client API: the browser never reads or writes it,
-- and how far the scanner has read is operational detail, not user data. RLS on with zero policies
-- denies every browser role outright; the revoke is what actually closes it, because a policy grants
-- nothing without the privilege and RLS scopes ROWS, never COLUMNS (see
-- 20260716160000_revoke_client_writes_on_money_tables.sql — same lesson, learned the hard way).
alter table public.deposit_scan_cursors enable row level security;
revoke all on public.deposit_scan_cursors from anon, authenticated;

-- ── The idempotency gate is ALREADY here. Do not add a second one. ──────────
-- Persisting the watermark makes re-scanning routine, which promotes the (tx_hash + user) dedup from
-- an optimisation to the only thing standing between a re-scan and a double credit. That gate
-- already exists in this database and is enforced by Postgres:
--
--     idx_transactions_tx_hash_user
--       UNIQUE (tx_hash, user_id) WHERE tx_hash IS NOT NULL
--
-- It is NOT in this migrations directory — it exists only on the live database, like several other
-- objects here. Trusting `supabase/migrations/` would have concluded there was no gate; asking the
-- database found one that is strictly stronger than the deposit-scoped index this migration
-- originally added, so that index was written and then dropped again rather than shipped as
-- redundant write cost. Verify against the database, never against this directory.
--
-- Two consequences for the Go side, both handled in internal/service/workers.go:
--
--   1. A unique_violation from the deposit INSERT means "this deposit is already in the books" —
--      it is a CONFIRMATION, not a failure. Reading it as a failure would stall that address's
--      cursor forever and retry the same doomed insert every 15 seconds. This is the mirror image
--      of the #15/#17 lesson: there, an error was misread as a result; here, a result must not be
--      misread as an error.
--
--   2. The application-side dedup must ask the exact question — `WHERE tx_hash = $1 AND user_id =
--      $2` — because a hash legitimately spans two users. Three such hashes are already live, all
--      the same shape: one user withdrew to another user's deposit address, so the SAME hash is
--      correctly a `withdrawal` for the sender AND a `deposit` for the recipient (e.g. 045ed84c…ff10,
--      200 TRX → TChV6duPFB…HPtM2g). The old read (`WHERE tx_hash = $1`, no LIMIT, no ORDER BY,
--      through QueryRowContext) took whichever row Postgres returned first and compared its user_id,
--      so on a re-scan it could take the withdrawal row, conclude "never seen", and attempt an
--      insert the index then had to reject.
