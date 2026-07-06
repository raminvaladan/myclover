-- Native-coin-only Phase 1: add Ethereum L1 (mainnet + Sepolia testnet) to the chain registry.
-- Native coin = ETH (18 decimals). Both rows is_active=false (DORMANT) — mirrors the base/arbitrum
-- seed pattern (20260705160000): the Go adapter + the lottery resolve query both gate on chains.is_active,
-- so nothing settles on Ethereum until Ramin flips is_active, sets EVM_RPC_ETHEREUM_MAINNET, and funds gas.
-- The EvmAdapter is generic (coin type 60, EIP-155 by chain_id) — NO Go code is needed to add Ethereum.
-- chain_id MUST be non-null/correct (1 / 11155111) or signing uses chainID 0 and the network rejects every tx.

insert into public.chains (code, family, display_name, is_testnet, chain_id, native_symbol, native_decimals, address_format, confirmations, explorer_base, is_active, sort_order)
values
  ('ethereum_mainnet', 'evm', 'Ethereum',           false, 1,        'ETH', 18, 'evm', 12, 'https://etherscan.io',         false, 24),
  ('ethereum_sepolia', 'evm', 'Ethereum (Sepolia)', true,  11155111, 'ETH', 18, 'evm', 6,  'https://sepolia.etherscan.io', false, 25)
on conflict (code) do nothing;

-- Only the NATIVE ETH token — no stablecoins (native-coin-only). is_active=true on the token row
-- (consistent with the other native rows); the chain's is_active=false is the real dormancy gate.
insert into public.tokens (chain_code, symbol, contract_address, decimals, is_native, is_active)
values
  ('ethereum_mainnet', 'ETH', null, 18, true, true),
  ('ethereum_sepolia', 'ETH', null, 18, true, true)
on conflict (chain_code, symbol) do nothing;
