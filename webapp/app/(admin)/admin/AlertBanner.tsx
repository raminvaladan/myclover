'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

/**
 * Dashboard banner that appears only when there are active crit/warn alerts, linking to
 * /admin/alerts. Info-only alerts stay quiet here (they still show in the sidebar badge
 * and on the alerts page). Self-contained + realtime, so it needs no server data.
 */
export default function AlertBanner() {
  const [a, setA] = useState({ crit: 0, warn: 0 })

  useEffect(() => {
    const supabase = createClient()
    const load = async () => {
      const { data } = await supabase.from('admin_alerts').select('level').neq('status', 'resolved')
      const rows = (data || []) as { level: string }[]
      setA({
        crit: rows.filter((r) => r.level === 'crit').length,
        warn: rows.filter((r) => r.level === 'warn').length,
      })
    }
    load()
    const ch = supabase
      .channel('dash-alerts')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'admin_alerts' }, load)
      .subscribe()
    return () => {
      supabase.removeChannel(ch)
    }
  }, [])

  if (a.crit === 0 && a.warn === 0) return null

  const lvl = a.crit > 0 ? 'crit' : 'warn'
  const total = a.crit + a.warn
  const parts: string[] = []
  if (a.crit > 0) parts.push(`${a.crit} critical`)
  if (a.warn > 0) parts.push(`${a.warn} warning${a.warn === 1 ? '' : 's'}`)

  return (
    <a href="/admin/alerts" className={`alr-banner lvl-${lvl}`}>
      <span className="alr-banner-ic">{a.crit > 0 ? '⛔' : '⚠️'}</span>
      <div className="alr-banner-txt">
        <b>{total} active alert{total === 1 ? '' : 's'} need attention</b>
        <span>{parts.join(' · ')} — open the alerts page</span>
      </div>
      <span className="alr-banner-go">View →</span>
    </a>
  )
}
