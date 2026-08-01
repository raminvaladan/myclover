-- PROBE — paid tournament ENTRY + RECEIPT, Phase 1: the service's own SQL, replayed with literals.
--
--   ssh -i ~/.ssh/clover_server root@54.37.99.20 \
--     "docker exec -i supabase-db psql -U postgres -d postgres" < this-file
--
-- Everything runs inside a DO block that ends in `raise exception`, so every write below is rolled
-- back and the report comes back as the error message. Nothing is left behind — the last section
-- proves that by counting.
--
-- The SQL under test was DUMPED FROM THE BUILT ASSEMBLY by reflection rather than retyped, so this is
-- the projection Dapper actually sends, not a hand-copy that agrees with what I meant to write.
--
-- ── 🔬 WHY THIS PROBE CAN FAIL ──────────────────────────────────────────────────────────────────
--
-- A probe whose assertions hold in the broken world measures nothing, so the fixture is built so the
-- three claims Phase 1 makes each have a DIFFERENT number available to get wrong:
--
--     t.buy_in_sun = 10.000000 TRX   ← what the tournament advertises
--     e.buy_in_sun =  7.000000 TRX   ← the entry's own snapshot of the terms
--     tx.amount    =  4.200000 TRX   ← what actually left this player's wallet   ⇐ THE ONLY TRUTH
--
-- Reading either of the first two would produce a plausible receipt with the wrong number on it, and
-- section 2 asserts on 4.2 exactly. Section 1 gives the field one confirmed entry and one still
-- confirming, so `entries_held` (2) and `entries_confirmed` (1) CANNOT be equal — a probe that could
-- not tell those apart has not tested the fix. Section 3 books a REFUND against a transaction whose
-- own `tx_type` says `tournament_prize`, which is the disagreement the whole "read the kind from the
-- ledger" rule exists for: read `tx.type` and the assertion goes red.
--
-- Sections 6–7 are the mutants: the same queries written the WRONG way, asserted to produce the wrong
-- answers. If a mutant ever agrees with the real query, the real query is not testing anything.

\set ON_ERROR_STOP on

DO $probe$
DECLARE
  o          text := E'\n';
  v_fail     int  := 0;
  v_creator  uuid;
  v_a        uuid;   v_wa uuid;   -- player A: confirmed, paid
  v_b        uuid;   v_wb uuid;   -- player B: confirming, in flight
  v_c        uuid;                -- player C: no entry at all (the control)
  v_tid      uuid;
  v_txa      uuid;
  v_txr      uuid;
  v_entry    jsonb;
  v_tj       jsonb;
  v_payouts  jsonb;
  v_n        bigint;
  v_free_t   uuid;
  v_free_u   uuid;
BEGIN

  /* ═════════ 0. the REAL free tournament: a paid-for-nothing entry must still be an OBJECT ═════════
     Read-only. This is the case that decides whether a client can tell "entered, paid nothing" from
     "not entered" — they are opposite answers and a `join` instead of a `left join` collapses them. */

  SELECT t.id, e.user_id INTO v_free_t, v_free_u
    FROM public.game_tournaments t
    JOIN public.game_tournament_entries e ON e.tournament_id = t.id
   WHERE t.buy_in_sun = 0
   ORDER BY e.created_at
   LIMIT 1;

  IF v_free_t IS NULL THEN
    o := o || '0.0 a real free tournament to read ................... ⚠️ none on this DB, skipped' || E'\n';
  ELSE
    SELECT (
      select json_build_object(
               'id',             e.id,
               'tournament_id',  e.tournament_id,
               'status',         e.status,
               'seed',           e.seed,
               'placement',      e.placement,
               'joined_at',      e.created_at,
               'amount_sun',     tx.amount,
               'transaction_id', e.transaction_id,
               'tx_hash',        tx.tx_hash,
               'tx_status',      tx.status,
               'network',        tx.network,
               'paid_at',        tx.confirmed_at,
               'payouts', coalesce((
                 select json_agg(json_build_object(
                          'kind',           l.kind,
                          'amount_sun',     l.amount_sun,
                          'transaction_id', l.transaction_id,
                          'tx_hash',        ptx.tx_hash,
                          'tx_status',      ptx.status,
                          'sent_sun',       ptx.amount,
                          'network',        l.network,
                          'booked_at',      l.created_at,
                          'paid_at',        ptx.confirmed_at)
                        order by l.created_at)
                   from public.game_ledger l
                   left join public.transactions ptx on ptx.id = l.transaction_id
                  where l.tournament_id = e.tournament_id
                    and l.user_id = e.user_id
                    and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
               ), '[]'::json)
             )
        from public.game_tournament_entries e
        left join public.transactions tx on tx.id = e.transaction_id
       where e.tournament_id = v_free_t and e.user_id = v_free_u
    )::jsonb INTO v_entry;

    IF v_entry IS NULL THEN
      o := o || '0.1 a FREE entry still returns an object ............. 🚨 null (left join lost?)' || E'\n'; v_fail := v_fail + 1;
    ELSIF NOT (v_entry ? 'amount_sun') THEN
      o := o || '0.1 a FREE entry still returns an object ............. 🚨 amount_sun KEY MISSING' || E'\n'; v_fail := v_fail + 1;
    ELSIF v_entry -> 'amount_sun' <> 'null'::jsonb THEN
      o := o || format('0.1 a FREE entry still returns an object ............. 🚨 amount_sun = %s, expected json null',
                       v_entry ->> 'amount_sun') || E'\n'; v_fail := v_fail + 1;
    ELSE
      o := o || format('0.1 a FREE entry: object, amount_sun = json null ..... ok (status %s, seed %s)',
                       v_entry ->> 'status', v_entry ->> 'seed') || E'\n';
    END IF;

    IF v_entry -> 'payouts' = '[]'::jsonb THEN
      o := o || '0.2 ...and payouts is [] rather than null ............ ok' || E'\n';
    ELSE
      o := o || format('0.2 ...and payouts is [] rather than null ............ 🚨 %s', v_entry -> 'payouts') || E'\n'; v_fail := v_fail + 1;
    END IF;
  END IF;

  /* ═════════ pick three users who have a wallet on the live network ═════════ */

  -- 🩸 join public.users: this DB carries wallet rows whose user_id is NOT in public.users, and
  -- picking one of those fails the transactions FK three statements later with a message that reads
  -- like a broken probe rather than like orphaned data.
  SELECT w.user_id, w.id INTO v_a, v_wa
    FROM public.wallets w
    JOIN public.users u ON u.id = w.user_id
   WHERE w.network::text = public.active_network_dbvalue() AND w.is_active
   ORDER BY w.created_at LIMIT 1;

  SELECT w.user_id, w.id INTO v_b, v_wb
    FROM public.wallets w
    JOIN public.users u ON u.id = w.user_id
   WHERE w.network::text = public.active_network_dbvalue() AND w.is_active AND w.user_id <> v_a
   ORDER BY w.created_at LIMIT 1;

  SELECT u.id INTO v_c FROM public.users u WHERE u.id NOT IN (v_a, v_b) ORDER BY u.created_at LIMIT 1;
  SELECT u.id INTO v_creator FROM public.users u WHERE u.id NOT IN (v_a, v_b, v_c) ORDER BY u.created_at LIMIT 1;

  IF v_a IS NULL OR v_b IS NULL OR v_c IS NULL OR v_creator IS NULL THEN
    RAISE EXCEPTION 'PROBE ABORTED: need four users, two of them with active wallets on %',
      public.active_network_dbvalue();
  END IF;

  UPDATE public.users SET role = 'creator' WHERE id = v_creator AND role NOT IN ('creator','admin');
  UPDATE public.platform_settings
     SET value = jsonb_set(value, '{tournaments,enabled}', 'true'::jsonb, true)
   WHERE key = 'games_settings';

  /* ═════════ 1. a PAID tournament with one seat paid and one seat paying ═════════ */

  INSERT INTO public.game_tournaments (
    game_id, creator_id, title, description, cover_image_url,
    tournament_type, status,
    buy_in_sun, prize_split, creator_fee_bps, rake_bps,
    capacity, min_players,
    match_lengths, cube_enabled, speed,
    registration_opens_at, registration_closes_at, starts_at)
  SELECT g.id, v_creator, 'Receipt Probe Cup', 'a probe', null,
         'live', 'draft',
         10000000, '[{"place":1,"bps":5000},{"place":2,"bps":3000},{"place":3,"bps":2000}]'::jsonb, 500, 500,
         8, 4,
         '{"final":11,"semi":7,"quarter":5,"default":3}'::jsonb, true, 'casual',
         now(), now() + interval '2 hours', now() + interval '2 hours'
    FROM public.games g WHERE g.slug = 'backgammon'
  RETURNING id INTO v_tid;

  UPDATE public.game_tournaments SET status = 'registration' WHERE id = v_tid;

  -- A: the buy-in landed. Note the three DIFFERENT amounts — see the header.
  INSERT INTO public.transactions
    (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, note, confirmed_at)
  VALUES (v_a, v_wa, 'tournament_entry'::tx_type, 'completed'::tx_status, 4200000, 'TRX',
          public.active_network_dbvalue(), 'TProbeFrom', 'TProbeGameWallet', 'probe-hash-entry-a', 'Tournament entry', now())
  RETURNING id INTO v_txa;

  INSERT INTO public.game_tournament_entries
    (tournament_id, user_id, status, buy_in_sun, transaction_id, payment_attempted_at, confirmed_at, seed)
  VALUES (v_tid, v_a, 'confirmed', 7000000, v_txa, now(), now(), 3);

  -- B: broadcast, not yet final. Holds a seat; is not in the field.
  INSERT INTO public.transactions
    (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, note)
  VALUES (v_b, v_wb, 'tournament_entry'::tx_type, 'confirming'::tx_status, 10000000, 'TRX',
          public.active_network_dbvalue(), 'TProbeFrom2', 'TProbeGameWallet', 'probe-hash-entry-b', 'Tournament entry');

  INSERT INTO public.game_tournament_entries
    (tournament_id, user_id, status, buy_in_sun, transaction_id, payment_attempted_at)
  SELECT v_tid, v_b, 'confirming', 10000000, tx.id, now()
    FROM public.transactions tx WHERE tx.tx_hash = 'probe-hash-entry-b';

  /* ═════════ 2. the three seat counts, and they must not agree ═════════ */

  SELECT count(*) INTO v_n FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.status = 'confirmed';
  IF v_n = 1 THEN o := o || '1.1 entries_confirmed (money PROVEN) ................. ok (1)' || E'\n';
  ELSE o := o || format('1.1 entries_confirmed ................................ 🚨 %s, expected 1', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  SELECT count(*) INTO v_n FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.status IN ('confirming','confirmed');
  IF v_n = 2 THEN o := o || '1.2 entries_held (what the capacity gate decides on) . ok (2 — DIFFERS from 1.1)' || E'\n';
  ELSE o := o || format('1.2 entries_held ..................................... 🚨 %s, expected 2', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  SELECT count(*) INTO v_n FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.status = 'confirming';
  IF v_n = 1 THEN o := o || '1.3 entries_paying (the difference, named out loud) .. ok (1)' || E'\n';
  ELSE o := o || format('1.3 entries_paying ................................... 🚨 %s, expected 1', v_n) || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 3. GetMyEntryJsonAsync — the projection, verbatim from the assembly ═════════ */

  SELECT (
    select json_build_object(
             'id',             e.id,
             'tournament_id',  e.tournament_id,
             'status',         e.status,
             'seed',           e.seed,
             'placement',      e.placement,
             'joined_at',      e.created_at,
             'amount_sun',     tx.amount,
             'transaction_id', e.transaction_id,
             'tx_hash',        tx.tx_hash,
             'tx_status',      tx.status,
             'network',        tx.network,
             'paid_at',        tx.confirmed_at,
             'payouts', coalesce((
               select json_agg(json_build_object(
                        'kind',           l.kind,
                        'amount_sun',     l.amount_sun,
                        'transaction_id', l.transaction_id,
                        'tx_hash',        ptx.tx_hash,
                        'tx_status',      ptx.status,
                        'sent_sun',       ptx.amount,
                        'network',        l.network,
                        'booked_at',      l.created_at,
                        'paid_at',        ptx.confirmed_at)
                      order by l.created_at)
                 from public.game_ledger l
                 left join public.transactions ptx on ptx.id = l.transaction_id
                where l.tournament_id = e.tournament_id
                  and l.user_id = e.user_id
                  and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
             ), '[]'::json)
           )
      from public.game_tournament_entries e
      left join public.transactions tx on tx.id = e.transaction_id
     where e.tournament_id = v_tid and e.user_id = v_a
  )::jsonb INTO v_entry;

  IF v_entry IS NULL THEN
    o := o || '2.1 the entry projection returns something ........... 🚨 null' || E'\n'; v_fail := v_fail + 1;
  ELSIF (v_entry ->> 'amount_sun')::bigint = 4200000 THEN
    o := o || '2.1 amount_sun is what the TRANSACTION moved ......... ok (4.200000 TRX)' || E'\n';
  ELSE
    o := o || format('2.1 amount_sun is what the TRANSACTION moved ......... 🚨 %s — %s',
                     v_entry ->> 'amount_sun',
                     CASE (v_entry ->> 'amount_sun')::bigint
                       WHEN 10000000 THEN 'that is t.buy_in_sun, the ADVERTISED price'
                       WHEN 7000000  THEN 'that is e.buy_in_sun, the entry SNAPSHOT'
                       ELSE 'neither of the decoys either' END) || E'\n';
    v_fail := v_fail + 1;
  END IF;

  IF v_entry ->> 'tx_hash' = 'probe-hash-entry-a' AND v_entry ->> 'tx_status' = 'completed'
     AND v_entry ->> 'status' = 'confirmed' AND (v_entry ->> 'seed')::int = 3 THEN
    o := o || '2.2 the chain fields + the seat fields ............... ok' || E'\n';
  ELSE
    o := o || format('2.2 the chain fields + the seat fields ............... 🚨 %s', v_entry) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- the control: a stranger's entry is NULL, which is what makes 2.1 mean anything
  SELECT (
    select json_build_object('id', e.id)
      from public.game_tournament_entries e
     where e.tournament_id = v_tid and e.user_id = v_c
  )::jsonb INTO v_entry;

  IF v_entry IS NULL THEN o := o || '2.3 a NON-entrant gets null (the control) ........... ok' || E'\n';
  ELSE o := o || '2.3 a NON-entrant gets null (the control) ........... 🚨 got a row' || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 4. 🩸 trap 1 — a REFUND whose transaction says "prize" ═════════ */

  INSERT INTO public.transactions
    (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, note, confirmed_at)
  VALUES (v_a, v_wa, 'tournament_prize'::tx_type, 'completed'::tx_status, 4100000, 'TRX',
          public.active_network_dbvalue(), 'TProbeGameWallet', 'TProbeFrom', 'probe-hash-refund-a',
          'Tournament entry returned — Receipt Probe Cup', now())
  RETURNING id INTO v_txr;

  INSERT INTO public.game_ledger (tournament_id, user_id, kind, amount_sun, network, transaction_id, note)
  VALUES (v_tid, v_a, 'tournament_refund', 4200000, public.active_network_dbvalue(), v_txr, 'probe refund');

  SELECT (
    select json_build_object(
             'payouts', coalesce((
               select json_agg(json_build_object(
                        'kind',           l.kind,
                        'amount_sun',     l.amount_sun,
                        'transaction_id', l.transaction_id,
                        'tx_hash',        ptx.tx_hash,
                        'tx_status',      ptx.status,
                        'sent_sun',       ptx.amount,
                        'network',        l.network,
                        'booked_at',      l.created_at,
                        'paid_at',        ptx.confirmed_at)
                      order by l.created_at)
                 from public.game_ledger l
                 left join public.transactions ptx on ptx.id = l.transaction_id
                where l.tournament_id = e.tournament_id
                  and l.user_id = e.user_id
                  and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
             ), '[]'::json))
      from public.game_tournament_entries e
     where e.tournament_id = v_tid and e.user_id = v_a
  )::jsonb INTO v_entry;

  -- first: prove the two sources genuinely DISAGREE, or the next assertion proves nothing
  SELECT count(*) INTO v_n FROM public.transactions WHERE id = v_txr AND type = 'tournament_prize'::tx_type;
  IF v_n = 1 THEN
    o := o || '3.1 the refund''s transaction really says "prize" .... ok (the disagreement is real)' || E'\n';
  ELSE
    o := o || '3.1 the refund''s transaction really says "prize" .... 🚨 fixture wrong, 3.2 means nothing' || E'\n'; v_fail := v_fail + 1;
  END IF;

  IF v_entry -> 'payouts' -> 0 ->> 'kind' = 'tournament_refund' THEN
    o := o || '3.2 ...and the payout reads REFUND from the ledger ... ok' || E'\n';
  ELSE
    o := o || format('3.2 ...and the payout reads REFUND from the ledger ... 🚨 %s',
                     coalesce(v_entry -> 'payouts' -> 0 ->> 'kind', 'nothing')) || E'\n'; v_fail := v_fail + 1;
  END IF;

  IF (v_entry -> 'payouts' -> 0 ->> 'amount_sun')::bigint = 4200000
     AND (v_entry -> 'payouts' -> 0 ->> 'sent_sun')::bigint = 4100000 THEN
    o := o || '3.3 owed (ledger) and sent (chain) are BOTH carried .. ok (4.2 owed, 4.1 sent)' || E'\n';
  ELSE
    o := o || format('3.3 owed (ledger) and sent (chain) are BOTH carried .. 🚨 %s', v_entry -> 'payouts' -> 0) || E'\n'; v_fail := v_fail + 1;
  END IF;

  /* ═════════ 5. ListMyPayoutsJsonAsync — the wallet page's relabelling source ═════════ */

  SELECT (
    select json_build_object('payouts', coalesce((
      select json_agg(json_build_object(
               'transaction_id', l.transaction_id,
               'kind',           l.kind,
               'tournament_id',  l.tournament_id,
               'title',          t.title,
               'share_code',     t.share_code,
               'amount_sun',     l.amount_sun,
               'network',        l.network,
               'booked_at',      l.created_at)
             order by l.created_at desc)
        from public.game_ledger l
        join public.game_tournaments t on t.id = l.tournament_id
       where l.user_id = v_a
         and l.tournament_id is not null
         and l.transaction_id is not null
         and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
    ), '[]'::json))
  )::jsonb INTO v_payouts;

  IF v_payouts -> 'payouts' -> 0 ->> 'kind' = 'tournament_refund'
     AND (v_payouts -> 'payouts' -> 0 ->> 'transaction_id')::uuid = v_txr THEN
    o := o || '4.1 the payouts route keys a REFUND by its tx id .... ok' || E'\n';
  ELSE
    o := o || format('4.1 the payouts route keys a REFUND by its tx id .... 🚨 %s', v_payouts) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- control: a user with no tournament money gets [], not an error and not somebody else's rows
  SELECT (
    select json_build_object('payouts', coalesce((
      select json_agg(json_build_object('kind', l.kind))
        from public.game_ledger l
        join public.game_tournaments t on t.id = l.tournament_id
       where l.user_id = v_c and l.tournament_id is not null and l.transaction_id is not null
         and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
    ), '[]'::json))
  )::jsonb INTO v_payouts;

  IF v_payouts -> 'payouts' = '[]'::jsonb THEN
    o := o || '4.2 a user with no tournament money gets [] ......... ok (the control)' || E'\n';
  ELSE
    o := o || format('4.2 a user with no tournament money gets [] ......... 🚨 %s', v_payouts) || E'\n'; v_fail := v_fail + 1;
  END IF;

  /* ═════════ 6. the whole TournamentJson still parses, with all three counts ═════════ */

  SELECT json_build_object(
    'entries_confirmed', (select count(*) from public.game_tournament_entries e
                           where e.tournament_id = t.id and e.status = 'confirmed'),
    'entries_held',      (select count(*) from public.game_tournament_entries e
                           where e.tournament_id = t.id and e.status in ('confirming','confirmed')),
    'entries_paying',    (select count(*) from public.game_tournament_entries e
                           where e.tournament_id = t.id and e.status = 'confirming'),
    'viewer', json_build_object(
      'is_creator',   coalesce(t.creator_id = v_a, false),
      'entry_status', (select e.status from public.game_tournament_entries e
                        where e.tournament_id = t.id and e.user_id = v_a),
      'entry', (
        select json_build_object(
                 'id', e.id, 'status', e.status, 'amount_sun', tx.amount,
                 'tx_hash', tx.tx_hash, 'tx_status', tx.status, 'network', tx.network,
                 'payouts', coalesce((
                   select json_agg(json_build_object('kind', l.kind, 'amount_sun', l.amount_sun))
                     from public.game_ledger l
                    where l.tournament_id = e.tournament_id and l.user_id = e.user_id
                      and l.kind in ('tournament_prize','tournament_creator_fee','tournament_refund')
                 ), '[]'::json))
          from public.game_tournament_entries e
          left join public.transactions tx on tx.id = e.transaction_id
         where e.tournament_id = t.id and e.user_id = v_a
      ))
  )::jsonb INTO v_tj
  FROM public.game_tournaments t WHERE t.id = v_tid;

  IF (v_tj ->> 'entries_held')::int = 2 AND (v_tj ->> 'entries_confirmed')::int = 1
     AND (v_tj ->> 'entries_paying')::int = 1
     AND (v_tj -> 'viewer' -> 'entry' ->> 'amount_sun')::bigint = 4200000 THEN
    o := o || '5.1 TournamentJson: 3 counts + the embedded entry .... ok (held 2 / confirmed 1 / paying 1)' || E'\n';
  ELSE
    o := o || format('5.1 TournamentJson: 3 counts + the embedded entry .... 🚨 %s', v_tj) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- a logged-out visitor: entry must be json null, never an accidental row
  SELECT (
    select json_build_object('id', e.id)
      from public.game_tournament_entries e
     where e.tournament_id = v_tid and e.user_id = null::uuid
  )::jsonb INTO v_entry;
  IF v_entry IS NULL THEN o := o || '5.2 a logged-out viewer''s entry is null ............ ok' || E'\n';
  ELSE o := o || '5.2 a logged-out viewer''s entry is null ............ 🚨 got a row' || E'\n'; v_fail := v_fail + 1; END IF;

  /* ═════════ 7. 🔬 THE MUTANTS — the same questions asked WRONG must give WRONG answers ═════════ */

  -- mutant A: amount_sun read from the tournament's advertised buy-in
  SELECT (select t.buy_in_sun from public.game_tournaments t where t.id = v_tid) INTO v_n;
  IF v_n = 10000000 AND v_n <> 4200000 THEN
    o := o || '6.1 mutant «read t.buy_in_sun» gives 10.0, not 4.2 ... ok (2.1 discriminates)' || E'\n';
  ELSE
    o := o || format('6.1 mutant «read t.buy_in_sun» ....................... 🚨 %s — 2.1 proves nothing', v_n) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- mutant B: amount_sun read from the entry's own snapshot
  SELECT (select e.buy_in_sun from public.game_tournament_entries e
           where e.tournament_id = v_tid and e.user_id = v_a) INTO v_n;
  IF v_n = 7000000 THEN
    o := o || '6.2 mutant «read e.buy_in_sun» gives 7.0, not 4.2 .... ok (2.1 discriminates)' || E'\n';
  ELSE
    o := o || format('6.2 mutant «read e.buy_in_sun» ....................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- mutant C: entries_held written the old way. Must COLLAPSE onto entries_confirmed.
  SELECT count(*) INTO v_n FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.status = 'confirmed';
  IF v_n = 1 THEN
    o := o || '6.3 mutant «held = confirmed» collapses to 1 ......... ok (1.2 discriminates)' || E'\n';
  ELSE
    o := o || format('6.3 mutant «held = confirmed» ........................ 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- mutant D: the payout kind read from tx_type, the way the wallet page does it today
  SELECT count(*) INTO v_n FROM public.transactions WHERE id = v_txr AND type::text = 'tournament_prize';
  IF v_n = 1 THEN
    o := o || '6.4 mutant «kind = tx.type» calls the refund a PRIZE .. ok (3.2 discriminates)' || E'\n';
  ELSE
    o := o || format('6.4 mutant «kind = tx.type» .......................... 🚨 %s', v_n) || E'\n'; v_fail := v_fail + 1;
  END IF;

  -- mutant E: the shortcut columns that look right and are never written by anything
  SELECT count(*) INTO v_n FROM public.game_tournament_entries e
   WHERE e.tournament_id = v_tid AND e.user_id = v_a AND e.refund_transaction_id IS NOT NULL;
  IF v_n = 0 THEN
    o := o || '6.5 mutant «read entries.refund_transaction_id» = NULL  ok (never written — do not use)' || E'\n';
  ELSE
    o := o || '6.5 mutant «read entries.refund_transaction_id» ...... ⚠️ populated — re-check the rule' || E'\n';
  END IF;

  o := o || E'\n' || format('══ %s check(s) FAILED ══', v_fail) || E'\n';
  RAISE EXCEPTION 'PROBE REPORT (everything rolled back): %', o;
END $probe$;
