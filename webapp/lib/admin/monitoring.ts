import { createAdminClient } from '@/lib/supabase/admin'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

/**
 * MY CLOVER — admin "System Health" data loader.
 *
 * SERVER-ONLY. Two data sources, combined into one snapshot:
 *
 *  1. public.admin_system_metrics()  — a single SECURITY DEFINER RPC (service_role only)
 *     that returns every Postgres-internal + operational figure in one round trip
 *     (connections, cache hit ratio, throughput, biggest tables, pgmq queues, slow
 *     queries, unpaid prizes / pending withdrawals, …).
 *
 *  2. Supabase metrics endpoint  — the project's Prometheus-compatible feed at
 *     `${SUPABASE_URL}/customer/v1/privileged/metrics`, authenticated with the
 *     service-role key. This is the ONLY place host CPU / RAM / disk live (Postgres
 *     itself cannot see them). It degrades gracefully: if the endpoint is slow or
 *     disabled the page still renders every DB metric, just without the host gauges.
 *
 * Money amounts come back in "sun" (1 USDT = 1e6 sun) and are converted here.
 */

const SUN = 1_000_000
export const toUsdt = (sun: number | null | undefined) => Number(sun || 0) / SUN

/* ──────────────────────────── types ──────────────────────────── */

export type Level = 'ok' | 'warn' | 'crit'
export type AlertLevel = 'crit' | 'warn' | 'info'

export interface DbSnapshot {
  generated_at: string
  postgres: { version: string; started_at: string; uptime_seconds: number }
  db_size_bytes: number
  connections: {
    total: number; active: number; idle: number; idle_in_tx: number; max: number
    by_client: { label: string; value: number }[]
  }
  longest_query_seconds: number
  blocked_queries: number
  throughput: {
    cache_hit_ratio: number; commits: number; rollbacks: number; rollback_ratio: number
    deadlocks: number; temp_files: number; temp_bytes: number
    tup_inserted: number; tup_updated: number; tup_deleted: number
  }
  schemas: { schema: string; tables: number; bytes: number; rows: number }[]
  tables: {
    schema: string; name: string; bytes: number; live: number; dead: number
    dead_ratio: number; seq_scan: number; idx_scan: number
    last_vacuum: string | null; last_analyze: string | null
  }[]
  queues: { name: string; length: number; total: number; oldest_age_sec: number | null; newest_age_sec: number | null }[]
  top_queries: { query: string; calls: number; total_ms: number; mean_ms: number }[]
  operational: {
    pending_withdrawals: number; pending_withdrawals_sun: number
    unpaid_prizes: number; unpaid_prizes_sun: number
    failed_tx_24h: number; pending_tx: number
    drawing_lotteries: number; active_lotteries: number
  }
}

export interface Disk { mount: string; sizeBytes: number; usedBytes: number; usedPct: number }
export interface HostMetrics {
  available: boolean
  cpu: { load1: number; load5: number; load15: number; cores: number | null; loadPct: number | null }
  memory: { totalBytes: number; usedBytes: number; usedPct: number } | null
  disks: Disk[]
}

export interface HealthCheck { label: string; status: Level; detail: string }
export interface Alert { level: AlertLevel; title: string; detail: string }

export interface SystemHealth {
  generatedAt: string
  overall: Level
  host: HostMetrics
  db: DbSnapshot
  connPct: number
  checks: HealthCheck[]
  alerts: Alert[]
}

/* ─────────────────────── Prometheus host feed ─────────────────────── */

/** First value of a single-series gauge (`name{…} 1.23` or `name 1.23`). */
function gauge(text: string, name: string): number | null {
  const m = text.match(new RegExp(`^${name}(?:\\{[^}]*\\})?\\s+([0-9eE.+-]+)`, 'm'))
  return m ? Number(m[1]) : null
}

/** Value of a labelled series whose label block contains `needle`. */
function gaugeWhere(text: string, name: string, needle: string): number | null {
  for (const line of text.split('\n')) {
    if (line.startsWith(name) && line.includes(needle)) {
      const m = line.match(/\}\s+([0-9eE.+-]+)\s*$/)
      if (m) return Number(m[1])
    }
  }
  return null
}

/** Count of series lines matching a label (used to count CPU cores via idle series). */
function countSeries(text: string, name: string, needle: string): number {
  let n = 0
  for (const line of text.split('\n')) if (line.startsWith(name) && line.includes(needle)) n++
  return n
}

const EMPTY_HOST: HostMetrics = {
  available: false,
  cpu: { load1: 0, load5: 0, load15: 0, cores: null, loadPct: null },
  memory: null,
  disks: [],
}

async function fetchHostMetrics(): Promise<HostMetrics> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !key) return EMPTY_HOST

  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 6000)
    const auth = Buffer.from(`service_role:${key}`).toString('base64')
    const res = await fetch(`${base}/customer/v1/privileged/metrics`, {
      headers: { Authorization: `Basic ${auth}` },
      signal: ctrl.signal,
      cache: 'no-store',
    })
    clearTimeout(timer)
    if (!res.ok) return EMPTY_HOST
    const text = await res.text()

    // CPU — load averages are instantaneous; cores via the per-cpu idle series.
    const load1 = gauge(text, 'node_load1') ?? 0
    const load5 = gauge(text, 'node_load5') ?? 0
    const load15 = gauge(text, 'node_load15') ?? 0
    const cores = countSeries(text, 'node_cpu_seconds_total', 'mode="idle"') || null
    const loadPct = cores ? Math.min(999, Math.round((load1 / cores) * 100)) : null

    // Memory — "used" excludes reclaimable cache (MemAvailable is the kernel estimate).
    const memTotal = gauge(text, 'node_memory_MemTotal_bytes')
    const memAvail = gauge(text, 'node_memory_MemAvailable_bytes')
    let memory: HostMetrics['memory'] = null
    if (memTotal && memAvail != null) {
      const usedBytes = Math.max(0, memTotal - memAvail)
      memory = { totalBytes: memTotal, usedBytes, usedPct: Math.round((usedBytes / memTotal) * 100) }
    }

    // Disks — surface the data volume first, then the root filesystem.
    const disks: Disk[] = []
    for (const mount of ['/data', '/']) {
      const size = gaugeWhere(text, 'node_filesystem_size_bytes', `mountpoint="${mount}"`)
      const avail = gaugeWhere(text, 'node_filesystem_avail_bytes', `mountpoint="${mount}"`)
      if (size && avail != null) {
        const usedBytes = Math.max(0, size - avail)
        disks.push({ mount, sizeBytes: size, usedBytes, usedPct: Math.round((usedBytes / size) * 100) })
      }
    }

    return { available: true, cpu: { load1, load5, load15, cores, loadPct }, memory, disks }
  } catch {
    return EMPTY_HOST
  }
}

/* ──────────────────────── health + alerts ──────────────────────── */

const worst = (a: Level, b: Level): Level =>
  a === 'crit' || b === 'crit' ? 'crit' : a === 'warn' || b === 'warn' ? 'warn' : 'ok'

const band = (v: number, warn: number, crit: number): Level => (v >= crit ? 'crit' : v >= warn ? 'warn' : 'ok')

function buildChecks(db: DbSnapshot, host: HostMetrics, connPct: number): HealthCheck[] {
  const c: HealthCheck[] = []

  c.push({
    label: 'Database online',
    status: 'ok',
    detail: `PostgreSQL ${db.postgres.version} · up ${humanDuration(db.postgres.uptime_seconds)}`,
  })

  const cache = db.throughput.cache_hit_ratio
  c.push({
    label: 'Cache hit ratio',
    status: cache >= 99 ? 'ok' : cache >= 95 ? 'warn' : 'crit',
    detail: `${cache.toFixed(2)}% of reads served from memory`,
  })

  c.push({
    label: 'Connection pool',
    status: band(connPct, 75, 90),
    detail: `${db.connections.total} of ${db.connections.max} connections in use (${connPct}%)`,
  })

  if (host.memory) {
    c.push({
      label: 'Memory headroom',
      status: band(host.memory.usedPct, 85, 93),
      detail: `${host.memory.usedPct}% of ${humanBytes(host.memory.totalBytes)} RAM in use`,
    })
  }
  const data = host.disks.find((d) => d.mount === '/data') ?? host.disks[0]
  if (data) {
    c.push({
      label: 'Disk space',
      status: band(data.usedPct, 80, 90),
      detail: `${data.usedPct}% of ${humanBytes(data.sizeBytes)} used on ${data.mount}`,
    })
  }
  if (host.cpu.loadPct != null) {
    c.push({
      label: 'CPU load',
      status: band(host.cpu.loadPct, 80, 110),
      detail: `load ${host.cpu.load1.toFixed(2)} over ${host.cpu.cores} core${host.cpu.cores === 1 ? '' : 's'} (${host.cpu.loadPct}%)`,
    })
  }

  c.push({
    label: 'No long-running queries',
    status: band(db.longest_query_seconds, 30, 120),
    detail: db.longest_query_seconds > 0 ? `longest active query ${humanDuration(db.longest_query_seconds)}` : 'no slow queries running',
  })

  c.push({
    label: 'No lock contention',
    status: db.blocked_queries > 0 ? 'warn' : 'ok',
    detail: db.blocked_queries > 0 ? `${db.blocked_queries} query(ies) waiting on locks` : 'nothing blocked',
  })

  c.push({
    label: 'Transaction errors',
    status: band(db.throughput.rollback_ratio, 5, 15),
    detail: `${db.throughput.rollback_ratio}% rollbacks · ${db.throughput.deadlocks} deadlocks (since start)`,
  })

  return c
}

function buildAlerts(db: DbSnapshot, host: HostMetrics, connPct: number): Alert[] {
  const a: Alert[] = []
  const op = db.operational

  if (op.pending_withdrawals > 0)
    a.push({ level: 'warn', title: `${op.pending_withdrawals} withdrawal${op.pending_withdrawals === 1 ? '' : 's'} awaiting processing`, detail: `${toUsdt(op.pending_withdrawals_sun).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${PLATFORM_NATIVE_SYMBOL} queued to send` })

  if (op.unpaid_prizes > 0)
    a.push({ level: 'warn', title: `${op.unpaid_prizes} prize${op.unpaid_prizes === 1 ? '' : 's'} awaiting payout`, detail: `${toUsdt(op.unpaid_prizes_sun).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${PLATFORM_NATIVE_SYMBOL} owed to winners` })

  if (op.failed_tx_24h > 0)
    a.push({ level: 'warn', title: `${op.failed_tx_24h} failed transaction${op.failed_tx_24h === 1 ? '' : 's'} in the last 24h`, detail: 'review the transactions log for on-chain failures' })

  if (op.pending_tx > 0)
    a.push({ level: 'info', title: `${op.pending_tx} transaction${op.pending_tx === 1 ? '' : 's'} settling on-chain`, detail: 'pending / confirming — normal unless it stays stuck' })

  for (const q of db.queues) {
    const oldest = q.oldest_age_sec ?? 0
    if (oldest > 300)
      a.push({ level: 'warn', title: `On-chain queue "${q.name}" is backing up`, detail: `${q.length} message(s) waiting · oldest ${humanDuration(oldest)} old` })
    else if (q.length > 0)
      a.push({ level: 'info', title: `${q.length} on-chain op${q.length === 1 ? '' : 's'} queued`, detail: `queue "${q.name}" is draining normally` })
  }

  if (db.blocked_queries > 0)
    a.push({ level: 'warn', title: `${db.blocked_queries} query(ies) blocked on locks`, detail: 'a transaction may be holding a lock too long' })

  if (host.memory && host.memory.usedPct >= 93)
    a.push({ level: 'crit', title: `Memory critically high (${host.memory.usedPct}%)`, detail: 'the database may be close to swapping or OOM' })
  const data = host.disks.find((d) => d.mount === '/data')
  if (data && data.usedPct >= 90)
    a.push({ level: 'crit', title: `Disk almost full (${data.usedPct}%)`, detail: `only ${humanBytes(data.sizeBytes - data.usedBytes)} free on ${data.mount}` })
  if (connPct >= 90)
    a.push({ level: 'crit', title: `Connection pool nearly exhausted (${connPct}%)`, detail: `${db.connections.total} of ${db.connections.max} connections used` })

  return a
}

/* ─────────────────────────── formatting ─────────────────────────── */

export function humanBytes(n: number): string {
  if (!n) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
  const v = n / Math.pow(1024, i)
  return `${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 })} ${u[i]}`
}

export function humanDuration(sec: number): string {
  sec = Math.max(0, Math.round(sec))
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  const d = Math.floor(h / 24)
  return `${d}d ${h % 24}h`
}

export function humanCount(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toLocaleString('en-US')
}

/* ───────────────────────────── loader ───────────────────────────── */

export async function getSystemHealth(): Promise<SystemHealth> {
  const db = createAdminClient()

  const [{ data, error }, host] = await Promise.all([
    db.rpc('admin_system_metrics'),
    fetchHostMetrics(),
  ])
  if (error || !data) throw new Error(`admin_system_metrics failed: ${error?.message ?? 'no data'}`)

  const snap = data as unknown as DbSnapshot
  const connPct = snap.connections.max > 0 ? Math.round((snap.connections.total / snap.connections.max) * 100) : 0

  const checks = buildChecks(snap, host, connPct)
  const alerts = buildAlerts(snap, host, connPct)
  // 'info' alerts are benign — only warn/crit escalate the headline status.
  const alertLevels: Level[] = alerts.map((a) => (a.level === 'info' ? 'ok' : a.level))
  const overall = [...checks.map((c) => c.status), ...alertLevels].reduce<Level>(worst, 'ok')

  return { generatedAt: snap.generated_at, overall, host, db: snap, connPct, checks, alerts }
}
