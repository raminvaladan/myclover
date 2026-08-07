'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useAnchoredPopup } from '@/lib/ui/use-anchored-popup'
import Listbox from '@/components/ui/Listbox'

const pad = (n: number) => String(n).padStart(2, '0')
const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1)
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

// value format: 'YYYY-MM-DDTHH:mm' (local, 24h)
function parse(value: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value)
  if (!m) return null
  return { y: +m[1], mo: +m[2] - 1, d: +m[3], h: +m[4], min: +m[5] }
}

/**
 * The platform's own date-and-time control. Built for the lottery form; the tournament host wizard
 * uses it too since 2026-08-03, which is the point — a creator setting a draw time and a creator
 * setting a registration deadline should be handling the same control, not one custom calendar and
 * one browser-default `datetime-local` that looks like it belongs to a different application.
 *
 * The value format is deliberately identical to `<input type="datetime-local">` — local
 * `YYYY-MM-DDTHH:mm`, no zone — so swapping one for the other changes nothing downstream.
 */
export default function DateTimePicker({
  value,
  onChange,
  min,
  max,
  placeholder,
  escapeClipping = false,
}: {
  value: string
  onChange: (v: string) => void
  min?: Date
  max?: Date
  /** What the trigger says when nothing is chosen. Passed in because only the caller knows the noun. */
  placeholder?: string
  /**
   * Position the popup in VIEWPORT coordinates instead of under the trigger.
   *
   * 🩸 Off by default so the lottery form keeps the behaviour it has always had. The tournament
   * wizard needs it: `.tn-panel` sets `overflow: hidden` to round its accent rail, which cuts the
   * calendar off at the panel edge — precisely where the deadline field sits. See
   * {@link useAnchoredPopup}.
   */
  escapeClipping?: boolean
}) {
  const locale = useLocale()
  const t = useTranslations('datePicker')
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  useAnchoredPopup(open && escapeClipping, ref, popRef, { gap: 8 })
  const parsed = parse(value)

  useEffect(() => { const id = requestAnimationFrame(() => setMounted(true)); return () => cancelAnimationFrame(id) }, [])

  const [view, setView] = useState<Date>(() =>
    parsed ? new Date(parsed.y, parsed.mo, 1) : startOfMonth(min ?? new Date())
  )

  // keep the visible month in sync when the selected value lands on a new month
  useEffect(() => {
    if (!parsed) return
    const id = requestAnimationFrame(() => setView(v =>
      v.getFullYear() === parsed.y && v.getMonth() === parsed.mo ? v : new Date(parsed.y, parsed.mo, 1)
    ))
    return () => cancelAnimationFrame(id)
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

  // ── Intl-localized names (month header, weekday row) — respects the user's language ──
  const weekdays = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' })
    // 2023-01-01 was a Sunday — build Sun…Sat in the active locale
    return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2023, 0, 1 + i)))
  }, [locale])
  const monthLabel = useMemo(
    () => new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(view),
    [locale, view],
  )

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

  // ── Quick date presets (relative to `min`/now, clamped to `max`) ──
  const applyPreset = (offset: { days?: number; months?: number }) => {
    const base = new Date(min ?? new Date())
    base.setHours(0, 0, 0, 0)
    if (offset.days) base.setDate(base.getDate() + offset.days)
    if (offset.months) base.setMonth(base.getMonth() + offset.months)
    const time = sel ? { h: sel.h, min: sel.min } : { h: 12, min: 0 }
    let target = new Date(base.getFullYear(), base.getMonth(), base.getDate(), time.h, time.min)
    if (max && target > max) target = max
    if (min && target < min) target = new Date(min)
    emit({ y: target.getFullYear(), mo: target.getMonth(), d: target.getDate(), h: target.getHours(), min: target.getMinutes() })
    setView(new Date(target.getFullYear(), target.getMonth(), 1))
  }
  const PRESETS: { label: string; offset: { days?: number; months?: number } }[] = [
    { label: t('plusDays', { n: 1 }), offset: { days: 1 } },
    { label: t('plusDays', { n: 3 }), offset: { days: 3 } },
    { label: t('plusWeek'), offset: { days: 7 } },
    { label: t('plusMonth'), offset: { months: 1 } },
  ]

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

  const selectedDate = sel ? new Date(sel.y, sel.mo, sel.d, sel.h, sel.min) : null
  const label = selectedDate
    ? new Intl.DateTimeFormat(locale, {
        weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hour12: true,
      }).format(selectedDate)
    : ''
  const relative = mounted && selectedDate ? relativeLabel(selectedDate, locale) : ''

  return (
    <div className="dtp" ref={ref}>
      <button type="button" className={`dtp-field ${open ? 'open' : ''} ${label ? 'has-val' : ''}`} onClick={() => setOpen(o => !o)}>
        <span className="dtp-ico" aria-hidden>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <rect x="3" y="4" width="18" height="18" rx="3" /><path d="M16 2v4M8 2v4M3 10h18" />
          </svg>
        </span>
        <span className="dtp-txt">
          <span className={label ? 'dtp-val' : 'dtp-ph'}>{label || placeholder || t('placeholder')}</span>
          {relative && <span className="dtp-rel">{relative}</span>}
        </span>
        <svg className="dtp-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div className={`dtp-pop${escapeClipping ? ' dtp-pop-fixed' : ''}`} ref={popRef}>
          {/* quick presets */}
          <div className="dtp-presets">
            {PRESETS.map(p => (
              <button key={p.label} type="button" className="dtp-chip" onClick={() => applyPreset(p.offset)}>{p.label}</button>
            ))}
          </div>

          <div className="dtp-body">
            {/* calendar */}
            <div className="dtp-cal">
              <div className="dtp-cal-head">
                <button type="button" className="dtp-nav" aria-label={t('prevMonth')} onClick={() => setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))}>‹</button>
                <span className="dtp-month">{monthLabel}</span>
                <button type="button" className="dtp-nav" aria-label={t('nextMonth')} onClick={() => setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))}>›</button>
              </div>
              <div className="dtp-wd">{weekdays.map((w, i) => <span key={i}>{w}</span>)}</div>
              <div className="dtp-grid">
                {cells.map((d, i) => {
                  const inMonth = d.getMonth() === view.getMonth()
                  const key = ymd(d)
                  const disabled = (minDay ? key < minDay : false) || (maxDay ? key > maxDay : false)
                  const selected = sel && key === `${sel.y}-${pad(sel.mo + 1)}-${pad(sel.d)}`
                  const isToday = mounted && key === ymd(new Date())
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
              <div className="dtp-time-label">{t('time')}</div>
              {/* 🩸 Themed listboxes, not `<select>`s. An `<option>` list is painted by the OS and
                  takes essentially no CSS, so these two were the last place in the wizard where
                  clicking a control opened something that did not look like the app. */}
              <div className="dtp-time-row">
                <Listbox
                  className="dtp-lbx" label={t('hour')} value={String(hour12)}
                  onChange={v => setHour12(+v)}
                  options={Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: pad(i + 1) }))}
                />
                <span className="dtp-colon">:</span>
                <Listbox
                  className="dtp-lbx" label={t('minute')} value={String(minute)}
                  onChange={v => setMinute(+v)}
                  options={Array.from({ length: 60 }, (_, i) => ({ value: String(i), label: pad(i) }))}
                />
                <div className="dtp-ampm">
                  {(['AM', 'PM'] as const).map(ap => (
                    <button key={ap} type="button" className={`dtp-ampm-btn${ampm === ap ? ' on' : ''}`} onClick={() => setAmpm(ap)}>{ap}</button>
                  ))}
                </div>
              </div>
              <div className="dtp-foot">
                <button type="button" className="dtp-clear" onClick={() => { onChange('') }}>{t('clear')}</button>
                <button type="button" className="dtp-done" onClick={() => setOpen(false)}>{t('done')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      <style>{`
        .dtp { position: relative; }
        .dtp-field {
          width: 100%; display: flex; align-items: center; gap: 11px;
          background: var(--bg-input); border: 1px solid var(--border); color: var(--text-primary);
          border-radius: 12px; padding: 9px 12px; font-size: 14px; cursor: pointer; text-align: left;
          transition: border-color .18s, box-shadow .18s, background .18s;
        }
        .dtp-field:hover { border-color: var(--accent-hover); }
        .dtp-field.open { border-color: var(--accent-hover); box-shadow: 0 0 0 3px var(--accent-glow); background: var(--bg-card); }
        .dtp-ico {
          flex-shrink: 0; width: 32px; height: 32px; border-radius: 9px; display: flex; align-items: center; justify-content: center;
          background: linear-gradient(135deg, rgba(28,63,42,.10), rgba(46,107,80,.14)); color: var(--accent);
          transition: transform .18s;
        }
        .dtp-field:hover .dtp-ico, .dtp-field.open .dtp-ico { transform: scale(1.06); }
        .dtp-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
        .dtp-val { color: var(--text-primary); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .dtp-ph { color: var(--text-secondary); }
        .dtp-rel { font-size: 11px; color: var(--accent-hover); font-weight: 600; margin-top: 1px; }
        .dtp-chev { color: var(--text-secondary); flex-shrink: 0; transition: transform .2s; }
        .dtp-field.open .dtp-chev { transform: rotate(180deg); color: var(--accent); }

        .dtp-pop {
          position: absolute; z-index: 60; top: calc(100% + 8px); left: 0;
          background: var(--bg-card); border: 1px solid var(--border); border-radius: 18px;
          box-shadow: 0 24px 70px rgba(28,63,42,.22); padding: 14px; min-width: 312px;
          animation: dtp-in .18s cubic-bezier(.2,.8,.2,1);
        }
        /* The escape hatch: viewport coordinates written straight onto the node by
           useAnchoredPopup, so no ancestor's overflow can cut the calendar in half. The offsets are
           reset here because the hook sets whichever of top/bottom it picked.
           NOTE: this whole block is a JS template literal -- no backticks in these comments. */
        .dtp-pop-fixed {
          position: fixed; z-index: 220; top: auto; left: auto;
          max-width: calc(100vw - 16px); overflow: auto;
        }
        @keyframes dtp-in { from { opacity: 0; transform: translateY(-8px) scale(.98) } to { opacity: 1; transform: none } }

        .dtp-presets { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
        .dtp-chip {
          flex: 1 1 auto; padding: 7px 10px; border-radius: 999px; border: 1px solid var(--border);
          background: var(--bg-input); color: var(--text-secondary); cursor: pointer; font-size: 12px; font-weight: 600;
          white-space: nowrap; transition: all .15s;
        }
        .dtp-chip:hover { border-color: var(--accent-hover); color: var(--accent); background: var(--accent-glow); transform: translateY(-1px); }
        .dtp-chip:active { transform: translateY(0); }

        .dtp-body { display: flex; flex-wrap: wrap; gap: 6px; }
        .dtp-cal { width: 280px; }
        .dtp-cal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
        .dtp-month {
          font-family: var(--font-cormorant), 'Cormorant Garamond', serif;
          font-size: 1.2rem; font-weight: 600; color: var(--accent); text-transform: capitalize;
        }
        .dtp-nav {
          width: 30px; height: 30px; border-radius: 9px; border: 1px solid var(--border);
          background: var(--bg-card); color: var(--text-secondary); cursor: pointer; font-size: 17px; line-height: 1;
          display: flex; align-items: center; justify-content: center; transition: background .15s, color .15s, transform .1s;
        }
        .dtp-nav:hover { background: var(--accent-glow); color: var(--accent); }
        .dtp-nav:active { transform: scale(.92); }
        .dtp-wd { display: grid; grid-template-columns: repeat(7,1fr); margin-bottom: 4px; }
        .dtp-wd span { text-align: center; font-size: 10.5px; font-weight: 700; color: var(--text-secondary); padding: 4px 0; text-transform: uppercase; letter-spacing: .02em; }
        .dtp-grid { display: grid; grid-template-columns: repeat(7,1fr); gap: 2px; }
        .dtp-day {
          aspect-ratio: 1; border: none; background: none; border-radius: 10px; cursor: pointer;
          font-size: 13px; font-weight: 500; color: var(--text-primary); transition: background .12s, color .12s, transform .1s;
        }
        .dtp-day:hover:not(:disabled):not(.sel) { background: var(--accent-glow); transform: scale(1.05); }
        .dtp-day.out { color: var(--text-secondary); opacity: .4; }
        .dtp-day.today { box-shadow: inset 0 0 0 1.5px var(--gold); color: var(--gold); font-weight: 700; }
        .dtp-day.sel {
          background: linear-gradient(135deg, #1C3F2A, #2E6B50); color: #fff; font-weight: 700;
          box-shadow: 0 4px 14px rgba(28,63,42,.34);
        }
        .dtp-day:disabled { color: var(--text-secondary); opacity: .28; cursor: not-allowed; }

        /* 🩸 min-width has to be what the ROW actually needs, not a guess. It said 152px while the
           row (two 66px listboxes, a colon, a 6px gap each side and the AM/PM stack) measures 202px,
           so flex was free to squeeze this column to 165px — and because a flex row overflows rather
           than shrinks its items, AM/PM simply escaped through the right edge of the popup instead of
           the column wrapping under the calendar the way the dtp-body flex-wrap intends. Ramin's
           screenshot is that, ~40px out. The honest minimum makes the wrap happen.
           (No backticks in here — see the note above dtp-pop-fixed: this block is a template literal.) */
        .dtp-time { flex: 1; min-width: 208px; display: flex; flex-direction: column; padding-left: 8px; }
        .dtp-time-label { font-size: 10.5px; font-weight: 700; color: var(--text-secondary); margin: 2px 0 8px; text-transform: uppercase; letter-spacing: .04em; }
        /* Wrap is the backstop: if a future control or a longer translation ever makes the row wider
           than the column again, AM/PM drops to a second line instead of leaving the card. */
        .dtp-time-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .dtp-lbx { width: 66px; flex: none; }
        .dtp-lbx .lbx-trigger { padding: 9px 8px 9px 11px; font-size: 15px; font-weight: 700; }
        .dtp-lbx .lbx-value { font-variant-numeric: tabular-nums; }
        .dtp-colon { font-weight: 800; color: var(--text-secondary); }
        .dtp-ampm { display: flex; flex-direction: column; gap: 4px; margin-left: 4px; }
        .dtp-ampm-btn {
          padding: 4px 11px; border-radius: 8px; border: 1px solid var(--border);
          background: var(--bg-card); color: var(--text-secondary); cursor: pointer; font-size: 12px; font-weight: 800;
          transition: all .15s;
        }
        .dtp-ampm-btn:hover { border-color: var(--accent-hover); }
        .dtp-ampm-btn.on { background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; border-color: transparent; box-shadow: 0 3px 10px rgba(28,63,42,.28); }
        .dtp-foot { margin-top: auto; display: flex; align-items: center; justify-content: space-between; padding-top: 14px; gap: 8px; }
        .dtp-clear { background: none; border: none; color: var(--text-secondary); font-size: 13px; cursor: pointer; padding: 6px 4px; font-weight: 600; transition: color .15s; }
        .dtp-clear:hover { color: var(--error); }
        .dtp-done {
          background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; border: none; cursor: pointer;
          border-radius: 10px; padding: 9px 20px; font-size: 13px; font-weight: 700; box-shadow: 0 4px 12px rgba(28,63,42,.26);
          transition: transform .12s, box-shadow .15s;
        }
        .dtp-done:hover { transform: translateY(-1px); box-shadow: 0 6px 16px rgba(28,63,42,.32); }
        .dtp-done:active { transform: translateY(0); }

        @media (max-width: 520px) {
          .dtp-body { flex-direction: column; }
          .dtp-cal { width: 100%; }
          .dtp-time { padding-left: 0; padding-top: 10px; border-top: 1px solid var(--border); margin-top: 6px; }
        }
      `}</style>
    </div>
  )
}

// A localized "in 5 days" / "in 3 hours" readout via Intl.RelativeTimeFormat (no i18n keys needed).
function relativeLabel(target: Date, locale: string): string {
  const diffMs = target.getTime() - Date.now()
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const mins = Math.round(diffMs / 60000)
  if (Math.abs(mins) < 60) return rtf.format(mins, 'minute')
  const hours = Math.round(mins / 60)
  if (Math.abs(hours) < 48) return rtf.format(hours, 'hour')
  const days = Math.round(hours / 24)
  if (Math.abs(days) < 45) return rtf.format(days, 'day')
  return rtf.format(Math.round(days / 30), 'month')
}

function defaultDateParts(min?: Date) {
  const base = min ?? new Date()
  return { y: base.getFullYear(), mo: base.getMonth(), d: base.getDate(), h: 12, min: 0 }
}
