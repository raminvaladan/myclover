-- Multi-chain TESTNET activation: seed the three EVM testnet chains chosen for the first live
-- E2E (Base Sepolia + Arbitrum Sepolia + Polygon Amoy) + their Circle USDC. Solana devnet is
-- already seeded (20260705170000). BSC testnet is intentionally DEFERRED — no canonical Circle
-- USDC on BSC testnet, so it needs a hand-picked mock token first.
--
-- ADDITIVE ONLY (like the tron_nile/tron_mainnet split): new rows, `on conflict do nothing`,
-- mainnet rows untouched. Seeded is_active=false (DORMANT); a separate deliberate UPDATE flips
-- them on once the Go RPC env is set + the service is restarted (the Go registry is the final gate).
--
-- ✅ Every USDC contract below was verified LIVE on-chain via Alchemy (eth_call symbol()+decimals()):
--    all return symbol="USDC", decimals=6. Chain IDs verified via eth_chainId. Do not edit an
--    address without re-verifying — a wrong token address silently loses depositor funds.

insert into public.chains (code, family, display_name, is_testnet, chain_id, native_symbol, native_decimals, address_format, confirmations, explorer_base, is_active, sort_order)
values
  ('base_sepolia',     'evm', 'Base (Sepolia)',       true, 84532,  'ETH', 18, 'evm', 3, 'https://sepolia.basescan.org', false, 21),
  ('arbitrum_sepolia', 'evm', 'Arbitrum (Sepolia)',   true, 421614, 'ETH', 18, 'evm', 3, 'https://sepolia.arbiscan.io',  false, 22),
  ('polygon_amoy',     'evm', 'Polygon (Amoy)',       true, 80002,  'POL', 18, 'evm', 3, 'https://amoy.polygonscan.com', false, 23)
on conflict (code) do nothing;

insert into public.tokens (chain_code, symbol, contract_address, decimals, is_native, is_active)
values
  -- Base Sepolia — Circle USDC (6 dp, verified on-chain) + native ETH
  ('base_sepolia',     'USDC', '0x036CbD53842c5426634e7929541eC2318f3dCF7e', 6,  false, true),
  ('base_sepolia',     'ETH',  null,                                          18, true,  true),
  -- Arbitrum Sepolia — Circle USDC (6 dp, verified on-chain) + native ETH
  ('arbitrum_sepolia', 'USDC', '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', 6,  false, true),
  ('arbitrum_sepolia', 'ETH',  null,                                          18, true,  true),
  -- Polygon Amoy — Circle USDC (6 dp, verified on-chain) + native POL
  ('polygon_amoy',     'USDC', '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582', 6,  false, true),
  ('polygon_amoy',     'POL',  null,                                          18, true,  true)
on conflict (chain_code, symbol) do nothing;
