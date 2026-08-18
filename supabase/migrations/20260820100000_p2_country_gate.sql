-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace P2, step 1 of 1 — the country gate on ticket purchase.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- P1 made a product-prize lottery creatable and drawable. This makes it **buyable only by people the
-- item can actually be posted to**. It is not a UI rule wearing a database costume: a winner nobody
-- can ship to is an escrow whose only remaining outcome is failure — the seller is compensated out of
-- the pot, the winner gets coin instead of the thing they entered for, and a re-draw burns a round.
-- The cheapest place to prevent that is the moment a ticket is reserved.
--
-- ── What this file adds ─────────────────────────────────────────────────────────────────────────
--   1. `coverage_admits(worldwide, ships_to, country)` — the coverage RULE, as one immutable function
--   2. `product_ships_to(product_id, country)`         — that rule applied to a stored product
--   3. the gate inside `reserve_lottery_tickets(uuid, uuid, int, uuid)` — the 4-arg overload ONLY
--
-- ── 🩸 Why the rule is TWO functions and not one ────────────────────────────────────────────────
-- The webapp already owns the only other statement of this rule: `productShipsTo()` in
-- `lib/marketplace/products.ts`. SQL cannot call TypeScript, so a second statement is unavoidable —
-- what IS avoidable is a second statement that cannot be tested. Splitting the pure predicate out of
-- the row read means the rule itself is provable with **no fixture at all**: the proof block at the
-- bottom of this file runs its whole truth table against zero rows. A single
-- `product_ships_to(uuid, text)` would have been one function and one untestable branch, because
-- this database holds zero products and a proof would have had to manufacture one.
--
-- 🎯 **`ships_worldwide` DOMINATES `ships_to`.** The list is deliberately NOT cleared when worldwide
-- is switched on (a seller who toggles it back gets their countries back — see `ShippingCoverage`),
-- so a re-derivation that reads `ships_to` alone would refuse **everybody** on a worldwide product.
-- That is the single most likely way to get this wrong, and it is the control assertion below.
--
-- ── 🩸 Why the gate goes in the 4-arg overload ONLY ─────────────────────────────────────────────
-- `reserve_lottery_tickets` exists as `(uuid,uuid,int)` and `(uuid,uuid,int,uuid)` but they are ONE
-- door: the 3-arg form is a two-line SQL wrapper that delegates to the 4-arg one, and the live .NET
-- path (`LotteryWriteService.ReserveCoreAsync`) calls the 4-arg directly. Gating both would
-- double-check every purchase; gating only the wrapper would leave the live path wide open.
--
-- ── 🩸 The OWNER's country, never the PAYER's ───────────────────────────────────────────────────-
-- A gift is bought by one person for another and only `lottery_tickets.user_id` can win. Gating on
-- whoever is paying would let somebody in a covered country buy a phone for a friend the seller
-- cannot post to — which is the exact failure this gate exists to prevent, arriving by the one route
-- that looks like a favour. The owner is `p_user_id`; the payer is `p_purchased_by`.
--
-- ── Why there is no "member without a country" branch ──────────────────────────────────────────-
-- `trg_users_require_country` (20260819180000) refuses to mark an account complete without a
-- country and refuses to let one be cleared, and `proxy.ts` holds a half-finished OAuth account on
-- /onboarding. So a buyer who can reach this function has a country. The NULL case is still handled —
-- fail-closed, refused unless the product ships worldwide — because a gate that assumes its way past
-- a NULL is a gate that opens when an assumption stops being true.
--
-- ── Why this reads NO feature switch ────────────────────────────────────────────────────────────
-- Rule 5 of this initiative: a FEATURE gets a fail-closed switch, an OBLIGATION must not.
-- `products_enabled` gates product CREATION. This gate protects a promise already made to a buyer
-- and a seller, on a lottery that is already selling; a toggle over it would be a toggle that
-- manufactures undeliverable winners. Same call M3 made for the fulfilment routes.
--
-- Applied BY HAND on the box. Idempotent. Run with -v ON_ERROR_STOP=1 --single-transaction.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. the rule, as a pure predicate ═══════════════════════ */

-- IMMUTABLE, because it is arithmetic on its arguments and nothing else. That is what lets the proof
-- block below assert its truth table without a single row existing.
CREATE OR REPLACE FUNCTION public.coverage_admits(
  p_ships_worldwide boolean,
  p_ships_to        text[],
  p_country         text
) RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  -- Line-for-line `productShipsTo()` in lib/marketplace/products.ts:
  --   if (product.shipsWorldwide) return true      ← dominates; ships_to is not even read
  --   if (!country) return false                   ← fail-closed on an unanswered country
  --   return product.shipsTo.includes(country.trim().toUpperCase())
  SELECT CASE
    WHEN coalesce(p_ships_worldwide, false) THEN true
    WHEN p_country IS NULL OR btrim(p_country) = '' THEN false
    ELSE upper(btrim(p_country)) = ANY (coalesce(p_ships_to, ARRAY[]::text[]))
  END
$$;

COMMENT ON FUNCTION public.coverage_admits(boolean, text[], text) IS
  'Marketplace P2: can a product with this coverage reach this country? The ONE SQL statement of the '
  'rule — ships_worldwide DOMINATES ships_to, and a missing country is refused unless worldwide. '
  'Mirrors productShipsTo() in lib/marketplace/products.ts; keep the two in step.';


/* ═══════════════════════ 2. the rule, applied to a stored product ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.product_ships_to(
  p_product_id uuid,
  p_country    text
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- A missing product is refused rather than admitted: `SELECT` over no rows yields NO ROW, and a
  -- caller comparing that to `false` in an IF would fall through. coalesce makes the absence explicit.
  SELECT coalesce(
    (SELECT public.coverage_admits(p.ships_worldwide, p.ships_to, p_country)
       FROM public.products p WHERE p.id = p_product_id),
    false)
$$;

COMMENT ON FUNCTION public.product_ships_to(uuid, text) IS
  'Marketplace P2: coverage_admits() applied to a stored product. Refuses an unknown product id.';

REVOKE ALL ON FUNCTION public.coverage_admits(boolean, text[], text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_ships_to(uuid, text)          FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.coverage_admits(boolean, text[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.product_ships_to(uuid, text)           TO service_role;


/* ═══════════════════════ 3. the gate ═══════════════════════ */

-- ⚠️ This body is the LIVE 4-arg function read off the box with `pg_get_functiondef` immediately
-- before this file was written, plus the one block marked "marketplace P2". It is NOT assembled from
-- the gift-tickets migration by memory: a CREATE OR REPLACE built from a stale copy is a silent
-- revert, which is why `admin_run_alert_checks()` was left alone by the earlier marketplace phases.
-- (Checked: the live body and 20260815100000's version are identical, so nothing is being dropped.)
--
-- ⚠️ The signature is unchanged. Adding a parameter here — even with a DEFAULT — would create a THIRD
-- overload and make the 3-arg call ambiguous (42725); that is why the payer parameter has no default.
CREATE OR REPLACE FUNCTION public.reserve_lottery_tickets(
  p_lottery_id uuid,
  p_user_id uuid,          -- the OWNER: who holds the ticket and who can win
  p_quantity int,
  p_purchased_by uuid      -- the PAYER, NULL for an ordinary self-purchase. NO DEFAULT — see above.
) RETURNS TABLE (
  ticket_id uuid,
  ticket_number integer,
  ticket_code text,
  ticket_price bigint,
  lottery_title text,
  lottery_wallet_address text,
  lottery_wallet_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
declare
  v_lottery   public.lotteries%rowtype;
  v_qty       int;
  v_remaining int;
  v_number    integer;
  v_code      text;
  v_ticket    uuid;
  v_country   text;           -- marketplace P2: the OWNER's country
  i           int;
begin
  v_qty := coalesce(p_quantity, 1);
  if v_qty < 1   then raise exception 'INVALID_QUANTITY'; end if;
  if v_qty > 100 then raise exception 'QUANTITY_TOO_HIGH'; end if;

  -- A gift to yourself is an ordinary purchase; refuse the ambiguous form rather than normalising it,
  -- so a caller that muddles its two ids finds out here instead of writing a row that lies.
  if p_purchased_by is not null and p_purchased_by = p_user_id then
    raise exception 'SELF_GIFT';
  end if;

  -- serialize concurrent buys for this lottery (held only for this fast DB work, never during the
  -- on-chain transfer which happens after this function returns)
  select * into v_lottery from public.lotteries where id = p_lottery_id for update;
  if not found then raise exception 'LOTTERY_NOT_FOUND'; end if;
  if v_lottery.status <> 'active' then raise exception 'LOTTERY_NOT_ACTIVE'; end if;
  -- The host may never HOLD a ticket in their own lottery — the check now tests the OWNER, which is
  -- what it always meant. (Before the split, owner and buyer were the same person.) Two tokens, because
  -- one message cannot serve both: "you cannot buy into your own lottery" is simply untrue when the
  -- person who is hosting it is the one being bought a present.
  if v_lottery.creator_id = p_user_id then
    if p_purchased_by is null then
      raise exception 'OWN_LOTTERY';
    else
      raise exception 'RECIPIENT_IS_HOST';
    end if;
  end if;
  -- And, conservatively, the host may not FUND one either. It costs a host nothing to promote their
  -- lottery by paying into its own pool, but that is also exactly how fake volume gets manufactured,
  -- so the restrictive answer ships first and can be relaxed as a deliberate product decision.
  if p_purchased_by is not null and v_lottery.creator_id = p_purchased_by then
    raise exception 'CREATOR_CANNOT_GIFT';
  end if;
  if v_lottery.ends_at is not null and v_lottery.ends_at < now() then raise exception 'LOTTERY_ENDED'; end if;
  if v_lottery.lottery_wallet_address is null then raise exception 'WALLET_NOT_READY'; end if;

  -- ── marketplace P2: the country gate ────────────────────────────────────────────────────────────
  -- Guarded on `product_id IS NOT NULL` rather than on `type = 'product_prize'`, and the difference
  -- matters: those two are held equal by `lotteries_product_shape` only for a PUBLISHED lottery, and
  -- the column is what `product_ships_to` actually needs. A cash lottery has no product and is
  -- untouched by this — the query below does not even run for one.
  --
  -- Placed here on purpose: after every cheap refusal, and BEFORE the `tickets_sold` bump and the
  -- ticket INSERTs. A gate that runs after the write would leave `tickets_sold` inflated on every
  -- refusal (the whole statement rolls back today, but a future caller wrapping this in its own
  -- transaction would not), and it would burn ticket numbers on people who were never allowed in.
  if v_lottery.product_id is not null then
    select u.country into v_country from public.users u where u.id = p_user_id;

    if not public.product_ships_to(v_lottery.product_id, v_country) then
      -- Two tokens, for the same reason OWN_LOTTERY and RECIPIENT_IS_HOST are two: "this cannot be
      -- shipped to you" is simply untrue when the person being refused is the friend you are buying
      -- for, and a buyer told the wrong one goes and checks their own address for nothing.
      -- The country rides along so the message can name it; 'NONE' when the owner has not set one.
      if p_purchased_by is null then
        raise exception 'COUNTRY_NOT_COVERED:%', coalesce(nullif(btrim(v_country), ''), 'NONE');
      else
        raise exception 'RECIPIENT_COUNTRY_NOT_COVERED:%', coalesce(nullif(btrim(v_country), ''), 'NONE');
      end if;
    end if;
  end if;

  if v_lottery.max_tickets is not null then
    v_remaining := v_lottery.max_tickets - v_lottery.tickets_sold;
    if v_remaining <= 0    then raise exception 'SOLD_OUT'; end if;
    if v_remaining < v_qty then raise exception 'NOT_ENOUGH_LEFT:%', v_remaining; end if;
  end if;

  -- bump the counter once for the whole batch (v_lottery still holds the PRE-update tickets_sold)
  update public.lotteries set tickets_sold = tickets_sold + v_qty, updated_at = now()
    where id = p_lottery_id;

  for i in 1 .. v_qty loop
    v_number := v_lottery.tickets_sold + i;      -- per-lottery sequential number (unchanged semantics)
    v_code   := public.gen_ticket_code();        -- globally-unique 16-digit display code
    insert into public.lottery_tickets (lottery_id, user_id, purchased_by, ticket_number, ticket_code, status, referral_entries)
      values (p_lottery_id, p_user_id, p_purchased_by, v_number, v_code, 'reserved', 1)
      returning id into v_ticket;

    ticket_id              := v_ticket;
    ticket_number          := v_number;
    ticket_code            := v_code;
    ticket_price           := v_lottery.ticket_price;
    lottery_title          := v_lottery.title;
    lottery_wallet_address := v_lottery.lottery_wallet_address;
    lottery_wallet_id      := v_lottery.lottery_wallet_id;
    return next;
  end loop;
end;
$$;

-- CREATE OR REPLACE preserves an existing ACL, so these are a re-assertion rather than a repair —
-- stated anyway because rule 6 of this initiative is that the closed door is the GRANT, and a grant
-- nobody restates is a grant nobody checks. The proof block verifies the result.
REVOKE ALL ON FUNCTION public.reserve_lottery_tickets(uuid, uuid, int, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_lottery_tickets(uuid, uuid, int)       FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_lottery_tickets(uuid, uuid, int, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_lottery_tickets(uuid, uuid, int)       TO service_role;


/* ═══════════════════════ 4. proof ═══════════════════════ */

-- Runs on every apply, on the real database, and needs NOT ONE ROW — that is the whole reason
-- `coverage_admits` exists as its own function. The end-to-end gate (a real product, a real lottery,
-- a real refused buyer) is exercised by the separate deploy probe inside BEGIN … ROLLBACK, because
-- that one does need a fixture and production is the only place the fixture means anything.
--
-- 🩸 **Every message below is cast `::text` on purpose, and the mutation test is why.** In plpgsql
-- `some_text_array || 'a literal'` binds to `anyarray || anyarray`, so Postgres tries to parse the
-- sentence as an array literal and dies with "malformed array literal" — a runtime error, on the
-- FAILURE path only. The first version of this block had it. Every assertion passed, the migration
-- printed OK, and the bug stayed invisible until a deliberately-broken `coverage_admits` was injected
-- to see the block fail: it did not report which assertion had failed, it crashed. An assertion whose
-- failure branch has never once executed is not an assertion, it is a comment.
DO $$
DECLARE
  v_bad   text[] := ARRAY[]::text[];
  v_grants int;
BEGIN
  /* ── the truth table. Each row: worldwide, ships_to, country, expected ── */

  -- 🎯 THE CONTROL. Worldwide DOMINATES: an empty (or irrelevant) ships_to must still admit everyone.
  -- Without this assertion, an implementation that read `ships_to` alone would pass every other check
  -- here and refuse every buyer on every worldwide product in production.
  IF public.coverage_admits(true, ARRAY[]::text[], 'IR') IS NOT TRUE THEN
    v_bad := v_bad || 'worldwide with empty list must admit'::text; END IF;
  IF public.coverage_admits(true, ARRAY['US'], 'IR') IS NOT TRUE THEN
    v_bad := v_bad || 'worldwide must ignore the list'::text; END IF;
  IF public.coverage_admits(true, ARRAY[]::text[], NULL) IS NOT TRUE THEN
    v_bad := v_bad || 'worldwide must admit even an unknown country'::text; END IF;

  -- The list, when worldwide is off.
  IF public.coverage_admits(false, ARRAY['US','IR'], 'IR') IS NOT TRUE THEN
    v_bad := v_bad || 'a listed country must be admitted'::text; END IF;
  IF public.coverage_admits(false, ARRAY['US','TR'], 'IR') IS NOT FALSE THEN
    v_bad := v_bad || 'an unlisted country must be refused'::text; END IF;
  IF public.coverage_admits(false, ARRAY[]::text[], 'IR') IS NOT FALSE THEN
    v_bad := v_bad || 'an empty list must refuse'::text; END IF;

  -- Normalisation, matching `country.trim().toUpperCase()` on the JS side. `users.country` is already
  -- upper-cased by trg_users_require_country, so this is belt-and-braces for any other caller.
  IF public.coverage_admits(false, ARRAY['IR'], ' ir ') IS NOT TRUE THEN
    v_bad := v_bad || 'country must be trimmed and upper-cased'::text; END IF;

  -- Fail-closed on an unanswered country.
  IF public.coverage_admits(false, ARRAY['IR'], NULL) IS NOT FALSE THEN
    v_bad := v_bad || 'a NULL country must be refused when not worldwide'::text; END IF;
  IF public.coverage_admits(false, ARRAY['IR'], '   ') IS NOT FALSE THEN
    v_bad := v_bad || 'a blank country must be refused when not worldwide'::text; END IF;
  IF public.coverage_admits(NULL, ARRAY['IR'], 'IR') IS NOT TRUE THEN
    v_bad := v_bad || 'a NULL worldwide flag must fall through to the list'::text; END IF;
  IF public.coverage_admits(false, NULL, 'IR') IS NOT FALSE THEN
    v_bad := v_bad || 'a NULL list must refuse'::text; END IF;

  -- An unknown product is refused, not admitted — the coalesce in product_ships_to.
  IF public.product_ships_to('00000000-0000-0000-0000-000000000000'::uuid, 'IR') IS NOT FALSE THEN
    v_bad := v_bad || 'an unknown product id must be refused'::text; END IF;

  IF array_length(v_bad, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'P2 coverage rule is wrong: %', array_to_string(v_bad, ' | ');
  END IF;

  /* ── the gate is actually IN the live function (a proof that the CREATE OR REPLACE took) ── */
  IF position('COUNTRY_NOT_COVERED' IN
       pg_get_functiondef('public.reserve_lottery_tickets(uuid,uuid,integer,uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'P2: the 4-arg reserve_lottery_tickets does not contain the country gate';
  END IF;
  -- And is NOT in the 3-arg wrapper, which must still be two lines of delegation.
  IF position('COUNTRY_NOT_COVERED' IN
       pg_get_functiondef('public.reserve_lottery_tickets(uuid,uuid,integer)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'P2: the 3-arg wrapper gained a second copy of the gate — it must only delegate';
  END IF;

  /* ── rule 6: the closed door is the GRANT. Browser roles hold EXECUTE on none of the three. ── */
  SELECT count(*) INTO v_grants
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('coverage_admits', 'product_ships_to', 'reserve_lottery_tickets')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_grants > 0 THEN
    RAISE EXCEPTION 'P2: % of the gate functions are EXECUTEable by anon/authenticated', v_grants;
  END IF;

  RAISE NOTICE 'P2 step 1 OK: the coverage rule holds its truth table, the gate is in the 4-arg door only, and no browser role can call any of it.';
END $$;
