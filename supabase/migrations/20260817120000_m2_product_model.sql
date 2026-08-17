-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace M2 — the product model: `products`, `product_images`, and the gallery bucket. DARK.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Plan: docs/marketplace-plan.md §2.3 (one fulfilment core, two consumers) + the M2 row in §3.
-- Hand-off: docs/marketplace-handoff.md.
--
-- This is the shared shape underneath BOTH product-prize lotteries (P1) and auctions (A3). A
-- product describes a physical thing and nothing else: it does not know whether it will be raffled
-- or auctioned, and it carries no money, no escrow and no state machine. That direction of
-- ignorance is the whole design — a lottery references a product, an auction references a product,
-- and neither has to teach the other anything.
--
-- ── Nothing reads these tables when this applies ────────────────────────────────────────────────
-- M2 ships DARK, and "dark" here has a switch behind it rather than a promise: the API routes that
-- write these tables read `platform_settings.marketplace_settings.products_enabled`, seeded FALSE,
-- and refuse while it is off. Without that, shipping the routes early would hand every signed-in
-- account a free image host months before a single product page exists. P1 is what flips it.
--
-- ── Grants: deny by default, and no browser door at all yet ─────────────────────────────────────
-- Per the 2026-07-25 recipe (rls-column-grants-critical): a new table in `public` is never born
-- empty-handed — `pg_default_acl` grants ALL to anon/authenticated on creation — so the REVOKE is
-- the load-bearing statement and the GRANT list is the exception to it. M2 grants the browser
-- NOTHING: every read and write goes through the Next API routes on the service role. Whether the
-- public product page reads through PostgREST or through the API is a decision for P2, made in the
-- phase that ships the page, not a door left ajar here.
--
-- Applied BY HAND on the box:
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
--     < supabase/migrations/20260817120000_m2_product_model.sql
--
-- Idempotent.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════════════════ products ═══════════════════════════════════ */

CREATE TABLE IF NOT EXISTS public.products (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- RESTRICT, not CASCADE: a product can be the prize of a settled lottery, and deleting the seller
  -- must never silently erase what somebody won. The same choice game_tournaments.creator_id made.
  seller_id           uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,

  -- M1's 17 live categories. NOT NULL because a product with no category cannot appear on any
  -- /browse/[category] page, and an item nobody can find is not a listing.
  category_id         uuid NOT NULL REFERENCES public.lottery_categories(id) ON DELETE RESTRICT,

  title               text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 140),
  description         text          CHECK (description IS NULL OR char_length(description) <= 4000),

  -- Deliberately a CHECK list and not an enum type: these five labels are presentation as much as
  -- data (they are translated into 22 locales in the webapp), and a CHECK is editable in one line
  -- where an enum label is permanent.
  condition           text NOT NULL CHECK (condition IN ('new','like_new','used_good','used_fair','refurbished')),

  -- The seller's own valuation, in sun (1 coin = 1e6), matching every other amount on the platform.
  -- It is NOT a price: nothing is ever charged from this column. It sizes the escrow's compensation
  -- arm (M3/M4) and is what a ticket buyer is shown the prize is worth. Capped so a slipped digit
  -- cannot produce a headline figure that misrepresents a lottery.
  -- ⚠️ bigint sun is the platform-wide unit; the 18-decimal gate in native-coin-only-pivot applies
  --    here too the day an EVM chain lands, in exactly the same way as ticket_price.
  estimated_value_sun bigint NOT NULL CHECK (estimated_value_sun > 0 AND estimated_value_sun <= 1000000000000000),

  -- ── Shipping coverage ──────────────────────────────────────────────────────────────────────
  -- The rule, stated once so P2's country gate has one thing to read:
  --   ships_worldwide DOMINATES. `ships_to` is consulted only when it is FALSE.
  -- The list is kept rather than cleared when worldwide is on, so a seller who toggles the switch
  -- off does not lose the countries they picked.
  ships_worldwide     boolean NOT NULL DEFAULT false,
  ships_to            text[]  NOT NULL DEFAULT '{}',

  -- The unshippable-winner fallback (plan §"trust answers"): the seller pays out the estimated
  -- value in coin instead of shipping. Off by default — offering it is a promise, not a default.
  cash_alternative    boolean NOT NULL DEFAULT false,

  --   draft    — the seller is still building it; nothing references it
  --   listed   — attached to a live lottery or auction (P1/A3 set this; M2 never does)
  --   archived — retired, kept because settled history points at it
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','listed','archived')),

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  -- 🩸 A product that ships nowhere can never be won by anybody. P2 gates ticket purchase on the
  -- ticket OWNER's country being inside this coverage, so empty coverage is not an incomplete
  -- draft — it is a lottery with no possible legitimate winner. Refuse it at the schema.
  CONSTRAINT products_coverage_not_empty CHECK (ships_worldwide OR cardinality(ships_to) > 0),

  -- Every entry is an ISO 3166-1 alpha-2 code. Written as a regex over the joined array because a
  -- CHECK constraint may not contain a subquery, so `unnest` is unavailable here. The BEFORE trigger
  -- below upper-cases and de-duplicates first, so this only ever fails on genuine junk.
  CONSTRAINT products_ships_to_iso CHECK (array_to_string(ships_to, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$')
);

COMMENT ON TABLE public.products IS
  'Marketplace M2: a physical prize/lot. Referenced BY a product lottery (P1) or an auction (A3); references neither.';
COMMENT ON COLUMN public.products.ships_worldwide IS
  'Dominates ships_to. When true the ships_to list is ignored (but kept, so toggling back restores it).';
COMMENT ON COLUMN public.products.estimated_value_sun IS
  'Seller valuation in sun. Never charged; sizes M3/M4 compensation and is what buyers are shown.';

CREATE INDEX IF NOT EXISTS products_seller_idx   ON public.products (seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS products_category_idx ON public.products (category_id) WHERE status = 'listed';


/* ══════════════════════════════ product_images ══════════════════════════════ */

CREATE TABLE IF NOT EXISTS public.product_images (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,

  -- The object key inside the `product-images` bucket: {seller_uid}/{product_id}/{uuid}.webp.
  -- UNIQUE so two rows can never claim one blob and have a delete orphan the survivor's image.
  storage_path text NOT NULL UNIQUE,
  url          text NOT NULL,

  -- 0 is the cover. The CHECK is the cap: with the unique constraint below, six slots is six images
  -- — enforced by the schema rather than by whichever route happens to count first.
  sort_order   smallint NOT NULL CHECK (sort_order BETWEEN 0 AND 5),

  width        integer,
  height       integer,
  bytes        integer,
  created_at   timestamptz NOT NULL DEFAULT now(),

  -- DEFERRABLE INITIALLY DEFERRED is not decoration: reordering a gallery PERMUTES these values, and
  -- an immediate unique index fails halfway through the permutation because it is checked row by row
  -- even inside a single UPDATE. Deferring moves the check to COMMIT, which is where "the gallery is
  -- consistent" is actually true. product_images_reorder() below depends on this.
  CONSTRAINT product_images_slot_unique UNIQUE (product_id, sort_order) DEFERRABLE INITIALLY DEFERRED
);

COMMENT ON TABLE public.product_images IS
  'Marketplace M2: up to 6 gallery images per product, sort_order 0..5 with 0 the cover.';

CREATE INDEX IF NOT EXISTS product_images_product_idx ON public.product_images (product_id, sort_order);


/* ═══════════════════════════════ triggers ═══════════════════════════════ */

-- ── normalize coverage on the way in ────────────────────────────────────────────────────────────
-- Upper-case, trim, drop blanks, de-duplicate, sort. Done here rather than in the API because the
-- P2 gate will ask `country = ANY(ships_to)` and that question only has a stable answer if the
-- stored array is canonical. A second writer (an admin tool, a backfill) gets it for free.
CREATE OR REPLACE FUNCTION public.products_normalize()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.title := btrim(NEW.title);
  NEW.description := nullif(btrim(coalesce(NEW.description, '')), '');

  SELECT coalesce(array_agg(c ORDER BY c), '{}'::text[])
    INTO NEW.ships_to
    FROM (SELECT DISTINCT upper(btrim(x)) AS c
            FROM unnest(coalesce(NEW.ships_to, '{}'::text[])) AS x
           WHERE btrim(x) <> '') s;

  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS products_normalize_trg ON public.products;
CREATE TRIGGER products_normalize_trg
  BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_normalize();

-- ── a product that something references may not be deleted ──────────────────────────────────────
-- M2's own API only ever deletes drafts, but the guard belongs here rather than there: P1 attaches a
-- product to a lottery by setting `listed`, and the day a second writer exists this trigger is the
-- reason a prize cannot vanish out from under a sold ticket.
CREATE OR REPLACE FUNCTION public.products_block_delete_when_live()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'product % is % and cannot be deleted; archive it instead', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;

DROP TRIGGER IF EXISTS products_block_delete_trg ON public.products;
CREATE TRIGGER products_block_delete_trg
  BEFORE DELETE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_block_delete_when_live();

-- ── deleting an image closes the gap it left ────────────────────────────────────────────────────
-- Without this, deleting the middle of a full gallery leaves 0,1,3,4,5 — five images occupying a
-- range whose top slot is taken, so "the next free slot is count(*)" is wrong and the sixth upload
-- fails against a gallery that visibly has room. A statement-level trigger with a transition table
-- renumbers once per statement instead of once per row, and being a trigger it cannot be forgotten
-- by a future second caller the way a two-step API delete could.
CREATE OR REPLACE FUNCTION public.product_images_compact()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  WITH affected AS (SELECT DISTINCT product_id FROM removed),
  ranked AS (
    SELECT pi.id,
           (row_number() OVER (PARTITION BY pi.product_id ORDER BY pi.sort_order, pi.created_at) - 1)::smallint AS pos
      FROM public.product_images pi
      JOIN affected a ON a.product_id = pi.product_id
  )
  UPDATE public.product_images pi
     SET sort_order = r.pos
    FROM ranked r
   WHERE pi.id = r.id AND pi.sort_order <> r.pos;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS product_images_compact_trg ON public.product_images;
CREATE TRIGGER product_images_compact_trg
  AFTER DELETE ON public.product_images
  REFERENCING OLD TABLE AS removed
  FOR EACH STATEMENT EXECUTE FUNCTION public.product_images_compact();


/* ═══════════════════════════ reorder, as one statement ═══════════════════════════ */

-- The gallery order is a PERMUTATION, so it has to move as one thing. Doing it from the API as N
-- updates leaves a window where two images share a slot or the cover is briefly wrong, and a failure
-- halfway through leaves it torn. This does the whole permutation in a single UPDATE against the
-- deferred unique constraint, and RETURNS THE ROW COUNT so the caller can assert that it actually
-- mutated what it meant to — a mutation that cannot report how much it changed cannot be checked.
CREATE OR REPLACE FUNCTION public.product_images_reorder(p_product_id uuid, p_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_have    integer;
  v_want    integer := cardinality(coalesce(p_ids, '{}'::uuid[]));
  v_updated integer;
BEGIN
  SELECT count(*) INTO v_have FROM public.product_images WHERE product_id = p_product_id;

  -- A PARTIAL list is the dangerous input: it would renumber the images it names and leave the rest
  -- where they were, which is a duplicate slot at COMMIT rather than an order anybody asked for.
  IF v_want <> v_have THEN
    RAISE EXCEPTION 'reorder must list every image of product % (% given, % exist)', p_product_id, v_want, v_have
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_want <> (SELECT count(DISTINCT u.id) FROM unnest(p_ids) AS u(id)) THEN
    RAISE EXCEPTION 'reorder listed the same image twice' USING ERRCODE = 'check_violation';
  END IF;

  -- An id from ANOTHER product would otherwise be a silent no-op that still returned success.
  IF EXISTS (
    SELECT 1 FROM unnest(p_ids) AS u(id)
     WHERE NOT EXISTS (SELECT 1 FROM public.product_images pi
                        WHERE pi.id = u.id AND pi.product_id = p_product_id)
  ) THEN
    RAISE EXCEPTION 'reorder listed an image that does not belong to product %', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.product_images pi
     SET sort_order = v.ord
    FROM (SELECT t.id, (t.ord - 1)::smallint AS ord
            FROM unnest(p_ids) WITH ORDINALITY AS t(id, ord)) v
   WHERE pi.id = v.id AND pi.product_id = p_product_id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END $$;


/* ═══════════════════════════ storage: product-images bucket ═══════════════════════════ */

-- PUBLIC, like `lottery-images`: a product photo is shown on a page a crawler must be able to read,
-- and signed URLs on a public listing buy nothing.
-- 🩸 No SELECT policy on storage.objects, deliberately. Public-bucket object URLs
--    (/storage/v1/object/public/…) bypass RLS entirely, so a policy adds no read access — it adds
--    LISTING, and listing every seller's uploads is exactly what 20260602000000 removed from
--    `lottery-images` on a security-advisor finding. No write policies either: uploads happen
--    server-side on the service role, which bypasses RLS by definition.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('product-images', 'product-images', true, 5242880,
        ARRAY['image/png','image/jpeg','image/jpg','image/webp','image/gif'])
ON CONFLICT (id) DO UPDATE
  SET public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;


/* ═══════════════════════════ grants: revoke first, always ═══════════════════════════ */

REVOKE ALL ON public.products       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_images FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.products       TO service_role;
GRANT ALL ON public.product_images TO service_role;

-- No GRANT SELECT to anon/authenticated. See the header: M2 has no browser door, and P2 opens one
-- (column-scoped, listing every column by name) if and when its page needs it.

-- pg_default_acl also carries GRANT EXECUTE ON FUNCTIONS to anon/authenticated, so these are born
-- callable from any browser. products_images_reorder in particular takes a product id and would
-- happily renumber a stranger's gallery: ownership is proven by the API route, not by the function.
REVOKE ALL ON FUNCTION public.products_normalize()               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.products_block_delete_when_live()  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_images_compact()           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.product_images_reorder(uuid, uuid[]) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.products_normalize()               TO service_role;
GRANT EXECUTE ON FUNCTION public.products_block_delete_when_live()  TO service_role;
GRANT EXECUTE ON FUNCTION public.product_images_compact()           TO service_role;
GRANT EXECUTE ON FUNCTION public.product_images_reorder(uuid, uuid[]) TO service_role;


/* ═══════════════════════════════════ RLS ═══════════════════════════════════ */

-- Row policies with no column grants behind them are inert today — grants are the door that is
-- actually shut. They are written now anyway so that the day P2 grants SELECT, the row scope is
-- already correct and nobody has to remember to add it in the same commit. That is the exact
-- ordering mistake rls-column-grants-critical is about, run in reverse.
ALTER TABLE public.products       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS products_seller_read ON public.products;
CREATE POLICY products_seller_read ON public.products
  FOR SELECT TO authenticated
  USING (seller_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS products_admin_read ON public.products;
CREATE POLICY products_admin_read ON public.products
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_access aa WHERE aa.user_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS product_images_seller_read ON public.product_images;
CREATE POLICY product_images_seller_read ON public.product_images
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.products p
                  WHERE p.id = product_images.product_id AND p.seller_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS product_images_admin_read ON public.product_images;
CREATE POLICY product_images_admin_read ON public.product_images
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_access aa WHERE aa.user_id = (SELECT auth.uid())));


/* ═══════════════════════ the master switch, seeded OFF ═══════════════════════ */

-- Cloned from `games_settings` (plan §2.6): one key per initiative, read fail-closed, so the surface
-- can be built in the open, admin-tested in production, then opened. Only `products_enabled` is
-- seeded — a flag nothing reads is a lie told to whoever opens the settings table, so
-- product_lotteries_enabled and auctions_enabled arrive with P1 and A3, in the phases that read them.
INSERT INTO public.platform_settings (key, value)
VALUES ('marketplace_settings', jsonb_build_object('products_enabled', false))
ON CONFLICT (key) DO NOTHING;


/* ═══════════════════════════════ prove it ═══════════════════════════════ */

DO $$
DECLARE
  v_leaked  int;
  v_bucket  int;
  v_switch  boolean;
  v_pid     uuid;
  v_seller  uuid;
  v_cat     uuid;
  v_ok      boolean;
BEGIN
  -- 1) the grant the recipe says will be there whether or not we wrote it
  SELECT count(*) INTO v_leaked
    FROM information_schema.table_privileges
   WHERE table_schema = 'public'
     AND table_name IN ('products','product_images')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_leaked > 0 THEN
    RAISE EXCEPTION 'M2: % table privileges still held by anon/authenticated', v_leaked;
  END IF;

  SELECT count(*) INTO v_leaked
    FROM information_schema.column_privileges
   WHERE table_schema = 'public'
     AND table_name IN ('products','product_images')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_leaked > 0 THEN
    RAISE EXCEPTION 'M2: % COLUMN privileges still held by anon/authenticated', v_leaked;
  END IF;

  -- 2) bucket + switch exist
  SELECT count(*) INTO v_bucket FROM storage.buckets WHERE id = 'product-images';
  IF v_bucket <> 1 THEN RAISE EXCEPTION 'M2: product-images bucket missing'; END IF;

  SELECT (value->>'products_enabled')::boolean INTO v_switch
    FROM public.platform_settings WHERE key = 'marketplace_settings';
  IF v_switch IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'M2: products_enabled must ship FALSE, found %', v_switch;
  END IF;

  -- 3) the constraints, exercised rather than admired. Everything below is undone before we leave.
  SELECT id INTO v_seller FROM public.users ORDER BY created_at LIMIT 1;
  SELECT id INTO v_cat    FROM public.lottery_categories WHERE is_active ORDER BY sort_order LIMIT 1;
  IF v_seller IS NULL OR v_cat IS NULL THEN
    RAISE NOTICE 'M2: no user/category to probe against; schema checks passed, behaviour unproven';
    RETURN;
  END IF;

  -- 3a) a product that ships nowhere must be refused
  v_ok := false;
  BEGIN
    INSERT INTO public.products (seller_id, category_id, title, condition, estimated_value_sun)
    VALUES (v_seller, v_cat, 'probe nowhere', 'new', 1000000);
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M2: a product with empty coverage was ACCEPTED'; END IF;

  -- 3b) the control: the same row with coverage must be accepted, and normalized on the way in
  INSERT INTO public.products (seller_id, category_id, title, condition, estimated_value_sun, ships_to)
  VALUES (v_seller, v_cat, '  probe somewhere  ', 'new', 1000000, ARRAY['de',' us ','US',''])
  RETURNING id INTO v_pid;

  PERFORM 1 FROM public.products
   WHERE id = v_pid AND title = 'probe somewhere' AND ships_to = ARRAY['DE','US'];
  IF NOT FOUND THEN RAISE EXCEPTION 'M2: normalization did not trim/dedupe/upper-case'; END IF;

  -- 3c) six slots is six images
  INSERT INTO public.product_images (product_id, storage_path, url, sort_order)
  SELECT v_pid, 'probe/' || v_pid || '/' || g, 'https://example.invalid/' || g, g
    FROM generate_series(0, 5) g;

  v_ok := false;
  BEGIN
    INSERT INTO public.product_images (product_id, storage_path, url, sort_order)
    VALUES (v_pid, 'probe/overflow', 'https://example.invalid/6', 6);
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M2: a 7th gallery slot was ACCEPTED'; END IF;

  -- 3d) a permutation of all six survives the deferred unique constraint
  PERFORM public.product_images_reorder(
    v_pid,
    ARRAY(SELECT id FROM public.product_images WHERE product_id = v_pid ORDER BY sort_order DESC));
  PERFORM 1 FROM public.product_images
   WHERE product_id = v_pid AND sort_order = 0
     AND storage_path = 'probe/' || v_pid || '/5';
  IF NOT FOUND THEN RAISE EXCEPTION 'M2: reorder did not move the last image to the cover slot'; END IF;

  -- 3e) a PARTIAL reorder must be refused, not silently half-applied
  v_ok := false;
  BEGIN
    PERFORM public.product_images_reorder(
      v_pid, ARRAY(SELECT id FROM public.product_images WHERE product_id = v_pid LIMIT 3));
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M2: a partial reorder was ACCEPTED'; END IF;

  -- 3f) deleting from the middle closes the gap
  DELETE FROM public.product_images
   WHERE id = (SELECT id FROM public.product_images WHERE product_id = v_pid AND sort_order = 2);
  PERFORM 1 FROM public.product_images
   WHERE product_id = v_pid
  GROUP BY product_id
  HAVING max(sort_order) = 4 AND count(*) = 5;
  IF NOT FOUND THEN RAISE EXCEPTION 'M2: gap left after delete — positions were not compacted'; END IF;

  -- 3g) a non-draft product may not be deleted
  UPDATE public.products SET status = 'listed' WHERE id = v_pid;
  v_ok := false;
  BEGIN
    DELETE FROM public.products WHERE id = v_pid;
  EXCEPTION WHEN check_violation THEN v_ok := true;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'M2: a listed product was DELETED'; END IF;

  -- clean up the probe entirely: this migration must leave zero rows behind
  UPDATE public.products SET status = 'draft' WHERE id = v_pid;
  DELETE FROM public.products WHERE id = v_pid;

  RAISE NOTICE 'M2 OK: tables, bucket and switch in place; coverage, cap, reorder, compaction and delete-guard all enforced';
END $$;
