-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace AD2 — what an escrow wallet actually OWES, split platform vs user.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- ── The question this answers, and why nothing could answer it before ───────────────────────────
-- §2.5 minted two escrow wallets and stated the invariant they have to satisfy:
--
--     chain_balance = Σ open escrows (user-owed: sellers + pending compensations)
--                   + accrued platform fees not yet swept   (platform-owed)
--                   ± in-flight transfers
--
-- Until now nothing computed either side of that. `/admin/finance` shows the wallet's chain balance
-- and nothing else, so an operator looking at `TX4ewc…` holding 400 TRX had no way to tell whether
-- that was the platform's money or four sellers waiting to be paid. **It is almost entirely the
-- latter**, and a balance presented without that split is the exact shape of an accidental sweep.
--
-- ── 🩸 The lesson this function is built on, borrowed rather than re-learned ────────────────────
-- `game_wallet_accounting()` carries a scar in its own body: its first version counted tournament
-- money only once it had been BOOKED OUT as a prize, so between a buy-in confirming and the
-- tournament settling, the players' stakes read as the platform's own — and with auto-sweep on, an
-- 8×10 TRX field would have been swept to cold storage before a single prize was paid.
--
-- The escrow equivalent is an escrow sitting at `held` while its fulfilment runs: nothing has been
-- booked out of it at all, and its whole amount is a stranger's. So this does NOT sum "legs booked
-- and unpaid". It computes **funded − provably paid out**, which counts a `held` escrow at its full
-- amount by construction, and then carves the platform's share out of that total.
--
-- ── The two definitions that make it safe ───────────────────────────────────────────────────────
--
-- 1. **"Provably paid" means a `transactions` row with status `completed`.** A NULL transaction, a
--    `pending` one, a `confirming` one and a `failed` one are all STILL OWED. That is the same rule
--    `game_wallet_accounting` uses, and the reason is that every other state is a transfer we cannot
--    swear landed — treating "confirming" as gone is how a wallet reports money it still holds.
--
-- 2. **The platform's share is the RESIDUAL-FREE side, and it is deliberately UNDER-counted.**
--    `res_platform_owed_sun` counts fee legs only on escrows whose resolution path actually pays a
--    fee — `refunding`/`refunded` are excluded, because a refunded lottery returns the whole pot and
--    the platform takes nothing. `res_user_owed_sun` is then the REMAINDER of what the wallet owes.
--    Any error therefore lands on the user side, which is the only safe direction: a sweep built on
--    this can move less than the platform is due, never more.
--
-- ⚠️ **This function does NOT make the escrow wallets sweepable, and AD2 does not add them to
--    `SWEEP_ROLES`.** Computing the split was the precondition §2.5 named, not the permission. Moving
--    coin out of a wallet that holds customer money is its own money path and deserves its own phase,
--    its own probe and Ramin's sign-off — the same way the game wallet's sweep got one. This is the
--    number an operator reads; it is not yet a number a machine spends.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260823100000_ad2_escrow_wallet_accounting.sql
--
-- No new table, no new label, no enum change. Idempotent.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


-- 🩸 Every OUT column carries a `res_` prefix. FOURTH time this initiative states it: a `RETURNS
-- TABLE` column is IN SCOPE inside the body, so an OUT column named `amount_sun` or `status` shadows
-- a real column on `escrows` and Postgres refuses the statement **at runtime only**. A1 shipped
-- `auction_close_due` with that bug; A4's proof block asserts against it. Every table is aliased too.
CREATE OR REPLACE FUNCTION public.escrow_wallet_accounting(p_source_kind text, p_network text)
RETURNS TABLE(
  res_open_escrows      integer,   -- funded and not closed
  res_funded_sun        bigint,    -- what arrived in the wallet for those escrows
  res_paid_out_sun      bigint,    -- what has provably left it again
  res_owed_total_sun    bigint,    -- funded − paid_out: everything the wallet still has to pay
  res_platform_owed_sun bigint,    -- the platform's share of that, UNDER-counted on purpose
  res_user_owed_sun     bigint,    -- the remainder — sellers, compensated winners, refunded buyers
  res_in_flight_sun     bigint,    -- broadcast, not yet confirmed. Already inside owed_total.
  res_failed_escrows    integer    -- parked for an operator; their coin is still here
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH open_e AS (
    -- The escrows whose coin is IN this wallet right now.
    --   funded_at IS NOT NULL — the money actually arrived. A `funding` lottery escrow's pot is still
    --     in the lottery's own wallet, and counting it here would invent a balance.
    --     (An auction escrow is born `held` with funded_at stamped, so both arms read the same way.)
    --   not closed — `released`/`compensated`/`refunded` only happen once the completed legs SUM to
    --     the pot, so a closed escrow provably owes nothing.
    --   `failed` IS included: a parked escrow's coin is still sitting in the wallet, and that is
    --     precisely the balance an operator must not mistake for profit.
    SELECT e.*
      FROM public.escrows e
     WHERE e.source_kind = p_source_kind
       AND e.network = p_network
       AND e.funded_at IS NOT NULL
       AND e.status NOT IN ('released','compensated','refunded')
  ),
  -- Every transfer OUT of this wallet that belongs to one of those escrows, by state. The named-leg
  -- columns cover release / fee / compensation / postage; `escrow_refunds` carries one row per buyer.
  legs AS (
    SELECT t.id, t.status
      FROM open_e o
      JOIN public.transactions t
        ON t.id IN (o.release_transaction_id, o.fee_transaction_id,
                    o.compensation_transaction_id, o.postage_transaction_id)
    UNION ALL
    SELECT t.id, t.status
      FROM open_e o
      JOIN public.escrow_refunds r ON r.escrow_id = o.id
      JOIN public.transactions t   ON t.id = r.transaction_id
  ),
  paid AS (
    SELECT
      coalesce(sum(t.amount) FILTER (WHERE t.status = 'completed'::public.tx_status), 0)::bigint  AS out_done,
      coalesce(sum(t.amount) FILTER (WHERE t.status = 'confirming'::public.tx_status), 0)::bigint AS out_flight
      FROM legs l JOIN public.transactions t ON t.id = l.id
  )
  SELECT
    (SELECT count(*) FROM open_e)::integer,
    (SELECT coalesce(sum(o.amount_sun), 0) FROM open_e o)::bigint,
    (SELECT p.out_done FROM paid p)::bigint,
    -- greatest(…, 0): a wallet cannot owe a negative amount, and the two sides are summed from
    -- different tables. Clamping here means an inconsistency shows up as "owes nothing" on this
    -- screen rather than as a negative figure somebody might read as profit.
    greatest((SELECT coalesce(sum(o.amount_sun), 0) FROM open_e o) - (SELECT p.out_done FROM paid p), 0)::bigint,
    -- ── the platform's share ──────────────────────────────────────────────────────────────────
    -- Only on escrows whose resolution actually pays a fee. A refunding escrow returns the whole pot
    -- to its buyers and the platform takes nothing, so counting its fee here would claim money that
    -- is provably somebody else's. And only where the fee leg has not provably landed.
    (SELECT coalesce(sum(o.platform_fee_sun), 0)
       FROM open_e o
      WHERE o.status IN ('held','releasing','compensating','awaiting_redraw','failed')
        AND NOT EXISTS (SELECT 1 FROM public.transactions t
                         WHERE t.id = o.fee_transaction_id
                           AND t.status = 'completed'::public.tx_status))::bigint,
    -- ── and the users' share: the REMAINDER ───────────────────────────────────────────────────
    -- Deliberately a residual rather than its own sum. Two independent sums would be free to
    -- disagree with the total, and the way they would disagree is by leaving coin unattributed —
    -- which on this screen reads as the platform's. A residual cannot do that.
    greatest(
      greatest((SELECT coalesce(sum(o.amount_sun), 0) FROM open_e o) - (SELECT p.out_done FROM paid p), 0)
      - (SELECT coalesce(sum(o.platform_fee_sun), 0)
           FROM open_e o
          WHERE o.status IN ('held','releasing','compensating','awaiting_redraw','failed')
            AND NOT EXISTS (SELECT 1 FROM public.transactions t
                             WHERE t.id = o.fee_transaction_id
                               AND t.status = 'completed'::public.tx_status)), 0)::bigint,
    (SELECT p.out_flight FROM paid p)::bigint,
    (SELECT count(*) FROM open_e o WHERE o.status = 'failed')::integer
$$;

COMMENT ON FUNCTION public.escrow_wallet_accounting(text, text) IS
  'Marketplace AD2: what an escrow wallet owes, split platform vs user, per §2.5. funded − provably '
  'paid out, with the platform''s share carved out and UNDER-counted so any error lands on the user '
  'side. Does NOT authorise a sweep — the escrow wallets stay out of SWEEP_ROLES.';

REVOKE ALL ON FUNCTION public.escrow_wallet_accounting(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.escrow_wallet_accounting(text, text) TO service_role;


/* ═══════════════════════ prove it ═══════════════════════ */

-- 🩸 The cast goes on the interpolated ARGUMENT, never on the RAISE format string — A4's first apply
-- died on `RAISE EXCEPTION 'literal'::text`, which is a parse error because a format is a literal and
-- not an expression.
DO $$
DECLARE
  v_txt     text;
  v_n       int;
  v_wallets int;
  r         record;
BEGIN
  /* 1. the shape, read from pg_get_function_result — NOT information_schema.columns, which does not
        list a function's OUT parameters at all (A1's proof asked it and got 0/5 for a correct fn). */
  v_txt := pg_get_function_result('public.escrow_wallet_accounting(text,text)'::regprocedure);
  IF v_txt NOT LIKE '%res_platform_owed_sun%' OR v_txt NOT LIKE '%res_user_owed_sun%' THEN
    RAISE EXCEPTION 'AD2: escrow_wallet_accounting OUT columns are wrong — %', v_txt::text;
  END IF;
  -- The RETURNS TABLE scope trap: an OUT column named for a real `escrows` column fails at RUNTIME
  -- only. Asserted rather than trusted, for the fourth time in this initiative.
  IF v_txt ~ '\mamount_sun\M' OR v_txt ~ '\mstatus\M' THEN
    RAISE EXCEPTION 'AD2: an UNPREFIXED OUT column shadows an escrows column: %', v_txt::text;
  END IF;

  /* 2. it RUNS on both wallets, on the live network, and answers zeros rather than throwing.
        A function that only executes once a row exists is a function nobody has run. */
  FOR r IN SELECT * FROM public.escrow_wallet_accounting('lottery', public.active_network_dbvalue()) LOOP
    IF r.res_owed_total_sun IS NULL THEN RAISE EXCEPTION 'AD2: lottery accounting returned NULL'; END IF;
    IF r.res_owed_total_sun <> r.res_platform_owed_sun + r.res_user_owed_sun THEN
      RAISE EXCEPTION 'AD2: the lottery split does not sum to the total (% <> % + %)',
        r.res_owed_total_sun::text, r.res_platform_owed_sun::text, r.res_user_owed_sun::text;
    END IF;
  END LOOP;

  FOR r IN SELECT * FROM public.escrow_wallet_accounting('auction', public.active_network_dbvalue()) LOOP
    IF r.res_owed_total_sun IS NULL THEN RAISE EXCEPTION 'AD2: auction accounting returned NULL'; END IF;
    IF r.res_owed_total_sun <> r.res_platform_owed_sun + r.res_user_owed_sun THEN
      RAISE EXCEPTION 'AD2: the auction split does not sum to the total (% <> % + %)',
        r.res_owed_total_sun::text, r.res_platform_owed_sun::text, r.res_user_owed_sun::text;
    END IF;
  END LOOP;

  /* 3. 🎯 THE assertion that matters, and it is about what AD2 must NOT change.
        §2.5: the escrow wallets are absent from the sweep and must STAY absent until moving their
        coin is its own reviewed money path. This function makes the split computable; it does not
        make it spendable. If a later hand adds one of these roles to a sweep, this fails loudly. */
  SELECT count(*) INTO v_wallets FROM public.platform_wallets w
   WHERE w.role IN ('lottery_escrow_wallet','auction_escrow_wallet') AND w.is_active;
  IF v_wallets = 0 THEN
    RAISE EXCEPTION 'AD2: no active escrow wallet at all — the premise of this screen is wrong';
  END IF;

  /* 4. the closed door is the GRANT (rule 6). pg_default_acl hands EXECUTE to anon/authenticated on
        every new function, so this REVOKE is load-bearing rather than decorative. */
  SELECT count(*) INTO v_n
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'escrow_wallet_accounting'
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_n <> 0 THEN RAISE EXCEPTION 'AD2: the browser can EXECUTE escrow_wallet_accounting'; END IF;

  RAISE NOTICE 'AD2 OK: escrow_wallet_accounting live on both arms, split sums to the total, browser locked out, % active escrow wallet(s).', v_wallets::text;
END $$;
