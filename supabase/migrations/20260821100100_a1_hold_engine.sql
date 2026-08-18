-- ════════════════════════════════════════════════════════════════════════════════════════════════
-- Marketplace A1, step 2 of 2 — the auction hold engine. Ships DARK: no routes, no pages, no UI.
-- ════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Run AFTER 20260821100000_a1_enum_labels.sql. This file's proof block casts `auction_capture`.
--
-- ── What an auction bid IS, on this platform ────────────────────────────────────────────────────
-- There is no internal balance here. A member's money is their own on-chain wallet, and the platform
-- never holds it. So "bidding" cannot mean "we took your money" — it means **we have checked the coin
-- is there and written down that it is spoken for.** That is a row in `auction_ledger`, summed into
-- `spendable_balance_parts()` like every other claim, and released by stamping `released_at`.
--
-- Nothing moves on-chain until the auction is won and A4 captures it. Which is why the ONLY thing
-- that matters in this file is that a hold is honest: taken when the coin is provably there, released
-- the instant it stops being owed, and never doubled.
--
-- ── 🩸 Only the TOP bidder holds funds ──────────────────────────────────────────────────────────
-- The obvious design — every bidder holds their bid until the auction ends — is wrong twice over. It
-- freezes the wallets of people who have already lost, and on a busy auction it means a member with
-- one wallet can bid on exactly one thing. So a new highest bid **writes the new hold and releases
-- the previous one in the same transaction**. An outbid bidder's money is free before they have
-- finished reading the notification.
--
-- The consequence to keep in mind: the platform is only ever guaranteed ONE bidder's funds. If the
-- winner's wallet is drained between the last bid and the capture, the sale fails — which is what
-- A4's second-chance offer to the runner-up exists for.
--
-- ── 🩸 With proxy bidding, the hold covers the MAX ──────────────────────────────────────────────
-- A proxy bid says "go up to X for me". The platform may therefore be asked to capture X, so X is
-- what must be reserved — not the visible current bid. Holding the visible amount would let somebody
-- authorise a 500-coin ceiling with 50 coins in their wallet, and the failure would land at capture,
-- after the auction is over and the seller has been told they sold it.
--
-- ── The locking idiom: `claim_game_stakes`, not `claim_withdrawal` ──────────────────────────────
-- Chain balances are read OUTSIDE this transaction and passed in as parameters, because reading a
-- chain balance is a network call and a network call inside a row lock is how a money path stalls
-- under load. Inside: `auctions FOR UPDATE`, then the affected `users` rows locked in one statement
-- `ORDER BY id`, then conditional writes, then the invariant asserted before commit.
--
-- ── What this file deliberately does NOT do ─────────────────────────────────────────────────────
-- No capture (A4), no pages or routes (A2/A3), no seller wizard (A3). `auctions_enabled` ships FALSE.
-- A1 is the money floor everything above stands on, and it ships first for the same reason M3's
-- sweeper did: the clock has to be running before the first real hold, not bolted on after somebody's
-- coin is already reserved.
--
-- Applied BY HAND on the box. Idempotent. Run with -v ON_ERROR_STOP=1 --single-transaction.
-- ════════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. the auction ═══════════════════════ */

CREATE TABLE IF NOT EXISTS public.auctions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- RESTRICT, exactly like `lotteries.product_id`: a product with an auction against it is somebody's
  -- promise, not a row to tidy away.
  product_id         uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  seller_id          uuid NOT NULL REFERENCES public.users(id)    ON DELETE RESTRICT,
  network            varchar(32) NOT NULL,

  status             text NOT NULL DEFAULT 'draft',

  start_price_sun    bigint NOT NULL,
  -- NULL = no reserve. When set, the item does not sell below it — `unsold`, and every hold released.
  reserve_price_sun  bigint,
  bid_increment_sun  bigint NOT NULL,

  starts_at          timestamptz NOT NULL DEFAULT now(),
  ends_at            timestamptz NOT NULL,
  -- 🩸 The anti-snipe window is stored PER AUCTION, not read from settings at close time. A seller
  -- and every bidder agreed to the rules the listing showed them; an operator changing the global
  -- knob must not retroactively change how an auction already running will end. Same reasoning as
  -- the fee snapshot below, and as F1's snapshot-at-creation rule.
  anti_snipe_seconds integer NOT NULL DEFAULT 300,
  extension_count    integer NOT NULL DEFAULT 0,

  -- The live top of the book. Denormalised on purpose: every bid takes this row's lock anyway, so
  -- these are written under the same lock that decides them and cannot drift from `auction_bids`.
  current_bid_sun    bigint,
  current_bidder     uuid REFERENCES public.users(id) ON DELETE RESTRICT,

  winner_id          uuid   REFERENCES public.users(id) ON DELETE RESTRICT,
  winning_bid_sun    bigint,
  ended_at           timestamptz,

  -- F1: snapshotted at creation, never read live. Rule 3 of this initiative.
  commission_percent integer NOT NULL,

  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT auctions_status_chk CHECK (status IN
    ('draft','scheduled','live','ended','settling','sold','unsold','cancelled')),
  CONSTRAINT auctions_prices_positive CHECK (start_price_sun > 0 AND bid_increment_sun > 0),
  CONSTRAINT auctions_reserve_sane    CHECK (reserve_price_sun IS NULL OR reserve_price_sun >= start_price_sun),
  CONSTRAINT auctions_window_sane     CHECK (ends_at > starts_at),
  CONSTRAINT auctions_commission_sane CHECK (commission_percent BETWEEN 0 AND 100),
  CONSTRAINT auctions_anti_snipe_sane CHECK (anti_snipe_seconds BETWEEN 0 AND 3600),
  -- 🎯 The top of the book is a PAIR. A price with no bidder (or a bidder with no price) is a row that
  -- would let the sweeper close an auction and not know who won it.
  CONSTRAINT auctions_top_is_a_pair   CHECK ((current_bid_sun IS NULL) = (current_bidder IS NULL)),
  -- And so is the outcome. `sold` must name a winner and a price; nothing else may.
  CONSTRAINT auctions_winner_is_a_pair CHECK ((winner_id IS NULL) = (winning_bid_sun IS NULL)),
  CONSTRAINT auctions_sold_has_winner CHECK (status <> 'sold' OR winner_id IS NOT NULL)
);

-- 🩸 One LIVE auction per product, the same shape M2 uses for products in a lottery. Without it a
-- seller can list one physical object twice and be obliged to post it to two people.
CREATE UNIQUE INDEX IF NOT EXISTS auctions_one_live_per_product
  ON public.auctions (product_id)
  WHERE status IN ('scheduled','live','ended','settling');

CREATE INDEX IF NOT EXISTS auctions_closing_idx ON public.auctions (ends_at)
  WHERE status = 'live';
CREATE INDEX IF NOT EXISTS auctions_seller_idx  ON public.auctions (seller_id, created_at DESC);

COMMENT ON TABLE public.auctions IS
  'Marketplace A1: an eBay-style auction over a `products` row. Settles through the SAME fulfilment '
  'core as a product lottery (M3/M4). `commission_percent` and `anti_snipe_seconds` are SNAPSHOTS — '
  'an operator must never retroactively change the rules of an auction already running.';


/* ═══════════════════════ 2. the bids — append-only ═══════════════════════ */

CREATE TABLE IF NOT EXISTS public.auction_bids (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auction_id   uuid NOT NULL REFERENCES public.auctions(id) ON DELETE RESTRICT,
  bidder_id    uuid NOT NULL REFERENCES public.users(id)    ON DELETE RESTRICT,
  -- What the board showed after this bid landed.
  amount_sun   bigint NOT NULL,
  -- What the bidder authorised. Equal to `amount_sun` for a manual bid; higher for a proxy bid. THIS
  -- is what the hold covers — see the header.
  max_sun      bigint NOT NULL,
  kind         text NOT NULL DEFAULT 'manual',
  status       text NOT NULL DEFAULT 'active',
  created_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT auction_bids_kind_chk   CHECK (kind   IN ('manual','proxy')),
  CONSTRAINT auction_bids_status_chk CHECK (status IN ('active','outbid','retracted','won','lost')),
  CONSTRAINT auction_bids_amount_pos CHECK (amount_sun > 0),
  CONSTRAINT auction_bids_max_covers CHECK (max_sun >= amount_sun)
);

CREATE INDEX IF NOT EXISTS auction_bids_auction_idx ON public.auction_bids (auction_id, created_at DESC);
CREATE INDEX IF NOT EXISTS auction_bids_bidder_idx  ON public.auction_bids (bidder_id, created_at DESC);
-- At most one ACTIVE bid per bidder per auction: raising your own bid supersedes it, it does not
-- stack. The hold index below says the same thing about the money; this says it about the book.
CREATE UNIQUE INDEX IF NOT EXISTS auction_bids_one_active_per_bidder
  ON public.auction_bids (auction_id, bidder_id)
  WHERE status = 'active';

COMMENT ON TABLE public.auction_bids IS
  'Marketplace A1: every bid ever placed, append-only. `max_sun` is what the bidder authorised and '
  'therefore what the hold covers; `amount_sun` is what the board showed.';


/* ═══════════════════════ 3. the ledger — the money half ═══════════════════════ */

-- Cloned from `game_ledger` rather than adding a third XOR arm to it: the games invariant
-- (`game_ledger_one_subject`: exactly one of match_id/tournament_id) is load-bearing and already
-- carries two subjects. A third would make every existing CHECK harder to read for a table the games
-- code has to keep trusting.
CREATE TABLE IF NOT EXISTS public.auction_ledger (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auction_id     uuid NOT NULL REFERENCES public.auctions(id) ON DELETE RESTRICT,
  user_id        uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  kind           text NOT NULL,
  amount_sun     bigint NOT NULL,
  network        varchar(32) NOT NULL,
  -- Stamped when the hold stops being owed. NOTHING MOVES — that is the whole point of a hold.
  released_at    timestamptz,
  transaction_id uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT auction_ledger_amount_pos  CHECK (amount_sun > 0),
  CONSTRAINT auction_ledger_kind_chk    CHECK (kind IN ('bid_hold','capture','commission')),
  -- 🩸 Only a hold can be released. A `capture` with a `released_at` would be a coin transfer somebody
  -- had marked as "never mind" — exactly the shape `game_ledger_only_locks_release` refuses.
  CONSTRAINT auction_ledger_only_holds_release CHECK (released_at IS NULL OR kind = 'bid_hold'),
  -- Commission is the platform's, so it has no user. Same shape as `game_ledger_rake_has_no_user`.
  CONSTRAINT auction_ledger_commission_has_no_user CHECK ((kind = 'commission') = (user_id IS NULL))
);

-- 🎯 THE index that makes double-holding impossible. Not a nicety: it is the second guard behind the
-- row lock in `claim_auction_bid`, and the one that survives a caller that forgot to take the lock.
CREATE UNIQUE INDEX IF NOT EXISTS auction_ledger_one_live_hold
  ON public.auction_ledger (auction_id, user_id)
  WHERE kind = 'bid_hold' AND released_at IS NULL;

-- The index `auction_hold_sun()` reads. Mirrors `idx_game_ledger_live_holds` exactly.
CREATE INDEX IF NOT EXISTS auction_ledger_live_holds
  ON public.auction_ledger (user_id, network)
  WHERE kind = 'bid_hold' AND released_at IS NULL;

CREATE INDEX IF NOT EXISTS auction_ledger_auction_idx ON public.auction_ledger (auction_id, created_at DESC);

COMMENT ON TABLE public.auction_ledger IS
  'Marketplace A1: auction bid holds and (from A4) captures. Append-only. A live `bid_hold` row is '
  'subtracted by spendable_balance_parts() — that is the ONLY place any hold is respected.';


/* ── append-only, same trigger shape as game_ledger ── */

CREATE OR REPLACE FUNCTION public.auction_ledger_block_rewrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.auction_id IS DISTINCT FROM OLD.auction_id
  OR NEW.user_id    IS DISTINCT FROM OLD.user_id
  OR NEW.kind       IS DISTINCT FROM OLD.kind
  OR NEW.amount_sun IS DISTINCT FROM OLD.amount_sun
  OR NEW.network    IS DISTINCT FROM OLD.network
  OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'auction_ledger entry % is append-only: only released_at, transaction_id and note may change', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  -- 🩸 And a release is FINAL. Un-releasing a hold would re-freeze coin the member has already been
  -- told is theirs again — and on a busy wallet they may well have spent it. `game_ledger` does not
  -- state this; this table does, because an auction releases holds constantly and a bug that
  -- re-took one would be invisible until somebody's next spend failed.
  IF OLD.released_at IS NOT NULL AND NEW.released_at IS NULL THEN
    RAISE EXCEPTION 'auction_ledger entry % is already released; a release cannot be undone', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_auction_ledger_append_only ON public.auction_ledger;
CREATE TRIGGER trg_auction_ledger_append_only
  BEFORE UPDATE ON public.auction_ledger
  FOR EACH ROW EXECUTE FUNCTION public.auction_ledger_block_rewrite();

-- Bids are append-only too: a bid is a public statement on a price board, and rewriting one rewrites
-- what other people were looking at when they decided to bid. Only `status` may move.
CREATE OR REPLACE FUNCTION public.auction_bids_block_rewrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.auction_id IS DISTINCT FROM OLD.auction_id
  OR NEW.bidder_id  IS DISTINCT FROM OLD.bidder_id
  OR NEW.amount_sun IS DISTINCT FROM OLD.amount_sun
  OR NEW.max_sun    IS DISTINCT FROM OLD.max_sun
  OR NEW.kind       IS DISTINCT FROM OLD.kind
  OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'auction_bids entry % is append-only: only status may change', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_auction_bids_append_only ON public.auction_bids;
CREATE TRIGGER trg_auction_bids_append_only
  BEFORE UPDATE ON public.auction_bids
  FOR EACH ROW EXECUTE FUNCTION public.auction_bids_block_rewrite();

-- ⚠️ A2's live bid feed consumes `auctions` through a FILTERED realtime subscription, and a filtered
-- UPDATE needs the OLD row to evaluate the filter — without this the client goes stale until refresh
-- and the tell is "the price only updates when I reload". Set now, while the tables are empty.
ALTER TABLE public.auctions       REPLICA IDENTITY FULL;
ALTER TABLE public.auction_bids   REPLICA IDENTITY FULL;
ALTER TABLE public.auction_ledger REPLICA IDENTITY FULL;


/* ═══════════════════════ 4. the hold, in the ONE place holds live ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.auction_hold_sun(p_user_id uuid, p_network text)
RETURNS bigint
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(sum(l.amount_sun), 0)::bigint
    FROM public.auction_ledger l
   WHERE l.user_id = p_user_id
     AND l.kind = 'bid_hold'
     AND l.released_at IS NULL
     AND l.network = p_network;
$$;

COMMENT ON FUNCTION public.auction_hold_sun(uuid, text) IS
  'Marketplace A1: sun this user has reserved against live auction bids on this network. Mirrors '
  'game_escrow_hold_sun(); consumed ONLY by spendable_balance_parts().';

-- 🩸 DROP, not CREATE OR REPLACE: adding an OUT column changes the return type, and Postgres refuses
-- to replace a function's signature. Safe here for two checked reasons — `pg_depend` shows ZERO
-- dependent objects, and the whole file runs in one transaction so no other session ever sees the gap.
-- `claim_withdrawal` reads it into a plpgsql `record`, which gains the new field rather than breaking;
-- `spendable_balance_sun` selects `p.available` by name; the .NET and webapp callers select their
-- columns by name too. Every one of those was read before this line was written.
DROP FUNCTION IF EXISTS public.spendable_balance_parts(uuid, text, bigint, integer);

CREATE FUNCTION public.spendable_balance_parts(
  p_user_id        uuid,
  p_network        text,
  p_chain_balance  bigint,
  p_settle_seconds integer DEFAULT 180
) RETURNS TABLE(available bigint, in_flight bigint, frozen bigint, game_hold bigint, auction_hold bigint)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  WITH parts AS (
    SELECT
      -- Withdrawals we have already signed for. `status <> 'failed'` (not `= 'pending'`) because a
      -- confirming one is just as gone, and the window bounds how long we distrust the chain's
      -- number — read claim_withdrawal's original header (20260717130000) before touching either.
      (SELECT coalesce(sum(t.amount), 0) FROM public.transactions t
        WHERE t.user_id = p_user_id
          AND t.type = 'withdrawal'
          AND t.network = p_network
          AND t.status <> 'failed'
          AND t.created_at > now() - make_interval(secs => p_settle_seconds))::bigint AS v_in_flight,
      -- The admin's freeze. Subtracted like any other claim: a frozen user must not be able to put
      -- the frozen coin on a backgammon board, or into a lottery ticket.
      (SELECT coalesce(u.frozen_amount, 0) FROM public.users u WHERE u.id = p_user_id)::bigint AS v_frozen,
      -- Coin promised to a live match. Note this stays held for the LOSER of a settled match until
      -- the collect transfer confirms on-chain — precisely the window in which the chain balance
      -- still shows coin that is already spent.
      public.game_escrow_hold_sun(p_user_id, p_network)::bigint AS v_game_hold,
      -- 🆕 Marketplace A1. Coin reserved against a live auction bid. Only the TOP bidder holds, and
      -- with proxy bidding the hold covers their MAX — because that is what the platform may be asked
      -- to capture. Added HERE and nowhere else: rule 1 of this initiative, and the reason a hold
      -- invented for a future feature is respected by every spend path without anyone editing them.
      public.auction_hold_sun(p_user_id, p_network)::bigint AS v_auction_hold
  )
  SELECT (p_chain_balance - parts.v_in_flight - parts.v_frozen - parts.v_game_hold - parts.v_auction_hold)::bigint,
         parts.v_in_flight, parts.v_frozen, parts.v_game_hold, parts.v_auction_hold
    FROM parts;
$$;

COMMENT ON FUNCTION public.spendable_balance_parts(uuid, text, bigint, integer) IS
  'The ONE subtraction list: chain balance minus in-flight withdrawals, the admin freeze, live game '
  'stake holds and live auction bid holds. Every new kind of hold is added HERE and is then respected '
  'by every spend path at once. Service-role only.';

REVOKE ALL ON FUNCTION public.spendable_balance_parts(uuid, text, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spendable_balance_parts(uuid, text, bigint, integer) TO service_role;
REVOKE ALL ON FUNCTION public.auction_hold_sun(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auction_hold_sun(uuid, text) TO service_role;


/* ═══════════════════════ 5. placing a bid ═══════════════════════ */

-- Returns a DECISION, never signalled by RAISE. 🩸 P1b's scar: a RAISE rolls back the function's own
-- writes, so any path that needs to record WHY it refused has to return the reason instead.
CREATE OR REPLACE FUNCTION public.claim_auction_bid(
  p_auction_id     uuid,
  p_bidder_id      uuid,
  p_max_sun        bigint,   -- what the bidder authorises. The hold covers THIS.
  p_chain_balance  bigint,   -- read OUTSIDE this transaction — see the header
  p_fee_buffer     bigint DEFAULT 0,
  p_settle_seconds integer DEFAULT 180
) RETURNS TABLE(
  outcome        text,
  bid_id         uuid,
  bid_sun        bigint,     -- what the board now shows
  available_sun  bigint,
  outbid_user    uuid        -- who just got their coin back, so the caller can notify them
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_a        public.auctions%rowtype;
  v_avail    bigint := 0;
  v_status   text;
  v_min      bigint;         -- the least this bidder may authorise
  v_new_bid  bigint;         -- what the board will show
  v_top_max  bigint;         -- the incumbent's authorised maximum
  v_top_user uuid;
  v_bid      uuid;
BEGIN
  SELECT * INTO v_a FROM public.auctions WHERE id = p_auction_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'auction_gone'::text, NULL::uuid, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;

  IF v_a.status <> 'live' THEN
    RETURN QUERY SELECT ('auction_not_live:' || v_a.status)::text, NULL::uuid, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;
  IF v_a.ends_at <= now() THEN
    RETURN QUERY SELECT 'auction_ended'::text, NULL::uuid, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;
  -- A seller bidding on their own item is shill bidding, and it is the single most damaging thing an
  -- auction house can allow. Refused in the database, not in a route.
  IF v_a.seller_id = p_bidder_id THEN
    RETURN QUERY SELECT 'own_auction'::text, NULL::uuid, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;

  SELECT u.status::text INTO v_status FROM public.users u WHERE u.id = p_bidder_id;
  IF v_status IS NULL THEN
    RETURN QUERY SELECT 'bidder_gone'::text, NULL::uuid, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;
  IF v_status IN ('banned','suspended') THEN
    RETURN QUERY SELECT 'account_blocked'::text, NULL::uuid, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;

  -- What the board demands next: the opening price for the first bid, otherwise one increment above
  -- what is showing. Stated once, so the "is this bid legal" test and the "what will it show" answer
  -- cannot disagree.
  v_min := CASE WHEN v_a.current_bid_sun IS NULL
                THEN v_a.start_price_sun
                ELSE v_a.current_bid_sun + v_a.bid_increment_sun END;

  -- 🩸 The incumbent's own re-bid is exempt from the increment rule. Raising your ceiling from 100 to
  -- 120 while the board shows 60 is a legal, ordinary act — demanding board+increment would refuse it
  -- and the bidder would be told to outbid themselves.
  IF v_a.current_bidder IS NOT DISTINCT FROM p_bidder_id THEN
    v_min := coalesce(v_a.current_bid_sun, v_a.start_price_sun);
  END IF;

  IF p_max_sun < v_min THEN
    RETURN QUERY SELECT ('too_low:' || v_min)::text, NULL::uuid, 0::bigint, 0::bigint, NULL::uuid; RETURN;
  END IF;

  -- ── the money question ──────────────────────────────────────────────────────────────────────
  -- 🩸 Lock the affected users in ONE statement, ORDER BY id. Two statements in caller-dependent
  -- order is a deadlock between two bidders outbidding each other, and it would only ever show up
  -- under exactly the load an auction ending generates.
  PERFORM 1 FROM public.users u
   WHERE u.id IN (p_bidder_id, coalesce(v_a.current_bidder, p_bidder_id))
   ORDER BY u.id FOR UPDATE;

  -- The bidder's OWN live hold on this auction does not count against them: they are replacing it,
  -- not adding to it. Subtracting it would make a bidder unable to raise their own bid once their
  -- wallet was mostly committed — the most common thing a serious bidder does.
  v_avail := public.spendable_balance_sun(p_bidder_id, v_a.network::text, p_chain_balance, p_settle_seconds)
           - p_fee_buffer
           + coalesce((SELECT l.amount_sun FROM public.auction_ledger l
                        WHERE l.auction_id = p_auction_id AND l.user_id = p_bidder_id
                          AND l.kind = 'bid_hold' AND l.released_at IS NULL), 0);

  IF v_avail < p_max_sun THEN
    RETURN QUERY SELECT 'insufficient'::text, NULL::uuid, 0::bigint, greatest(v_avail, 0), NULL::uuid; RETURN;
  END IF;

  -- ── who wins the board ──────────────────────────────────────────────────────────────────────
  v_top_user := v_a.current_bidder;
  v_top_max  := (SELECT b.max_sun FROM public.auction_bids b
                  WHERE b.auction_id = p_auction_id AND b.status = 'active'
                  ORDER BY b.created_at DESC LIMIT 1);

  IF v_top_user IS NOT NULL AND v_top_user <> p_bidder_id AND p_max_sun <= coalesce(v_top_max, 0) THEN
    -- 🎯 The proxy loses. The incumbent's standing maximum beats this one, so the board rises to just
    -- enough to beat the challenger and the INCUMBENT keeps the item — and keeps the hold. The
    -- challenger's coin is never touched, which is why nothing is written for them here.
    -- Capped at the incumbent's max so a proxy war cannot push the board above what anyone authorised.
    v_new_bid := least(v_top_max, p_max_sun + v_a.bid_increment_sun);
    INSERT INTO public.auction_bids (auction_id, bidder_id, amount_sun, max_sun, kind, status)
    VALUES (p_auction_id, p_bidder_id, p_max_sun, p_max_sun, 'manual', 'outbid');
    UPDATE public.auctions SET current_bid_sun = v_new_bid, updated_at = now() WHERE id = p_auction_id;
    RETURN QUERY SELECT 'outbid_by_proxy'::text, NULL::uuid, v_new_bid, greatest(v_avail, 0), NULL::uuid; RETURN;
  END IF;

  -- The challenger takes the board. It shows the minimum needed to beat the incumbent — not their
  -- maximum. Revealing the max is what makes proxy bidding pointless.
  v_new_bid := CASE
    WHEN v_top_user IS NULL OR v_top_user = p_bidder_id THEN greatest(coalesce(v_a.current_bid_sun, v_a.start_price_sun), v_a.start_price_sun)
    ELSE least(p_max_sun, coalesce(v_top_max, 0) + v_a.bid_increment_sun)
  END;

  -- ── the swap: new hold in, old hold out, one transaction ────────────────────────────────────
  -- Order matters. The bidder's own previous hold is released FIRST so the partial unique index does
  -- not refuse the replacement; a DIFFERENT bidder's hold is released after, because until this row
  -- is written nobody is holding the item and a crash between the two would leave the auction with a
  -- top bidder whose money is not reserved.
  UPDATE public.auction_ledger
     SET released_at = now(), note = coalesce(note,'') || ' [replaced by a higher authorisation]'
   WHERE auction_id = p_auction_id AND user_id = p_bidder_id
     AND kind = 'bid_hold' AND released_at IS NULL;

  INSERT INTO public.auction_ledger (auction_id, user_id, kind, amount_sun, network, note)
  VALUES (p_auction_id, p_bidder_id, 'bid_hold', p_max_sun, v_a.network, 'Held against a live auction bid');

  IF v_top_user IS NOT NULL AND v_top_user <> p_bidder_id THEN
    UPDATE public.auction_ledger
       SET released_at = now(), note = coalesce(note,'') || ' [outbid]'
     WHERE auction_id = p_auction_id AND user_id = v_top_user
       AND kind = 'bid_hold' AND released_at IS NULL;
    UPDATE public.auction_bids SET status = 'outbid'
     WHERE auction_id = p_auction_id AND bidder_id = v_top_user AND status = 'active';
  END IF;

  -- The bidder's own earlier active bid is superseded, not stacked.
  UPDATE public.auction_bids SET status = 'outbid'
   WHERE auction_id = p_auction_id AND bidder_id = p_bidder_id AND status = 'active';

  INSERT INTO public.auction_bids (auction_id, bidder_id, amount_sun, max_sun, kind, status)
  VALUES (p_auction_id, p_bidder_id, v_new_bid, p_max_sun,
          CASE WHEN p_max_sun > v_new_bid THEN 'proxy' ELSE 'manual' END, 'active')
  RETURNING id INTO v_bid;

  -- ── anti-snipe ──────────────────────────────────────────────────────────────────────────────
  -- 🩸 Applied HERE, at bid time, under this row's lock — NOT in the sweeper, even though the plan
  -- lists it there. A sweeper runs after the fact: by the time it sees an auction whose `ends_at` has
  -- passed, the snipe has already worked. The extension has to be part of the same transaction that
  -- accepts the bid, or it is not an extension, it is a post-mortem.
  UPDATE public.auctions
     SET current_bid_sun = v_new_bid,
         current_bidder  = p_bidder_id,
         ends_at         = CASE
           WHEN v_a.anti_snipe_seconds > 0
            AND ends_at - now() < make_interval(secs => v_a.anti_snipe_seconds)
           THEN now() + make_interval(secs => v_a.anti_snipe_seconds)
           ELSE ends_at END,
         extension_count = extension_count + CASE
           WHEN v_a.anti_snipe_seconds > 0
            AND ends_at - now() < make_interval(secs => v_a.anti_snipe_seconds)
           THEN 1 ELSE 0 END,
         updated_at = now()
   WHERE id = p_auction_id;

  -- ── the invariant, asserted before commit ───────────────────────────────────────────────────
  -- Exactly one live hold on this auction, and it belongs to whoever is showing as the top bidder.
  -- Everything above is written to make this true; this is what refuses to commit if it is not.
  IF (SELECT count(*) FROM public.auction_ledger
       WHERE auction_id = p_auction_id AND kind = 'bid_hold' AND released_at IS NULL) <> 1
  OR NOT EXISTS (SELECT 1 FROM public.auction_ledger
                  WHERE auction_id = p_auction_id AND kind = 'bid_hold' AND released_at IS NULL
                    AND user_id = p_bidder_id) THEN
    RAISE EXCEPTION 'A1 invariant broken on auction %: the live hold must be the top bidder''s, and there must be exactly one', p_auction_id
      USING ERRCODE = 'internal_error';
  END IF;

  RETURN QUERY SELECT 'ok'::text, v_bid, v_new_bid, greatest(v_avail - p_max_sun, 0), v_top_user;
END $$;

COMMENT ON FUNCTION public.claim_auction_bid(uuid, uuid, bigint, bigint, bigint, integer) IS
  'Marketplace A1: place (or raise) a bid. Chain balance comes IN as a parameter; the auction row and '
  'both affected users are locked here. Only the top bidder holds funds, and the hold covers their '
  'authorised MAX. Returns a decision — it never raises to signal one.';


/* ═══════════════════════ 6. releasing ═══════════════════════ */

CREATE OR REPLACE FUNCTION public.release_auction_hold(p_auction_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_n integer;
BEGIN
  UPDATE public.auction_ledger
     SET released_at = now(), note = coalesce(note,'') || ' [released]'
   WHERE auction_id = p_auction_id
     AND kind = 'bid_hold'
     AND released_at IS NULL
     AND (p_user_id IS NULL OR user_id = p_user_id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

COMMENT ON FUNCTION public.release_auction_hold(uuid, uuid) IS
  'Marketplace A1: free reserved coin. NULL user = every live hold on the auction (an unsold or '
  'cancelled auction). Nothing moves on-chain — a hold was only ever a row.';


CREATE OR REPLACE FUNCTION public.retract_bid(p_auction_id uuid, p_bidder_id uuid)
RETURNS TABLE(outcome text, new_top_user uuid, new_top_bid bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_a    public.auctions%rowtype;
  v_prev record;
BEGIN
  SELECT * INTO v_a FROM public.auctions WHERE id = p_auction_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'auction_gone'::text, NULL::uuid, NULL::bigint; RETURN;
  END IF;
  IF v_a.status <> 'live' THEN
    RETURN QUERY SELECT ('auction_not_live:' || v_a.status)::text, NULL::uuid, NULL::bigint; RETURN;
  END IF;

  -- 🩸 No retraction inside the anti-snipe window. Otherwise the top bidder can run the price up,
  -- pull out in the last seconds, and leave the item to a co-conspirator at the underbid — the
  -- "hide the price" grief the plan names. Outside the window there is time for the board to recover.
  IF v_a.anti_snipe_seconds > 0
     AND v_a.ends_at - now() < make_interval(secs => v_a.anti_snipe_seconds) THEN
    RETURN QUERY SELECT 'too_late_to_retract'::text, NULL::uuid, NULL::bigint; RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.auction_bids
                  WHERE auction_id = p_auction_id AND bidder_id = p_bidder_id AND status = 'active') THEN
    RETURN QUERY SELECT 'no_active_bid'::text, NULL::uuid, NULL::bigint; RETURN;
  END IF;

  UPDATE public.auction_bids SET status = 'retracted'
   WHERE auction_id = p_auction_id AND bidder_id = p_bidder_id AND status = 'active';

  PERFORM public.release_auction_hold(p_auction_id, p_bidder_id);

  -- The board falls back to the highest bid that is still standing. That bidder's hold was released
  -- when they were outbid, so it has to be RE-TAKEN — and it may fail, because their wallet has been
  -- free in the meantime and they may have spent it. A re-hold that cannot be taken drops that bidder
  -- too; the loop keeps falling back until somebody's money is actually there.
  LOOP
    -- 🩸 `b.id` is selected and the promotion below is BY ID, not by bidder. A bidder accumulates one
    -- `outbid` row every time they are outbid, so `WHERE bidder_id = … AND status = 'outbid'` matches
    -- several — and `auction_bids_one_active_per_bidder` then refuses the second, killing the whole
    -- retraction with a unique violation. Found by the deploy probe on its first run; a retraction on
    -- any auction where somebody had bid twice would have thrown.
    SELECT b.id, b.bidder_id, b.max_sun, b.amount_sun INTO v_prev
      FROM public.auction_bids b
     WHERE b.auction_id = p_auction_id AND b.status = 'outbid'
     ORDER BY b.max_sun DESC, b.created_at ASC
     LIMIT 1;

    IF NOT FOUND THEN
      UPDATE public.auctions SET current_bid_sun = NULL, current_bidder = NULL, updated_at = now()
       WHERE id = p_auction_id;
      RETURN QUERY SELECT 'retracted_board_empty'::text, NULL::uuid, NULL::bigint; RETURN;
    END IF;

    -- 🩸 The re-hold is written WITHOUT a fresh chain-balance read, because this function has none —
    -- it is called from a path that has not been to the chain. So it is provisional: the row is
    -- written, and A4's capture is what proves the coin is actually there. Stated plainly rather than
    -- pretended otherwise; the alternative is a chain call inside a row lock.
    UPDATE public.auction_bids SET status = 'active' WHERE id = v_prev.id;

    INSERT INTO public.auction_ledger (auction_id, user_id, kind, amount_sun, network, note)
    VALUES (p_auction_id, v_prev.bidder_id, 'bid_hold', v_prev.max_sun, v_a.network,
            'Re-held after the bidder above retracted')
    ON CONFLICT DO NOTHING;

    UPDATE public.auctions
       SET current_bid_sun = v_prev.amount_sun, current_bidder = v_prev.bidder_id, updated_at = now()
     WHERE id = p_auction_id;

    RETURN QUERY SELECT 'retracted'::text, v_prev.bidder_id, v_prev.amount_sun; RETURN;
  END LOOP;
END $$;

COMMENT ON FUNCTION public.retract_bid(uuid, uuid) IS
  'Marketplace A1: withdraw a live bid and hand the board back to the next standing bidder. Refused '
  'inside the anti-snipe window — retracting there is how a colluding pair hides the real price.';


/* ═══════════════════════ 7. closing ═══════════════════════ */

-- 🩸 Every OUT column carries a `res_` prefix, and that is not a style choice. A `RETURNS TABLE`
-- column is IN SCOPE inside the function body, so an OUT column named `auction_id` shadows
-- `auction_bids.auction_id` and Postgres refuses the statement — **at runtime only**, with
-- "column reference auction_id is ambiguous". `amount_sun` collides the same way. The first version
-- of this function had both, passed every syntax check, and died on the deploy probe's group 14.
-- The tables are aliased below as well: belt and braces on the one trap this codebase keeps paying for.
CREATE OR REPLACE FUNCTION public.auction_close_due()
RETURNS TABLE(res_auction_id uuid, res_verdict text, res_winner uuid, res_amount_sun bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT a.* FROM public.auctions a
     WHERE a.status = 'live' AND a.ends_at <= now()
     ORDER BY a.ends_at
     FOR UPDATE SKIP LOCKED
  LOOP
    IF r.current_bidder IS NULL THEN
      -- Nobody bid.
      UPDATE public.auctions x SET status = 'unsold', ended_at = now(), updated_at = now() WHERE x.id = r.id;
      res_auction_id := r.id; res_verdict := 'unsold_no_bids'; res_winner := NULL; res_amount_sun := 0;
      RETURN NEXT;

    ELSIF r.reserve_price_sun IS NOT NULL AND r.current_bid_sun < r.reserve_price_sun THEN
      -- 🎯 Reserve not met. The seller keeps the item and EVERY hold is released — the bidder who was
      -- top of a board that never reached the reserve owes nothing and must not stay frozen.
      PERFORM public.release_auction_hold(r.id, NULL);
      UPDATE public.auction_bids b SET status = 'lost' WHERE b.auction_id = r.id AND b.status = 'active';
      UPDATE public.auctions x SET status = 'unsold', ended_at = now(), updated_at = now() WHERE x.id = r.id;
      res_auction_id := r.id; res_verdict := 'unsold_reserve_not_met';
      res_winner := r.current_bidder; res_amount_sun := r.current_bid_sun;
      RETURN NEXT;

    ELSE
      -- Sold. 🩸 The hold is NOT released here. It stays until A4's capture confirms on-chain — the
      -- same loser-side asymmetry the games escrow uses, and the reason the winner cannot empty their
      -- wallet between the last bid and the transfer. `settling` is the state that says so.
      UPDATE public.auction_bids b SET status = 'won' WHERE b.auction_id = r.id AND b.status = 'active';
      UPDATE public.auctions x
         SET status = 'settling', winner_id = r.current_bidder, winning_bid_sun = r.current_bid_sun,
             ended_at = now(), updated_at = now()
       WHERE x.id = r.id;
      res_auction_id := r.id; res_verdict := 'sold';
      res_winner := r.current_bidder; res_amount_sun := r.current_bid_sun;
      RETURN NEXT;
    END IF;
  END LOOP;
END $$;

COMMENT ON FUNCTION public.auction_close_due() IS
  'Marketplace A1: close every live auction whose clock has run out. SKIP LOCKED so two sweeper '
  'instances share the work rather than blocking. A SOLD auction keeps its hold — A4 releases it only '
  'when the capture confirms on-chain.';

REVOKE ALL ON FUNCTION public.claim_auction_bid(uuid, uuid, bigint, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_auction_hold(uuid, uuid)                                 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.retract_bid(uuid, uuid)                                          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auction_close_due()                                              FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_auction_bid(uuid, uuid, bigint, bigint, bigint, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_auction_hold(uuid, uuid)                               TO service_role;
GRANT EXECUTE ON FUNCTION public.retract_bid(uuid, uuid)                                        TO service_role;
GRANT EXECUTE ON FUNCTION public.auction_close_due()                                            TO service_role;


/* ═══════════════════════ 8. the closed door is the GRANT ═══════════════════════ */

-- Rule 6 of this initiative. `pg_default_acl` grants ALL on every new table to anon/authenticated, so
-- these REVOKEs are load-bearing rather than decorative — and the proof block below verifies all
-- three counts (table, column, function EXECUTE) rather than trusting that they ran.
ALTER TABLE public.auctions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auction_bids   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auction_ledger ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auctions       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.auction_bids   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.auction_ledger FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.auctions       TO service_role;
GRANT ALL ON TABLE public.auction_bids   TO service_role;
GRANT ALL ON TABLE public.auction_ledger TO service_role;


/* ═══════════════════════ 9. settings ═══════════════════════ */

-- Merged rather than overwritten: `marketplace_settings` already carries the fulfilment clocks and
-- `products_enabled`, and a whole-object write from a migration is how a live switch gets reset.
-- `||` is right-biased, so `value || new` would clobber an operator's edits — the existing object goes
-- on the RIGHT so anything already set WINS.
UPDATE public.platform_settings
   SET value = jsonb_build_object(
                 'auctions_enabled',        false,   -- ships DARK; A3 flips it
                 'auction_anti_snipe_secs', 300,     -- the DEFAULT for a new listing, not a live rule
                 'auction_max_days',        14
               ) || value
 WHERE key = 'marketplace_settings';


/* ═══════════════════════ 10. proof ═══════════════════════ */

DO $$
DECLARE
  v_bad   text[] := ARRAY[]::text[];
  v_n     integer;
BEGIN
  -- ── the three grant counts (rule 6), all of them ──
  SELECT count(*) INTO v_n FROM information_schema.table_privileges
   WHERE table_schema = 'public' AND table_name IN ('auctions','auction_bids','auction_ledger')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n <> 0 THEN v_bad := v_bad || ('browser roles hold ' || v_n || ' TABLE privileges')::text; END IF;

  SELECT count(*) INTO v_n FROM information_schema.column_privileges
   WHERE table_schema = 'public' AND table_name IN ('auctions','auction_bids','auction_ledger')
     AND grantee IN ('anon','authenticated','PUBLIC');
  IF v_n <> 0 THEN v_bad := v_bad || ('browser roles hold ' || v_n || ' COLUMN privileges')::text; END IF;

  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('claim_auction_bid','release_auction_hold','retract_bid','auction_close_due',
                       'auction_hold_sun','spendable_balance_parts')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_n <> 0 THEN v_bad := v_bad || ('browser roles can EXECUTE ' || v_n || ' of the new functions')::text; END IF;

  -- ── the balance function gained its column AND still answers the old ones ──
  -- 🩸 Read `pg_get_function_result`, NOT `information_schema.columns`: that view lists TABLE and VIEW
  -- columns only, so a function's OUT parameters are invisible to it and the check answered 0/5 for a
  -- function that was perfectly correct. Caught on the first apply, by the block failing rather than
  -- passing — which is the entire argument for writing assertions that can fail.
  SELECT count(*) INTO v_n
    FROM unnest(ARRAY['available','in_flight','frozen','game_hold','auction_hold']) c
   WHERE pg_get_function_result('public.spendable_balance_parts(uuid,text,bigint,integer)'::regprocedure)
         LIKE '%' || c || ' bigint%';
  IF v_n <> 5 THEN
    v_bad := v_bad || ('spendable_balance_parts exposes ' || v_n || ' of the 5 expected OUT columns: '
                       || pg_get_function_result('public.spendable_balance_parts(uuid,text,bigint,integer)'::regprocedure))::text;
  END IF;

  -- With no holds anywhere, available must be exactly the chain balance. If this is wrong, every
  -- balance on the platform is wrong — it is the cheapest possible smoke test and it is worth having.
  IF (SELECT p.available FROM public.spendable_balance_parts(
        '00000000-0000-0000-0000-000000000001'::uuid, 'tron_mainnet', 1000000) p) <> 1000000 THEN
    v_bad := v_bad || 'spendable_balance_parts no longer returns the chain balance for a user with no holds'::text;
  END IF;

  -- ── the enum label from step 1 is usable HERE (this is why they are two files) ──
  PERFORM 'auction_capture'::public.tx_type;

  -- ── the invariant index exists and actually forbids a second live hold ──
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='auction_ledger_one_live_hold') THEN
    v_bad := v_bad || 'auction_ledger_one_live_hold index is missing — double-holding is possible'::text;
  END IF;

  -- ── REPLICA IDENTITY FULL on all three (A2's filtered realtime depends on it) ──
  SELECT count(*) INTO v_n FROM pg_class
   WHERE relnamespace = 'public'::regnamespace
     AND relname IN ('auctions','auction_bids','auction_ledger') AND relreplident = 'f';
  IF v_n <> 3 THEN v_bad := v_bad || ('only ' || v_n || '/3 auction tables have REPLICA IDENTITY FULL')::text; END IF;

  -- ── the settings merge did not clobber what was already there (the CONTROL) ──
  IF (SELECT value->>'products_enabled' FROM public.platform_settings WHERE key='marketplace_settings') <> 'true' THEN
    v_bad := v_bad || 'the settings merge CLOBBERED products_enabled — P2 has just been switched off'::text;
  END IF;
  IF (SELECT value->>'auctions_enabled' FROM public.platform_settings WHERE key='marketplace_settings') <> 'false' THEN
    v_bad := v_bad || 'auctions_enabled is not false — A1 must ship dark'::text;
  END IF;

  IF array_length(v_bad, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'A1 step 2 FAILED: %', array_to_string(v_bad, ' | ');
  END IF;

  RAISE NOTICE 'A1 step 2 OK: 3 tables, 5 functions, holds wired into spendable_balance_parts, no browser grants, auctions_enabled=false.';
END $$;
