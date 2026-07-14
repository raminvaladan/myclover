'use client'

import './support.css'
import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { pickI18n, type SupportStatus, type SupportPriority } from '@/lib/support'
import PageLoader from '@/components/PageLoader'
import LottieIcon from '@/components/LottieIcon'

interface TicketRow {
  id: string
  ticket_number: number
  subject: string
  status: SupportStatus
  priority: SupportPriority
  last_message_at: string
  last_message_by: 'user' | 'admin' | null
  created_at: string
  category: { slug: string; name_i18n: Record<string, string> } | null
}

export default function SupportListPage() {
  const t = useTranslations('support')
  const locale = useLocale()
  const router = useRouter()

  const [rows, setRows] = useState<TicketRow[] | null>(null)
  const [error, setError] = useState('')

  const fetchTickets = useCallback(async (): Promise<TicketRow[]> => {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { router.replace('/login'); return [] }
    const { data, error } = await supabase
      .from('support_tickets')
      .select('id, ticket_number, subject, status, priority, last_message_at, last_message_by, created_at, category:support_categories(slug, name_i18n)')
      .eq('user_id', user.id)
      .order('last_message_at', { ascending: false })
    if (error) throw error
    return (data as unknown as TicketRow[]) || []
  }, [router])

  useEffect(() => {
    fetchTickets().then(setRows).catch(() => { setError(t('errors.loadFailed')); setRows([]) })
  }, [fetchTickets, t])

  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  if (rows === null) return <div className="sup-shell"><PageLoader /></div>

  return (
    <div className="sup-shell">
      <div className="sup-col">
        <div className="sup-hero">
          <div className="sup-hero-txt">
            <h1 className="sup-title">{t('title')}</h1>
            <p className="sup-sub">{t('subtitle')}</p>
          </div>
          {rows.length > 0 && (
            <button className="sup-cta" onClick={() => router.push('/support/new')}>
              <span className="sup-cta-plus" aria-hidden="true">+</span>{t('newTicket')}
            </button>
          )}
        </div>

        {error && <div className="sup-banner">{error}</div>}

        {rows.length === 0 ? (
          <div className="sup-empty">
            <div className="sup-empty-halo">
              <LottieIcon src="/lottie/customer_support.json" loop style={{ width: 88, height: 88 }} />
            </div>
            <p>{t('empty')}</p>
            <button className="sup-cta" onClick={() => router.push('/support/new')}>
              <span className="sup-cta-plus" aria-hidden="true">+</span>{t('emptyCta')}
            </button>
          </div>
        ) : (
          <div className="sup-list">
            {rows.map((r) => {
              const unread = r.last_message_by === 'admin' && r.status !== 'closed'
              return (
                <button key={r.id} className={`sup-card ${r.status}`} onClick={() => router.push(`/support/${r.id}`)}>
                  <div className="sup-card-main">
                    <div className="sup-card-top">
                      <span className="sup-num">#{r.ticket_number}</span>
                      <span className="sup-card-subject">{r.subject}</span>
                    </div>
                    <div className="sup-card-meta">
                      {r.category && <span className="sup-cat">{pickI18n(r.category.name_i18n, locale, r.category.slug)}</span>}
                      <span className="sup-time">{fmt(r.last_message_at)}</span>
                      {unread && <span className="sup-unread"><span className="sup-pulse" />{t('newReply')}</span>}
                    </div>
                  </div>
                  <div className="sup-card-side">
                    <span className={`sup-status ${r.status}`}><span className="sup-sdot" />{t(`status_${r.status}`)}</span>
                    <span className={`sup-prio ${r.priority}`}>{t(`priority_${r.priority}`)}</span>
                  </div>
                  <span className="sup-chev" aria-hidden="true">›</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
