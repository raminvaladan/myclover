-- Phase 5 (conventional-lottery redesign) — target-settlement + refund engine.
--
-- Add a dedicated 'refunding' lottery status, distinct from 'drawing', so a target-based lottery being
-- refunded after a missed deadline is NEVER grabbed by the draw crash-recovery path (the scheduler +
-- claim_lottery_for_draw only act on 'active'/'drawing'). Kept in its own migration because a new enum
-- value must be committed before any later migration/RPC can USE it in a running statement.
alter type lottery_status add value if not exists 'refunding';
