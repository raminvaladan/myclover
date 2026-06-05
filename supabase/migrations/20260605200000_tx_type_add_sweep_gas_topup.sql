-- Admin finance (Phase 2): new transaction types for treasury movements.
-- 'sweep'     = platform-fee USDT moved to the external cold wallet
-- 'gas_topup' = TRX sent from the gas wallet to fund another platform/lottery wallet
-- Platform tx rows use the system user (00000000-…-001) so they never show in user feeds.

alter type tx_type add value if not exists 'sweep';
alter type tx_type add value if not exists 'gas_topup';
