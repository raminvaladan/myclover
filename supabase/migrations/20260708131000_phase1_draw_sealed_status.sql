-- Phase 1 (Live Glass Draw) — add the 'sealed' lottery status used by the provably-fair
-- seal → countdown → reveal lifecycle. ADDITIVE + idempotent. The value is only USED once
-- Phase 2 wires the lifecycle; adding it here keeps the enum ready. Kept in its own migration
-- because a new enum value cannot be added and used in the same transaction.
alter type public.lottery_status add value if not exists 'sealed';
