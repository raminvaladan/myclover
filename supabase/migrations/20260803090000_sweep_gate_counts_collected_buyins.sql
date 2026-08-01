-- MY CLOVER - the treasury sweep must not take the field's entry fees.
--
-- game_wallet_accounting() decides how much of a game wallet the platform may sweep: the balance
-- minus what it OWES. It learned about tournaments in Phase 4, but only about money already BOOKED
-- OUT - prizes, host fees and refunds. A tournament still taking entries has booked nothing, so its
-- collected buy-ins read as sweepable revenue.
--
-- Found 2026-08-01 on the platform's FIRST real paid entry. Auto-sweep is ON with a 50 TRX
-- threshold; the live 8-seat, 10 TRX tournament collects 80 TRX, so the sweep would have moved the
-- players' stakes to cold storage before a single prize was paid - and settlement would then have
-- tried to pay out of an emptied wallet.
--
-- Idempotent (CREATE OR REPLACE). Applied BY HAND to the self-hosted stack; run it twice.

CREATE OR REPLACE FUNCTION public.game_wallet_accounting(p_game_slug text, p_network text)
 RETURNS TABLE(owed_to_winners_sun bigint, matches_in_flight integer, live_holds_sun bigint, rake_earned_sun bigint, rake_swept_sun bigint, stakes_collected_sun bigint, payouts_sent_sun bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH g AS (
    SELECT id FROM public.games WHERE slug = p_game_slug
  ),
  addr AS (
    SELECT address FROM public.platform_wallets
     WHERE role = p_game_slug || '_wallet' AND network = p_network AND is_active
     LIMIT 1
  )
  SELECT
    -- THE GATE. Two obligations, summed:
    --   (a) matches settled and not yet disbursed, at `stake − rake` — the pre-fee figure, so a change
    --       in the fee reserve can never make the sweep more generous;
    --   (b) tournament money booked as owed and not provably sent.
    (
      coalesce((SELECT sum(m.stake_sun - m.rake_sun) FROM public.game_matches m
                 WHERE m.game_id = (SELECT id FROM g) AND m.network::text = p_network
                   AND m.stake_sun > 0 AND m.settled_at IS NOT NULL AND m.disbursed_at IS NULL), 0)
      +
      coalesce((SELECT sum(l.amount_sun)
                  FROM public.game_ledger l
                  JOIN public.game_tournaments tn ON tn.id = l.tournament_id
                 WHERE tn.game_id = (SELECT id FROM g) AND l.network = p_network
                   AND l.kind IN ('tournament_prize','tournament_creator_fee','tournament_refund')
                   -- Not provably paid: no transaction at all, or one that has not completed. A row
                   -- whose transfer is still confirming is still owed.
                   AND NOT EXISTS (
                     SELECT 1 FROM public.transactions t
                      WHERE t.id = l.transaction_id AND t.status = 'completed'::public.tx_status
                   )), 0)
      +
      -- COLLECTED BUT NOT YET SETTLED - added 2026-08-01, after the first real paid entry showed the
      -- hole. The clause above only counts tournament money once it has been BOOKED OUT as a prize,
      -- a host fee or a refund. Between a buy-in confirming and its tournament settling nothing is
      -- booked - so the field's entry fees read as the platform's own, and with auto-sweep ON an
      -- 8 x 10 TRX field (80 TRX, over the 50 TRX threshold) the treasury would have swept the
      -- players' stakes to cold storage before a single prize was paid.
      --
      -- sum(entry) - sum(prize + host fee + rake + refund), floored at zero, PER TOURNAMENT.
      -- settle_game_tournament asserts those two sides are equal, so this term is the whole
      -- collected amount before settlement and exactly zero after it - at which point the clause
      -- above takes over and the rake, correctly, stays with the platform. They never overlap.
      coalesce((SELECT sum(GREATEST(0, per.collected - per.booked_out))
                  FROM (
                    SELECT coalesce(sum(l.amount_sun) FILTER (WHERE l.kind = 'tournament_entry'), 0) AS collected,
                           coalesce(sum(l.amount_sun) FILTER (WHERE l.kind IN
                             ('tournament_prize','tournament_creator_fee','tournament_rake','tournament_refund')), 0) AS booked_out
                      FROM public.game_ledger l
                      JOIN public.game_tournaments tn ON tn.id = l.tournament_id
                     WHERE tn.game_id = (SELECT id FROM g) AND l.network = p_network
                     GROUP BY l.tournament_id
                  ) per), 0)
    )::bigint,
    coalesce((SELECT count(*) FROM public.game_matches m
               WHERE m.game_id = (SELECT id FROM g) AND m.network::text = p_network
                 AND m.stake_sun > 0 AND m.settled_at IS NOT NULL AND m.disbursed_at IS NULL), 0)::integer,
    coalesce((SELECT sum(l.amount_sun) FROM public.game_ledger l
               JOIN public.game_matches m ON m.id = l.match_id
              WHERE m.game_id = (SELECT id FROM g) AND l.network = p_network
                AND l.kind = 'stake_lock' AND l.released_at IS NULL), 0)::bigint,
    -- Rake earned by this game's wallet, from matches AND tournaments.
    (
      coalesce((SELECT sum(l.amount_sun) FROM public.game_ledger l
                 JOIN public.game_matches m ON m.id = l.match_id
                WHERE m.game_id = (SELECT id FROM g) AND l.network = p_network
                  AND l.kind = 'rake'), 0)
      +
      coalesce((SELECT sum(l.amount_sun) FROM public.game_ledger l
                 JOIN public.game_tournaments tn ON tn.id = l.tournament_id
                WHERE tn.game_id = (SELECT id FROM g) AND l.network = p_network
                  AND l.kind = 'tournament_rake'), 0)
    )::bigint,
    -- Enum casts are schema-qualified because this function runs with an EMPTY search_path.
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.from_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'sweep'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint,
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.to_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'game_stake'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint,
    coalesce((SELECT sum(t.amount) FROM public.transactions t
              WHERE t.from_address = (SELECT address FROM addr) AND t.network = p_network
                AND t.type = 'game_payout'::public.tx_type AND t.status = 'completed'::public.tx_status), 0)::bigint;
$function$;
