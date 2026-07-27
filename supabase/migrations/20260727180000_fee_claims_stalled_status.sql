-- A fee claim that has given up needs a state that SAYS SO. Plus: an alert must not un-resolve itself.
--
-- ══ THE BUG THIS CLOSES, WHICH SHIPPED THIS MORNING ══
--
-- `20260727160000` capped automatic fee retries at 20 and raised an alert past the cap. The cap worked.
-- The alert did not: its condition was `status = 'pending' AND attempts >= 20`, which is PERMANENT, and
-- it was re-evaluated every 60 seconds. So the operator resolved the alert, the next worker tick found
-- the same permanent condition, and raised it again. Three copies in three hours, twice resolved by
-- hand, both times back within three minutes.
--
-- 🎯 **An alert that re-raises after a human resolves it makes the Resolve button a lie.** The operator
-- did their half of the contract — acknowledged, decided, cleared — and the system quietly disagreed.
-- That is worse than not alerting at all: it teaches people to ignore the alert list, which is exactly
-- the muscle you need working the day something real fires.
--
-- ══ THE FIX: ALERT ON THE TRANSITION, NOT ON THE STATE ══
--
-- A condition that is permanent cannot be the trigger. The TRANSITION into it happens exactly once, so
-- that is what fires. `pending → stalled` is flipped atomically and the alert is raised only for rows
-- the flip actually changed — so a second tick finds nothing to flip and says nothing.
--
-- `stalled` also fixes a quieter problem: a claim that is out of automatic retries was still labelled
-- `pending`, which reads as "we are working on it" on every screen that shows it. It is not pending; it
-- is waiting for a person.
--
--   pending  — the scheduler retries this, up to the cap
--   claiming — a transfer is in flight for it right now
--   stalled  — out of automatic retries; a human owns it. NOT retried, NOT re-alerted.
--   paid     — settled on-chain
--
-- The admin retry button revives `stalled → pending` (an explicit human decision, which resets the
-- attempt counter). Nothing else moves a claim out of `stalled`, so the alert stays resolved.
--
-- Idempotent. Applied to the SELF-HOSTED stack (/opt/supabase on the OVH box).

ALTER TABLE public.fee_claims DROP CONSTRAINT IF EXISTS fee_claims_status_check;
ALTER TABLE public.fee_claims ADD CONSTRAINT fee_claims_status_check
  CHECK (status = ANY (ARRAY['pending','claiming','stalled','paid']));

COMMENT ON COLUMN public.fee_claims.status IS
  'pending = the scheduler is retrying it (bounded) · claiming = a transfer is in flight · stalled = out of automatic retries, a human owns it (never auto-retried, never re-alerted) · paid = settled on-chain. Only the admin retry moves stalled back to pending.';

-- The scheduler's work queue, now explicitly the retryable set. Partial so it stays small.
DROP INDEX IF EXISTS idx_fee_claims_pending;
CREATE INDEX IF NOT EXISTS idx_fee_claims_pending ON public.fee_claims (lottery_id) WHERE status = 'pending';

/* ══════════════════ park the claims that are already past the cap ══════════════════ */
-- These are the two Nile creator fees from the 2026-07-22 double-pay incident. Their lottery wallets
-- hold 0.86 and 1.70 TRX against 15.22 owed each — no number of retries could ever have worked, which
-- is precisely what `stalled` is for. Parked rather than deleted: the money record is evidence about a
-- real (testnet) obligation, and deleting a money row to silence a notification is how a ledger starts
-- lying. The ALERT is what gets cleared, below.

UPDATE public.fee_claims
   SET status = 'stalled', updated_at = now()
 WHERE status = 'pending' AND attempts >= 20;

/* ══════════════════ clear the alerts that should never have recurred ══════════════════ */
-- Deleted, not resolved. A resolved row still shows in "Recently resolved", and these copies are an
-- artefact of the bug above rather than a record of anything that happened to the platform — leaving
-- them would be the misleading residue this whole migration is about.
--
-- Scoped to this one dedup_key family so nothing else in the alert history is touched.

DELETE FROM public.admin_alerts WHERE dedup_key LIKE 'fee_claim_exhausted_%';
