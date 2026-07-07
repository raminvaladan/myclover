'use client'

import { useState, useRef, useEffect, useMemo } from 'react'

const WD = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']

const pad = (n: number) => String(n).padStart(2, '0')
const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1)
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

// value format: 'YYYY-MM-DDTHH:mm' (local, 24h)
function parse(value: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value)
  if (!m) return null
  return { y: +m[1], mo: +m[2] - 1, d: +m[3], h: +m[4], min: +m[5] }
}

export default function DateTimePicker({
  value,
  onChange,
  min,
  max,
}: {
  value: string
  onChange: (v: string) => void
  min?: Date
  max?: Date
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const parsed = parse(value)

  const [view, setView] = useState<Date>(() =>
    parsed ? new Date(parsed.y, parsed.mo, 1) : startOfMonth(min ?? new Date())
  )

  // keep the visible month in sync when an external value lands on a new month
  useEffect(() => {
    if (parsed) setView(new Date(parsed.y, parsed.mo, 1))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])

  const minDay = min ? ymd(min) : null
  const maxDay = max ? ymd(max) : null

  // current selection (or sensible defaults)
  const sel = parsed
  const h24 = sel?.h ?? 12
  const hour12 = ((h24 + 11) % 12) + 1
  const ampm = h24 >= 12 ? 'PM' : 'AM'
  const minute = sel?.min ?? 0

  const emit = (next: { y: number; mo: number; d: number; h: number; min: number }) => {
    onChange(`${next.y}-${pad(next.mo + 1)}-${pad(next.d)}T${pad(next.h)}:${pad(next.min)}`)
  }

  const pickDay = (d: Date) => {
    const base = sel ?? { h: 12, min: 0 } // default noon
    emit({ y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: base.h, min: base.min })
  }

  const setHour12 = (hr: number) => {
    const isPM = ampm === 'PM'
    let h = hr % 12
    if (isPM) h += 12
    const d = sel ?? defaultDateParts(min)
    emit({ ...d, h })
  }
  const setMinute = (m: number) => {
    const d = sel ?? defaultDateParts(min)
    emit({ ...d, min: m })
  }
  const setAmpm = (ap: 'AM' | 'PM') => {
    const d = sel ?? defaultDateParts(min)
    let h = d.h % 12
    if (ap === 'PM') h += 12
    emit({ ...d, h })
  }

  // build the 6-week grid for the visible month
  const cells = useMemo(() => {
    const first = startOfMonth(view)
    const start = new Date(first)
    start.setDate(first.getDate() - first.getDay()) // back to Sunday
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start)
      d.setDate(start.getDate() + i)
      return d
    })
  }, [view])

  const label = sel
    ? new Date(sel.y, sel.mo, sel.d, sel.h, sel.min).toLocaleString('en-GB', {
        weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hour12: true,
      })
    : ''

  return (
    <div className="dtp" ref={ref}>
      <button type="button" className={`dtp-field ${open ? 'open' : ''}`} onClick={() => setOpen(o => !o)}>
        <span className={label ? 'dtp-val' : 'dtp-ph'}>{label || 'Select draw date & time…'}</span>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <rect x="3" y="4" width="18" height="18" rx="3" /><path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
      </button>

      {open && (
        <div className="dtp-pop">
          {/* calendar */}
          <div className="dtp-cal">
            <div className="dtp-cal-head">
              <button type="button" className="dtp-nav" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))}>‹</button>
              <span className="dtp-month">{MONTHS[view.getMonth()]} {view.getFullYear()}</span>
              <button type="button" className="dtp-nav" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))}>›</button>
            </div>
            <div className="dtp-wd">{WD.map(w => <span key={w}>{w}</span>)}</div>
            <div className="dtp-grid">
              {cells.map((d, i) => {
                const inMonth = d.getMonth() === view.getMonth()
                const key = ymd(d)
                const disabled = (minDay ? key < minDay : false) || (maxDay ? key > maxDay : false)
                const selected = sel && key === `${sel.y}-${pad(sel.mo + 1)}-${pad(sel.d)}`
                const isToday = key === ymd(new Date())
                return (
                  <button key={i} type="button" disabled={disabled}
                    onClick={() => pickDay(d)}
                    className={`dtp-day${selected ? ' sel' : ''}${!inMonth ? ' out' : ''}${isToday && !selected ? ' today' : ''}`}>
                    {d.getDate()}
                  </button>
                )
              })}
            </div>
          </div>

          {/* time */}
          <div className="dtp-time">
            <div className="dtp-time-label">Time</div>
            <div className="dtp-time-row">
              <select className="dtp-sel" value={hour12} onChange={e => setHour12(+e.target.value)}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map(h => <option key={h} value={h}>{pad(h)}</option>)}
              </select>
              <span className="dtp-colon">:</span>
              <select className="dtp-sel" value={minute} onChange={e => setMinute(+e.target.value)}>
                {Array.from({ length: 60 }, (_, i) => i).map(m => <option key={m} value={m}>{pad(m)}</option>)}
              </select>
              <div className="dtp-ampm">
                {(['AM', 'PM'] as const).map(ap => (
                  <button key={ap} type="button" className={`dtp-ampm-btn${ampm === ap ? ' on' : ''}`} onClick={() => setAmpm(ap)}>{ap}</button>
                ))}
              </div>
            </div>
            <div className="dtp-foot">
              <button type="button" className="dtp-clear" onClick={() => { onChange(''); }}>Clear</button>
              <button type="button" className="dtp-done" onClick={() => setOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        .dtp { position: relative; }
        .dtp-field {
          width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px;
          background: var(--bg-input); border: 1px solid var(--border); color: var(--text-primary);
          border-radius: 10px; padding: 10px 14px; font-size: 14px; cursor: pointer; text-align: left;
          transition: border-color .15s, box-shadow .15s;
        }
        .dtp-field:hover { border-color: var(--accent-hover); }
        .dtp-field.open { border-color: var(--accent-hover); box-shadow: 0 0 0 3px var(--accent-glow); }
        .dtp-field svg { color: var(--accent); flex-shrink: 0; }
        .dtp-val { color: var(--text-primary); font-weight: 500; }
        .dtp-ph { color: var(--text-secondary); }

        .dtp-pop {
          position: absolute; z-index: 60; top: calc(100% + 8px); left: 0;
          display: flex; flex-wrap: wrap; gap: 4px;
          background: var(--bg-card); border: 1px solid var(--border); border-radius: 18px;
          box-shadow: 0 20px 60px rgba(28,63,42,.20); padding: 14px; min-width: 300px;
          animation: dtp-in .16s ease-out;
        }
        @keyframes dtp-in { from { opacity: 0; transform: translateY(-6px) } to { opacity: 1; transform: none } }

        .dtp-cal { width: 272px; }
        .dtp-cal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
        .dtp-month {
          font-family: var(--font-cormorant), 'Cormorant Garamond', serif;
          font-size: 1.15rem; font-weight: 600; color: var(--accent);
        }
        .dtp-nav {
          width: 30px; height: 30px; border-radius: 9px; border: 1px solid var(--border);
          background: var(--bg-card); color: var(--text-secondary); cursor: pointer; font-size: 17px; line-height: 1;
          display: flex; align-items: center; justify-content: center; transition: background .15s, color .15s;
        }
        .dtp-nav:hover { background: var(--accent-glow); color: var(--accent); }
        .dtp-wd { display: grid; grid-template-columns: repeat(7,1fr); margin-bottom: 4px; }
        .dtp-wd span { text-align: center; font-size: 11px; font-weight: 600; color: var(--text-secondary); padding: 4px 0; }
        .dtp-grid { display: grid; grid-template-columns: repeat(7,1fr); gap: 2px; }
        .dtp-day {
          aspect-ratio: 1; border: none; background: none; border-radius: 9px; cursor: pointer;
          font-size: 13px; color: var(--text-primary); transition: background .12s, color .12s;
        }
        .dtp-day:hover:not(:disabled):not(.sel) { background: var(--accent-glow); }
        .dtp-day.out { color: var(--text-secondary); opacity: .45; }
        .dtp-day.today { box-shadow: inset 0 0 0 1px var(--gold); color: var(--gold); font-weight: 700; }
        .dtp-day.sel {
          background: linear-gradient(135deg, #1C3F2A, #2E6B50); color: #fff; font-weight: 700;
          box-shadow: 0 4px 12px rgba(28,63,42,.3);
        }
        .dtp-day:disabled { color: var(--text-secondary); opacity: .3; cursor: not-allowed; }

        .dtp-time { flex: 1; min-width: 150px; display: flex; flex-direction: column; padding-left: 6px; }
        .dtp-time-label { font-size: 11px; font-weight: 600; color: var(--text-secondary); margin: 2px 0 8px; }
        .dtp-time-row { display: flex; align-items: center; gap: 6px; }
        .dtp-sel {
          appearance: none; -webkit-appearance: none; text-align: center;
          background: var(--bg-input); border: 1px solid var(--border); color: var(--text-primary);
          border-radius: 10px; padding: 10px 8px; font-size: 15px; font-weight: 600; cursor: pointer; outline: none;
          font-variant-numeric: tabular-nums;
        }
        .dtp-sel:focus { border-color: var(--accent-hover); }
        .dtp-colon { font-weight: 700; color: var(--text-secondary); }
        .dtp-ampm { display: flex; flex-direction: column; gap: 4px; margin-left: 4px; }
        .dtp-ampm-btn {
          padding: 4px 10px; border-radius: 8px; border: 1px solid var(--border);
          background: var(--bg-card); color: var(--text-secondary); cursor: pointer; font-size: 12px; font-weight: 700;
          transition: all .15s;
        }
        .dtp-ampm-btn.on { background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; border-color: transparent; }
        .dtp-foot { margin-top: auto; display: flex; align-items: center; justify-content: space-between; padding-top: 12px; gap: 8px; }
        .dtp-clear { background: none; border: none; color: var(--text-secondary); font-size: 13px; cursor: pointer; padding: 6px 4px; }
        .dtp-clear:hover { color: var(--error); }
        .dtp-done {
          background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; border: none; cursor: pointer;
          border-radius: 9px; padding: 8px 18px; font-size: 13px; font-weight: 700;
        }

        @media (max-width: 520px) {
          .dtp-pop { flex-direction: column; min-width: 286px; }
          .dtp-cal { width: 100%; }
          .dtp-time { padding-left: 0; padding-top: 8px; border-top: 1px solid var(--border); margin-top: 4px; }
        }
      `}</style>
    </div>
  )
}

function defaultDateParts(min?: Date) {
  const base = min ?? new Date()
  return { y: base.getFullYear(), mo: base.getMonth(), d: base.getDate(), h: 12, min: 0 }
}
