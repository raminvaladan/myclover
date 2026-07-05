-- Multi-chain Phase 4: seed the Solana chains + their USDC/USDT into the registry.
-- ALL is_active=false — DORMANT until Ramin configures an RPC endpoint (SOLANA_RPC_<CODE> env, per
-- cluster), funds the SOL gas + platform wallets on that cluster, and runs a devnet E2E. The lottery
-- resolve query requires chains.is_active, so no lottery can settle on these until they're switched on.
--
-- Solana is a separate family from TRON/EVM: ed25519 (SLIP-0010) keys, base58 addresses, SPL-token
-- transfers with Associated Token Accounts (the SENDER creates + pays rent for a missing recipient ATA),
-- and no EVM numeric chain_id (NULL). The chains/tokens registry is reused as-is — the P1 CHECK
-- constraints already allow family='solana' and address_format='solana' (no schema change).
--
-- The `tokens.contract_address` column stores the SPL MINT ADDRESS here (base58). The Go loader
-- (LoadSolanaChains) parses it via solana.PublicKeyFromBase58.
--
-- ⚠️ Mint addresses were adversarially verified against first-party sources (Circle for USDC, Tether's
-- official supported-protocols page for USDT) + live on-chain decimals. Standing rule: a final human
-- eyeball on Solscan (symbol/name) before flipping is_active on mainnet — a wrong mint sends funds to the
-- wrong token, likely unrecoverable. Stablecoin decimals on Solana are 6; native SOL is 9 (lamports).

insert into public.chains (code, family, display_name, is_testnet, chain_id, native_symbol, native_decimals, address_format, confirmations, explorer_base, is_active, sort_order)
values
  ('solana_mainnet', 'solana', 'Solana',          false, null, 'SOL', 9, 'solana', 1, 'https://explorer.solana.com',                  false, 30),
  ('solana_devnet',  'solana', 'Solana (Devnet)', true,  null, 'SOL', 9, 'solana', 1, 'https://explorer.solana.com/?cluster=devnet',  false, 31)
on conflict (code) do nothing;
-- confirmations=1 is a placeholder: Solana finality is the `finalized` commitment (the adapter enforces
-- it in Confirmations()), NOT a block count.

insert into public.tokens (chain_code, symbol, contract_address, decimals, is_native, is_active)
values
  -- Solana mainnet-beta (classic SPL Token program; USDT/USDC are NOT Token-2022). 6 decimals.
  ('solana_mainnet', 'USDC', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 6, false, true), -- VERIFIED (Circle official + on-chain)
  ('solana_mainnet', 'USDT', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 6, false, true), -- VERIFIED (Tether supported-protocols + on-chain)
  ('solana_mainnet', 'SOL',  null,                                          9, true,  true),
  -- Solana devnet — Circle USDC only (has a real faucet at faucet.circle.com). There is NO canonical
  -- devnet USDT; do NOT seed one. For devnet USDT coverage, mint your own 6-dp SPL test token and add a
  -- clearly-labeled row — never paste a forum address.
  ('solana_devnet',  'USDC', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', 6, false, true), -- VERIFIED (Circle devnet + on-chain)
  ('solana_devnet',  'SOL',  null,                                          9, true,  true)
on conflict (chain_code, symbol) do nothing;
