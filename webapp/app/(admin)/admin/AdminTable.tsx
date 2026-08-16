import type { ReactNode } from 'react'

/**
 * MY CLOVER admin — the list table, once.
 *
 * ── Why this exists (marketplace AD1) ────────────────────────────────────────────────────────────
 * `.adm-table` was never the problem: the CSS has always been shared. What was copy-pasted was the
 * REACT around it — the `<div className="adm-panel" style={{padding:0,overflow:'hidden'}}>` wrapper,
 * the `rows.length === 0 ? <div className="adm-empty"> … ` fork, the `<thead>` whose `style={{
 * textAlign:'right' }}` had to be repeated on the matching `<td className="num">`, and the `key`.
 * Seven pages carried their own copy, and they had already drifted: some panels set `overflow`,
 * some did not; some empty states ended in a leaf emoji, some did not.
 *
 * This is deliberately a SERVER component — no `'use client'`. Every admin list page is server-
 * rendered and none of them needs the table itself to be interactive; making it a client component
 * would drag each page's row data across the serialization boundary for nothing.
 *
 * The alignment rule is the one piece of real logic here: a column declares `align: 'right'` ONCE
 * and both the header and every cell follow, because the copy-pasted version let them disagree.
 */

export interface AdminColumn<T> {
  /** Stable identity for React's key — not rendered. */
  key: string
  header: ReactNode
  /** Defaults to left. `right` also applies `.num` (tabular figures + weight) to the cells. */
  align?: 'left' | 'right'
  /** Extra classes for the CELLS (not the header) — e.g. `muted`. */
  cellClass?: string
  render: (row: T) => ReactNode
}

export default function AdminTable<T>({
  columns, rows, rowKey, empty = 'Nothing matches these filters 🍃', dense,
}: {
  columns: AdminColumn<T>[]
  rows: T[]
  rowKey: (row: T) => string
  /** Shown INSTEAD of the table when there are no rows — never an empty table with headers. */
  empty?: ReactNode
  /** `.adm-utable` — the roomier two-line-cell variant used by the user/lottery lists. */
  dense?: boolean
}) {
  return (
    <div className="adm-panel" style={{ padding: 0, overflow: 'hidden' }}>
      {rows.length === 0 ? (
        <div className="adm-empty">{empty}</div>
      ) : (
        <table className={`adm-table ${dense ? '' : 'adm-utable'}`}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} style={c.align === 'right' ? { textAlign: 'right' } : undefined}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={[c.align === 'right' ? 'num' : '', c.cellClass || ''].filter(Boolean).join(' ') || undefined}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
