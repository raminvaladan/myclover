import { createAdminClient } from '@/lib/supabase/admin'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'
import { getHostMetrics, type HostMetrics, type Pressure } from './host-metrics'
import { probeTiers, assembleServices, type ServiceStatus } from './service-health'

/**
 * MY CLOVER — admin "System Health" data loader.
 *
 * THREE sources, one snapshot, all of them local:
 *
 *  1. `public.admin_system_metrics()` — one SECURITY DEFINER RPC (service_role only) returning every
 *     Postgres-internal and operational figure in a single round trip: connections, cache hit ratio,
 *     throughput, biggest tables, pgmq queues, slow statements, unpaid prizes, pending withdrawals.
 *
 *  2. `lib/admin/host-metrics` — the BOX, read from its own `/proc`. CPU, memory, disks, network
 *     traffic, kernel pressure. See that file's header for why this replaced a remote feed.
 *
 *  3. `lib/admin/service-health` — is each tier answering, and how fast.
 *
 * 🩸 **The host source changed on 2026-08-04 and the reason matters.** Until then CPU / RAM / disk
 * came from Supabase Cloud's privileged Prometheus endpoint. We left that project on 2026-07-29, so
 * the call had been quietly failing ever since and the page rendered a permanent "Host metrics
 * unavailable" card — it was asking the wrong machine. Nothing here talks to Supabase Cloud now,
 * and nothing here should ever be made to again.
 *
 * Money amounts come back in "sun" (1e6 per coin) and are converted here.
 */

const SUN = 1_000_000
export const toUsdt = (sun: number | null | undefined) => Number(sun || 0) / SUN

export type { HostMetrics, ServiceStatus }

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

export interface HealthCheck {
  label: string
  status: Level
  detail: string
  /** Which section of the page this check is about — lets the UI group them. */
  group: 'host' | 'database' | 'services'
}
export interface Alert { level: AlertLevel; title: string; detail: string }

export interface SystemHealth {
  generatedAt: string
  overall: Level
  host: HostMetrics
  services: ServiceStatus[]
  db: DbSnapshot
  connPct: number
  checks: HealthCheck[]
  alerts: Alert[]
}

/* ──────────────────────── thresholds ────────────────────────
 * Every band in one place, because a threshold buried in a component is a threshold nobody can
 * find when it fires at the wrong time. `warn` is "look at this today", `crit` is "look now".
 */
export const BANDS = {
  cpu: { warn: 70, crit: 88 },
  load: { warn: 100, crit: 140 },      // % of core count
  memory: { warn: 85, crit: 93 },
  swap: { warn: 25, crit: 60 },
  disk: { warn: 80, crit: 90 },
  inodes: { warn: 80, crit: 90 },
  conn: { warn: 75, crit: 90 },
  // Pressure is a share of wall-clock time spent stalled. Memory pressure is graded hardest:
  // by the time it is measurable at all, something is already being reclaimed under duress.
  psiCpu: { warn: 20, crit: 50 },
  psiMem: { warn: 5, crit: 20 },
  psiIo: { warn: 20, crit: 50 },
} as const

const worst = (a: Level, b: Level): Level =>
  a === 'crit' || b === 'crit' ? 'crit' : a === 'warn' || b === 'warn' ? 'warn' : 'ok'

export const band = (v: number, b: { warn: number; crit: number }): Level =>
  v >= b.crit ? 'crit' : v >= b.warn ? 'warn' : 'ok'

/* ──────────────────────── health + alerts ──────────────────────── */

function buildChecks(db: DbSnapshot, host: HostMetrics, services: ServiceStatus[], connPct: number): HealthCheck[] {
  const c: HealthCheck[] = []
  const push = (group: HealthCheck['group'], label: string, status: Level, detail: string) =>
    c.push({ group, label, status, detail })

  /* ── the box ── */
  if (host.available) {
    push('host', 'CPU utilisation', band(host.cpu.busyPct, BANDS.cpu),
      `${host.cpu.busyPct}% busy across ${host.cpu.coreCount} cores · load ${host.cpu.load1.toFixed(2)}`)

    if (host.memory) {
      push('host', 'Memory headroom', band(host.memory.usedPct, BANDS.memory),
        `${host.memory.usedPct}% of ${humanBytes(host.memory.totalBytes)} in use · ${humanBytes(host.memory.availableBytes)} available`)
      if (host.memory.swap) {
        push('host', 'Swap', band(host.memory.swap.usedPct, BANDS.swap),
          `${host.memory.swap.usedPct}% of ${humanBytes(host.memory.swap.totalBytes)} used`)
      }
    }

    for (const d of host.disks) {
      push('host', `Disk ${d.mount}`, band(d.usedPct, BANDS.disk),
        `${d.usedPct}% of ${humanBytes(d.sizeBytes)} used · ${humanBytes(d.freeBytes)} free`)
      // A full inode table refuses writes on a disk that still reports free space — a failure
      // mode that looks impossible from a "% used" bar alone, so it gets its own check.
      if (d.inodes && d.inodes.usedPct >= BANDS.inodes.warn) {
        push('host', `Inodes ${d.mount}`, band(d.inodes.usedPct, BANDS.inodes),
          `${d.inodes.usedPct}% of ${humanCount(d.inodes.total)} inodes used`)
      }
    }

    const psi = (p: Pressure | null, label: string, b: { warn: number; crit: number }) => {
      if (!p) return
      push('host', label, band(p.some10, b),
        p.some10 === 0 ? 'nothing stalled in the last 10s' : `${p.some10}% of the last 10s stalled waiting`)
    }
    psi(host.pressure.cpu, 'CPU pressure', BANDS.psiCpu)
    psi(host.pressure.memory, 'Memory pressure', BANDS.psiMem)
    psi(host.pressure.io, 'I/O pressure', BANDS.psiIo)

    const nic = host.network.primary
    if (nic) {
      push('host', 'Network link', nic.operstate === 'up' ? 'ok' : 'crit',
        `${nic.name} ${nic.operstate ?? 'unknown'}${nic.speedMbit ? ` · ${humanBits(nic.speedMbit * 1e6)}` : ''} · ${humanRate(nic.rxRate + nic.txRate)} now`)
    }
  }

  /* ── the tiers ── */
  for (const s of services) {
    if (s.key === 'web') continue // a self-report cannot fail; it would always read OK
    push('services', s.name,
      s.state === 'up' ? 'ok' : s.state === 'unconfigured' ? 'ok' : 'crit',
      s.state === 'up'
        ? `responding${s.latencyMs != null ? ` in ${s.latencyMs}ms` : ''}`
        : s.error ?? s.state)
  }

  /* ── the database ── */
  const cache = db.throughput.cache_hit_ratio
  push('database', 'Cache hit ratio', cache >= 99 ? 'ok' : cache >= 95 ? 'warn' : 'crit',
    `${cache.toFixed(2)}% of reads served from memory`)
  push('database', 'Connection pool', band(connPct, BANDS.conn),
    `${db.connections.total} of ${db.connections.max} connections in use (${connPct}%)`)
  push('database', 'No long-running queries', band(db.longest_query_seconds, { warn: 30, crit: 120 }),
    db.longest_query_seconds > 0 ? `longest active query ${humanDuration(db.longest_query_seconds)}` : 'no slow queries running')
  push('database', 'No lock contention', db.blocked_queries > 0 ? 'warn' : 'ok',
    db.blocked_queries > 0 ? `${db.blocked_queries} query(ies) waiting on locks` : 'nothing blocked')
  push('database', 'Transaction errors', band(db.throughput.rollback_ratio, { warn: 5, crit: 15 }),
    `${db.throughput.rollback_ratio}% rollbacks · ${db.throughput.deadlocks} deadlocks (since start)`)

  return c
}

function buildAlerts(db: DbSnapshot, host: HostMetrics, services: ServiceStatus[], connPct: number): Alert[] {
  const a: Alert[] = []
  const op = db.operational

  /* ── a tier being down outranks everything else on the page ── */
  for (const s of services) {
    if (s.state === 'down') {
      a.push({ level: 'crit', title: `${s.name} is not responding`, detail: s.error ?? 'the probe failed' })
    }
  }

  /* ── the box ── */
  if (host.available) {
    if (host.memory && host.memory.usedPct >= BANDS.memory.crit) {
      a.push({
        level: 'crit',
        title: `Memory critically high (${host.memory.usedPct}%)`,
        // Said plainly because this box has no swap: there is no slow degradation to notice first.
        detail: host.memory.swap
          ? 'the machine is close to swapping'
          : 'there is no swap on this machine, so the kernel will kill a process rather than slow down',
      })
    }
    if (host.cpu.busyPct >= BANDS.cpu.crit) {
      a.push({ level: 'warn', title: `CPU at ${host.cpu.busyPct}%`, detail: `load ${host.cpu.load1.toFixed(2)} across ${host.cpu.coreCount} cores` })
    }
    if (host.pressure.memory && host.pressure.memory.some10 >= BANDS.psiMem.crit) {
      a.push({ level: 'crit', title: `Memory pressure ${host.pressure.memory.some10}%`, detail: 'work is stalling while the kernel reclaims memory' })
    }
    for (const d of host.disks) {
      if (d.usedPct >= BANDS.disk.crit) {
        a.push({ level: 'crit', title: `Disk ${d.mount} almost full (${d.usedPct}%)`, detail: `only ${humanBytes(d.freeBytes)} free` })
      }
      if (d.inodes && d.inodes.usedPct >= BANDS.inodes.crit) {
        a.push({ level: 'crit', title: `Inodes almost exhausted on ${d.mount} (${d.inodes.usedPct}%)`, detail: 'writes will fail even though the disk reports free space' })
      }
    }
    if (host.network.primary && host.network.primary.operstate && host.network.primary.operstate !== 'up') {
      a.push({ level: 'crit', title: `Network interface ${host.network.primary.name} is ${host.network.primary.operstate}`, detail: 'the box may be reachable only over another link' })
    }
  } else if (host.unavailableReason) {
    a.push({ level: 'info', title: 'Host metrics unavailable', detail: host.unavailableReason })
  }

  /* ── money and on-chain work ── */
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
  if (connPct >= BANDS.conn.crit)
    a.push({ level: 'crit', title: `Connection pool nearly exhausted (${connPct}%)`, detail: `${db.connections.total} of ${db.connections.max} connections used` })

  return a
}

/* ─────────────────────────── formatting ─────────────────────────── */

export function humanBytes(n: number): string {
  if (!n) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
  const v = n / Math.pow(1024, i)
  return `${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 })} ${u[i]}`
}

/** Bytes per second, for a live traffic rate. */
export function humanRate(bytesPerSec: number): string {
  return `${humanBytes(bytesPerSec)}/s`
}

/** Bits per second — link speeds are quoted in bits, and quoting them in bytes misleads by 8×. */
export function humanBits(bitsPerSec: number): string {
  const u = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps']
  if (!bitsPerSec) return '0 bps'
  const i = Math.min(u.length - 1, Math.floor(Math.log10(bitsPerSec) / 3))
  const v = bitsPerSec / Math.pow(1000, i)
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
  const client = createAdminClient()

  // All three are independent, so all three overlap. The ~260ms the host sampler spends waiting
  // between its two counter reads, and the ~340ms the wallet takes to read the chain head, are both
  // spent inside the database round trip rather than after it — so the page costs the slowest of
  // the three rather than their sum.
  const [{ data, error }, host, probes] = await Promise.all([
    client.rpc('admin_system_metrics'),
    getHostMetrics(),
    probeTiers(),
  ])
  if (error || !data) throw new Error(`admin_system_metrics failed: ${error?.message ?? 'no data'}`)

  const snap = data as unknown as DbSnapshot
  const connPct = snap.connections.max > 0 ? Math.round((snap.connections.total / snap.connections.max) * 100) : 0

  // The database row is built from the snapshot rather than probed: holding `snap` at all is proof
  // it answered, and a second round trip would only measure the same connection twice.
  const services = assembleServices({
    key: 'database',
    name: 'PostgreSQL',
    role: 'The self-hosted database on this box. It is reported from the snapshot this page is built on — holding that snapshot IS the proof it answered.',
    state: 'up',
    latencyMs: null,
    endpoint: null,
    facts: [
      { label: 'version', value: snap.postgres.version },
      { label: 'uptime', value: humanDuration(snap.postgres.uptime_seconds) },
      { label: 'size', value: humanBytes(snap.db_size_bytes) },
      { label: 'connections', value: `${snap.connections.total} / ${snap.connections.max}` },
    ],
    error: null,
  }, probes)

  const checks = buildChecks(snap, host, services, connPct)
  const alerts = buildAlerts(snap, host, services, connPct)
  // 'info' alerts are benign — only warn/crit escalate the headline status.
  const alertLevels: Level[] = alerts.map((a) => (a.level === 'info' ? 'ok' : a.level))
  const overall = [...checks.map((c) => c.status), ...alertLevels].reduce<Level>(worst, 'ok')

  return { generatedAt: snap.generated_at, overall, host, services, db: snap, connPct, checks, alerts }
}
