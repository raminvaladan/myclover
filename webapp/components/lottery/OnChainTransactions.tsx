'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'
import Avatar from '@/components/ui/Avatar'
import ProBadge from '@/components/ui/ProBadge'
import { explorerTxUrl } from '@/lib/network'
import type { NetworkCode } from '@/lib/network'

/**
 * MY CLOVER — the lottery wallet's on-chain ledger.
 *
 * Every row is a real transaction on the settlement chain and links out to the
 * explorer; this card is the page's transparency claim, so it reads like a
 * statement: a direction-tinted rail per row, the counterparty first, the amount
 * last, and the hash always one tap away.
 */

const LOTTIE_EMPTY = '/lottie/no_transactions.json'
const NATIVE_ICON = '/icons/tron.png'

export interface OnChainTx {
  tx_hash: string
  amount_native: number
  timestamp: number
  direction: 'in' | 'out'
  counterparty_username: string | null
  counterparty_display_name: string | null
  counterparty_avatar_url: string | null
  is_platform_user: boolean
  counterparty_label: string | null
  /** this payment bought a ticket for somebody OTHER than the sender */
  is_gift?: boolean
  /** who the ticket belongs to — the only one of the two who can win it */
  recipient_username?: string | null
  recipient_display_name?: string | null
  recipient_avatar_url?: string | null
}

function DirectionArrow({ dir }: { dir: 'in' | 'out' }) {
  const inbound = dir === 'in'
  return (
    <span
      aria-hidden
      className="absolute flex items-center justify-center rounded-full"
      style={{
        right: -2,
        bottom: -2,
        width: 17,
        height: 17,
        background: inbound ? 'var(--success)' : 'var(--error)',
        border: '2px solid var(--bg-card)',
      }}
    >
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
        {inbound ? <><path d="M12 5v14" /><path d="M19 12l-7 7-7-7" /></> : <><path d="M12 19V5" /><path d="M5 12l7-7 7 7" /></>}
      </svg>
    </span>
  )
}

/**
 * One person's name, linked to their profile.
 *
 * Module scope, deliberately: declared inside the row it would be a NEW component type on every
 * render, so React would unmount and remount it each time instead of updating it (eslint
 * `react-hooks/static-components` catches exactly this). It is self-contained — its own router and
 * translations — for the same reason `OnChainTxRow` is: either caller can drop it in.
 *
 * It exists so a gift row and an ordinary row cannot drift in how a person is rendered: same size,
 * same weight, same link, same keyboard behaviour.
 */
function NameLink({ username, label }: { username: string | null; label: string | null }) {
  const router = useRouter()
  const t = useTranslations('lottery')
  if (!username) return <span className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>{t('unknown')}</span>
  const go = () => router.push(`/u/${username}`)
  return (
    <span
      role="link"
      tabIndex={0}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); go() }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); go() } }}
      className="text-sm font-semibold hover:underline truncate"
      style={{ cursor: 'pointer' }}
      title={t('viewProfile', { username })}
    >
      {label ?? `@${username}`}
    </span>
  )
}

function RowSkeleton() {
  return (
    <div className="flex items-center gap-3 px-5 py-4" style={{ borderTop: '1px solid var(--border)' }}>
      <div className="rounded-full animate-pulse" style={{ width: 38, height: 38, background: 'var(--bg-input)', flexShrink: 0 }} />
      <div className="flex-1 min-w-0">
        <div className="rounded animate-pulse" style={{ height: 11, width: '42%', background: 'var(--bg-input)' }} />
        <div className="rounded animate-pulse mt-2" style={{ height: 9, width: '28%', background: 'var(--bg-input)', opacity: 0.7 }} />
      </div>
      <div className="rounded animate-pulse" style={{ height: 13, width: 62, background: 'var(--bg-input)' }} />
    </div>
  )
}

// One on-chain row — a lottery-wallet ledger entry that links out to the explorer. Extracted so the
// lottery page's card and the dedicated "full history" page render byte-identical rows. Self-contained
// (own router/i18n/formatters) so either caller can drop it into a list without threading helpers.
export function OnChainTxRow({ tx, symbol, network, proNames }: {
  tx: OnChainTx
  symbol: string
  network: NetworkCode
  proNames: Set<string>
}) {
  const router = useRouter()
  const t = useTranslations('lottery')
  const locale = useLocale()
  const shortHash = (h: string) => (h ? `${h.slice(0, 8)}…${h.slice(-6)}` : '—')
  const fmtDate = (ts: number) =>
    new Date(ts).toLocaleDateString(locale === 'en' ? 'en-GB' : locale, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  const goProfile = (username: string) => router.push(`/u/${username}`)
  const inbound = tx.direction === 'in'
  const gift = !!tx.is_gift && !!tx.recipient_username
  const payerName = tx.counterparty_display_name || (tx.counterparty_username ? `@${tx.counterparty_username}` : null)
  const recipientName = tx.recipient_display_name || (tx.recipient_username ? `@${tx.recipient_username}` : null)

  return (
    <a
      href={explorerTxUrl(tx.tx_hash, network)}
      target="_blank"
      rel="noopener noreferrer"
      className="group relative flex items-center gap-3.5 px-5 py-3.5 transition-colors hover:bg-[rgba(46,107,80,0.035)]"
      style={{ borderTop: '1px solid var(--border)', cursor: 'pointer' }}
    >
      {/* direction rail — a 3px tint that runs the height of the row */}
      <span aria-hidden className="absolute left-0 top-0 bottom-0"
        style={{ width: 3, background: inbound ? 'var(--success)' : 'var(--error)', opacity: 0.5 }} />

      {/* who — one face, or two when this payment was a gift.
          The pair overlaps so the row height never changes, but only by a third: the payer sits in
          front on the left (they sent the coin, and left-to-right is the direction the sentence reads)
          and the recipient behind on the right, ringed in the card's own colour so the two discs stay
          separate rather than merging into one blob. The recipient's ring is GOLD — of the two people,
          they are the one holding the ticket. */}
      {gift ? (
        <div className="relative flex-shrink-0" style={{ width: 54, height: 38 }}
          title={t('giftedBy', { payer: payerName ?? t('unknown'), recipient: recipientName ?? '' })}>
          <span className="absolute" style={{ left: 20, top: 2, zIndex: 1, borderRadius: '50%', padding: 2, background: 'var(--bg-card)', display: 'block' }}>
            <Avatar src={tx.recipient_avatar_url} name={tx.recipient_display_name || tx.recipient_username} size={30} />
            <span aria-hidden className="absolute inset-0" style={{ borderRadius: '50%', border: '2px solid var(--gold)', pointerEvents: 'none' }} />
          </span>
          <span className="absolute" style={{ left: 0, top: 2, zIndex: 2, borderRadius: '50%', padding: 2, background: 'var(--bg-card)', display: 'block' }}>
            <Avatar src={tx.counterparty_avatar_url} name={tx.counterparty_display_name || tx.counterparty_username} size={30} />
          </span>
          <DirectionArrow dir={tx.direction} />
        </div>
      ) : (
        <div className="relative flex-shrink-0" style={{ width: 38, height: 38 }}>
          {tx.is_platform_user ? (
            <Avatar src={tx.counterparty_avatar_url} name={tx.counterparty_username} size={38} />
          ) : tx.counterparty_label ? (
            <Avatar name={tx.counterparty_label} size={38} />
          ) : (
            <div className="w-full h-full rounded-full flex items-center justify-center text-sm font-bold"
              style={{ background: 'var(--bg-input)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}>?</div>
          )}
          <DirectionArrow dir={tx.direction} />
        </div>
      )}

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          {gift ? (
            // "who bought for whom", stated rather than implied. Without it this row reads as though the
            // payer is a participant, and a payer cannot win — the arrow is the correction.
            <>
              <NameLink username={tx.counterparty_username} label={payerName} />
              {tx.counterparty_username && proNames.has(tx.counterparty_username) && <ProBadge size={12} />}
              <span aria-hidden style={{ color: 'var(--gold)', fontWeight: 700, fontSize: 13 }}>→</span>
              <NameLink username={tx.recipient_username ?? null} label={recipientName} />
              {tx.recipient_username && proNames.has(tx.recipient_username) && <ProBadge size={12} />}
              <span className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold uppercase tracking-wide"
                style={{ background: 'rgba(199,146,38,0.12)', color: 'var(--gold)', border: '1px solid rgba(199,146,38,0.3)' }}>
                🎁 {t('giftPill')}
              </span>
            </>
          ) : tx.is_platform_user && tx.counterparty_username ? (
            <span
              role="link"
              tabIndex={0}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); goProfile(tx.counterparty_username!) }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); goProfile(tx.counterparty_username!) } }}
              className="text-sm font-semibold hover:underline truncate"
              style={{ cursor: 'pointer' }}
              title={t('viewProfile', { username: tx.counterparty_username })}
            >
              {tx.counterparty_display_name || `@${tx.counterparty_username}`}
            </span>
          ) : tx.counterparty_label ? (
            <span className="flex items-center gap-1.5 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {tx.counterparty_label}
              <span className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold uppercase tracking-wide"
                style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--accent)', border: '1px solid rgba(46,107,80,0.25)' }}>
                {t('platformBadge')}
              </span>
            </span>
          ) : (
            <span className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>{t('unknown')}</span>
          )}
          {/* On a gift the Pro badges are rendered inline beside each name above, and the direction is
              already said twice — by the green arrow on the avatar and by the gift pill — so the
              received/sent chip is dropped rather than making a phone row wrap to three lines. */}
          {!gift && (
            <>
              {tx.counterparty_username && proNames.has(tx.counterparty_username) && <ProBadge size={12} />}
              <span className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold uppercase tracking-wide"
                style={{
                  background: inbound ? 'rgba(46,107,80,0.1)' : 'rgba(192,73,47,0.08)',
                  color: inbound ? 'var(--success)' : 'var(--error)',
                }}>
                {inbound ? t('received') : t('sent')}
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-2 mt-1 flex-wrap">
          <span className="text-xs font-mono inline-flex items-center gap-1 group-hover:underline" style={{ color: 'var(--accent)', opacity: 0.85 }}>
            {shortHash(tx.tx_hash)}
            <span aria-hidden style={{ fontSize: 10 }}>↗</span>
          </span>
          <span aria-hidden style={{ color: 'var(--border)' }}>·</span>
          <span className="text-xs" style={{ color: 'var(--text-secondary)', opacity: 0.7 }}>{fmtDate(tx.timestamp)}</span>
        </div>
      </div>

      {/* how much */}
      <div className="text-right flex-shrink-0">
        <div className="flex items-center gap-1 justify-end">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={NATIVE_ICON} alt="" width={15} height={15} style={{ display: 'block' }} />
          <p className="text-sm font-bold tabular-nums" style={{ color: inbound ? 'var(--success)' : 'var(--error)' }}>
            {inbound ? '+' : '−'}{tx.amount_native.toFixed(2)}
          </p>
        </div>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{symbol}</p>
      </div>
    </a>
  )
}

export default function OnChainTransactions({
  txs,
  loading,
  symbol,
  network,
  proNames,
  className,
  lotteryId,
  initialVisible = 6,
}: {
  txs: OnChainTx[]
  loading: boolean
  symbol: string
  network: NetworkCode
  /** usernames carrying a Pro badge */
  proNames: Set<string>
  className?: string
  /** when set, the footer links to /lottery/<id>/transactions (searchable full history) */
  lotteryId?: string
  /** rows shown before "Load more" (keeps a high-volume ledger from blowing up the page) */
  initialVisible?: number
}) {
  const t = useTranslations('lottery')
  const tCommon = useTranslations('profile')          // loadMore
  const tWallet = useTranslations('dashboard.wallet')  // fullHistory
  // Render only the first `visible` rows so a lottery with hundreds of on-chain payments never mounts
  // hundreds of avatar rows at once. "Load more" reveals another batch; the list itself scrolls.
  const [visible, setVisible] = useState(initialVisible)
  const shown = txs.slice(0, visible)
  const remaining = Math.max(0, txs.length - visible)

  return (
    <div
      className={`rounded-2xl overflow-hidden ${className ?? ''}`}
      style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(28,63,42,0.04), 0 8px 24px rgba(28,63,42,0.05)' }}
    >
      {/* ── header ── */}
      <div className="flex items-center justify-between gap-3 px-5 py-4">
        <div className="flex items-center gap-2.5 min-w-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/order_history.png" alt="" width={24} height={24} style={{ display: 'block', flexShrink: 0 }} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)', letterSpacing: 0.5 }}>{t('onChainTx')}</p>
              {txs.length > 0 && (
                <span className="text-xs px-1.5 py-0.5 rounded-full font-semibold tabular-nums"
                  style={{ background: 'rgba(46,107,80,0.1)', color: 'var(--success)', border: '1px solid rgba(46,107,80,0.2)' }}>
                  {txs.length}
                </span>
              )}
            </div>
            <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--text-secondary)', opacity: 0.7 }}>{t('onChainTxSub')}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {loading ? (
            <div className="w-3 h-3 rounded-full border border-t-transparent animate-spin" style={{ borderColor: 'var(--text-secondary)', borderTopColor: 'transparent' }} />
          ) : (
            <>
              <div className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--success)' }} />
              <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('blockchain')}</span>
            </>
          )}
        </div>
      </div>

      {/* ── body ── */}
      {loading && txs.length === 0 ? (
        <>
          <RowSkeleton />
          <RowSkeleton />
          <RowSkeleton />
        </>
      ) : txs.length === 0 ? (
        <div className="flex flex-col items-center px-5 pb-8 pt-2" style={{ borderTop: '1px solid var(--border)' }}>
          <LottieIcon src={LOTTIE_EMPTY} style={{ width: 132, height: 132 }} />
          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)', marginTop: -8 }}>{t('noTx')}</p>
          <p className="text-xs mt-1 text-center" style={{ color: 'var(--text-secondary)', maxWidth: 280 }}>{t('noTxSub')}</p>
        </div>
      ) : (
        <>
          {/* the ledger scrolls inside the card once it grows past ~a screenful */}
          <div style={{ maxHeight: 540, overflowY: 'auto' }}>
            {shown.map((tx) => (
              <OnChainTxRow key={tx.tx_hash} tx={tx} symbol={symbol} network={network} proNames={proNames} />
            ))}
          </div>

          {remaining > 0 && (
            <button
              onClick={() => setVisible((v) => v + 8)}
              className="w-full text-center text-xs font-semibold py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
              style={{ borderTop: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer', background: 'transparent' }}
            >
              {tCommon('loadMore')} · {remaining}
            </button>
          )}

          {lotteryId && txs.length > initialVisible && (
            <a
              href={`/lottery/${lotteryId}/transactions`}
              className="w-full flex items-center justify-center text-xs font-semibold py-3 transition-colors hover:bg-[rgba(46,107,80,0.04)]"
              style={{ borderTop: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}
            >
              {tWallet('fullHistory')} →
            </a>
          )}
        </>
      )}
    </div>
  )
}
