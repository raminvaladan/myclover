-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace — Ramin's ruling on "the winner vanished" (2026-08-18). SETTINGS ONLY, no schema.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- `silent_winner_resolution` shipped as `'seller'` in 20260817180100 — the SEEDED DEFAULT from the
-- original plan (§7 #6), never a decision. It is now decided, and the answer is neither of the two
-- options the plan offered.
--
-- ── The ruling ──────────────────────────────────────────────────────────────────────────────────
-- The plan asked "creator or platform?" and both answers were wrong for the same reason: whoever gets
-- the pot, the lottery never happens. The creator keeps the phone AND takes the money, or the platform
-- profits from a member disappearing. Ramin's answer is to make the lottery COMPLETE instead:
--
--   The draw runs again, without the vanished winner, until a winner actually turns up.
--
-- The prize reaches a real participant, the creator sells what they listed, and nobody is enriched by
-- somebody else's silence. It is a better answer than either option on the table, including the
-- refund-the-buyers one this session recommended — a refund unwinds the lottery, a re-draw finishes it.
--
-- ── Three guard-rails, and each one closes a specific hole ──────────────────────────────────────
--
--   1. `'redraw'` fires on the DEADLINE, not on a button. A creator-triggered re-draw is a lever: they
--      could re-draw or not depending on who came up next, and — worse — a creator who would rather
--      keep the item can simply never press it, leaving the buyers' money in escrow for ever. That is
--      the one thing this whole design forbids: a hold that nothing releases is indistinguishable from
--      taking the money.
--   2. `silent_winner_max_redraws = 3` bounds it. "Until someone turns up" has no upper bound, and
--      every cycle is another 7 days of blameless ticket-buyers waiting. After the third, the escrow
--      refunds the buyers — the tail case still terminates.
--   3. A re-draw must carry its OWN commitment + beacon and must publish the excluded winner. This
--      platform's claim is a draw a stranger can verify; "we drew again, trust us" would break it. That
--      is P1's work, and it is the load-bearing part of this ruling, not a detail.
--
-- ⚠️ NOTHING READS THESE KEYS YET. P1 is the consumer — it owns the re-draw, and M4 owns the
-- returned-parcel arbitration. They are written here because this row is where the decision LIVES, and
-- leaving `'seller'` in place would be a stored, actively wrong answer that a later phase might trust.
--
-- 🩸 CONSEQUENCE FOR CODE ALREADY SHIPPED, stated plainly rather than discovered later: M3's
-- `fulfilment_expire_deadlines()` currently resolves an expired ADDRESS deadline to `failed` +
-- compensate-the-winner. Under this ruling that arm is wrong — a winner who vanished forfeits and is
-- compensated nothing. It is left as-is deliberately: replacing it needs the re-draw that only P1 can
-- build, and a half-built machine is worse than one honestly labelled. **P1 MUST replace that arm.**
--
-- Idempotent. Applied by hand on the box.
-- ════════════════════════════════════════════════════════════════════════════════════════════════

UPDATE public.platform_settings
   SET value = value
             || jsonb_build_object('silent_winner_resolution', 'redraw')
             || jsonb_build_object('silent_winner_max_redraws', 3),
       updated_at = now()
 WHERE key = 'marketplace_settings';

DO $$
DECLARE v jsonb;
BEGIN
  SELECT value INTO v FROM public.platform_settings WHERE key = 'marketplace_settings';
  IF v IS NULL THEN RAISE EXCEPTION 'marketplace_settings row is missing'; END IF;

  IF v->>'silent_winner_resolution' <> 'redraw' THEN
    RAISE EXCEPTION 'silent_winner_resolution is %, expected redraw', v->>'silent_winner_resolution';
  END IF;
  IF (v->>'silent_winner_max_redraws')::int <> 3 THEN
    RAISE EXCEPTION 'silent_winner_max_redraws is %, expected 3', v->>'silent_winner_max_redraws';
  END IF;

  -- The keys this file must NOT have disturbed. `||` merges, but a typo in the key name would add a
  -- new key and silently orphan the real one, so the survivors are asserted rather than assumed.
  IF NOT (v ? 'products_enabled' AND v ? 'address_days' AND v ? 'ship_days' AND v ? 'confirm_days') THEN
    RAISE EXCEPTION 'a pre-existing marketplace_settings key was lost: %', v;
  END IF;
  IF (v->>'products_enabled')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'products_enabled must still be false, found %', v->>'products_enabled';
  END IF;

  RAISE NOTICE 'silent-winner rule recorded: redraw, max 3, then refund the buyers. Settings now %', v;
END $$;
