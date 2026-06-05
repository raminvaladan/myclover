'use client'

import type { Accounting } from '@/lib/admin/finance'

/** Client-only CSV export of the P&L summary + per-bucket series. */
export default function ExportCsv({ acct }: { acct: Accounting }) {
  const download = () => {
    const rows: (string | number)[][] = [
      ['MY CLOVER — Accounting', acct.windowLabel],
      ['Generated', new Date().toISOString()],
      [],
      ['Section', 'Line', 'USDT'],
      ['Revenue', 'Platform fees', acct.revenue.platformFees.toFixed(2)],
      ['Revenue', 'Pro subscriptions', acct.revenue.subscriptions.toFixed(2)],
      ['Revenue', 'Total', acct.revenue.total.toFixed(2)],
      ['Costs', `Network gas (${acct.costs.gasTrx.toFixed(2)} TRX @ ${acct.trxUsdRate})`, (-acct.costs.gasUsd).toFixed(2)],
      ['Costs', 'Total', (-acct.costs.total).toFixed(2)],
      ['Result', 'Net profit', acct.netProfit.toFixed(2)],
      ['Result', 'Margin %', acct.marginPct.toFixed(1)],
      ['Result', 'GMV (ticket sales)', acct.gmvUsdt.toFixed(2)],
      ['Result', 'Take-rate %', acct.takeRatePct.toFixed(1)],
      ['Pass-through', 'Prizes paid', acct.passthrough.prizes.toFixed(2)],
      ['Pass-through', 'Creator fees paid', acct.passthrough.creatorFees.toFixed(2)],
      ['Liabilities', 'User wallet balances', acct.liabilities.userFloat.toFixed(2)],
      ['Liabilities', 'Pending prize claims', acct.liabilities.pendingPrizeClaims.toFixed(2)],
      ['Liabilities', 'Pending withdrawals', acct.liabilities.pendingWithdrawals.toFixed(2)],
      ['Liabilities', 'Total', acct.liabilities.total.toFixed(2)],
      [],
      ['Bucket', 'Net profit (USDT)', 'Platform fees (USDT)'],
      ...acct.series.map((s, i) => [s.label, s.value.toFixed(2), (acct.revenueSeries[i]?.value ?? 0).toFixed(2)]),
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
