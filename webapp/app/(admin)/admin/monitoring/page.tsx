import {
  getSystemHealth, humanBytes, humanDuration, humanCount, humanRate, humanBits, band, BANDS,
  type Level, type ServiceStatus, type HealthCheck,
} from '@/lib/admin/monitoring'
import type { Pressure } from '@/lib/admin/host-metrics'
import { requireCapability } from '@/lib/admin/guard'
import { Kpi, Breakdown, num, ago } from '../ui'
import { Tip, SectionHead } from '../Tip'
import Refresher from './Refresher'

export const dynamic = 'force-dynamic'

/**
 * /admin/monitoring — System Health.
 *
 * ── Redesigned 2026-08-04, and the reason is not cosmetic ───────────────────────────────────────
 * The page was built against Supabase Cloud. Its host gauges read a Prometheus endpoint that
 * belonged to the managed project, so from the day we self-hosted (2026-07-29) the top-right card
 * has read "Host metrics unavailable" and an admin has had no way at all to see CPU, memory, disk
 * or traffic on the machine they now own. Everything host-side is read from the box's own `/proc`
 * now — see `lib/admin/host-metrics.ts`.
 *
 * ── The shape of the page follows the question being asked ──────────────────────────────────────
 * Three bands, in the order an admin actually triages: **the machine** (is the hardware coping),
 * **the tiers** (is each service answering), **the database** (is the store healthy). The old page
 * interleaved all three, so "21 MB on disk" — a database figure — sat where a reader looking for
 * free disk space would find it, which is the sort of layout that gets a number acted on wrongly.
 *
 * ── Every non-obvious number carries a tooltip ──────────────────────────────────────────────────
 * Not decoration. `Memory pressure 0.00` means nothing to somebody who has not read the kernel
 * docs, and an unexplained number gets ignored, which is worse than not printing it. See `../Tip`.
 */

/* ── hand-built line icons, matching the rest of the admin panel ── */
const svg = (children: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IC = {
  db: svg(<><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" /><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" /></>),
  clock: svg(<><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15 14" /></>),
  pulse: svg(<><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></>),
  swap: svg(<><polyline points="17 1 21 5 17 9" /><path d="M3 11V9a4 4 0 0 1 4-4h14" /><polyline points="7 23 3 19 7 15" /><path d="M21 13v2a4 4 0 0 1-4 4H3" /></>),
  cpu: svg(<><rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" /><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" /></>),
  ram: svg(<><path d="M3 19v-3a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3" /><path d="M3 11V8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3" /><path d="M7 19v2M12 19v2M17 19v2" /></>),
  disk: svg(<><rect x="2" y="4" width="20" height="16" rx="2" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="1" /></>),
  net: svg(<><path d="M5 12.55a11 11 0 0 1 14 0M1.42 9a16 16 0 0 1 21.16 0M8.53 16.11a6 6 0 0 1 6.95 0" /><line x1="12" y1="20" x2="12.01" y2="20" /></>),
  server: svg(<><rect x="2" y="2" width="20" height="8" rx="2" /><rect x="2" y="14" width="20" height="8" rx="2" /><line x1="6" y1="6" x2="6.01" y2="6" /><line x1="6" y1="18" x2="6.01" y2="18" /></>),
  gauge: svg(<><path d="M12 21a9 9 0 1 0-9-9" /><path d="m12 12 5-3" /><circle cx="12" cy="12" r="1.5" /></>),
  ok: svg(<><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>),
  warn: svg(<><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></>),
  crit: svg(<><circle cx="12" cy="12" r="10" /><line x1="15" y1="9" x2="9" y2="15" /><line x1="9" y1="9" x2="15" y2="15" /></>),
  queue: svg(<><rect x="3" y="4" width="18" height="4" rx="1" /><rect x="3" y="10" width="18" height="4" rx="1" /><rect x="3" y="16" width="18" height="4" rx="1" /></>),
}

const fmtMs = (ms: number) => (ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`)

const HERO = {
  ok: { icon: IC.ok, title: 'All systems healthy' },
  warn: { icon: IC.warn, title: 'Attention needed' },
  crit: { icon: IC.crit, title: 'Critical issue detected' },
}

export default async function MonitoringPage() {
  // AD1: this page reports the box's own CPU, memory, disk and service topology — infrastructure
  // detail an admin without system.monitoring was never meant to read.
  await requireCapability('system.monitoring')
  const h = await getSystemHealth()
  const { db, host, services } = h
  const t = db.throughput
  const mem = host.memory
  const nic = host.network.primary
  const rootDisk = host.disks[0] ?? null

  const passing = h.checks.filter((c) => c.status === 'ok').length
  const totalRows = db.schemas.reduce((s, x) => s + Number(x.rows || 0), 0)
  const downCount = services.filter((s) => s.state === 'down').length

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>System Health</h1>
          <p>Live machine, service and database health — read from this server, refreshed automatically.</p>
        </div>
        <Refresher generatedAt={h.generatedAt} />
      </header>

      {/* ── overall status + what machine this actually is ── */}
      <div className={`mon-hero lvl-${h.overall}`}>
        <div className="mon-hero-ic">{HERO[h.overall].icon}</div>
        <div className="mon-hero-txt">
          <h2>{HERO[h.overall].title}</h2>
          <p>
            {passing}/{h.checks.length} checks passing
            {downCount > 0 && <> · <b className="mon-bad">{downCount} tier{downCount === 1 ? '' : 's'} down</b></>}
            {h.alerts.length > 0 ? ` · ${h.alerts.length} item${h.alerts.length === 1 ? '' : 's'} need a look` : ' · nothing needs attention'}
          </p>
        </div>
        {host.available && (
          <div className="mon-hero-id">
            <div className="mon-hero-id-row"><span>Host</span><b>{host.hostname}</b></div>
            <div className="mon-hero-id-row"><span>Kernel</span><b>Linux {host.kernel}</b></div>
            <div className="mon-hero-id-row"><span>CPU</span><b>{host.cpu.coreCount} cores</b></div>
            <div className="mon-hero-id-row"><span>Booted</span><b>{humanDuration(host.uptimeSeconds)} ago</b></div>
          </div>
        )}
      </div>

      {/* ── alerts ── */}
      {h.alerts.length > 0 && (
        <section className="adm-alerts">
          {h.alerts.map((a, i) => (
            <div key={i} className={`adm-alert ${a.level === 'info' ? 'info' : 'warn'}`}>
              <span className="ic">{a.level === 'crit' ? '⛔' : a.level === 'info' ? 'ℹ️' : '⚠️'}</span>
              <div><b>{a.title}</b> — {a.detail}</div>
            </div>
          ))}
        </section>
      )}

      {/* ══════════════════════ THE MACHINE ══════════════════════ */}
      <SectionHead
        title="The machine"
        sub={host.available
          ? `${host.cpu.model ?? 'this server'} · read from /proc on ${host.hostname}`
          : 'host metrics are not available on this instance'}
      />

      {host.available ? (
        <>
          <section className="mon-tiles">
            <Tile
              level={band(host.cpu.busyPct, BANDS.cpu)}
              icon={IC.cpu}
              label="CPU"
              tip={<Tip title="CPU utilisation"
                body="The share of every core's time actually spent working, measured over a short sample taken while this page loaded — not the load average."
                note={`Healthy below ${BANDS.cpu.warn}%. Time spent waiting on disk is counted as idle, because a core waiting is not a core working.`} />}
              ring={{ pct: host.cpu.busyPct, big: host.cpu.busyPct.toFixed(1), unit: '%' }}
              sub={`load ${host.cpu.load1.toFixed(2)} · ${host.cpu.coreCount} cores`}
            />
            <Tile
              level={mem ? band(mem.usedPct, BANDS.memory) : 'ok'}
              icon={IC.ram}
              label="Memory"
              tip={<Tip title="Memory in use"
                body="Total RAM minus what the kernel says a new workload could claim. Page cache is not counted as used — it is given back the moment anything needs it."
                note={mem?.swap
                  ? `Healthy below ${BANDS.memory.warn}%.`
                  : `Healthy below ${BANDS.memory.warn}%. This machine has no swap, so there is no slow degradation before the kernel starts killing processes.`} />}
              ring={{ pct: mem?.usedPct ?? 0, big: (mem?.usedPct ?? 0).toFixed(1), unit: '%' }}
              sub={mem ? `${humanBytes(mem.usedBytes)} of ${humanBytes(mem.totalBytes)}` : '—'}
            />
            <Tile
              level={rootDisk ? band(rootDisk.usedPct, BANDS.disk) : 'ok'}
              icon={IC.disk}
              label="Storage"
              tip={<Tip title="Disk in use"
                body={`Space used on ${rootDisk?.mount ?? 'the main filesystem'}, counting the reserve the filesystem keeps for root as unavailable — which is what an application actually experiences.`}
                note={`Healthy below ${BANDS.disk.warn}%. Every mounted filesystem is listed in Storage below, with its inode usage.`} />}
              ring={{ pct: rootDisk?.usedPct ?? 0, big: (rootDisk?.usedPct ?? 0).toFixed(1), unit: '%' }}
              sub={rootDisk ? `${humanBytes(rootDisk.freeBytes)} free of ${humanBytes(rootDisk.sizeBytes)}` : '—'}
            />
            <NetTile nic={nic} rxRate={host.network.rxRate} txRate={host.network.txRate}
                     rxTotal={host.network.totalRxBytes} txTotal={host.network.totalTxBytes} />
          </section>

          <section className="adm-grid">
            {/* ── CPU detail ── */}
            <div className="adm-panel">
              <div className="adm-panel-h">
                <h3>Processor
                  <Tip title="Per-core utilisation"
                    body="Each core's own busy share over the same sample. One core pinned while the rest idle is a single-threaded bottleneck; all of them level is genuine load."
                    note="Bars are ordered by core number, not by value, so a core that is always hot keeps the same position." />
                </h3>
                <span>{host.cpu.busyPct.toFixed(1)}% overall</span>
              </div>

              <div className="mon-cores">
                {host.cpu.cores.map((c) => (
                  <div key={c.n} className={`mon-core lvl-${band(c.busyPct, BANDS.cpu)}`} title={`core ${c.n} · ${c.busyPct.toFixed(1)}%`}>
                    <div className="mon-core-track"><div className="mon-core-fill" style={{ height: `${Math.max(2, c.busyPct)}%` }} /></div>
                    <span>{c.n}</span>
                  </div>
                ))}
              </div>

              <div className="mon-split">
                <SplitBar segments={[
                  { key: 'user', label: 'User', pct: host.cpu.breakdown.user, tone: 'a' },
                  { key: 'system', label: 'System', pct: host.cpu.breakdown.system, tone: 'b' },
                  { key: 'iowait', label: 'I/O wait', pct: host.cpu.breakdown.iowait, tone: 'c' },
                  { key: 'steal', label: 'Steal', pct: host.cpu.breakdown.steal, tone: 'd' },
                ]} />
              </div>

              <div className="mon-facts">
                <Fact k="Load 1m" v={host.cpu.load1.toFixed(2)} level={band(host.cpu.loadPct, BANDS.load)}
                  tip={<Tip title="Load average"
                    body="How many tasks were runnable or waiting on disk, averaged over 1, 5 and 15 minutes. It counts demand, not speed."
                    note={`On ${host.cpu.coreCount} cores, ${host.cpu.coreCount}.00 means fully committed. Right now that is ${host.cpu.loadPct}% of capacity.`} />} />
                <Fact k="Load 5m" v={host.cpu.load5.toFixed(2)} />
                <Fact k="Load 15m" v={host.cpu.load15.toFixed(2)} />
                <Fact k="Idle" v={`${host.cpu.breakdown.idle.toFixed(1)}%`} />
              </div>
            </div>

            {/* ── memory detail ── */}
            <div className="adm-panel">
              <div className="adm-panel-h">
                <h3>Memory
                  <Tip title="How the RAM is spent"
                    body="Used is what processes hold. Cache and buffers are file data the kernel is keeping around because the RAM was free anyway — it is handed back on demand and is not a shortage."
                    note="A machine showing almost no free memory but a large cache is a healthy machine, not a full one." />
                </h3>
                <span>{mem ? `${humanBytes(mem.totalBytes)} total` : '—'}</span>
              </div>

              {mem ? (
                <>
                  <SplitBar big segments={[
                    { key: 'used', label: 'Used', pct: (mem.usedBytes / mem.totalBytes) * 100, tone: 'a', value: humanBytes(mem.usedBytes) },
                    { key: 'buffers', label: 'Buffers', pct: (mem.buffersBytes / mem.totalBytes) * 100, tone: 'b', value: humanBytes(mem.buffersBytes) },
                    { key: 'cached', label: 'Cache', pct: (mem.cachedBytes / mem.totalBytes) * 100, tone: 'c', value: humanBytes(mem.cachedBytes) },
                    { key: 'free', label: 'Free', pct: (mem.freeBytes / mem.totalBytes) * 100, tone: 'e', value: humanBytes(mem.freeBytes) },
                  ]} />

                  <div className="mon-facts">
                    <Fact k="Available" v={humanBytes(mem.availableBytes)}
                      tip={<Tip title="Available"
                        body="The kernel's own estimate of how much a new process could claim right now without pushing anything to swap."
                        note="This is the number to watch — not “free”, which excludes reclaimable cache and always looks alarming." />} />
                    <Fact k="Used" v={`${mem.usedPct}%`} level={band(mem.usedPct, BANDS.memory)} />
                    {mem.swap ? (
                      <Fact k="Swap" v={`${mem.swap.usedPct}% of ${humanBytes(mem.swap.totalBytes)}`} level={band(mem.swap.usedPct, BANDS.swap)} />
                    ) : (
                      <Fact k="Swap" v="none"
                        tip={<Tip title="No swap configured"
                          body="This machine has no swap file or partition, so memory pressure has no slow phase: the kernel goes from coping to killing a process."
                          note="Deliberate on a database host — swapping Postgres is usually worse than failing fast — but it makes the memory ceiling a hard one." />} />
                    )}
                    <Fact k="Cache + buffers" v={humanBytes(mem.cachedBytes + mem.buffersBytes)} />
                  </div>
                </>
              ) : (
                <div className="adm-empty">/proc/meminfo could not be read</div>
              )}
            </div>
          </section>

          <section className="adm-grid">
            {/* ── storage ── */}
            <div className="adm-panel">
              <div className="adm-panel-h">
                <h3>Storage
                  <Tip title="Mounted filesystems"
                    body="Every real filesystem on the box, largest first. Container overlays and kernel pseudo-filesystems are left out — they are not space anybody can free."
                    note="Inodes are counted separately: a filesystem can refuse writes at 20% full if it has run out of them." />
                </h3>
                <span>{host.disks.length} mounted</span>
              </div>
              {host.disks.length === 0 ? (
                <div className="adm-empty">No filesystems reported</div>
              ) : (
                <div className="mon-meters">
                  {host.disks.map((d) => (
                    <div key={d.mount}>
                      <Meter
                        label={<>{d.mount} <span className="mon-tag">{d.fstype}</span></>}
                        level={band(d.usedPct, BANDS.disk)}
                        pct={d.usedPct}
                        left={`${humanBytes(d.usedBytes)} used · ${humanBytes(d.freeBytes)} free`}
                        right={humanBytes(d.sizeBytes)}
                      />
                      {d.inodes && (
                        <div className={`mon-inode lvl-${band(d.inodes.usedPct, BANDS.inodes)}`}>
                          <span>inodes</span>
                          <div className="mon-inode-track"><div className="mon-inode-fill" style={{ width: `${Math.max(1, d.inodes.usedPct)}%` }} /></div>
                          <b>{d.inodes.usedPct}%</b>
                          <i>{humanCount(d.inodes.used)} of {humanCount(d.inodes.total)}</i>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ── network ── */}
            <div className="adm-panel">
              <div className="adm-panel-h">
                <h3>Network traffic
                  <Tip title="Interfaces and traffic"
                    body="Live rate is measured over a short sample taken while this page loaded. Totals are cumulative since the machine booted."
                    note="Loopback and container interfaces are shown but excluded from the headline: their bytes are already counted on the real NIC they arrived through." />
                </h3>
                <span>since boot</span>
              </div>
              {host.network.interfaces.length === 0 ? (
                <div className="adm-empty">/proc/net/dev could not be read</div>
              ) : (
                <table className="adm-table mon-nettable">
                  <thead>
                    <tr>
                      <th>Interface</th>
                      <th style={{ textAlign: 'right' }}>↓ now</th>
                      <th style={{ textAlign: 'right' }}>↑ now</th>
                      <th style={{ textAlign: 'right' }}>↓ total</th>
                      <th style={{ textAlign: 'right' }}>↑ total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {host.network.interfaces.map((i) => (
                      <tr key={i.name} className={i.physical ? 'mon-nic-phys' : ''}>
                        <td>
                          <span className="mon-tname">{i.name}</span>
                          {i.physical
                            ? <span className={`mon-tag ${i.operstate === 'up' ? 'ok' : 'bad'}`}>{i.operstate ?? 'nic'}{i.speedMbit ? ` · ${humanBits(i.speedMbit * 1e6)}` : ''}</span>
                            : <span className="mon-tag">internal</span>}
                        </td>
                        <td className="num">{i.rxRate > 0 ? humanRate(i.rxRate) : <span className="muted">—</span>}</td>
                        <td className="num">{i.txRate > 0 ? humanRate(i.txRate) : <span className="muted">—</span>}</td>
                        <td className="num muted">{humanBytes(i.rxBytes)}</td>
                        <td className="num muted">{humanBytes(i.txBytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          <section className="adm-grid">
            {/* ── kernel pressure ── */}
            <div className="adm-panel">
              <div className="adm-panel-h">
                <h3>Kernel pressure
                  <Tip title="Pressure stall information"
                    body="The share of recent wall-clock time in which work was genuinely stalled waiting for CPU, memory or disk. Load average counts what wants to run; this counts what could not."
                    note="Zero is normal and expected. Anything sustained above a few percent on memory means the kernel is reclaiming under duress — that one matters long before the others." />
                </h3>
                <span>avg over 10s / 60s / 300s</span>
              </div>
              {host.pressure.cpu || host.pressure.memory || host.pressure.io ? (
                <div className="mon-psi-list">
                  <PsiRow label="CPU" p={host.pressure.cpu} bands={BANDS.psiCpu} />
                  <PsiRow label="Memory" p={host.pressure.memory} bands={BANDS.psiMem} />
                  <PsiRow label="I/O" p={host.pressure.io} bands={BANDS.psiIo} />
                </div>
              ) : (
                <div className="adm-empty">This kernel does not expose /proc/pressure</div>
              )}
            </div>

            {/* ── kernel limits ── */}
            <div className="adm-panel">
              <div className="adm-panel-h">
                <h3>Sockets &amp; file handles
                  <Tip title="What a busy box runs out of first"
                    body="Open file descriptors and TCP sockets. A server under load usually hits one of these ceilings long before it runs out of memory or CPU."
                    note="TIME-WAIT sockets are closed connections the kernel is holding briefly so late packets cannot be misdelivered — a healthy number, not a leak." />
                </h3>
                <span>right now</span>
              </div>
              <div className="adm-ministats mon-ministats">
                <Mini l="Open file handles" v={host.files ? num(host.files.openFds) : '—'} />
                <Mini l="System FD limit" v={host.files?.maxFds ? num(host.files.maxFds) : 'no limit'} />
                <Mini l="Sockets in use" v={host.sockets ? num(host.sockets.used) : '—'} />
                <Mini l="TCP established" v={host.sockets ? num(host.sockets.tcpInUse) : '—'} />
                <Mini l="TCP time-wait" v={host.sockets ? num(host.sockets.tcpTimeWait) : '—'} />
                <Mini l="TCP orphaned" v={host.sockets ? num(host.sockets.tcpOrphan) : '—'} tone={host.sockets && host.sockets.tcpOrphan > 0 ? 'warn' : undefined} />
              </div>
            </div>
          </section>
        </>
      ) : (
        <div className="adm-panel mon-unavail">
          <b>Host metrics unavailable</b>
          <span>{host.unavailableReason ?? 'the machine could not be read'}</span>
          <span className="mon-unavail-note">
            CPU, memory, disk and traffic are read from <code>/proc</code> on the machine serving this page.
            Every database and service metric below is unaffected.
          </span>
        </div>
      )}

      {/* ══════════════════════ THE TIERS ══════════════════════ */}
      <SectionHead
        title="The tiers"
        sub="Each service that can fail on its own, probed live. nginx and the web server are not listed — you are reading this through both."
      />
      <section className="mon-svcs">
        {services.map((s) => <ServiceCard key={s.key} s={s} />)}
      </section>

      {/* ══════════════════════ THE DATABASE ══════════════════════ */}
      <SectionHead title="The database" sub={`PostgreSQL ${db.postgres.version}, self-hosted on this machine.`} />

      <section className="adm-kpis">
        <Kpi label="Database size" value={humanBytes(db.db_size_bytes)} icon={IC.db} sub={<><b>{humanCount(totalRows)}</b> live rows tracked</>} />
        <Kpi label="Cache hit ratio" value={t.cache_hit_ratio.toFixed(2)} unit="%" icon={IC.pulse} sub="reads served from memory" />
        <Kpi label="Postgres uptime" value={humanDuration(db.postgres.uptime_seconds)} icon={IC.clock} sub={`since ${new Date(db.postgres.started_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}`} />
        <Kpi label="Transactions" value={humanCount(Number(t.commits))} icon={IC.swap} sub={<><b>{t.rollback_ratio}%</b> rolled back</>} />
      </section>

      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h">
            <h3>Connections
              <Tip title="Connection pool"
                body="Open server connections against the configured maximum. Each one costs memory whether it is doing anything or not."
                note={`Watch above ${BANDS.conn.warn}%. “Idle in transaction” is the dangerous kind — it holds locks while doing nothing.`} />
            </h3>
            <span>{db.connections.total} / {db.connections.max}</span>
          </div>
          <Meter label="In use" level={band(h.connPct, BANDS.conn)} pct={h.connPct}
                 left={`${db.connections.active} active · ${db.connections.idle} idle`} right={`${db.connections.max} max`} />
          <div className="mon-facts">
            <Fact k="Active" v={num(db.connections.active)} />
            <Fact k="Idle" v={num(db.connections.idle)} />
            <Fact k="Idle in transaction" v={num(db.connections.idle_in_tx)} level={db.connections.idle_in_tx > 2 ? 'warn' : 'ok'} />
            <Fact k="Blocked on locks" v={num(db.blocked_queries)} level={db.blocked_queries > 0 ? 'warn' : 'ok'} />
          </div>
          <div className="mon-sub-h">By client</div>
          <Breakdown data={db.connections.by_client} />
        </div>

        <div className="adm-panel">
          <div className="adm-panel-h">
            <h3>Throughput
              <Tip title="Since Postgres last started"
                body="Cumulative counters, not rates. They reset when the database restarts, so a small number right after a restart is expected."
                note="Deadlocks and temp files are the two worth watching: deadlocks mean contention, temp files mean queries spilling out of memory to disk." />
            </h3>
            <span>since startup</span>
          </div>
          <div className="adm-ministats mon-ministats">
            <Mini l="Commits" v={humanCount(Number(t.commits))} />
            <Mini l="Rollbacks" v={humanCount(Number(t.rollbacks))} tone={t.rollback_ratio >= 5 ? 'warn' : undefined} />
            <Mini l="Deadlocks" v={num(Number(t.deadlocks))} tone={Number(t.deadlocks) > 0 ? 'warn' : undefined} />
            <Mini l="Rows inserted" v={humanCount(Number(t.tup_inserted))} />
            <Mini l="Rows updated" v={humanCount(Number(t.tup_updated))} />
            <Mini l="Rows deleted" v={humanCount(Number(t.tup_deleted))} />
            <Mini l="Temp files" v={num(Number(t.temp_files))} />
            <Mini l="Temp spilled" v={humanBytes(Number(t.temp_bytes))} />
            <Mini l="Longest query" v={db.longest_query_seconds > 0 ? humanDuration(db.longest_query_seconds) : 'none'} />
          </div>
        </div>
      </section>

      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h">
            <h3>On-chain queue
              <Tip title="pgmq work queue"
                body="Blockchain operations waiting to be sent or confirmed. The worker drains it on its own clock."
                note="A queue that is briefly non-empty is normal. One whose oldest message keeps ageing is a worker that has stopped." />
            </h3>
            <span>pgmq</span>
          </div>
          {db.queues.length === 0 ? (
            <div className="adm-empty">No queues found</div>
          ) : (
            db.queues.map((q) => {
              const oldest = q.oldest_age_sec ?? 0
              const qlvl: Level = oldest > 300 || q.length > 50 ? 'warn' : 'ok'
              return (
                <div key={q.name} className={`mon-queue lvl-${qlvl}`}>
                  <div className="mon-queue-ic">{IC.queue}</div>
                  <div className="mon-queue-main">
                    <div className="mon-queue-name">{q.name}</div>
                    <div className="mon-queue-sub">{q.length === 0 ? 'idle — fully drained' : `oldest waiting ${humanDuration(oldest)}`}</div>
                  </div>
                  <div className="mon-queue-stats">
                    <div><b>{num(q.length)}</b><span>waiting</span></div>
                    <div><b>{humanCount(Number(q.total))}</b><span>processed</span></div>
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div className="adm-panel">
          <div className="adm-panel-h">
            <h3>Storage by schema</h3>
            <span>{humanBytes(db.db_size_bytes)} total</span>
          </div>
          <Breakdown data={db.schemas.map((s) => ({ label: s.schema, value: s.bytes }))} render={(v) => humanBytes(v)} />
        </div>
      </section>

      <section className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Biggest tables
            <Tip title="Dead rows and scans"
              body="“Dead” is the share of row versions left behind by updates and deletes, waiting for vacuum. A high ratio on a busy table wastes disk and slows scans."
              note="Sequential vs index scans tells you whether a table is being read the cheap way — a large table with mostly sequential scans usually wants an index." />
          </h3>
          <span>by total size</span>
        </div>
        <table className="adm-table mon-tabletable">
          <thead>
            <tr>
              <th>Table</th>
              <th style={{ textAlign: 'right' }}>Size</th>
              <th style={{ textAlign: 'right' }}>Live rows</th>
              <th style={{ textAlign: 'right' }}>Dead</th>
              <th style={{ textAlign: 'right' }}>Seq / Idx scans</th>
              <th style={{ textAlign: 'right' }}>Last vacuum</th>
            </tr>
          </thead>
          <tbody>
            {db.tables.map((tb, i) => (
              <tr key={i}>
                <td><span className="mon-schema">{tb.schema}</span><span className="mon-tname">{tb.name}</span></td>
                <td className="num">{humanBytes(tb.bytes)}</td>
                <td className="num">{num(tb.live)}</td>
                <td className="num">{tb.dead_ratio >= 40 ? <span className="mon-bad">{tb.dead_ratio}%</span> : <span className="muted">{tb.dead_ratio}%</span>}</td>
                <td className="num"><span className="muted">{num(tb.seq_scan)}</span> / {num(tb.idx_scan)}</td>
                <td className="num muted">{ago(tb.last_vacuum)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Slowest statements
            <Tip title="pg_stat_statements"
              body="Statements ranked by the total time they have consumed since the counters were last reset — calls × average, not the slowest single run."
              note="A fast query called a million times can outrank a slow one called twice, and usually should: that is where the time actually went." />
          </h3>
          <span>by total time</span>
        </div>
        {db.top_queries.length === 0 ? (
          <div className="adm-empty">pg_stat_statements has no data</div>
        ) : (
          <table className="adm-table mon-qtable">
            <thead><tr><th>Query</th><th style={{ textAlign: 'right' }}>Calls</th><th style={{ textAlign: 'right' }}>Total</th><th style={{ textAlign: 'right' }}>Avg</th></tr></thead>
            <tbody>
              {db.top_queries.map((q, i) => (
                <tr key={i}>
                  <td><code className="mon-q" title={q.query}>{q.query}</code></td>
                  <td className="num">{humanCount(Number(q.calls))}</td>
                  <td className="num">{fmtMs(Number(q.total_ms))}</td>
                  <td className="num">{fmtMs(Number(q.mean_ms))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* ── every check, grouped by what it is about ── */}
      <SectionHead title="All checks" sub={`${passing} of ${h.checks.length} passing. Each one names the threshold it was judged against.`} />
      <section className="adm-panel adm-mb">
        {(['host', 'services', 'database'] as const).map((g) => {
          const rows = h.checks.filter((c) => c.group === g)
          if (rows.length === 0) return null
          return (
            <div key={g} className="mon-checkgroup">
              <div className="mon-sub-h">{g === 'host' ? 'The machine' : g === 'services' ? 'The tiers' : 'The database'}</div>
              <div className="mon-checks">
                {rows.map((c, i) => <CheckRow key={i} c={c} />)}
              </div>
            </div>
          )
        })}
      </section>

      <p className="mon-foot">
        Machine metrics read from <code>/proc</code> on <code>{host.available ? host.hostname : 'this host'}</code> ·
        database via <code>admin_system_metrics()</code> · service tiers probed over loopback ·
        auto-refreshes every 20s.
      </p>
    </>
  )
}

/* ═══════════════════════════ pieces ═══════════════════════════ */

/** A headline metric card with a ring gauge. */
function Tile({ level, icon, label, tip, ring, sub }: {
  level: Level; icon: React.ReactNode; label: string; tip: React.ReactNode
  ring: { pct: number; big: string; unit?: string }; sub: string
}) {
  const R = 32
  const C = 2 * Math.PI * R
  const p = Math.max(0, Math.min(100, ring.pct))
  return (
    <div className={`mon-tile lvl-${level}`}>
      <div className="mon-tile-h">
        <span className="mon-tile-ic">{icon}</span>
        <span className="mon-tile-lbl">{label}</span>
        {tip}
      </div>
      <div className="mon-ring-wrap">
        <svg viewBox="0 0 80 80">
          <circle className="mon-ring-bg" cx="40" cy="40" r={R} />
          <circle className="mon-ring-fg" cx="40" cy="40" r={R} strokeDasharray={C} strokeDashoffset={C - (p / 100) * C} strokeLinecap="round" transform="rotate(-90 40 40)" />
        </svg>
        <div className="mon-ring-val">{ring.big}{ring.unit && <i>{ring.unit}</i>}</div>
      </div>
      <div className="mon-tile-sub">{sub}</div>
    </div>
  )
}

/**
 * The traffic card.
 *
 * 🩸 Deliberately NOT a ring. A ring needs a denominator, and the only honest one here is the link
 * speed — 10 Gbps on this box — against which every real reading renders as an empty circle that
 * says "0%" whether the platform is idle or serving its busiest hour. A rate with its own scale
 * tells the truth and can actually be read; the capacity lives in the tooltip, where it belongs.
 */
function NetTile({ nic, rxRate, txRate, rxTotal, txTotal }: {
  nic: { name: string; speedMbit: number | null; operstate: string | null } | null
  rxRate: number; txRate: number; rxTotal: number; txTotal: number
}) {
  const peak = Math.max(rxRate, txRate, 1)
  const link = nic?.speedMbit ? nic.speedMbit * 1e6 : null
  const usedPct = link ? ((rxRate + txRate) * 8 / link) * 100 : null
  return (
    <div className={`mon-tile lvl-${nic && nic.operstate && nic.operstate !== 'up' ? 'crit' : 'ok'}`}>
      <div className="mon-tile-h">
        <span className="mon-tile-ic">{IC.net}</span>
        <span className="mon-tile-lbl">Network</span>
        <Tip title="Traffic right now"
          body="Bytes per second in and out of the physical interface, measured over a short sample taken while this page loaded."
          note={link
            ? `The link is ${humanBits(link)}; this reading is ${usedPct != null && usedPct < 0.1 ? 'well under 0.1' : usedPct?.toFixed(1)}% of it. Shown as a rate rather than a ring because a percentage of 10 Gbps is an empty circle at any realistic load.`
            : 'Shown as a rate rather than a percentage — there is no link speed to measure against.'} />
      </div>
      <div className="mon-net-body">
        <div className="mon-net-total">{humanRate(rxRate + txRate)}</div>
        <div className="mon-net-row">
          <span className="mon-net-dir dn">↓</span>
          <div className="mon-net-track"><div className="mon-net-fill dn" style={{ width: `${Math.max(2, (rxRate / peak) * 100)}%` }} /></div>
          <b>{humanRate(rxRate)}</b>
        </div>
        <div className="mon-net-row">
          <span className="mon-net-dir up">↑</span>
          <div className="mon-net-track"><div className="mon-net-fill up" style={{ width: `${Math.max(2, (txRate / peak) * 100)}%` }} /></div>
          <b>{humanRate(txRate)}</b>
        </div>
      </div>
      <div className="mon-tile-sub">
        {nic ? `${nic.name} · ` : ''}{humanBytes(rxTotal)} in / {humanBytes(txTotal)} out since boot
      </div>
    </div>
  )
}

/** One tier: state, what it is, how fast it answered, and whatever the probe learned. */
function ServiceCard({ s }: { s: ServiceStatus }) {
  const level: Level = s.state === 'up' ? 'ok' : s.state === 'unconfigured' ? 'warn' : 'crit'
  return (
    <div className={`mon-svc lvl-${level}`}>
      <div className="mon-svc-h">
        <span className="mon-svc-dot" />
        <b>{s.name}</b>
        <Tip title={s.name} body={s.role}
          note={s.endpoint ? `Probed at ${s.endpoint}` : undefined} />
        <span className="mon-svc-state">
          {s.state === 'up' ? 'UP' : s.state === 'unconfigured' ? 'OFF' : 'DOWN'}
          {s.latencyMs != null && <i>{s.latencyMs}ms</i>}
        </span>
      </div>
      {s.error && <div className="mon-svc-err">{s.error}</div>}
      {s.facts.length > 0 && (
        <div className="mon-svc-facts">
          {s.facts.map((f) => (
            <div key={f.label}><span>{f.label}</span><b>{f.value}</b></div>
          ))}
        </div>
      )}
    </div>
  )
}

function PsiRow({ label, p, bands }: { label: string; p: Pressure | null; bands: { warn: number; crit: number } }) {
  if (!p) return null
  const lv = band(p.some10, bands)
  return (
    <div className={`mon-psi lvl-${lv}`}>
      <span className="mon-psi-lbl">{label}</span>
      <div className="mon-psi-track">
        {/* Scaled against the crit threshold, not against 100: pressure that matters lives in the
            low single digits, and a 0–100 bar would render every real reading as a flat line. */}
        <div className="mon-psi-fill" style={{ width: `${Math.max(1.5, Math.min(100, (p.some10 / bands.crit) * 100))}%` }} />
      </div>
      <div className="mon-psi-vals">
        <b>{p.some10.toFixed(2)}%</b>
        <i>{p.some60.toFixed(2)} · {p.some300.toFixed(2)}</i>
      </div>
    </div>
  )
}

function CheckRow({ c }: { c: HealthCheck }) {
  return (
    <div className={`mon-check lvl-${c.status}`}>
      <span className="mon-check-dot" />
      <div className="mon-check-txt">
        <b>{c.label}</b>
        <span>{c.detail}</span>
      </div>
      <span className="mon-check-state">{c.status === 'ok' ? 'OK' : c.status === 'warn' ? 'WATCH' : 'ALERT'}</span>
    </div>
  )
}

/** A stacked proportion bar with its own legend — used for CPU time and memory composition. */
function SplitBar({ segments, big }: {
  segments: { key: string; label: string; pct: number; tone: string; value?: string }[]
  big?: boolean
}) {
  const shown = segments.filter((s) => s.pct > 0.05)
  return (
    <div className={`mon-splitbar${big ? ' is-big' : ''}`}>
      <div className="mon-splitbar-track">
        {shown.map((s) => (
          <div key={s.key} className={`mon-seg tone-${s.tone}`} style={{ width: `${s.pct}%` }} title={`${s.label} ${s.pct.toFixed(1)}%`} />
        ))}
      </div>
      <div className="mon-splitbar-key">
        {segments.map((s) => (
          <span key={s.key}>
            <i className={`tone-${s.tone}`} />
            {s.label}
            <b>{s.value ?? `${s.pct.toFixed(1)}%`}</b>
          </span>
        ))}
      </div>
    </div>
  )
}

/** Horizontal meter with a level tint. */
function Meter({ label, pct, level, left, right }: {
  label: React.ReactNode; pct: number; level: Level; left: string; right: string
}) {
  return (
    <div className={`mon-meter lvl-${level}`}>
      <div className="mon-meter-top"><span>{label}</span><b>{pct}%</b></div>
      <div className="mon-meter-track"><div className="mon-meter-fill" style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} /></div>
      <div className="mon-meter-foot"><span>{left}</span><span>{right}</span></div>
    </div>
  )
}

/** One key/value fact, optionally tinted by level and carrying its own tooltip. */
function Fact({ k, v, level, tip }: { k: string; v: string; level?: Level; tip?: React.ReactNode }) {
  return (
    <div className={`mon-fact${level ? ` lvl-${level} is-toned` : ''}`}>
      <span className="mon-fact-k">{k}{tip}</span>
      <b className="mon-fact-v">{v}</b>
    </div>
  )
}

/** Small stat tile (reuses .adm-ministat). */
function Mini({ l, v, tone }: { l: string; v: string; tone?: 'warn' }) {
  return (
    <div className="adm-ministat">
      <div className="adm-ministat-l">{l}</div>
      <div className={`adm-ministat-v ${tone === 'warn' ? 'mon-bad' : ''}`}>{v}</div>
    </div>
  )
}
