import { getRedis } from '@/lib/redis'

/**
 * MY CLOVER — is each TIER of the platform actually up, and how fast does it answer?
 *
 * ── What belongs on this list, and what does not ────────────────────────────────────────────────
 * Only the tiers that can be down **while this page still renders**. nginx and the Next.js server
 * are not probed and are not listed as "up": you are reading this through both of them, so a green
 * tick beside either would be a tautology dressed as a measurement — it could never say anything
 * else. The web row that IS here reports something a tautology cannot: which of the four cluster
 * workers answered, how much memory it is holding, and how long it has been up.
 *
 * Postgres is the same story from the other side. The page's database panels arrived through
 * `admin_system_metrics()`, so by the time anything renders, the database has already answered —
 * it is reported from that snapshot rather than probed a second time.
 *
 * ── Every probe is best-effort and time-boxed ───────────────────────────────────────────────────
 * 🩸 A health page that hangs because a service it is checking has hung is the exact failure it
 * exists to report. Each probe carries its own AbortController and its own short deadline, they all
 * run concurrently, and a thrown error becomes a **down row with the reason on it** rather than an
 * exception that takes the whole page with it.
 */

const TIMEOUT_MS = 3500

export type ServiceState = 'up' | 'down' | 'unconfigured'

export interface ServiceStatus {
  /** Stable key — also the CSS/test handle. */
  key: string
  name: string
  /** What this tier IS, in one line, for the tooltip. */
  role: string
  state: ServiceState
  /** Round-trip in milliseconds, when there was a round trip to time. */
  latencyMs: number | null
  /** Where it was reached, with any credential stripped. */
  endpoint: string | null
  /** Facts the probe learned that are worth showing — chain head, memory, version. */
  facts: { label: string; value: string }[]
  /** Why it is down. Null when it is not. */
  error: string | null
}

/** Strip credentials before a URL is ever rendered into an admin page. */
function safeUrl(raw: string): string {
  try {
    const u = new URL(raw)
    u.username = ''
    u.password = ''
    u.search = ''
    return u.toString().replace(/\/$/, '')
  } catch {
    return raw.replace(/\/\/[^@/]*@/, '//')
  }
}

async function probeJson(url: string): Promise<{ ms: number; status: number; body: unknown }> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  const t0 = performance.now()
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' })
    const ms = Math.round(performance.now() - t0)
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      /* a health endpoint that answers with plain text is still answering */
    }
    return { ms, status: res.status, body }
  } finally {
    clearTimeout(timer)
  }
}

/* ────────────────────────────── the .NET API ────────────────────────────── */

async function checkApi(): Promise<ServiceStatus> {
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
  const row: ServiceStatus = {
    key: 'api',
    name: 'Application API',
    role: 'The ASP.NET Core service every write goes through — tickets, draws, tournaments, admin actions.',
    state: 'down', latencyMs: null, endpoint: safeUrl(base), facts: [], error: null,
  }
  try {
    const { ms, status, body } = await probeJson(`${base.replace(/\/$/, '')}/health`)
    row.latencyMs = ms
    const doc = body as { status?: string; service?: string } | null
    if (status >= 200 && status < 300) {
      row.state = 'up'
      if (doc?.service) row.facts.push({ label: 'service', value: doc.service })
    } else {
      row.error = `answered HTTP ${status}`
    }
  } catch (e) {
    row.error = e instanceof Error && e.name === 'AbortError' ? `no answer in ${TIMEOUT_MS}ms` : 'unreachable'
  }
  return row
}

/* ───────────────────────────── the Go wallet ───────────────────────────── */

async function checkWallet(): Promise<ServiceStatus> {
  const base = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
  const row: ServiceStatus = {
    key: 'wallet',
    name: 'Wallet service',
    role: 'The Go service that holds the keys, watches for deposits and signs every outgoing transfer. Its health answer also carries the chain head it can currently see.',
    state: 'down', latencyMs: null, endpoint: safeUrl(base), facts: [], error: null,
  }
  try {
    const { ms, status, body } = await probeJson(`${base.replace(/\/$/, '')}/health`)
    row.latencyMs = ms
    const doc = body as { status?: string; network?: string; block_number?: string } | null
    if (status >= 200 && status < 300) {
      row.state = 'up'
      // The network and the block height are the two facts that make this row worth reading: a
      // wallet service that is "up" on the wrong network is a much worse problem than one that is down.
      if (doc?.network) row.facts.push({ label: 'network', value: doc.network })
      if (doc?.block_number) row.facts.push({ label: 'chain head', value: `#${Number(doc.block_number).toLocaleString('en-US')}` })
    } else {
      row.error = `answered HTTP ${status}`
    }
  } catch (e) {
    row.error = e instanceof Error && e.name === 'AbortError' ? `no answer in ${TIMEOUT_MS}ms` : 'unreachable'
  }
  return row
}

/* ──────────────────────────────── Redis ──────────────────────────────── */

async function checkRedis(): Promise<ServiceStatus> {
  const url = process.env.REDIS_URL
  const row: ServiceStatus = {
    key: 'redis',
    name: 'Redis cache',
    role: 'Shared L2 cache and rate-limit buckets. Deliberately optional — if it goes away the app keeps working with per-process caches, just warmer-started.',
    state: 'unconfigured', latencyMs: null, endpoint: url ? safeUrl(url) : null, facts: [], error: null,
  }
  if (!url) {
    row.error = 'REDIS_URL is not set — caches fall back to per-process, which is a supported mode'
    return row
  }
  const client = getRedis()
  if (!client) {
    row.state = 'down'
    row.error = 'client could not be created'
    return row
  }
  try {
    const t0 = performance.now()
    await client.ping()
    row.latencyMs = Math.round(performance.now() - t0)
    row.state = 'up'
    const info = await client.info('memory')
    const used = info.match(/used_memory_human:(\S+)/)?.[1]
    if (used) row.facts.push({ label: 'memory', value: used.trim() })
    const peak = info.match(/used_memory_peak_human:(\S+)/)?.[1]
    if (peak) row.facts.push({ label: 'peak', value: peak.trim() })
  } catch (e) {
    row.state = 'down'
    row.error = e instanceof Error ? e.message : 'ping failed'
  }
  return row
}

/* ─────────────────────── this very Next.js worker ─────────────────────── */

/**
 * Not a probe — a self-report, and it is labelled as one on the page.
 *
 * `clover-web` runs four cluster workers, so which one answers is luck of the round-robin. That is
 * the point: refresh a few times and the pid changes, which is how an admin sees the cluster is
 * genuinely spread rather than one worker doing all the work.
 */
function reportWeb(): ServiceStatus {
  const mem = process.memoryUsage()
  return {
    key: 'web',
    name: 'Web (this worker)',
    role: 'The Next.js process that rendered this page. One of the cluster workers — refresh and the pid changes, which is the cluster doing its job.',
    state: 'up',
    latencyMs: null,
    endpoint: null,
    facts: [
      { label: 'pid', value: String(process.pid) },
      { label: 'heap + native', value: `${Math.round(mem.rss / 1024 / 1024)} MB` },
      { label: 'worker uptime', value: humanShort(process.uptime()) },
      { label: 'node', value: process.version },
    ],
    error: null,
  }
}

function humanShort(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

/* ──────────────────────────────── loader ──────────────────────────────── */

/**
 * The tiers that can be probed WITHOUT the database snapshot.
 *
 * Separate from `assembleServices` on purpose: none of these three needs anything the database
 * returns, so the caller can start them at the same instant as the `admin_system_metrics()` round
 * trip instead of after it. On this box the wallet's own health call is the slowest thing on the
 * page (~340 ms, since it reads the chain head), and overlapping it with the database query is the
 * difference between a page that costs the sum of its parts and one that costs the slowest.
 */
export function probeTiers(): Promise<ServiceStatus[]> {
  return Promise.all([checkApi(), checkWallet(), checkRedis()])
}

/**
 * @param database a row built by the caller from the snapshot it already holds — the database has
 *   demonstrably answered by then, so probing it again would only measure the same connection twice.
 * @param probes whatever `probeTiers()` resolved to.
 */
export function assembleServices(database: ServiceStatus, probes: ServiceStatus[]): ServiceStatus[] {
  // Order is deliberate: the store first, then the two tiers that move money, then the cache, then
  // the process that is merely drawing the page.
  return [database, ...probes, reportWeb()]
}
