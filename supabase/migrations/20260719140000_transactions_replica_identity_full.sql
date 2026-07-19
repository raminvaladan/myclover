-- Realtime: deliver FILTERED UPDATE events for `transactions` (pending → completed/failed).
--
-- The dashboard's "● realtime" activity feed subscribes to postgres_changes on `transactions` filtered by
-- user_id. With REPLICA IDENTITY DEFAULT (primary key only) the OLD tuple in an UPDATE's WAL record carries
-- just `id`, so Realtime cannot evaluate the `user_id` filter on UPDATE and drops the event — a withdrawal
-- (or deposit) that the reconciler flips pending → completed never reaches the client, and the feed shows a
-- stale 'pending' until a full reload. That was the whole of the "withdrawal stays pending for the user even
-- though the coin landed" report: the row IS completed in the DB, the UI just never heard.
--
-- FULL logs every column of the OLD row, so the filter matches and the status flip is pushed live. INSERT
-- realtime is unaffected (it always carried the full new row). `transactions` is not a hot-write table, so
-- the extra WAL per UPDATE is negligible.

alter table public.transactions replica identity full;
