-- MY CLOVER — Admin Alerts subsystem.
--
-- A dedicated, system-generated alert feed for ADMINS (distinct from the user-facing
-- `notifications` table). Treasury/health/on-chain conditions raise alerts here with a
-- severity, a lifecycle (open → acknowledged → resolved) and a dedup_key that COALESCES
-- a recurring condition into one row (occurrences++) instead of spamming a new row every
-- scheduler tick. Conditions that clear are auto-resolved.
--
-- Writers: NestJS backend (service_role) + Go wallet service (service_role via REST RPC).
-- Readers: admin browser (RLS) for the realtime badge + /admin/alerts page; admin Server
-- Actions read/ack/resolve with the service-role client (consistent with the rest of the
-- admin panel). Money/host details still live on /admin/monitoring; this feed PERSISTS and
-- PUSHES the things an admin must not miss.

/* ───────────────────────────── table ───────────────────────────── */

CREATE TABLE IF NOT EXISTS public.admin_alerts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  level           text NOT NULL CHECK (level IN ('info','warn','crit')),
  category        text NOT NULL,                       -- health | gas | treasury | withdrawal | payout | onchain | network | security
  dedup_key       text,                                -- coalesce a recurring condition into one open row
  title           text NOT NULL,
  detail          text,
  data            jsonb NOT NULL DEFAULT '{}'::jsonb,
  source          text NOT NULL DEFAULT 'system',      -- scheduler | wallet-service | draw | treasury | manual
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  occurrences     integer NOT NULL DEFAULT 1,
  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  resolved_at     timestamptz,
  resolved_by     uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.admin_alerts IS
  'MY CLOVER admin alert feed (system-generated). Severity + open/acknowledged/resolved lifecycle + dedup_key coalescing. Written by backend + Go wallet service (service_role); read by admins.';

-- active-feed query (open/acknowledged, worst first)
CREATE INDEX IF NOT EXISTS idx_admin_alerts_status_level
  ON public.admin_alerts (status, level, last_seen_at DESC);
-- history view
CREATE INDEX IF NOT EXISTS idx_admin_alerts_created
  ON public.admin_alerts (created_at DESC);
-- one live row per condition: prevents duplicate open/acknowledged rows for the same key
CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_alerts_active_key
  ON public.admin_alerts (dedup_key)
  WHERE status <> 'resolved' AND dedup_key IS NOT NULL;

/* ──────────────────────── raise (coalescing) ──────────────────────── */

-- Raise an alert, or refresh the existing non-resolved one with the same dedup_key.
-- Returns the alert id. Safe under concurrency (unique_violation falls back to refresh).
CREATE OR REPLACE FUNCTION public.raise_admin_alert(
  p_level     text,
  p_category  text,
  p_title     text,
  p_detail    text  DEFAULT NULL,
  p_data      jsonb DEFAULT '{}'::jsonb,
  p_dedup_key text  DEFAULT NULL,
  p_source    text  DEFAULT 'system'
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id  uuid;
  v_lvl text := CASE WHEN p_level IN ('info','warn','crit') THEN p_level ELSE 'warn' END;
BEGIN
  -- refresh an existing non-resolved alert with the same key (no new row, no spam)
  IF p_dedup_key IS NOT NULL THEN
    UPDATE public.admin_alerts
       SET level        = v_lvl,
           title        = p_title,
           detail       = p_detail,
           data         = COALESCE(p_data, '{}'::jsonb),
           category     = p_category,
           occurrences  = occurrences + 1,
           last_seen_at = now()
     WHERE dedup_key = p_dedup_key AND status <> 'resolved'
     RETURNING id INTO v_id;
    IF FOUND THEN
      RETURN v_id;
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.admin_alerts (level, category, dedup_key, title, detail, data, source)
    VALUES (v_lvl, p_category, p_dedup_key, p_title, p_detail, COALESCE(p_data, '{}'::jsonb), p_source)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    -- another session inserted the same key first — refresh that row instead
    UPDATE public.admin_alerts
       SET level = v_lvl, title = p_title, detail = p_detail,
           data = COALESCE(p_data, '{}'::jsonb), category = p_category,
           occurrences = occurrences + 1, last_seen_at = now()
     WHERE dedup_key = p_dedup_key AND status <> 'resolved'
     RETURNING id INTO v_id;
  END;

  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.raise_admin_alert(text,text,text,text,jsonb,text,text) IS
  'Raise/refresh an admin alert (coalesced by dedup_key while non-resolved). service_role only.';

/* ───────────────── resolve (condition cleared) ───────────────── */

-- Auto-resolve every non-resolved alert with this dedup_key (system-driven recovery).
CREATE OR REPLACE FUNCTION public.resolve_admin_alert(p_dedup_key text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_count integer;
BEGIN
  UPDATE public.admin_alerts
     SET status = 'resolved', resolved_at = now()
   WHERE dedup_key = p_dedup_key AND status <> 'resolved';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.resolve_admin_alert(text) IS
  'Resolve all non-resolved admin alerts for a dedup_key (condition cleared). service_role only.';

/* ───────────── periodic DB-derived health checks ───────────── */

-- Runs the operational/health checks that are derivable purely from the DB and
-- raises/auto-resolves alerts accordingly. Host CPU/RAM/disk are NOT visible here
-- (they live on /admin/monitoring); gas + treasury balance checks need the Go wallet
-- service and are driven from the NestJS backend. Call this every few minutes.
CREATE OR REPLACE FUNCTION public.admin_run_alert_checks()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pgmq
AS $$
DECLARE
  v_pending_wd     int;
  v_pending_wd_sun bigint;
  v_oldest_wd_sec  numeric;
  v_unpaid         int;
  v_unpaid_sun     bigint;
  v_failed_24h     int;
  v_conn_total     int;
  v_conn_max       int;
  v_conn_pct       int;
  v_blocked        int;
  v_raised         int := 0;
  q                record;
  v_backlog_keys   text[] := '{}';
BEGIN
  -- ── withdrawals awaiting processing (alert only once they've aged) ──
  SELECT count(*), COALESCE(sum(amount), 0),
         COALESCE(round(extract(epoch FROM max(now() - created_at))), 0)
    INTO v_pending_wd, v_pending_wd_sun, v_oldest_wd_sec
    FROM public.withdrawal_requests
   WHERE status::text NOT IN ('completed','failed','rejected','cancelled');

  IF v_pending_wd > 0 AND v_oldest_wd_sec >= 600 THEN
    PERFORM public.raise_admin_alert(
      CASE WHEN v_oldest_wd_sec >= 3600 THEN 'crit' ELSE 'warn' END,
      'withdrawal',
      v_pending_wd || ' withdrawal' || CASE WHEN v_pending_wd = 1 THEN '' ELSE 's' END || ' awaiting processing',
      round(v_pending_wd_sun / 1e6, 2) || ' USDT queued · oldest ' || (v_oldest_wd_sec / 60)::int || 'm old',
      jsonb_build_object('count', v_pending_wd, 'total_sun', v_pending_wd_sun, 'oldest_sec', v_oldest_wd_sec),
      'withdrawals_pending', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('withdrawals_pending');
  END IF;

  -- ── prizes owed to winners but not yet paid out ──
  SELECT count(*), COALESCE(sum(prize_amount), 0)
    INTO v_unpaid, v_unpaid_sun
    FROM public.lottery_winners
   WHERE paid_at IS NULL AND COALESCE(tx_hash, '') = '' AND COALESCE(prize_amount, 0) > 0;

  IF v_unpaid > 0 THEN
    PERFORM public.raise_admin_alert('warn', 'payout',
      v_unpaid || ' prize' || CASE WHEN v_unpaid = 1 THEN '' ELSE 's' END || ' awaiting payout',
      round(v_unpaid_sun / 1e6, 2) || ' USDT owed to winners — check gas / retry the draw',
      jsonb_build_object('count', v_unpaid, 'total_sun', v_unpaid_sun),
      'prizes_unpaid', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('prizes_unpaid');
  END IF;

  -- ── failed transactions in the last 24h (spike detector; individual critical
  --     failures get an immediate event-driven alert from the backend / Go service) ──
  SELECT count(*) INTO v_failed_24h
    FROM public.transactions
   WHERE status::text = 'failed' AND created_at > now() - interval '24 hours';

  IF v_failed_24h >= 3 THEN
    PERFORM public.raise_admin_alert('warn', 'onchain',
      v_failed_24h || ' failed transactions in the last 24h',
      'Repeated on-chain failures — review the transactions log.',
      jsonb_build_object('count', v_failed_24h),
      'failed_tx_24h', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('failed_tx_24h');
  END IF;

  -- ── connection pool pressure ──
  SELECT count(*) INTO v_conn_total FROM pg_stat_activity WHERE datname = current_database();
  v_conn_max := current_setting('max_connections')::int;
  v_conn_pct := CASE WHEN v_conn_max > 0 THEN round(100.0 * v_conn_total / v_conn_max) ELSE 0 END;

  IF v_conn_pct >= 90 THEN
    PERFORM public.raise_admin_alert('crit', 'health',
      'Connection pool nearly exhausted (' || v_conn_pct || '%)',
      v_conn_total || ' of ' || v_conn_max || ' connections in use',
      jsonb_build_object('total', v_conn_total, 'max', v_conn_max, 'pct', v_conn_pct),
      'conn_pool', 'scheduler');
    v_raised := v_raised + 1;
  ELSIF v_conn_pct >= 75 THEN
    PERFORM public.raise_admin_alert('warn', 'health',
      'Connection pool high (' || v_conn_pct || '%)',
      v_conn_total || ' of ' || v_conn_max || ' connections in use',
      jsonb_build_object('total', v_conn_total, 'max', v_conn_max, 'pct', v_conn_pct),
      'conn_pool', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('conn_pool');
  END IF;

  -- ── lock contention ──
  SELECT count(*) INTO v_blocked
    FROM pg_stat_activity
   WHERE datname = current_database() AND wait_event_type = 'Lock';

  IF v_blocked > 0 THEN
    PERFORM public.raise_admin_alert('warn', 'health',
      v_blocked || ' query(ies) blocked on locks',
      'A transaction may be holding a lock too long.',
      jsonb_build_object('blocked', v_blocked),
      'db_locks', 'scheduler');
    v_raised := v_raised + 1;
  ELSE
    PERFORM public.resolve_admin_alert('db_locks');
  END IF;

  -- ── on-chain queue backlog (pgmq) — optional, never fail the run ──
  BEGIN
    FOR q IN SELECT queue_name, queue_length, oldest_msg_age_sec FROM pgmq.metrics_all() LOOP
      IF COALESCE(q.oldest_msg_age_sec, 0) > 300 THEN
        PERFORM public.raise_admin_alert('warn', 'onchain',
          'On-chain queue "' || q.queue_name || '" is backing up',
          q.queue_length || ' message(s) waiting · oldest ' || (q.oldest_msg_age_sec / 60)::int || 'm old',
          jsonb_build_object('queue', q.queue_name, 'length', q.queue_length, 'oldest_sec', q.oldest_msg_age_sec),
          'queue_backlog_' || q.queue_name, 'scheduler');
        v_raised := v_raised + 1;
        v_backlog_keys := array_append(v_backlog_keys, 'queue_backlog_' || q.queue_name);
      END IF;
    END LOOP;
    -- resolve backlog alerts for queues that have since drained
    UPDATE public.admin_alerts
       SET status = 'resolved', resolved_at = now()
     WHERE status <> 'resolved'
       AND dedup_key LIKE 'queue_backlog_%'
       AND NOT (dedup_key = ANY (v_backlog_keys));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object('generated_at', now(), 'raised_or_refreshed', v_raised);
END;
$$;

COMMENT ON FUNCTION public.admin_run_alert_checks() IS
  'MY CLOVER admin: periodic DB-derived health checks → raise/auto-resolve admin_alerts. service_role only; gas/treasury/host checks are driven elsewhere.';

/* ─────────────────────────── grants ─────────────────────────── */

REVOKE ALL ON FUNCTION public.raise_admin_alert(text,text,text,text,jsonb,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_admin_alert(text)                              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_run_alert_checks()                               FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.raise_admin_alert(text,text,text,text,jsonb,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_admin_alert(text)                              TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_run_alert_checks()                               TO service_role;

/* ──────────────────────────── RLS ──────────────────────────── */

ALTER TABLE public.admin_alerts ENABLE ROW LEVEL SECURITY;

-- writes happen with the service-role key (backend, Go, admin Server Actions) which
-- bypasses RLS. The only RLS-gated access is the admin BROWSER reading the feed for the
-- realtime badge + /admin/alerts page.
GRANT SELECT ON public.admin_alerts TO authenticated;
GRANT ALL    ON public.admin_alerts TO service_role;

DROP POLICY IF EXISTS admin_alerts_admin_read ON public.admin_alerts;
CREATE POLICY admin_alerts_admin_read ON public.admin_alerts
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'admin'));

/* ───────────────────────── realtime ───────────────────────── */

-- mirror `notifications`: stream INSERT/UPDATE so the admin UI updates live
ALTER PUBLICATION supabase_realtime ADD TABLE public.admin_alerts;
