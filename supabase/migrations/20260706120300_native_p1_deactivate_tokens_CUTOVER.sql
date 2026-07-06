-- Native-coin-only Phase 1: deactivate every NON-NATIVE (stablecoin) token so no NEW lottery can be
-- created settling in USDT/USDC. Native rows (TRX/BNB/ETH/POL/SOL) are untouched and remain the only
-- selectable settlement assets.
--
-- Non-destructive: is_active=false (NOT delete). Historical lotteries/transactions keep their
-- currency='USDT' verbatim (they really settled in USDT) — this only stops FUTURE selection.
--
-- ⚠️⚠️  APPLY AT CUTOVER ONLY  ⚠️⚠️
-- Do NOT apply this while the pre-native webapp is still live: settlementTokens() (webapp/lib/chains.ts)
-- filters `!t.is_native`, so with the stablecoins deactivated it returns [] and the creator picker would
-- have no option until the native-only webapp (Phase 4) ships. Apply this together with the rebuilt
-- native-only backend + webapp, per docs/native-coin-plan.md → "Cutover runbook". At the time of writing
-- there are NO in-flight lotteries (all draft/completed/cancelled/refunded), so no active settlement is
-- disrupted.

update public.tokens set is_active = false where is_native = false;
