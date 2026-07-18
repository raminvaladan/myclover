-- transactions.network defaulted to a HARDCODED 'tron_nile'. The Go native-deposit
-- writer (crypto-wallet-service TransactionRepository.Create) omitted the `network`
-- column from its INSERT, so every native deposit inherited that default — correct on
-- testnet, but silently mis-tagging MAINNET deposits as tron_nile after the network
-- switch (the deposit monitor scans the active chain, yet the row read tron_nile, so
-- its explorer link pointed at Nile for a mainnet tx).
--
-- Make the default follow the ACTIVE network so an omitted value is never wrong:
-- testnet → tron_nile, mainnet → tron_mainnet. Inserts that set network explicitly
-- (.NET / webapp / RPCs, and now the Go writer too) are unaffected. Safe: every DB
-- tier connects as `postgres`, which owns active_network_dbvalue() and can execute it.
ALTER TABLE public.transactions
  ALTER COLUMN network SET DEFAULT active_network_dbvalue();

-- One-time backfill of the deposits mis-tagged during this incident: every native
-- deposit credited AFTER the mainnet switch was a mainnet tx (the monitor is bound to
-- one network at a time and was scanning mainnet), so any tron_nile deposit from that
-- window is a mis-tag. Harmless no-op on any environment without such rows.
UPDATE public.transactions
   SET network = 'tron_mainnet'
 WHERE type = 'deposit'
   AND network = 'tron_nile'
   AND created_at >= '2026-07-18 14:57:00+00';
