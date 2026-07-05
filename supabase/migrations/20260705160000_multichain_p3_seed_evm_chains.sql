-- Multi-chain Phase 3b: seed the EVM chains + their USDT/USDC into the registry.
-- ALL is_active=false — dormant until Ramin configures an RPC endpoint (via env, per chain), funds the
-- gas + platform wallets on that chain, and runs a testnet E2E. The lottery resolve query requires
-- chains.is_active, so no lottery can be created on these until they're switched on.
--
-- ⚠️ These are MAINNET contract addresses (best-known). VERIFY EACH against the official source
-- (chain explorer / Circle / Tether docs) before flipping is_active. Testnet contracts differ and are
-- added when the E2E testnet is chosen. Decimals are authoritative per chain — note USDT/USDC on BSC
-- are 18 decimals, unlike the 6 decimals on Polygon/Arbitrum/Base.

insert into public.chains (code, family, display_name, is_testnet, chain_id, native_symbol, native_decimals, address_format, confirmations, explorer_base, is_active, sort_order)
values
  ('bsc_mainnet',      'evm', 'BNB Smart Chain', false, 56,    'BNB', 18, 'evm', 15, 'https://bscscan.com',     false, 20),
  ('base_mainnet',     'evm', 'Base',            false, 8453,  'ETH', 18, 'evm', 10, 'https://basescan.org',    false, 21),
  ('arbitrum_mainnet', 'evm', 'Arbitrum One',    false, 42161, 'ETH', 18, 'evm', 12, 'https://arbiscan.io',     false, 22),
  ('polygon_mainnet',  'evm', 'Polygon',         false, 137,   'POL', 18, 'evm', 30, 'https://polygonscan.com', false, 23)
on conflict (code) do nothing;

insert into public.tokens (chain_code, symbol, contract_address, decimals, is_native, is_active)
values
  -- BSC (BEP-20) — 18 decimals
  ('bsc_mainnet',      'USDT', '0x55d398326f99059fF775485246999027B3197955', 18, false, true),
  ('bsc_mainnet',      'USDC', '0x8AC76a51cc950d9822D68b83FE1Ad97B32Cd580d', 18, false, true),
  ('bsc_mainnet',      'BNB',  null,                                          18, true,  true),
  -- Base — native Circle USDC (6). (USDT on Base is not canonical yet; add later if needed.)
  ('base_mainnet',     'USDC', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 6,  false, true),
  ('base_mainnet',     'ETH',  null,                                          18, true,  true),
  -- Arbitrum One (6)
  ('arbitrum_mainnet', 'USDT', '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 6,  false, true),
  ('arbitrum_mainnet', 'USDC', '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 6,  false, true),
  ('arbitrum_mainnet', 'ETH',  null,                                          18, true,  true),
  -- Polygon (6) — native Circle USDC (0x3c49…), not the bridged USDC.e
  ('polygon_mainnet',  'USDT', '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', 6,  false, true),
  ('polygon_mainnet',  'USDC', '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 6,  false, true),
  ('polygon_mainnet',  'POL',  null,                                          18, true,  true)
on conflict (chain_code, symbol) do nothing;
