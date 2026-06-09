import { getSystemHealth, humanBytes, humanDuration, humanCount, type Level } from '@/lib/admin/monitoring'
import { Kpi, Breakdown, num, ago } from '../ui'
import Refresher from './Refresher'

export const dynamic = 'force-dynamic'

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
  plug: svg(<><path d="M12 2v6M9 8h6M7 8v4a5 5 0 0 0 10 0V8M12 17v5" /></>),
  ok: svg(<><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>),
  warn: svg(<><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></>),
  crit: svg(<><circle cx="12" cy="12" r="10" /><line x1="15" y1="9" x2="9" y2="15" /><line x1="9" y1="9" x2="15" y2="15" /></>),
  info: svg(<><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></>),
  queue: svg(<><rect x="3" y="4" width="18" height="4" rx="1" /><rect x="3" y="10" width="18" height="4" rx="1" /><rect x="3" y="16" width="18" height="4" rx="1" /></>),
}

const lvl = (v: number, w: number, c: number): Level => (v >= c ? 'crit' : v >= w ? 'warn' : 'ok')
const fmtMs = (ms: number) => (ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`)

/* SVG ring gauge — server-rendered, no client JS. */
function Gauge({ pct, level, big, unit, label, sub }: {
  pct: number; level: Level; big: string; unit?: string; label: string; sub: string
}) {
  const R = 32
  const C = 2 * Math.PI * R
  const p = Math.max(0, Math.min(100, pct))
  const off = C - (p / 100) * C
  return (
    <div className={`mon-gauge lvl-${level}`}>
      <div className="mon-ring-wrap">
        <svg viewBox="0 0 80 80">
          <circle className="mon-ring-bg" cx="40" cy="40" r={R} />
          <circle className="mon-ring-fg" cx="40" cy="40" r={R} strokeDasharray={C} strokeDashoffset={off} strokeLinecap="round" transform="rotate(-90 40 40)" />
        </svg>
        <div className="mon-ring-val">{big}{unit && <i>{unit}</i>}</div>
      </div>
      <div className="mon-gauge-lbl">{label}</div>
      <div className="mon-gauge-sub">{sub}</div>
    </div>
  )
}

const HERO = {
  ok: { icon: IC.ok, title: 'All systems healthy' },
  warn: { icon: IC.warn, title: 'Attention needed' },
  crit: { icon: IC.crit, title: 'Critical issue detected' },
}

export default async function MonitoringPage() {
  const h = await getSystemHealth()
  const { db, host } = h
  const t = db.throughput

  const passing = h.checks.filter((c) => c.status === 'ok').length
  const totalRows = db.schemas.reduce((s, x) => s + Number(x.rows || 0), 0)
  const queueProcessed = db.queues.reduce((s, q) => s + Number(q.total || 0), 0)
  const queueWaiting = db.queues.reduce((s, q) => s + Number(q.length || 0), 0)
  const rowsWritten = Number(t.tup_inserted) + Number(t.tup_updated) + Number(t.tup_deleted)

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>System Health</h1>
          <p>Live database, host and on-chain health — refreshed automatically.</p>
        </div>
        <Refresher generatedAt={h.generatedAt} />
      </header>

      {/* ── overall status hero ── */}
      <div className={`mon-hero lvl-${h.overall}`}>
        <div className="mon-hero-ic">{HERO[h.overall].icon}</div>
        <div className="mon-hero-txt">
          <h2>{HERO[h.overall].title}</h2>
          <p>{passing}/{h.checks.length} health checks passing{h.alerts.length > 0 ? ` · ${h.alerts.length} item${h.alerts.length === 1 ? '' : 's'} need a look` : ' · nothing needs attention'}</p>
        </div>
        <div className="mon-hero-meta">
          <span>PostgreSQL {db.postgres.version}</span>
          <span>up {humanDuration(db.postgres.uptime_seconds)}</span>
          <span>{humanBytes(db.db_size_bytes)} on disk</span>
        </div>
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

      {/* ── resource gauges ── */}
      {host.available ? (
        <section className="mon-gauges">
          <Gauge
            pct={host.cpu.loadPct ?? 0}
            level={host.cpu.loadPct != null ? lvl(host.cpu.loadPct, 80, 110) : 'ok'}
            big={host.cpu.loadPct != null ? String(host.cpu.loadPct) : host.cpu.load1.toFixed(2)}
            unit={host.cpu.loadPct != null ? '%' : ''}
            label="CPU load"
            sub={`1-min ${host.cpu.load1.toFixed(2)}${host.cpu.cores ? ` · ${host.cpu.cores} core${host.cpu.cores === 1 ? '' : 's'}` : ''}`}
          />
          {host.memory && (
            <Gauge
              pct={host.memory.usedPct} level={lvl(host.memory.usedPct, 85, 93)}
              big={String(host.memory.usedPct)} unit="%" label="Memory"
              sub={`${humanBytes(host.memory.usedBytes)} / ${humanBytes(host.memory.totalBytes)}`}
            />
          )}
          {host.disks[0] && (
            <Gauge
              pct={host.disks[0].usedPct} level={lvl(host.disks[0].usedPct, 80, 90)}
              big={String(host.disks[0].usedPct)} unit="%" label={`Disk · ${host.disks[0].mount}`}
              sub={`${humanBytes(host.disks[0].sizeBytes - host.disks[0].usedBytes)} free of ${humanBytes(host.disks[0].sizeBytes)}`}
            />
          )}
          <Gauge
            pct={h.connPct} level={lvl(h.connPct, 75, 90)}
            big={String(h.connPct)} unit="%" label="Connections"
            sub={`${db.connections.total} / ${db.connections.max} · ${db.connections.active} active`}
          />
        </section>
      ) : (
        <section className="mon-gauges">
          <Gauge pct={h.connPct} level={lvl(h.connPct, 75, 90)} big={String(h.connPct)} unit="%" label="Connections" sub={`${db.connections.total} / ${db.connections.max} · ${db.connections.active} active`} />
          <Gauge pct={t.cache_hit_ratio} level={t.cache_hit_ratio >= 99 ? 'ok' : t.cache_hit_ratio >= 95 ? 'warn' : 'crit'} big={t.cache_hit_ratio.toFixed(1)} unit="%" label="Cache hit" sub="reads served from memory" />
          <div className="mon-gauge mon-gauge-note">
            <b>Host metrics unavailable</b>
            <span>Enable the project&rsquo;s metrics endpoint to see CPU, RAM &amp; disk here. All database metrics below are live.</span>
          </div>
        </section>
      )}

      {/* ── KPI strip ── */}
      <section className="adm-kpis">
        <Kpi label="Database size" value={humanBytes(db.db_size_bytes)} icon={IC.db} sub={<><b>{humanCount(totalRows)}</b> live rows tracked</>} />
        <Kpi label="Cache hit ratio" value={t.cache_hit_ratio.toFixed(2)} unit="%" icon={IC.pulse} sub="reads served from memory" />
        <Kpi label="Uptime" value={humanDuration(db.postgres.uptime_seconds)} icon={IC.clock} sub={`since ${new Date(db.postgres.started_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}`} />
        <Kpi label="Transactions" value={humanCount(Number(t.commits))} icon={IC.swap} sub={<><b>{t.rollback_ratio}%</b> rolled back</>} />
      </section>

      {/* ── host resources + connections ── */}
      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Host resources</h3><span>{host.available ? 'live' : 'unavailable'}</span></div>
          {host.available ? (
            <div className="mon-meters">
              {host.memory && (
                <Meter label="Memory" level={lvl(host.memory.usedPct, 85, 93)} pct={host.memory.usedPct} left={`${humanBytes(host.memory.usedBytes)} used`} right={`${humanBytes(host.memory.totalBytes)} total`} />
              )}
              {host.disks.map((d) => (
                <Meter key={d.mount} label={`Disk ${d.mount}`} level={lvl(d.usedPct, 80, 90)} pct={d.usedPct} left={`${humanBytes(d.usedBytes)} used`} right={`${humanBytes(d.sizeBytes)} total`} />
              ))}
              <div className="mon-loadline">
                <span>CPU load average</span>
                <b>{host.cpu.load1.toFixed(2)}</b><i>1m</i>
                <b>{host.cpu.load5.toFixed(2)}</b><i>5m</i>
                <b>{host.cpu.load15.toFixed(2)}</b><i>15m</i>
              </div>
            </div>
          ) : (
            <div className="adm-empty">Host CPU / RAM / disk are exposed by the Supabase metrics endpoint, which didn&rsquo;t respond. Database metrics are unaffected.</div>
          )}
        </div>

        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Connections by client</h3><span>{db.connections.total} open</span></div>
          <Breakdown data={db.connections.by_client} />
        </div>
      </section>

      {/* ── throughput + on-chain queue ── */}
      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Throughput &amp; activity</h3><span>since startup</span></div>
          <div className="adm-ministats mon-ministats">
            <Mini l="Commits" v={humanCount(Number(t.commits))} />
            <Mini l="Rollbacks" v={humanCount(Number(t.rollbacks))} tone={t.rollback_ratio >= 5 ? 'warn' : undefined} />
            <Mini l="Deadlocks" v={num(Number(t.deadlocks))} tone={Number(t.deadlocks) > 0 ? 'warn' : undefined} />
            <Mini l="Rows inserted" v={humanCount(Number(t.tup_inserted))} />
            <Mini l="Rows updated" v={humanCount(Number(t.tup_updated))} />
            <Mini l="Rows deleted" v={humanCount(Number(t.tup_deleted))} />
            <Mini l="Temp files" v={num(Number(t.temp_files))} />
            <Mini l="Temp spilled" v={humanBytes(Number(t.temp_bytes))} />
            <Mini l="Rows written" v={humanCount(rowsWritten)} />
          </div>
        </div>

        <div className="adm-panel">
          <div className="adm-panel-h"><h3>On-chain queue</h3><span>pgmq</span></div>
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
      </section>

      {/* ── biggest tables ── */}
      <section className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Biggest tables</h3><span>by total size</span></div>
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

      {/* ── slowest queries + schema storage + checklist ── */}
      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Slowest statements</h3><span>by total time</span></div>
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
        </div>

        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Storage by schema</h3><span>{humanBytes(db.db_size_bytes)} total</span></div>
          <Breakdown data={db.schemas.map((s) => ({ label: s.schema, value: s.bytes }))} render={(v) => humanBytes(v)} />
        </div>
      </section>

      {/* ── health checklist ── */}
      <section className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Health checks</h3><span>{passing}/{h.checks.length} passing</span></div>
        <div className="mon-checks">
          {h.checks.map((c, i) => (
            <div key={i} className={`mon-check lvl-${c.status}`}>
              <span className="mon-check-dot" />
              <div className="mon-check-txt">
                <b>{c.label}</b>
                <span>{c.detail}</span>
              </div>
              <span className="mon-check-state">{c.status === 'ok' ? 'OK' : c.status === 'warn' ? 'WATCH' : 'ALERT'}</span>
            </div>
          ))}
        </div>
      </section>

      <p className="mon-foot">
        Host metrics via the Supabase metrics endpoint · database &amp; operational metrics via <code>admin_system_metrics()</code> · auto-refreshes every 20s.
      </p>
    </>
  )
}

/* horizontal meter */
function Meter({ label, pct, level, left, right }: { label: string; pct: number; level: Level; left: string; right: string }) {
  return (
    <div className={`mon-meter lvl-${level}`}>
      <div className="mon-meter-top"><span>{label}</span><b>{pct}%</b></div>
      <div className="mon-meter-track"><div className="mon-meter-fill" style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} /></div>
      <div className="mon-meter-foot"><span>{left}</span><span>{right}</span></div>
    </div>
  )
}

/* small stat tile (reuses .adm-ministat) */
function Mini({ l, v, tone }: { l: string; v: string; tone?: 'warn' }) {
  return (
    <div className="adm-ministat">
      <div className="adm-ministat-l">{l}</div>
      <div className={`adm-ministat-v ${tone === 'warn' ? 'mon-bad' : ''}`}>{v}</div>
    </div>
  )
}
