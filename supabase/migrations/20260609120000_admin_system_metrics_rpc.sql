-- MY CLOVER — admin System Health snapshot.
-- One-shot DB + operational health metrics for the /admin/monitoring page.
-- SECURITY DEFINER so it can read pg_stat_* / pgmq / pg_stat_statements across all
-- roles; locked down to service_role only (the app additionally gates with requireAdmin()).
CREATE OR REPLACE FUNCTION public.admin_system_metrics()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pgmq, extensions
AS $$
DECLARE
  v_conn        jsonb;
  v_by_client   jsonb;
  v_throughput  jsonb;
  v_schemas     jsonb;
  v_tables      jsonb;
  v_operational jsonb;
  v_queues      jsonb := '[]'::jsonb;
  v_top_queries jsonb := '[]'::jsonb;
  v_db_size     bigint;
  v_max_conn    int;
  v_started     timestamptz;
  v_version     text;
  v_longest     numeric;
  v_blocked     int;
BEGIN
  v_db_size  := pg_database_size(current_database());
  v_max_conn := current_setting('max_connections')::int;
  v_started  := pg_postmaster_start_time();
  v_version  := current_setting('server_version');

  -- live connection state
  SELECT jsonb_build_object(
           'total',      count(*),
           'active',     count(*) FILTER (WHERE state = 'active'),
           'idle',       count(*) FILTER (WHERE state = 'idle'),
           'idle_in_tx', count(*) FILTER (WHERE state = 'idle in transaction')
         )
    INTO v_conn
    FROM pg_stat_activity
   WHERE datname = current_database();

  -- longest-running *client* query (skip background/replication workers)
  SELECT coalesce(round(extract(epoch FROM max(now() - query_start))), 0)
    INTO v_longest
    FROM pg_stat_activity
   WHERE datname = current_database()
     AND state = 'active'
     AND backend_type = 'client backend'
     AND query NOT ILIKE '%admin_system_metrics%';

  SELECT count(*) INTO v_blocked
    FROM pg_stat_activity
   WHERE datname = current_database() AND wait_event_type = 'Lock';

  -- connections grouped by client application
  SELECT coalesce(jsonb_agg(jsonb_build_object('label', name, 'value', n) ORDER BY n DESC), '[]'::jsonb)
    INTO v_by_client
    FROM (
      SELECT coalesce(nullif(application_name, ''), '(unknown)') AS name, count(*) AS n
        FROM pg_stat_activity
       WHERE datname = current_database()
       GROUP BY 1 ORDER BY n DESC LIMIT 8
    ) s;

  -- cumulative throughput + cache efficiency
  SELECT jsonb_build_object(
           'cache_hit_ratio', CASE WHEN sum(blks_hit + blks_read) > 0
                                   THEN round(100.0 * sum(blks_hit) / sum(blks_hit + blks_read), 2) ELSE 100 END,
           'commits',        sum(xact_commit),
           'rollbacks',      sum(xact_rollback),
           'rollback_ratio', CASE WHEN sum(xact_commit + xact_rollback) > 0
                                   THEN round(100.0 * sum(xact_rollback) / sum(xact_commit + xact_rollback), 3) ELSE 0 END,
           'deadlocks',      sum(deadlocks),
           'temp_files',     sum(temp_files),
           'temp_bytes',     sum(temp_bytes),
           'tup_inserted',   sum(tup_inserted),
           'tup_updated',    sum(tup_updated),
           'tup_deleted',    sum(tup_deleted)
         )
    INTO v_throughput
    FROM pg_stat_database
   WHERE datname = current_database();

  -- storage by schema
  SELECT coalesce(jsonb_agg(x), '[]'::jsonb) INTO v_schemas FROM (
      SELECT jsonb_build_object(
               'schema', schemaname,
               'tables', count(*),
               'bytes',  sum(pg_total_relation_size(relid)),
               'rows',   sum(n_live_tup)
             ) AS x
        FROM pg_stat_user_tables
       GROUP BY schemaname
       ORDER BY sum(pg_total_relation_size(relid)) DESC LIMIT 8
  ) s;

  -- biggest tables
  SELECT coalesce(jsonb_agg(x), '[]'::jsonb) INTO v_tables FROM (
      SELECT jsonb_build_object(
               'schema',       schemaname,
               'name',         relname,
               'bytes',        pg_total_relation_size(relid),
               'live',         n_live_tup,
               'dead',         n_dead_tup,
               'dead_ratio',   CASE WHEN (n_live_tup + n_dead_tup) > 0
                                    THEN round(100.0 * n_dead_tup / (n_live_tup + n_dead_tup), 1) ELSE 0 END,
               'seq_scan',     coalesce(seq_scan, 0),
               'idx_scan',     coalesce(idx_scan, 0),
               'last_vacuum',  greatest(last_vacuum, last_autovacuum),
               'last_analyze', greatest(last_analyze, last_autoanalyze)
             ) AS x
        FROM pg_stat_user_tables
       ORDER BY pg_total_relation_size(relid) DESC LIMIT 12
  ) s;

  -- operational / money-critical health (statuses cast to text -> never enum-errors)
  SELECT jsonb_build_object(
           'pending_withdrawals',     (SELECT count(*)            FROM public.withdrawal_requests WHERE status::text NOT IN ('completed','failed','rejected','cancelled')),
           'pending_withdrawals_sun', (SELECT coalesce(sum(amount),0) FROM public.withdrawal_requests WHERE status::text NOT IN ('completed','failed','rejected','cancelled')),
           'unpaid_prizes',           (SELECT count(*)            FROM public.lottery_winners WHERE paid_at IS NULL AND coalesce(tx_hash,'') = '' AND coalesce(prize_amount,0) > 0),
           'unpaid_prizes_sun',       (SELECT coalesce(sum(prize_amount),0) FROM public.lottery_winners WHERE paid_at IS NULL AND coalesce(tx_hash,'') = '' AND coalesce(prize_amount,0) > 0),
           'failed_tx_24h',           (SELECT count(*) FROM public.transactions WHERE status::text = 'failed' AND created_at > now() - interval '24 hours'),
           'pending_tx',              (SELECT count(*) FROM public.transactions WHERE status::text IN ('pending','confirming')),
           'drawing_lotteries',       (SELECT count(*) FROM public.lotteries WHERE status::text = 'drawing'),
           'active_lotteries',        (SELECT count(*) FROM public.lotteries WHERE status::text = 'active')
         )
    INTO v_operational;

  -- pgmq on-chain queue(s) — optional, never fail the snapshot
  BEGIN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'name',           queue_name,
             'length',         queue_length,
             'total',          total_messages,
             'oldest_age_sec', oldest_msg_age_sec,
             'newest_age_sec', newest_msg_age_sec
           )), '[]'::jsonb)
      INTO v_queues
      FROM pgmq.metrics_all();
  EXCEPTION WHEN OTHERS THEN v_queues := '[]'::jsonb;
  END;

  -- slowest statements by cumulative time — optional
  BEGIN
    SELECT coalesce(jsonb_agg(x), '[]'::jsonb) INTO v_top_queries FROM (
        SELECT jsonb_build_object(
                 'query',    left(regexp_replace(query, '\s+', ' ', 'g'), 120),
                 'calls',    calls,
                 'total_ms', round(total_exec_time::numeric, 1),
                 'mean_ms',  round(mean_exec_time::numeric, 2)
               ) AS x
          FROM extensions.pg_stat_statements
         WHERE query !~* 'pg_stat_statements|admin_system_metrics'
         ORDER BY total_exec_time DESC LIMIT 8
    ) s;
  EXCEPTION WHEN OTHERS THEN v_top_queries := '[]'::jsonb;
  END;

  RETURN jsonb_build_object(
    'generated_at', now(),
    'postgres', jsonb_build_object(
      'version',        v_version,
      'started_at',     v_started,
      'uptime_seconds', round(extract(epoch FROM (now() - v_started)))
    ),
    'db_size_bytes',         v_db_size,
    'connections',           v_conn || jsonb_build_object('max', v_max_conn, 'by_client', v_by_client),
    'longest_query_seconds', v_longest,
    'blocked_queries',       v_blocked,
    'throughput',            v_throughput,
    'schemas',               v_schemas,
    'tables',                v_tables,
    'queues',                v_queues,
    'top_queries',           v_top_queries,
    'operational',           v_operational
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_system_metrics() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_system_metrics() FROM anon;
REVOKE ALL ON FUNCTION public.admin_system_metrics() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.admin_system_metrics() TO service_role;

COMMENT ON FUNCTION public.admin_system_metrics() IS
  'MY CLOVER admin: one-shot DB + operational health snapshot for /admin/monitoring. SECURITY DEFINER, service_role only (app also gates via requireAdmin).';
