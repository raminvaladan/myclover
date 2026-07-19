'use client'

import type { Accounting } from '@/lib/admin/finance'

/** Client-only CSV export of the P&L summary + per-bucket series. */
export default function ExportCsv({ acct }: { acct: Accounting }) {
  const download = () => {
    // Native-coin-only: every figure is TRX (the platform's settlement coin), never USD.
    const rows: (string | number)[][] = [
      ['MY CLOVER — Accounting', acct.windowLabel, acct.networkLabel],
      ['Generated', new Date().toISOString()],
      [],
      ['Section', 'Line', 'TRX'],
      ['Revenue', 'Platform fees', acct.revenue.platformFees.toFixed(6)],
      ['Revenue', 'Total', acct.revenue.total.toFixed(6)],
      ['Costs', 'Network gas', (-acct.costs.gas).toFixed(6)],
      ['Costs', 'Total', (-acct.costs.total).toFixed(6)],
      ['Result', 'Net profit', acct.netProfit.toFixed(6)],
      ['Result', 'Margin %', acct.marginPct.toFixed(1)],
      ['Result', 'GMV (ticket sales)', acct.gmv.toFixed(6)],
      ['Result', 'Take-rate %', acct.takeRatePct.toFixed(1)],
      ['Pass-through', 'Prizes paid', acct.passthrough.prizes.toFixed(6)],
      ['Pass-through', 'Creator fees paid', acct.passthrough.creatorFees.toFixed(6)],
      ['Liabilities', 'User wallet balances', acct.liabilities.userFloat.toFixed(6)],
      ['Liabilities', 'Pending prize claims', acct.liabilities.pendingPrizeClaims.toFixed(6)],
      ['Liabilities', 'Pending withdrawals', acct.liabilities.pendingWithdrawals.toFixed(6)],
      ['Liabilities', 'Total', acct.liabilities.total.toFixed(6)],
      [],
      ['Bucket', 'Net profit (TRX)', 'Platform fees (TRX)'],
      ...acct.series.map((s, i) => [s.label, s.value.toFixed(6), (acct.revenueSeries[i]?.value ?? 0).toFixed(6)]),
    ]
    const csv = rows
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\r\n')
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `myclover-accounting-${acct.period}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  return (
    <button type="button" className="adm-actbtn" onClick={download}>⬇ Export CSV</button>
  )
}
