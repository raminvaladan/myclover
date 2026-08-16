'use client'

import { useRouter, useSearchParams, usePathname } from 'next/navigation'
import { useState, useEffect } from 'react'
import Listbox from '@/components/ui/Listbox'

/**
 * MY CLOVER admin — search + filter chips + sort, once.
 *
 * ── What was actually duplicated (marketplace AD1) ───────────────────────────────────────────────
 * Six toolbars (lotteries, users, comments, matches, support, audit) each carried their own copy of
 * `setParam`, the 350 ms debounce effect, the magnifier SVG, the clear button, the chip row and the
 * sort `<select>`. The URL contract they implement is identical: filters live in the query string
 * and the server component re-reads them.
 *
 * 🩸 **The native `<select>` is gone, and that is not cosmetic.** This platform learned once that a
 * `<select>`'s OPEN list is painted by the operating system — `<option>` takes almost no CSS, so a
 * control themed while closed reverts to Windows grey the moment it is clicked. Every one of those
 * six toolbars had one. Fixing it here fixes it in all of them at once, which is precisely why the
 * primitive comes before the new marketplace consoles rather than after. `Listbox` positions its
 * popup in viewport coordinates, so it survives the `overflow:hidden` panels these pages use.
 *
 * ⚠️ Any filter change RESETS `page`. Keeping the old page number while the result set changes
 * underneath is how an admin lands on an empty page 4 of a 2-page list.
 */

export interface ToolbarChip {
  value: string
  label: string
  count?: number
  /** `.warnchip` — amber outline for a filter that means "needs attention". */
  warn?: boolean
}

export interface ToolbarSelect {
  /** Query-string key this control owns. */
  param: string
  /** Accessible name — the control has no visible `<label>`. */
  label: string
  options: { value: string; label: string }[]
  /** Value treated as "unset": removed from the URL rather than written. */
  defaultValue: string
}

export default function AdminToolbar({
  searchPlaceholder, searchParam = 'q', chipParam = 'status', chips, selects = [], children,
}: {
  searchPlaceholder: string
  searchParam?: string
  chipParam?: string
  chips?: ToolbarChip[]
  selects?: ToolbarSelect[]
  /** Extra controls (export buttons, date ranges) rendered at the end of the bar. */
  children?: React.ReactNode
}) {
  const router = useRouter()
  const sp = useSearchParams()
  const pathname = usePathname()
  const urlQ = sp.get(searchParam) || ''
  // A primitive snapshot of the query string: safe to put in a dependency array, unlike the
  // `sp` object, which is a fresh instance on every render.
  const spString = sp.toString()

  const [q, setQ] = useState(urlQ)

  // The search box needs local state to stay responsive while typing, but the URL is the source of
  // truth — and the back button changes it without touching this component. Adjusting state DURING
  // RENDER (React's documented pattern) rather than in an effect means the input never paints one
  // frame of stale text, and it costs no extra commit.
  const [syncedQ, setSyncedQ] = useState(urlQ)
  if (urlQ !== syncedQ) {
    setSyncedQ(urlQ)
    setQ(urlQ)
  }

  const setParam = (key: string, value: string, unset: string) => {
    const p = new URLSearchParams(spString)
    if (value && value !== unset) p.set(key, value)
    else p.delete(key)
    if (key !== 'page') p.delete('page')
    router.push(`${pathname}?${p.toString()}`)
  }

  // Debounced search. Everything it reads is either primitive or stable, so the dependency list is
  // honest — no ref smuggled in to hide a dependency. When the push lands, `urlQ` catches up to `q`
  // and the re-run exits at the guard, so this cannot loop.
  useEffect(() => {
    if (q === urlQ) return
    const t = setTimeout(() => {
      const p = new URLSearchParams(spString)
      if (q) p.set(searchParam, q)
      else p.delete(searchParam)
      p.delete('page')
      router.push(`${pathname}?${p.toString()}`)
    }, 350)
    return () => clearTimeout(t)
  }, [q, urlQ, spString, searchParam, pathname, router])

  const activeChip = sp.get(chipParam) || 'all'

  return (
    <div className="adm-toolbar">
      <div className="adm-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={searchPlaceholder}
          spellCheck={false}
          aria-label={searchPlaceholder}
        />
        {q && <button type="button" className="adm-search-x" onClick={() => setQ('')} aria-label="Clear search">×</button>}
      </div>

      {chips && chips.length > 0 && (
        <div className="adm-chips">
          {chips.map((c) => (
            <button
              key={c.value}
              type="button"
              className={`adm-chip ${c.warn ? 'warnchip' : ''} ${activeChip === c.value ? 'active' : ''}`}
              aria-pressed={activeChip === c.value}
              onClick={() => setParam(chipParam, c.value, 'all')}
            >
              {c.label}{c.count != null && <span className="adm-chip-n">{c.count}</span>}
            </button>
          ))}
        </div>
      )}

      {selects.map((s) => (
        <Listbox
          key={s.param}
          className="adm-lb"
          label={s.label}
          value={sp.get(s.param) || s.defaultValue}
          options={s.options}
          onChange={(v) => setParam(s.param, v, s.defaultValue)}
        />
      ))}

      {children}
    </div>
  )
}
