'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * A styled chain/network picker with per-chain coin icons — the pretty replacement for the raw
 * <select> pickers on the wallet page (native <option> can't render images). Used in three places:
 *   • the dark hero balance card (`dark`),
 *   • the light DEPOSIT · RECEIVE card,
 *   • the per-network Transactions card.
 * Disabled options ("coming soon" chains) stay visible but unclickable. Closes on outside-click / Esc.
 */
export interface ChainSelectOption {
  code: string
  label: string
  /** icon path (see lib/chains.chainIcon) or null → lettered fallback circle. */
  icon: string | null
  disabled?: boolean
  /** trailing hint, e.g. "coming soon". */
  hint?: string
}

function Glyph({ src, label, size, dark }: { src: string | null; label: string; size: number; dark: boolean }) {
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" width={size} height={size} style={{ display: 'block', borderRadius: '50%', flexShrink: 0 }} />
  }
  return (
    <span style={{
      width: size, height: size, borderRadius: '50%', flexShrink: 0, lineHeight: 1,
      background: dark ? 'rgba(255,255,255,0.14)' : 'var(--bg-input)',
      border: dark ? '1px solid rgba(255,255,255,0.2)' : '1px solid var(--border)',
      color: dark ? '#fff' : 'var(--text-secondary)', fontWeight: 700, fontSize: Math.max(8, Math.round(size * 0.34)),
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    }}>{label.slice(0, 1).toUpperCase()}</span>
  )
}

export default function ChainSelect({
  value, options, onChange, dark = false, ariaLabel, minWidth = 176,
}: {
  value: string
  options: ChainSelectOption[]
  onChange: (code: string) => void
  dark?: boolean
  ariaLabel?: string
  minWidth?: number
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const selected = options.find(o => o.code === value) ?? null

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey) }
  }, [open])

  const btnBg = dark ? 'rgba(255,255,255,0.1)' : 'var(--bg-input)'
  const btnBorder = dark ? '1px solid rgba(255,255,255,0.18)' : '1px solid var(--border)'
  const btnColor = dark ? '#fff' : 'var(--text-primary)'
  const menuBg = dark ? '#22513A' : 'var(--bg-card)'
  const menuBorder = dark ? '1px solid rgba(255,255,255,0.16)' : '1px solid var(--border)'
  const hoverBg = dark ? 'rgba(255,255,255,0.08)' : 'var(--bg-input)'
  const selBg = dark ? 'rgba(255,255,255,0.14)' : 'rgba(46,107,80,0.1)'

  return (
    <div ref={ref} style={{ position: 'relative', flexShrink: 0 }}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}
        className="flex items-center gap-2 rounded-full text-xs font-medium"
        style={{ background: btnBg, border: btnBorder, color: btnColor, cursor: 'pointer', padding: '5px 10px 5px 7px', minWidth }}>
        <Glyph src={selected?.icon ?? null} label={selected?.label ?? '?'} size={18} dark={dark} />
        <span className="flex-1 text-left truncate">{selected?.label ?? '—'}</span>
        <span aria-hidden style={{ opacity: 0.6, transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'none', fontSize: 10 }}>▾</span>
      </button>
      {open && (
        <div role="listbox" className="absolute right-0 z-50 rounded-xl overflow-y-auto"
          style={{ top: 'calc(100% + 6px)', minWidth: Math.max(minWidth, 208), maxHeight: 264, background: menuBg, border: menuBorder, boxShadow: '0 18px 44px -14px rgba(0,0,0,0.45)' }}>
          {options.map(o => {
            const isSel = o.code === value
            return (
              <button key={o.code} type="button" role="option" aria-selected={isSel} disabled={o.disabled}
                onClick={() => { if (o.disabled) return; onChange(o.code); setOpen(false) }}
                onMouseEnter={e => { if (!o.disabled && !isSel) e.currentTarget.style.background = hoverBg }}
                onMouseLeave={e => { if (!isSel) e.currentTarget.style.background = 'transparent' }}
                className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left"
                style={{ background: isSel ? selBg : 'transparent', color: btnColor, border: 'none', cursor: o.disabled ? 'not-allowed' : 'pointer', opacity: o.disabled ? 0.5 : 1 }}>
                <Glyph src={o.icon} label={o.label} size={20} dark={dark} />
                <span className="flex-1 text-xs font-medium truncate">{o.label}</span>
                {o.hint && <span className="text-[10px] flex-shrink-0" style={{ opacity: 0.6 }}>{o.hint}</span>}
                {isSel && <span aria-hidden className="text-xs flex-shrink-0" style={{ color: dark ? '#7ee0a8' : 'var(--success)' }}>✓</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
