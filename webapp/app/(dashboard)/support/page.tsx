'use client'

import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { pickI18n, type SupportStatus, type SupportPriority } from '@/lib/support'
import PageLoader from '@/components/PageLoader'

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

  if (rows === null) return <div className="sup-root"><PageLoader /></div>

  return (
    <div className="sup-root">
      <div className="sup-header">
        <div className="sup-head-txt">
          <h1 className="sup-title">{t('title')}</h1>
          <p className="sup-sub">{t('subtitle')}</p>
        </div>
        <button className="sup-new" onClick={() => router.push('/support/new')}>＋ {t('newTicket')}</button>
      </div>

      <div className="sup-wrap">
        {error && <div className="sup-banner err"><p>{error}</p></div>}

        {rows.length === 0 ? (
          <div className="sup-empty">
            <div className="sup-empty-emoji">🎧</div>
            <p>{t('empty')}</p>
            <button className="sup-btn-primary" onClick={() => router.push('/support/new')}>{t('emptyCta')}</button>
          </div>
        ) : (
          <div className="sup-list">
            {rows.map((r) => (
              <button key={r.id} className="sup-item" onClick={() => router.push(`/support/${r.id}`)}>
                <div className="sup-item-main">
                  <div className="sup-item-top">
                    <span className="sup-num">#{r.ticket_number}</span>
                    <span className="sup-item-subject">{r.subject}</span>
                    {r.last_message_by === 'admin' && r.status !== 'closed' && (
                      <span className="sup-dot" title={t('newReply')} />
                    )}
                  </div>
                  <div className="sup-item-meta">
                    {r.category && <span className="sup-cat">{pickI18n(r.category.name_i18n, locale, r.category.slug)}</span>}
                    <span className="sup-time">{fmt(r.last_message_at)}</span>
                  </div>
                </div>
                <div className="sup-item-badges">
                  <span className={`sup-prio ${r.priority}`}>{t(`priority_${r.priority}`)}</span>
                  <span className={`sup-status ${r.status}`}>{t(`status_${r.status}`)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      <style>{`
        .sup-root { min-height: 100vh; background: var(--bg-primary); padding-bottom: 40px; }
        .sup-header { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 18px; background: rgba(246,244,237,.82); backdrop-filter: blur(14px); border-bottom: 1px solid var(--border); }
        .sup-head-txt { min-width: 0; }
        .sup-title { font-family: var(--font-cormorant), 'Cormorant Garamond', serif; font-size: 1.6rem; font-weight: 600; color: var(--accent); line-height: 1.1; }
        .sup-sub { font-size: 12.5px; color: var(--text-secondary); margin-top: 2px; }
        .sup-new { flex-shrink: 0; padding: 9px 16px; border-radius: 12px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 13.5px; font-weight: 700; cursor: pointer; box-shadow: 0 6px 16px rgba(28,63,42,.22); transition: transform .14s, box-shadow .18s; }
        .sup-new:hover { transform: translateY(-2px); box-shadow: 0 10px 24px rgba(28,63,42,.28); }
        .sup-wrap { max-width: 680px; margin: 0 auto; padding: 20px 16px 8px; }

        .sup-banner { border-radius: 14px; padding: 12px 16px; margin-bottom: 14px; }
        .sup-banner.err { background: rgba(192,73,47,.08); border: 1px solid rgba(192,73,47,.28); }
        .sup-banner.err p { color: var(--error); font-size: 13.5px; }

        .sup-empty { text-align: center; padding: 54px 20px; display: flex; flex-direction: column; align-items: center; gap: 12px; }
        .sup-empty-emoji { font-size: 44px; }
        .sup-empty p { font-size: 14px; color: var(--text-secondary); }
        .sup-btn-primary { margin-top: 6px; padding: 12px 22px; border-radius: 14px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 14px; font-weight: 700; cursor: pointer; box-shadow: 0 6px 18px rgba(28,63,42,.24); transition: transform .14s; }
        .sup-btn-primary:hover { transform: translateY(-2px); }

        .sup-list { display: flex; flex-direction: column; gap: 10px; }
        .sup-item { width: 100%; text-align: left; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; border-radius: 16px; background: var(--bg-card); border: 1px solid var(--border); cursor: pointer; transition: border-color .15s, box-shadow .15s, transform .12s; }
        .sup-item:hover { border-color: var(--accent-hover); box-shadow: 0 6px 22px rgba(28,63,42,.07); transform: translateY(-1px); }
        .sup-item-main { min-width: 0; display: flex; flex-direction: column; gap: 5px; }
        .sup-item-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
        .sup-num { font-size: 12px; font-weight: 800; color: var(--accent); flex-shrink: 0; }
        .sup-item-subject { font-size: 14.5px; font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .sup-dot { flex-shrink: 0; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 3px var(--accent-glow); }
        .sup-item-meta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--text-secondary); }
        .sup-cat { padding: 2px 8px; border-radius: 20px; background: var(--accent-glow); color: var(--accent); font-weight: 600; }
        .sup-item-badges { flex-shrink: 0; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
        .sup-prio { font-size: 10px; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; padding: 2px 7px; border-radius: 20px; }
        .sup-prio.low { background: rgba(106,101,88,.12); color: var(--text-secondary); }
        .sup-prio.normal { background: rgba(46,107,80,.12); color: var(--accent); }
        .sup-prio.high { background: rgba(199,146,38,.16); color: #9a6b1a; }
        .sup-prio.urgent { background: rgba(192,73,47,.14); color: var(--error); }
        .sup-status { font-size: 11.5px; font-weight: 700; }
        .sup-status.open { color: var(--accent); }
        .sup-status.in_progress { color: #9a6b1a; }
        .sup-status.waiting_user { color: #b06a1a; }
        .sup-status.resolved { color: var(--success); }
        .sup-status.closed { color: var(--text-secondary); }

        @media (max-width: 520px) {
          .sup-item-badges { flex-direction: row; align-items: center; }
        }
      `}</style>
    </div>
  )
}
