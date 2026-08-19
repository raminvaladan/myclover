-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace A3 — the watchlist, and the two indexes the public listing needs.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- ── ONE file, and that is deliberate ────────────────────────────────────────────────────────────
-- M3, M4, P1 and A1 each needed two migrations because each minted an enum label, and 🩸 a new label
-- cannot be USED in the transaction that adds it. A3 mints none: watching an auction is a row, not a
-- new kind of money or a new notification, so there is nothing to cast and one file is safe. If a
-- later phase adds "your watched auction is ending" it will need the two-step again — that is a
-- notification_type, and this file is not the place for it.
--
-- ── What a watch IS ─────────────────────────────────────────────────────────────────────────────
-- A bookmark. It reserves nothing, promises nothing and costs nobody anything, which is what makes
-- it the one auction table that may be deleted freely.
--
-- Applied BY HAND on the box. Idempotent. Run with -v ON_ERROR_STOP=1 --single-transaction:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260821200000_a3_watchlist.sql
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. the watchlist ═══════════════════════ */

CREATE TABLE IF NOT EXISTS public.auction_watchers (
  -- 🩸 ON DELETE CASCADE, and it is the ONLY cascade in this initiative. Everywhere else an auction
  -- is referenced with RESTRICT, because a bid, a hold and a ledger entry are somebody's money and a
  -- row that can be tidied away is a promise that can be tidied away. A watch is a bookmark: it
  -- reserves nothing and owes nobody, so when an auction or an account goes, so does it. Leaving
  -- these RESTRICT would make the auction row itself undeletable by a bookmark, which is absurd.
  auction_id uuid NOT NULL REFERENCES public.auctions(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.users(id)    ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),

  -- The pair IS the identity: watching twice is watching once. No surrogate key, so "have I already
  -- watched this" is answered by the primary key rather than by a count.
  PRIMARY KEY (auction_id, user_id)
);

-- "What am I watching?" — the other direction, which the PK cannot serve.
CREATE INDEX IF NOT EXISTS auction_watchers_user_idx
  ON public.auction_watchers (user_id, created_at DESC);

COMMENT ON TABLE public.auction_watchers IS
  'Marketplace A3: who is watching which auction. A bookmark — it reserves nothing, so unlike every '
  'other auction table its foreign keys CASCADE.';


/* ═══════════════════════ 2. the indexes the listing sorts on ═══════════════════════ */

-- The public list offers three orders. Each gets the index its sort needs, and each is PARTIAL on the
-- statuses a stranger may see, because a listing never shows a draft and an index that carries them
-- is an index that is mostly wrong rows.

-- "Ending soonest" — the default, and the only order where the head of the index is what people
-- actually want. `auctions_closing_idx` already covers `live`; this one also carries `scheduled`, so
-- an auction that has not opened yet still sorts into the same list.
CREATE INDEX IF NOT EXISTS auctions_public_ending_idx
  ON public.auctions (ends_at)
  WHERE status IN ('scheduled', 'live');

-- "Newest" and "price".
CREATE INDEX IF NOT EXISTS auctions_public_new_idx
  ON public.auctions (created_at DESC)
  WHERE status IN ('scheduled', 'live');

CREATE INDEX IF NOT EXISTS auctions_public_price_idx
  ON public.auctions (current_bid_sun NULLS FIRST, start_price_sun)
  WHERE status IN ('scheduled', 'live');

-- 🩸 The category filter reads `products.category_id`, and the index that already exists is
-- `products_category_idx … WHERE status = 'listed'`. An auction's product IS `listed` while the
-- auction is live (A3 sets it at creation), so that index serves the join — stated here rather than
-- discovered later, because a partial index that silently does not match its predicate is a
-- sequential scan wearing an index's name.


/* ═══════════════════════ 3. the closed door ═══════════════════════ */

-- Rule 6 of this initiative: **the closed door is the GRANT, not the policy.** `pg_default_acl`
-- grants ALL to anon/authenticated on creation, so a new table is readable by the browser unless this
-- runs. RLS is enabled with NO policy, matching `auctions`/`auction_bids`/`auction_ledger`: the API
-- is the only reader, because it is the only reader that can also apply `auctions_enabled` — a rule
-- no row policy can see.
ALTER TABLE public.auction_watchers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auction_watchers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.auction_watchers TO service_role;


/* ═══════════════════════ 4. proof ═══════════════════════ */

DO $$
DECLARE
  n_grants  int;
  n_pol     int;
  n_idx     int;
  rls       boolean;
  fails     text[] := '{}';
  msg       text;
BEGIN
  -- 🩸 Every message is cast ::text. In plpgsql `text_array || 'a sentence'` binds to
  -- anyarray || anyarray and dies with "malformed array literal" — ON THE FAILURE PATH ONLY, so the
  -- block would crash instead of reporting exactly when it had something to say. P2 paid for this.

  SELECT count(*) INTO n_grants
    FROM information_schema.role_table_grants
   WHERE table_name = 'auction_watchers' AND grantee IN ('anon', 'authenticated');
  IF n_grants <> 0 THEN
    fails := fails || ('anon/authenticated still hold ' || n_grants || ' grant(s) on auction_watchers')::text;
  END IF;

  SELECT relrowsecurity INTO rls FROM pg_class WHERE relname = 'auction_watchers';
  IF rls IS NOT TRUE THEN fails := fails || 'RLS is not enabled on auction_watchers'::text; END IF;

  SELECT count(*) INTO n_pol FROM pg_policies WHERE tablename = 'auction_watchers';
  IF n_pol <> 0 THEN
    fails := fails || ('auction_watchers has ' || n_pol || ' policy/policies — it should have none')::text;
  END IF;

  SELECT count(*) INTO n_idx FROM pg_indexes
   WHERE tablename = 'auctions'
     AND indexname IN ('auctions_public_ending_idx', 'auctions_public_new_idx', 'auctions_public_price_idx');
  IF n_idx <> 3 THEN
    fails := fails || ('expected 3 new listing indexes, found ' || n_idx)::text;
  END IF;

  -- A CONTROL: this check must be capable of failing. `service_role` MUST hold grants, so if this
  -- reads 0 the query itself is wrong and every "0 grants" pass above meant nothing.
  SELECT count(*) INTO n_grants
    FROM information_schema.role_table_grants
   WHERE table_name = 'auction_watchers' AND grantee = 'service_role';
  IF n_grants = 0 THEN
    fails := fails || 'CONTROL FAILED: service_role has no grants either, so the grant query is broken'::text;
  END IF;

  IF array_length(fails, 1) IS NULL THEN
    RAISE NOTICE 'A3 watchlist migration OK — table closed to anon/authenticated, RLS on, 3 listing indexes, service_role granted';
  ELSE
    FOREACH msg IN ARRAY fails LOOP RAISE WARNING 'A3 CHECK FAILED: %', msg; END LOOP;
    RAISE EXCEPTION 'A3 watchlist migration failed % check(s)', array_length(fails, 1);
  END IF;
END $$;
