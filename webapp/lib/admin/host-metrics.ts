import { readFile, statfs } from 'node:fs/promises'
import os from 'node:os'

/**
 * MY CLOVER — what the BOX is doing, read from the box itself.
 *
 * ── Why this file exists ────────────────────────────────────────────────────────────────────────
 * System Health used to get CPU / RAM / disk from Supabase Cloud's Prometheus feed at
 * `${SUPABASE_URL}/customer/v1/privileged/metrics`. That endpoint belonged to the managed project we
 * left on 2026-07-29, so since the self-host migration the page has rendered a permanent
 * "Host metrics unavailable" card: it was asking a landlord about a house we no longer rent.
 *
 * The replacement is not another endpoint. **The webapp runs ON the machine it is reporting on** —
 * pm2 `clover-web` at `/home/clover/lottery-app/webapp` — so the kernel's own `/proc` is a local
 * file read, with no credential, no network hop and nothing to be down. Every figure below was
 * confirmed readable as the unprivileged `clover` user before this file was written.
 *
 * ── Two samples, in one request ─────────────────────────────────────────────────────────────────
 * 🩸 `/proc/stat` and `/proc/net/dev` are **counters since boot**, not rates. A single read can only
 * say "33 million jiffies of CPU have been used since 22 July", which is not a number anybody can
 * act on. So a rate needs two reads and the gap between them.
 *
 * The gap is taken INSIDE one request (`SAMPLE_MS` apart) rather than by remembering the previous
 * render, and that is deliberate: `clover-web` runs **four cluster workers**, so consecutive
 * refreshes land on different processes. A remembered baseline would be a different worker's
 * baseline — sometimes seconds old, sometimes minutes, sometimes absent — and the CPU number would
 * jump around for reasons that have nothing to do with the CPU. One request, one interval, one
 * honest answer, at the cost of ~{SAMPLE_MS} ms on an admin page that refreshes every 20 s.
 *
 * ── Never throws, and says so when it cannot answer ─────────────────────────────────────────────
 * Windows has no `/proc` — Ramin develops on Windows — so a dev machine gets `available: false` and
 * the page renders every database panel as usual. A thrown error here would blank an admin's only
 * view of the platform, which is exactly when they need it most.
 */

/** How far apart the two counter reads are taken. Long enough to be stable, short enough to not be felt. */
const SAMPLE_MS = 260

/* ──────────────────────────────── types ──────────────────────────────── */

export interface CpuCore { n: number; busyPct: number }

export interface CpuMetrics {
  /** Real utilisation over the sample window — NOT load average. 0–100. */
  busyPct: number
  /** Per-core utilisation over the same window, in core order. */
  cores: CpuCore[]
  coreCount: number
  /** e.g. "Intel(R) Xeon(R) CPU E5-1650 v4 @ 3.60GHz" */
  model: string | null
  load1: number
  load5: number
  load15: number
  /** load1 expressed against the core count: 100 = every core exactly busy. */
  loadPct: number
  /** How the sampled window was spent, as percentages of total. */
  breakdown: { user: number; system: number; iowait: number; steal: number; idle: number }
}

export interface MemoryMetrics {
  totalBytes: number
  /** total − MemAvailable: what is genuinely spoken for, excluding reclaimable cache. */
  usedBytes: number
  availableBytes: number
  freeBytes: number
  buffersBytes: number
  cachedBytes: number
  usedPct: number
  /** Null when the kernel has no swap configured at all — which is a fact worth showing, not a gap. */
  swap: { totalBytes: number; usedBytes: number; usedPct: number } | null
}

export interface DiskMetrics {
  mount: string
  device: string
  fstype: string
  sizeBytes: number
  usedBytes: number
  freeBytes: number
  usedPct: number
  /** A filesystem can be 20% full and still refuse writes because it ran out of inodes. */
  inodes: { total: number; used: number; usedPct: number } | null
}

export interface NetInterface {
  name: string
  /** A real NIC, as opposed to loopback or a container bridge/veth. */
  physical: boolean
  rxBytes: number
  txBytes: number
  /** Bytes per second over the sample window. */
  rxRate: number
  txRate: number
  /** Link speed in Mbit/s, when the kernel exposes one. */
  speedMbit: number | null
  operstate: string | null
}

export interface NetworkMetrics {
  interfaces: NetInterface[]
  /** The interface the internet actually arrives on — the busiest physical one. */
  primary: NetInterface | null
  totalRxBytes: number
  totalTxBytes: number
  rxRate: number
  txRate: number
}

/** Kernel pressure-stall: the share of the last N seconds in which work was STALLED waiting. */
export interface Pressure { some10: number; some60: number; some300: number; full10: number }

export interface HostMetrics {
  available: boolean
  /** Why the numbers are missing, when they are. Shown to the admin rather than swallowed. */
  unavailableReason: string | null
  hostname: string
  kernel: string
  /** Seconds since the machine booted — the BOX's uptime, not Postgres's. */
  uptimeSeconds: number
  cpu: CpuMetrics
  memory: MemoryMetrics | null
  disks: DiskMetrics[]
  network: NetworkMetrics
  pressure: { cpu: Pressure | null; memory: Pressure | null; io: Pressure | null }
  /** Open file descriptors and sockets — the limits a busy box hits before it runs out of RAM. */
  files: { openFds: number; maxFds: number | null } | null
  sockets: { used: number; tcpInUse: number; tcpOrphan: number; tcpTimeWait: number } | null
  processCount: number | null
}

/* ──────────────────────────── tiny helpers ──────────────────────────── */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** A missing or unreadable /proc file must never be an exception — it is an absent metric. */
async function read(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0)

export const EMPTY_HOST: HostMetrics = {
  available: false,
  unavailableReason: null,
  hostname: '',
  kernel: '',
  uptimeSeconds: 0,
  cpu: {
    busyPct: 0, cores: [], coreCount: 0, model: null,
    load1: 0, load5: 0, load15: 0, loadPct: 0,
    breakdown: { user: 0, system: 0, iowait: 0, steal: 0, idle: 0 },
  },
  memory: null,
  disks: [],
  network: { interfaces: [], primary: null, totalRxBytes: 0, totalTxBytes: 0, rxRate: 0, txRate: 0 },
  pressure: { cpu: null, memory: null, io: null },
  files: null,
  sockets: null,
  processCount: null,
}

/* ───────────────────────────────── CPU ───────────────────────────────── */

/**
 * One `cpu…` line of /proc/stat, in jiffies since boot.
 *
 * 🩸 `idle` is `idle + iowait`, both of them. A core waiting on the disk is NOT doing work, and
 * counting iowait as busy is how a monitoring page reports 40% CPU on an idle machine that happens
 * to be reading a lot — the single most common way this metric is written wrong.
 */
interface CpuSample { total: number; idle: number; user: number; system: number; iowait: number; steal: number }

function parseCpuLine(line: string): CpuSample | null {
  const f = line.trim().split(/\s+/).slice(1).map(Number)
  if (f.length < 8 || f.some((n) => !Number.isFinite(n))) return null
  const [user, nice, system, idle, iowait, irq, softirq, steal] = f
  return {
    total: user + nice + system + idle + iowait + irq + softirq + steal,
    idle: idle + iowait,
    user: user + nice,
    system: system + irq + softirq,
    iowait,
    steal,
  }
}

function parseStat(text: string): { all: CpuSample | null; cores: CpuSample[] } {
  const cores: CpuSample[] = []
  let all: CpuSample | null = null
  for (const line of text.split('\n')) {
    if (!line.startsWith('cpu')) break // the cpu lines are first; stop as soon as they end
    const s = parseCpuLine(line)
    if (!s) continue
    if (line.startsWith('cpu ')) all = s
    else cores.push(s)
  }
  return { all, cores }
}

const busyOf = (a: CpuSample, b: CpuSample) => {
  const dt = b.total - a.total
  return dt > 0 ? Math.max(0, Math.min(100, Math.round(((dt - (b.idle - a.idle)) / dt) * 1000) / 10)) : 0
}

/* ──────────────────────────────── memory ──────────────────────────────── */

function parseMeminfo(text: string): MemoryMetrics | null {
  const kv = new Map<string, number>()
  for (const line of text.split('\n')) {
    const m = line.match(/^(\w+):\s+(\d+)\s*kB/)
    if (m) kv.set(m[1], Number(m[2]) * 1024)
  }
  const total = kv.get('MemTotal')
  if (!total) return null
  // MemAvailable is the kernel's OWN estimate of what a new workload could claim without swapping.
  // It is not `free` — page cache is mostly reclaimable, so "free" alone reads as a false alarm.
  const available = kv.get('MemAvailable') ?? kv.get('MemFree') ?? 0
  const used = Math.max(0, total - available)
  const swapTotal = kv.get('SwapTotal') ?? 0
  const swapFree = kv.get('SwapFree') ?? 0
  return {
    totalBytes: total,
    usedBytes: used,
    availableBytes: available,
    freeBytes: kv.get('MemFree') ?? 0,
    buffersBytes: kv.get('Buffers') ?? 0,
    cachedBytes: kv.get('Cached') ?? 0,
    usedPct: pct(used, total),
    swap: swapTotal > 0
      ? { totalBytes: swapTotal, usedBytes: swapTotal - swapFree, usedPct: pct(swapTotal - swapFree, swapTotal) }
      : null,
  }
}

/* ───────────────────────────────── disks ───────────────────────────────── */

/** Filesystems a human owns. Everything else in /proc/mounts is kernel bookkeeping or a container overlay. */
const REAL_FS = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'f2fs', 'vfat', 'ufs', 'jfs'])

async function readDisks(mountsText: string): Promise<DiskMetrics[]> {
  const seen = new Set<string>()
  const wanted: { device: string; mount: string; fstype: string }[] = []
  for (const line of mountsText.split('\n')) {
    const [device, mountRaw, fstype] = line.split(/\s+/)
    if (!device || !mountRaw || !REAL_FS.has(fstype)) continue
    // /proc/mounts octal-escapes spaces and friends; a mount point is a path, so decode it.
    const mount = mountRaw.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)))
    if (seen.has(mount)) continue
    seen.add(mount)
    wanted.push({ device, mount, fstype })
  }

  const out = await Promise.all(wanted.map(async (w): Promise<DiskMetrics | null> => {
    try {
      const s = await statfs(w.mount)
      const bsize = Number(s.bsize)
      const size = Number(s.blocks) * bsize
      if (!size) return null
      /*
       * 🩸 THESE THREE LINES ARE `df`'s ARITHMETIC, DELIBERATELY, AND THE FIRST VERSION WAS NOT.
       *
       * ext4 reserves ~5% of a filesystem for root. That gives three different numbers to choose
       * between, and the choice is not cosmetic:
       *   · `bfree`  — blocks nobody has written to, reserve included
       *   · `bavail` — what an unprivileged process can actually claim; the reserve is NOT here
       *   · the gap between them — ~7.8 GB on this box, neither used nor usable
       *
       * The original computed `used = size − bavail`, which quietly counts the reserve as occupied
       * and reported **23.8%** on a root filesystem that `df -h` calls **21%**. Measured, not
       * guessed: blocks 40806957, bfree 32764915, bavail 31090480 at 4 KiB.
       *
       * A monitoring page that disagrees with `df` is a monitoring page nobody believes — and the
       * admin is right not to, because `df` is the tool they will check it against. So: `used` is
       * what is genuinely written (`blocks − bfree`), `free` is what can genuinely be claimed
       * (`bavail`), and the percentage is `used / (used + free)` exactly as df computes Use%.
       *
       * ⚠️ Therefore `used + free` is deliberately LESS than `size` — the difference is the reserve.
       * That is not a rounding bug; df behaves the same way, and the page never adds the two.
       */
      const used = Math.max(0, (Number(s.blocks) - Number(s.bfree)) * bsize)
      const free = Number(s.bavail) * bsize
      const files = Number(s.files)
      const ffree = Number(s.ffree)
      return {
        mount: w.mount,
        device: w.device,
        fstype: w.fstype,
        sizeBytes: size,
        usedBytes: used,
        freeBytes: free,
        // df's Use%: measured against what is addressable, not against the raw size.
        usedPct: pct(used, used + free),
        inodes: files > 0 ? { total: files, used: files - ffree, usedPct: pct(files - ffree, files) } : null,
      }
    } catch {
      return null // a mount that vanished between reading /proc/mounts and asking about it
    }
  }))

  // Largest first: the data volume is the one that matters, and it is the big one.
  return out.filter((d): d is DiskMetrics => d !== null).sort((a, b) => b.sizeBytes - a.sizeBytes)
}

/* ──────────────────────────────── network ──────────────────────────────── */

/**
 * Loopback is app-to-app chatter, `veth*`/`br-*`/`docker*` are the self-hosted Supabase containers
 * talking to each other, and every byte on them is ALSO counted on the interface it really came in
 * on. Summing all of them would report several times the traffic the box actually moved.
 */
const isPhysical = (name: string) =>
  !/^(lo|veth|br-|docker|virbr|tun|tap|wg|kube|cni|flannel|dummy)/.test(name)

function parseNetDev(text: string): Map<string, { rx: number; tx: number }> {
  const out = new Map<string, { rx: number; tx: number }>()
  for (const line of text.split('\n')) {
    const i = line.indexOf(':')
    if (i < 0) continue
    const name = line.slice(0, i).trim()
    const f = line.slice(i + 1).trim().split(/\s+/).map(Number)
    if (f.length < 16 || !name) continue
    out.set(name, { rx: f[0], tx: f[8] }) // receive bytes, transmit bytes
  }
  return out
}

/* ──────────────────────────────── pressure ──────────────────────────────── */

/**
 * PSI, the honest answer to "is this machine actually suffering?".
 *
 * Load average counts things that WANT to run; pressure measures time in which work was genuinely
 * stalled waiting for a resource. A box can carry a load of 8 with zero pressure (nothing waited)
 * and one of 1 with painful pressure (everything waited). `some` = at least one task stalled;
 * `full` = every task stalled, which on the CPU line is always 0 by definition.
 */
function parsePressure(text: string | null): Pressure | null {
  if (!text) return null
  const grab = (prefix: string, key: string) => {
    const line = text.split('\n').find((l) => l.startsWith(prefix))
    const m = line?.match(new RegExp(`${key}=([0-9.]+)`))
    return m ? Number(m[1]) : null
  }
  const some10 = grab('some', 'avg10')
  if (some10 == null) return null
  return {
    some10,
    some60: grab('some', 'avg60') ?? 0,
    some300: grab('some', 'avg300') ?? 0,
    full10: grab('full', 'avg10') ?? 0,
  }
}

/* ───────────────────────────────── loader ───────────────────────────────── */

export async function getHostMetrics(): Promise<HostMetrics> {
  if (process.platform !== 'linux') {
    return { ...EMPTY_HOST, unavailableReason: `this instance runs on ${process.platform}, which has no /proc` }
  }

  try {
    // ── first sample of the two counter files, plus everything that needs only one read ──
    const [stat1, net1, meminfo, mounts, uptime, cpuinfo, psiCpu, psiMem, psiIo, fileNr, sockstat] =
      await Promise.all([
        read('/proc/stat'), read('/proc/net/dev'), read('/proc/meminfo'), read('/proc/mounts'),
        read('/proc/uptime'), read('/proc/cpuinfo'),
        read('/proc/pressure/cpu'), read('/proc/pressure/memory'), read('/proc/pressure/io'),
        read('/proc/sys/fs/file-nr'), read('/proc/net/sockstat'),
      ])

    if (!stat1 || !meminfo) {
      return { ...EMPTY_HOST, unavailableReason: '/proc/stat or /proc/meminfo could not be read' }
    }

    await sleep(SAMPLE_MS)
    const [stat2, net2] = await Promise.all([read('/proc/stat'), read('/proc/net/dev')])

    /* ── CPU ── */
    const a = parseStat(stat1)
    const b = parseStat(stat2 ?? stat1)
    let cpu = EMPTY_HOST.cpu
    if (a.all && b.all) {
      const dt = b.all.total - a.all.total
      const share = (x: number) => (dt > 0 ? Math.round((x / dt) * 1000) / 10 : 0)
      cpu = {
        busyPct: busyOf(a.all, b.all),
        cores: a.cores.map((c, i) => ({ n: i, busyPct: b.cores[i] ? busyOf(c, b.cores[i]) : 0 })),
        coreCount: a.cores.length || os.cpus().length,
        model: cpuinfo?.match(/^model name\s*:\s*(.+)$/m)?.[1]?.trim() ?? null,
        load1: 0, load5: 0, load15: 0, loadPct: 0,
        breakdown: {
          user: share(b.all.user - a.all.user),
          system: share(b.all.system - a.all.system),
          iowait: share(b.all.iowait - a.all.iowait),
          steal: share(b.all.steal - a.all.steal),
          idle: share(b.all.idle - a.all.idle),
        },
      }
    }
    const [l1, l5, l15] = os.loadavg()
    const coreCount = cpu.coreCount || os.cpus().length || 1
    cpu = { ...cpu, load1: l1, load5: l5, load15: l15, loadPct: Math.round((l1 / coreCount) * 100) }

    /* ── network ── */
    const s1 = parseNetDev(net1 ?? '')
    const s2 = parseNetDev(net2 ?? net1 ?? '')
    const secs = SAMPLE_MS / 1000
    const interfaces: NetInterface[] = []
    for (const [name, cur] of s2) {
      const prev = s1.get(name)
      const phys = isPhysical(name)
      const [speed, state] = phys
        ? await Promise.all([read(`/sys/class/net/${name}/speed`), read(`/sys/class/net/${name}/operstate`)])
        : [null, null]
      interfaces.push({
        name,
        physical: phys,
        rxBytes: cur.rx,
        txBytes: cur.tx,
        // A counter that went backwards means it wrapped or the interface was reset — report 0
        // rather than a wildly negative rate.
        rxRate: prev && cur.rx >= prev.rx ? Math.round((cur.rx - prev.rx) / secs) : 0,
        txRate: prev && cur.tx >= prev.tx ? Math.round((cur.tx - prev.tx) / secs) : 0,
        speedMbit: speed && Number(speed.trim()) > 0 ? Number(speed.trim()) : null,
        operstate: state?.trim() ?? null,
      })
    }
    const phys = interfaces.filter((i) => i.physical)
    const primary = phys.slice().sort((x, y) => y.rxBytes + y.txBytes - (x.rxBytes + x.txBytes))[0] ?? null
    const network: NetworkMetrics = {
      interfaces: interfaces.sort((x, y) => Number(y.physical) - Number(x.physical) || y.rxBytes - x.rxBytes),
      primary,
      totalRxBytes: phys.reduce((s, i) => s + i.rxBytes, 0),
      totalTxBytes: phys.reduce((s, i) => s + i.txBytes, 0),
      rxRate: phys.reduce((s, i) => s + i.rxRate, 0),
      txRate: phys.reduce((s, i) => s + i.txRate, 0),
    }

    /* ── the single-read facts ── */
    const fdMatch = fileNr?.trim().split(/\s+/).map(Number)
    const sockUsed = sockstat?.match(/^sockets: used (\d+)/m)?.[1]
    const tcp = sockstat?.match(/^TCP: inuse (\d+) orphan (\d+) tw (\d+)/m)

    return {
      available: true,
      unavailableReason: null,
      hostname: os.hostname(),
      kernel: os.release(),
      uptimeSeconds: Number(uptime?.trim().split(/\s+/)[0] ?? os.uptime()),
      cpu,
      memory: parseMeminfo(meminfo),
      disks: await readDisks(mounts ?? ''),
      network,
      pressure: { cpu: parsePressure(psiCpu), memory: parsePressure(psiMem), io: parsePressure(psiIo) },
      files: fdMatch && fdMatch.length >= 3
        // The third field is the system-wide maximum; modern kernels park it at 2^63-1, which is
        // "no limit" rather than a ceiling worth drawing a bar against.
        ? { openFds: fdMatch[0], maxFds: fdMatch[2] > 0 && fdMatch[2] < 2 ** 40 ? fdMatch[2] : null }
        : null,
      sockets: sockUsed
        ? {
            used: Number(sockUsed),
            tcpInUse: tcp ? Number(tcp[1]) : 0,
            tcpOrphan: tcp ? Number(tcp[2]) : 0,
            tcpTimeWait: tcp ? Number(tcp[3]) : 0,
          }
        : null,
      processCount: null, // filled by the caller only if it is cheap to know; /proc scans are not
    }
  } catch (e) {
    return { ...EMPTY_HOST, unavailableReason: e instanceof Error ? e.message : 'unknown error reading /proc' }
  }
}
