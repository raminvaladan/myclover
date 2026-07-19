/* MY CLOVER admin — presentational, server-rendered (no client JS needed). */

const nf = (n: number, dp = 0) =>
  n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })

/** compact USDT: 12,340 → "12.34K", keeps small values readable */
export const usdt = (n: number) => {
  if (n >= 1_000_000) return `${nf(n / 1_000_000, 2)}M`
  if (n >= 10_000) return `${nf(n / 1000, 1)}K`
  return nf(n, n % 1 === 0 ? 0 : 2)
}
/**
 * Compact NATIVE-coin (TRX) amount. Same K/M shortening as `usdt`, but named for the platform's native
 * settlement coin and negative-safe (net profit can go red), so admin money views read in TRX, not USD.
 */
export const trx = (n: number) => {
  const a = Math.abs(n)
  if (a >= 1_000_000) return `${nf(n / 1_000_000, 2)}M`
  if (a >= 10_000) return `${nf(n / 1000, 1)}K`
  return nf(n, Number.isInteger(n) ? 0 : 2)
}
export const num = (n: number) => nf(n)

/* ── shared date helpers ── */
export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'

export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

/** Compact relative time, e.g. "3h ago", "2d ago", "never". */
export const ago = (iso: string | null | undefined) => {
  if (!iso) return 'never'
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  const m = Math.floor(s / 60); if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24); if (d < 30) return `${d}d ago`
  const mo = Math.floor(d / 30); if (mo < 12) return `${mo}mo ago`
  return `${Math.floor(mo / 12)}y ago`
}

export function Kpi({
  label, value, unit, sub, icon, gold,
}: {
  label: string
  value: string
  unit?: string
  sub?: React.ReactNode
  icon: React.ReactNode
  gold?: boolean
}) {
  return (
    <div className="adm-kpi">
      <div className="adm-kpi-top">
        <div className={`adm-kpi-ic ${gold ? 'gold' : ''}`}>{icon}</div>
        <span className="adm-kpi-label">{label}</span>
      </div>
      <div className="adm-kpi-val">
        {value}{unit && <span className="u">{unit}</span>}
      </div>
      {sub != null && <div className="adm-kpi-sub">{sub}</div>}
    </div>
  )
}

/** Vertical bar chart for a daily time-series. */
export function Bars({
  data, gold,
}: {
  data: { label: string; value: number }[]
  gold?: boolean
}) {
  const max = Math.max(...data.map((d) => d.value), 1)
  const total = data.reduce((s, d) => s + d.value, 0)
  const grad = gold ? 'linear-gradient(180deg,#E8C578,#C79226)' : 'linear-gradient(180deg,#3E8C68,#1C3F2A)'
  const ticks = data.length
    ? [data[0].label, data[Math.floor(data.length / 2)].label, data[data.length - 1].label]
    : []
  return (
    <>
      <div className="adm-bars">
        {data.map((d, i) => (
          <div className="col" key={i} title={`${d.label} · ${d.value % 1 === 0 ? num(d.value) : usdt(d.value)}`}>
            <div className="bar" style={{ height: `${(d.value / max) * 100}%`, background: d.value > 0 ? grad : 'var(--iv2)' }} />
          </div>
        ))}
      </div>
      <div className="adm-bars-x">
        {ticks.map((t, i) => <span key={i}>{t}</span>)}
      </div>
      {total === 0 && <div className="adm-empty" style={{ padding: '.6rem 0 0' }}>No activity in this window 🍃</div>}
    </>
  )
}

/** Horizontal labeled breakdown bars for categorical data. */
export function Breakdown({
  data, render,
}: {
  data: { label: string; value: number }[]
  render?: (v: number) => string
}) {
  const max = Math.max(...data.map((d) => d.value), 1)
  if (!data.some((d) => d.value > 0)) return <div className="adm-empty">No data yet</div>
  return (
    <div className="adm-break">
      {data.map((d) => (
        <div className="adm-break-row" key={d.label}>
          <span className="adm-break-lbl">{d.label.replace(/_/g, ' ')}</span>
          <div className="adm-break-track">
            <div className="adm-break-fill" style={{ width: `${(d.value / max) * 100}%` }} />
          </div>
          <span className="adm-break-val">{render ? render(d.value) : num(d.value)}</span>
        </div>
      ))}
    </div>
  )
}
