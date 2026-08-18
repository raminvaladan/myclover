import type { getTranslations } from 'next-intl/server'
import { coverThumb } from '@/lib/image-url'
import { nativeSymbolForNetwork } from '@/lib/seo/snapshots'
import type { PublicLottery } from '@/lib/seo/public-lotteries'

// The two translators are awaited ONCE in page.tsx and passed in, so this card is a plain sync server
// component — no per-card async boundary in the stream. (An async card would add one Suspense
// boundary per grid item; with a dozen cards that is a dozen `$RC` reveals for no benefit.)
type Translator = Awaited<ReturnType<typeof getTranslations>>

/**
 * Server-only lottery card for the public /browse grid (SEO Phase 3).
 *
 * Why not reuse components/ui/LotteryCard? That one is `'use client'` (Lottie + a live per-second
 * countdown). A client component on /browse forces the page into a <Suspense> boundary that — under
 * this app's async root layout (next-intl) — never reveals, stranding the whole grid in a hidden div
 * (see memory: server-page-fetch-hydration-hang). Keeping the card 100% server means the page has NO
 * client components, so the body can `await` the DB directly with no hydration and no blank-page trap.
 *
 * The visual is deliberately the same brand language as LotteryCard, minus the live ticker: the
 * countdown is computed once at render (refreshed by the page's `revalidate = 60`), which is fine for
 * a discovery grid — the live ticker lives on /lottery/[id], one click away.
 */

const NATIVE_ICON = '/icons/tron.png'

const scaled = (raw: number) => (raw ? raw / 1_000_000 : 0)
const fmt2 = (raw: number) => {
  const n = scaled(raw)
  if (Math.abs(n) >= 10_000) return n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
const fmtCount = (n: number) =>
  Math.abs(n || 0) >= 100_000
    ? (n || 0).toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })
    : (n || 0).toLocaleString('en-US')

const CLOSED_STATUSES = new Set(['completed', 'closed', 'cancelled', 'sealed', 'drawing', 'refunding', 'refunded'])
const KNOWN_STATUSES = ['active', 'draft', 'completed', 'closed', 'cancelled', 'sealed', 'drawing', 'refunding', 'refunded']

const STATUS_STYLE: Record<string, { fg: string; bd: string }> = {
  active: { fg: 'var(--success)', bd: 'rgba(46,107,80,0.3)' },
  draft: { fg: 'var(--gold)', bd: 'rgba(199,146,38,0.3)' },
  completed: { fg: 'var(--text-secondary)', bd: 'var(--border)' },
  closed: { fg: 'var(--text-secondary)', bd: 'var(--border)' },
  cancelled: { fg: 'var(--error)', bd: 'rgba(192,73,47,0.3)' },
  sealed: { fg: 'var(--gold)', bd: 'rgba(199,146,38,0.3)' },
  drawing: { fg: 'var(--gold)', bd: 'rgba(199,146,38,0.3)' },
  refunding: { fg: 'var(--gold)', bd: 'rgba(199,146,38,0.3)' },
  refunded: { fg: 'var(--text-secondary)', bd: 'var(--border)' },
}

function ClosedGlyph() {
  return (
    <svg width={40} height={40} viewBox="0 0 24 24" fill="none" aria-hidden style={{ flexShrink: 0 }}>
      <rect x="4.75" y="10.5" width="14.5" height="9.75" rx="2.4" fill="var(--bg-input)" stroke="var(--text-secondary)" strokeWidth="1.5" />
      <path d="M8 10.5V7.9a4 4 0 0 1 8 0v2.6" fill="none" stroke="var(--text-secondary)" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M12 14.2v2.4" stroke="var(--text-secondary)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function ClockGlyph() {
  return (
    <svg width={40} height={40} viewBox="0 0 24 24" fill="none" aria-hidden style={{ flexShrink: 0 }}>
      <circle cx="12" cy="12" r="9" stroke="var(--accent)" strokeWidth="1.7" />
      <path d="M12 7.5V12l3 1.8" stroke="var(--accent)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function SsrLotteryCard({ lottery: l, t, tStatus }: { lottery: PublicLottery; t: Translator; tStatus: Translator }) {
  const sym = nativeSymbolForNetwork(l.network)
  const isTimeBased = l.type === 'time_based'
  const isTargetBased = l.type === 'target_based'
  // Marketplace P2 — the same third branch LotteryCard needed. This is the CRAWLED copy of a browse
  // card, so getting it wrong labels a product lottery 'target based' in the index, not just on screen.
  const isProduct = l.type === 'product_prize'
  const endMs = l.ends_at ? new Date(l.ends_at).getTime() : 0
  const diff = endMs - Date.now()
  const ended = endMs > 0 && diff <= 0
  const isClosed = CLOSED_STATUSES.has(l.status) || ended
  const targetPct = isTargetBased && l.target_amount ? Math.min(100, Math.round((l.total_collected / l.target_amount) * 100)) : 0
  const statusLabel = KNOWN_STATUSES.includes(l.status) ? tStatus(l.status) : l.status
  const st = STATUS_STYLE[l.status] ?? STATUS_STYLE.active

  // Static countdown, computed once at render (page revalidates every 60s). No client ticker.
  const d = Math.max(0, Math.floor(diff / 86_400_000))
  const h = Math.max(0, Math.floor((diff % 86_400_000) / 3_600_000))
  const m = Math.max(0, Math.floor((diff % 3_600_000) / 60_000))
  const thumb = coverThumb(l.cover_image, { size: 1000, quality: 65 })

  return (
    <div
      className="rounded-2xl overflow-hidden transition-all duration-200 hover:-translate-y-0.5 h-full"
      style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        boxShadow: '0 1px 2px rgba(28,63,42,0.04), 0 8px 24px rgba(28,63,42,0.06)',
      }}
    >
      {/* cover */}
      <div className="relative" style={{ height: 168 }}>
        {l.cover_image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumb ?? l.cover_image}
            alt={l.title}
            loading="lazy"
            decoding="async"
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', filter: isClosed ? 'grayscale(0.55) brightness(0.92)' : 'none' }}
          />
        ) : (
          <div style={{ width: '100%', height: '100%', background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)' }} />
        )}
        <div className="absolute inset-0 pointer-events-none" style={{ background: 'linear-gradient(180deg, rgba(26,24,20,0.32) 0%, transparent 38%)' }} />
        <div className="absolute top-3 left-3">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold" style={{ background: 'rgba(26,24,20,0.55)', backdropFilter: 'blur(6px)', color: '#fff', border: '1px solid rgba(255,255,255,0.18)' }}>
            {isProduct ? `🎁 ${t('productPrize')}` : isTimeBased ? t('timeBased') : t('targetBased')}
          </span>
        </div>
        <div className="absolute top-3 right-3">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold" style={{ background: 'rgba(255,255,255,0.92)', backdropFilter: 'blur(6px)', color: st.fg, border: `1px solid ${st.bd}` }}>
            {l.status === 'active' && <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--success)' }} />}
            {statusLabel}
          </span>
        </div>
      </div>

      {/* status / countdown strip */}
      <div className="px-4">
        <div className="rounded-xl flex items-center gap-2.5 px-3 py-2" style={{ marginTop: -26, position: 'relative', zIndex: 2, background: 'rgba(255,255,255,0.96)', backdropFilter: 'blur(8px)', border: '1px solid var(--border)', boxShadow: '0 6px 20px rgba(28,63,42,0.12)' }}>
          {isClosed ? <ClosedGlyph /> : <ClockGlyph />}
          {isClosed ? (
            <div className="flex-1">
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('thisLotteryIs')}</p>
              <p className="font-bold" style={{ fontSize: 15, color: 'var(--text-primary)' }}>{tStatus('closed')}</p>
            </div>
          ) : (
            <div className="flex-1">
              <p className="mb-0.5 font-medium" style={{ fontSize: 9, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                {isTimeBased || isProduct ? t('timeRemaining') : t('drawClosesIn')}
              </p>
              <p className="font-bold tabular-nums" style={{ fontSize: 15, color: 'var(--text-primary)' }}>
                {d}
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{t('days')} </span>
                {h}
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{t('hrs')} </span>
                {m}
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{t('min')}</span>
              </p>
            </div>
          )}
        </div>
      </div>

      {/* body */}
      <div className="px-4 pt-3 pb-4">
        <h3 className="font-bold leading-tight mb-1" style={{ fontSize: 17, color: 'var(--text-primary)' }}>{l.title}</h3>
        {l.description ? (
          <p className="text-xs mb-3 line-clamp-2" style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>{l.description}</p>
        ) : (
          <div className="mb-3" />
        )}
        <div className="grid grid-cols-3 gap-1.5">
          <div className="rounded-xl px-1.5 py-2 text-center min-w-0" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
            <p className="text-xs mb-1 leading-tight" style={{ color: 'var(--text-secondary)' }}>{t('ticket')}</p>
            <p className="font-semibold tabular-nums" style={{ fontSize: 12 }}>${fmt2(l.ticket_price)}</p>
          </div>
          <div className="rounded-xl px-1.5 py-2 text-center min-w-0" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
            <p className="text-xs mb-1 leading-tight" style={{ color: 'var(--text-secondary)' }}>{t('sold')}</p>
            <p className="font-semibold tabular-nums" style={{ fontSize: 12 }}>{fmtCount(l.tickets_sold)}</p>
          </div>
          <div className="rounded-xl px-1.5 py-2 text-center min-w-0" style={{ background: 'linear-gradient(135deg,rgba(199,146,38,0.10),rgba(232,197,120,0.12))', border: '1px solid rgba(199,146,38,0.25)' }}>
            <p className="text-xs mb-1 leading-tight" style={{ color: 'var(--text-secondary)' }}>{t('prizePool')}</p>
            <span className="inline-flex flex-wrap items-center justify-center gap-x-1 font-semibold leading-tight" style={{ fontSize: 12 }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={NATIVE_ICON} alt="" width={13} height={13} style={{ display: 'block', flexShrink: 0 }} />
              <span className="tabular-nums whitespace-nowrap">{fmt2(l.total_collected)}</span>
              <span className="whitespace-nowrap" style={{ fontSize: 9, fontWeight: 500, color: 'var(--text-secondary)' }}>{sym}</span>
            </span>
          </div>
        </div>
        {isTargetBased && l.target_amount != null && l.target_amount > 0 && (
          <div className="mt-3">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('target')}</span>
              <span className="text-xs font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{targetPct}%</span>
            </div>
            <div className="relative w-full rounded-full overflow-hidden" style={{ height: 7, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
              <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${targetPct}%`, background: 'linear-gradient(90deg,#2E6B50,#C79226)' }} />
            </div>
            <p className="text-[11px] mt-1 text-right tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              {fmt2(l.total_collected)} / {fmt2(l.target_amount)} {sym}
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
