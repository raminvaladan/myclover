'use client'

/**
 * A revealed winner on the draw podium. Fills in as each place locks (place 1 = grand prize, styled
 * gold and slightly larger). Shows the winning ticket number, the winner's weighted share of the
 * line (the provably-fair mechanic: bigger tickets+points slice → bigger share), and the prize.
 */

import { useTranslations } from 'next-intl'
import Avatar from '@/components/ui/Avatar'
import { RankLogo, rankGradient, rankRing } from './rank'
import { weightSharePercent, type RevealedPlace } from './types'

export default function WinnerCard({ data, symbol }: { data: RevealedPlace; symbol: string }) {
  const t = useTranslations('liveDraw')
  const champ = data.place === 1
  const w = data.winner
  const name = w.displayName || (w.username ? `@${w.username}` : t('anonymous'))
  const share = weightSharePercent(w.weight, data.totalWeight)

  return (
    <div
      className="flex items-center gap-3.5 rounded-2xl px-3.5 py-3"
      style={{
        background: champ
          ? 'linear-gradient(90deg, rgba(232,197,120,0.16), rgba(232,197,120,0.03))'
          : 'rgba(255,255,255,0.03)',
        border: `1px solid ${champ ? 'rgba(232,197,120,0.28)' : 'rgba(255,255,255,0.07)'}`,
        // each card mounts exactly when its place is revealed → pop-in plays once per reveal
        animation: 'clover-pop-in 0.55s cubic-bezier(.2,.7,.3,1) both',
      }}
    >
      {/* medallion */}
      <div className="relative flex items-center justify-center flex-shrink-0" style={{ width: champ ? 48 : 44, height: champ ? 48 : 44 }}>
        <div className="absolute inset-0 rounded-full" style={{ background: 'rgba(255,255,255,0.05)', border: `1px solid ${rankRing(data.place)}` }} />
        <RankLogo place={data.place} size={champ ? 27 : 24} />
        <span
          className="absolute flex items-center justify-center font-bold"
          style={{ bottom: -2, right: -2, width: 18, height: 18, fontSize: 10, borderRadius: 999, background: rankGradient(data.place), color: '#13301d', border: '1.5px solid #16361F' }}
        >
          {data.place}
        </span>
      </div>

      {/* identity + ticket + weight share */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <Avatar src={w.avatarUrl ?? undefined} name={w.username ?? name} size={22} ring />
          <span className="font-semibold truncate" style={{ color: '#fff', maxWidth: 200 }} title={name}>
            {name}
          </span>
          {champ && (
            <span
              className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md font-bold"
              style={{ background: 'rgba(232,197,120,0.16)', border: '1px solid rgba(232,197,120,0.3)', color: 'var(--gold-lite)', letterSpacing: '0.06em' }}
            >
              {t('grandPrize')}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 mt-1.5 flex-wrap">
          {/* the drawn winning number for this place (gold = the lucky number) */}
          <span
            className="inline-flex items-center gap-1 text-[11px] font-mono px-1.5 py-0.5 rounded-md"
            style={{ background: 'rgba(232,197,120,0.14)', border: '1px solid rgba(232,197,120,0.24)', color: 'var(--gold-lite)', letterSpacing: '0.06em' }}
            title={t('winningNumber')}
          >
            {data.winningNumber}
          </span>
          {/* weighted share meter */}
          <span className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'rgba(255,255,255,0.5)' }} title={t('weightShareHint')}>
            <span className="inline-block rounded-full overflow-hidden" style={{ width: 46, height: 5, background: 'rgba(255,255,255,0.1)' }}>
              <span className="block h-full" style={{ width: `${Math.max(4, Math.min(100, share))}%`, background: 'linear-gradient(90deg,#8BD1AF,#E8C578)' }} />
            </span>
            {share.toFixed(share < 10 ? 1 : 0)}%
          </span>
        </div>
        {/* the winning ticket — which ticket that number landed on */}
        {w.ticketCode && (
          <div className="mt-1.5">
            <span
              className="inline-flex items-center gap-1 text-[11px] font-mono px-1.5 py-0.5 rounded-md"
              style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)', color: '#bfe0cf' }}
            >
              🎫 {w.ticketCode}
            </span>
          </div>
        )}
      </div>

      {/* prize */}
      <div className="text-right flex-shrink-0">
        <p className="font-bold tabular-nums" style={{ fontSize: champ ? 18 : 16, color: 'var(--gold-lite)' }}>
          +{(data.prizeAmount / 1_000_000).toFixed(2)}
        </p>
        <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)' }}>
          {symbol} · {data.prizePercent}%
        </p>
      </div>
    </div>
  )
}
