'use client'

import AdminToolbar from '../AdminToolbar'

type Counts = { all: number; active: number; drawing: number; refunds: number; completed: number; draft: number; cancelled: number; pinned: number; hidden: number }

/**
 * Search + filter controls for the lottery list. AD1: this used to carry its own copy of `setParam`,
 * the 350 ms debounce, the search markup and a native `<select>` — all of which now live in
 * `AdminToolbar`. What is left is the only part that was ever specific to lotteries: which chips,
 * and which sorts.
 */
export default function LotteriesToolbar({ counts }: { counts: Counts }) {
  return (
    <AdminToolbar
      searchPlaceholder="Search title, creator or ID…"
      chips={[
        { value: 'all', label: 'All', count: counts.all },
        { value: 'active', label: 'Active', count: counts.active },
        { value: 'drawing', label: 'Drawing', count: counts.drawing },
        { value: 'refunds', label: '↩ Refunds', count: counts.refunds, warn: true },
        { value: 'completed', label: 'Completed', count: counts.completed },
        { value: 'draft', label: 'Draft', count: counts.draft },
        { value: 'cancelled', label: 'Cancelled', count: counts.cancelled },
        { value: 'pinned', label: '📌 Pinned', count: counts.pinned },
        { value: 'hidden', label: '🚫 Hidden', count: counts.hidden },
      ]}
      selects={[{
        param: 'sort',
        label: 'Sort lotteries',
        defaultValue: 'recent',
        options: [
          { value: 'recent', label: 'Newest' },
          { value: 'collected', label: 'Most collected' },
          { value: 'tickets', label: 'Most tickets' },
          { value: 'ending', label: 'Ending soonest' },
        ],
      }]}
    />
  )
}
