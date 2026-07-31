-- MY CLOVER — transaction types for tournament money. Tournaments Phase 4.
--
-- Two types, and they are NOT `game_stake` / `game_payout` reused. Three reasons, in order of weight:
--
--   1. A money path should have exactly one owner. `GameEscrowService.ReconcileAsync` finds its
--      in-flight transfers by INNER JOINing `game_matches` on `collect_tx_id`/`payout_tx_id`. A
--      tournament transfer has no match, so it would be dropped — and widening that join with an OR
--      would make the MATCH reconciler responsible for follow-up work (confirm an entry, release a
--      seat, stamp a payout) that belongs to tournaments and that it knows nothing about.
--   2. Attributability. "What did backgammon earn from matches, and what from tournaments?" has to
--      have an answer that is not "they are mixed together" — the same argument Phase 10 made when it
--      split one shared escrow wallet into a wallet per game.
--   3. A buy-in is not a stake. A stake is HELD and comes back if the match voids; a buy-in is SPENT
--      the moment it confirms. Two different promises should not share a name in the ledger of record.
--
-- ⚠️ Nothing in the app switches exhaustively on `tx_type` — the lottery finance report ignores the
-- types it does not know (it already ignores `game_stake`), and the transaction list renders the value
-- rather than a lookup table. So these two arrive without a translation debt.
--
-- ⚠️ `alter type ... add value` cannot run inside a transaction block, so this file must NOT be
-- applied with `--single-transaction`. `if not exists` makes it replayable.

alter type tx_type add value if not exists 'tournament_entry';
alter type tx_type add value if not exists 'tournament_prize';
