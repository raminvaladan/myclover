-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace F1 — platform_settings.fee_settings: every split the platform takes, in one place
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Until now the classic lottery's split was a LITERAL in an INSERT statement
-- (`LotteryWriteService.CreateStep1JsonAsync`: `10, 10, 80, 10`). That was fine while 10/10/80 was
-- the only answer, and it is exactly what has to stop before product lotteries and auctions arrive
-- with splits of their own — otherwise the platform grows three more hardcoded numbers in three more
-- files, which is the shape M0 just finished deleting from the balance paths.
--
-- 🎯 **The load-bearing semantic is SNAPSHOT-AT-CREATION, and it already exists.** `lotteries` stores
-- `platform_fee_percent / creator_fee_percent / winners_percent` ON THE ROW, and `DrawService`
-- computes the payout from the row rather than from any constant. So this key is read ONCE, when an
-- entity is created, and never again. Changing a fee here can therefore never alter the terms of a
-- lottery somebody has already bought a ticket for. That is the property that makes an admin fee
-- knob compatible with a transparency-first platform: the number is negotiable, but never
-- retroactively.
--
-- ⚠️ **The games rake and tournament fees deliberately do NOT move here.** They stay in
-- `games_settings`, where `TournamentSettings.From()` already reads them with its own bounds and
-- fail-closed fallbacks. The F1 console reads and writes them IN PLACE. One console, not a second
-- source of truth — a settings key that exists in two places is a settings key that will disagree.
--
-- Seeded values are TODAY's live values, verified against the database before writing this file:
-- all 14 live lotteries carry 10/10/80 with a 10% referral boost. A "default" that contradicted
-- every existing row would silently redefine what the column means.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260816180000_f1_fee_settings.sql
--
-- Marketplace plan: docs/marketplace-plan.md §2.4, phase F1.

/* ═══════════════════════════════════ the seed, replayably ═══════════════════════════════════ */
-- Re-running this file must never undo an operator's change. The conflict branch merges the
-- defaults UNDER whatever is already stored — per section, one level deep, because jsonb `||` is a
-- shallow merge and a whole-object merge would drop the sibling keys of any section an operator had
-- partially edited. New keys added by a future migration therefore appear with their default while
-- every value already tuned in the console survives untouched.

INSERT INTO public.platform_settings (key, value)
VALUES (
  'fee_settings',
  jsonb_build_object(
    -- Classic lottery. The three must sum to 100 — the `lotteries` table CHECKs it, so a console
    -- that let them drift would simply fail at INSERT with a constraint error nobody can read.
    'lottery', jsonb_build_object(
      'platform_percent', 10,
      'creator_percent', 10,
      'winners_percent', 80,
      'referral_boost_percent', 10
    ),
    -- Product lottery (phase P1). `winners_percent` is fixed at 0 and is NOT stored here: the prize
    -- is the product, so there is no cash pool to split. 10 + 90 + 0 still satisfies the same CHECK,
    -- and DrawService's formula yields an empty pool naturally rather than by a special case.
    'product_lottery', jsonb_build_object(
      'platform_percent', 10,
      'creator_percent', 90
    ),
    -- Auction (phase A3). Commission on the hammer price, taken at escrow release; listing is free.
    'auction', jsonb_build_object(
      'commission_percent', 10
    )
  )
)
ON CONFLICT (key) DO UPDATE SET value = jsonb_build_object(
  'lottery', jsonb_build_object(
    'platform_percent', 10, 'creator_percent', 10, 'winners_percent', 80, 'referral_boost_percent', 10
  ) || coalesce(public.platform_settings.value -> 'lottery', '{}'::jsonb),
  'product_lottery', jsonb_build_object(
    'platform_percent', 10, 'creator_percent', 90
  ) || coalesce(public.platform_settings.value -> 'product_lottery', '{}'::jsonb),
  'auction', jsonb_build_object(
    'commission_percent', 10
  ) || coalesce(public.platform_settings.value -> 'auction', '{}'::jsonb)
);

/* ═════════════════════════════════════ a shape guard ═════════════════════════════════════ */
-- `platform_settings` is a generic key/value table, so it cannot carry a per-key column constraint.
-- This trigger is the next best thing and it guards the one invariant the DATABASE already enforces
-- one table over: the classic split must sum to 100. Without it, a bad write here would not fail
-- until the next creator pressed "create", where it would surface as a `lotteries` CHECK violation
-- pointing at a table the operator never touched.
--
-- Deliberately narrow: it validates ONLY what has a downstream constraint. Bounds and sanity for
-- everything else live in the console's registry executor, where a rejection can say which field and
-- why. A trigger that tried to be the whole validator would be a second, dumber source of truth.

CREATE OR REPLACE FUNCTION public.fee_settings_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_sum numeric;
  v_prod numeric;
BEGIN
  IF NEW.key <> 'fee_settings' THEN RETURN NEW; END IF;

  v_sum := coalesce((NEW.value -> 'lottery' ->> 'platform_percent')::numeric, -1)
         + coalesce((NEW.value -> 'lottery' ->> 'creator_percent')::numeric, -1)
         + coalesce((NEW.value -> 'lottery' ->> 'winners_percent')::numeric, -1);
  IF v_sum <> 100 THEN
    RAISE EXCEPTION 'fee_settings.lottery must sum to 100 (got %) — see lotteries_percent_check', v_sum;
  END IF;

  -- The product split has no winners share, so its two parts carry the whole 100.
  v_prod := coalesce((NEW.value -> 'product_lottery' ->> 'platform_percent')::numeric, -1)
          + coalesce((NEW.value -> 'product_lottery' ->> 'creator_percent')::numeric, -1);
  IF v_prod <> 100 THEN
    RAISE EXCEPTION 'fee_settings.product_lottery must sum to 100 (got %)', v_prod;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.fee_settings_guard() IS
  'Rejects a fee_settings write whose lottery/product splits do not sum to 100 — the same invariant the lotteries table CHECKs, enforced where the value is EDITED rather than where it is finally used. Marketplace F1.';

DROP TRIGGER IF EXISTS fee_settings_guard_trg ON public.platform_settings;
CREATE TRIGGER fee_settings_guard_trg
  BEFORE INSERT OR UPDATE ON public.platform_settings
  FOR EACH ROW EXECUTE FUNCTION public.fee_settings_guard();

REVOKE ALL ON FUNCTION public.fee_settings_guard() FROM PUBLIC, anon, authenticated;
