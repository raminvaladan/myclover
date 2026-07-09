'use client'

/**
 * The Live Glass Draw stage — a pure presenter driven entirely by a DrawViewModel. Kept free of any
 * data-fetching so it can be previewed with mock state and reused by the container (<LiveDraw>).
 *
 * Phases:
 *   countdown → sealed sphere + live countdown + the provably-fair panel (commitment/beacon).
 *   live      → the slot machine spins per place and LOCKS on each place_result; winners cascade onto
 *               the podium (grand prize / place 1 last); a weighted line pins every winning number.
 *   complete  → the full tableau, seeds revealed, confetti, and a Replay control.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import SlotMachine from './SlotMachine'
import WinnerCard from './WinnerCard'
import ProvablyFairPanel from './ProvablyFairPanel'
import Confetti from './Confetti'
import LottieIcon from '@/components/LottieIcon'
import { RankLogo, rankColor } from './rank'
import type { DrawViewModel, RevealedPlace } from './types'

interface Focus {
  place: number
  digitWidth: number
  number: string | null // null → spinning
}

// ── countdown to the scheduled reveal ────────────────────────────────────────
function Tile({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col items-center" style={{ flex: 1, maxWidth: 68 }}>
      <div
        className="w-full rounded-lg flex items-center justify-center font-bold tabular-nums"
        style={{
          padding: '9px 0',
          fontSize: 24,
          color: '#fff',
          background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.18), 0 2px 8px rgba(0,0,0,0.3)',
          letterSpacing: 0.5,
        }}
      >
        {String(value).padStart(2, '0')}
      </div>
      <span style={{ fontSize: 9, fontWeight: 600, letterSpacing: 0.7, color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', marginTop: 5 }}>
        {label}
      </span>
    </div>
  )
}

function Countdown({ target }: { target: string | null }) {
  const t = useTranslations('liveDraw')
  const tCard = useTranslations('lotteryCard')
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(i)
  }, [])

  if (!target) return null
  const ms = new Date(target).getTime() - now
  if (ms <= 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-2">
        <div
          className="rounded-full"
          style={{ width: 34, height: 34, border: '3px solid rgba(232,197,120,0.25)', borderTopColor: 'var(--gold-lite)', animation: 'clover-spin-slow 0.9s linear infinite' }}
        />
        <p style={{ fontSize: 13, color: 'var(--gold-lite)', fontWeight: 600 }}>{t('awaitingBeacon')}</p>
      </div>
    )
  }
  const sec = Math.floor(ms / 1000)
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return (
    <div className="flex items-start justify-center gap-2.5" style={{ width: '100%', maxWidth: 320 }}>
      {d > 0 && <Tile value={d} label={tCard('days')} />}
      <Tile value={h} label={tCard('hrs')} />
      <Tile value={m} label={tCard('min')} />
      <Tile value={s} label={tCard('sec')} />
    </div>
  )
}

// ── the weighted line: each winning number pins to number / 10^digits ────────
function DrawLine({ revealed, spinning }: { revealed: RevealedPlace[]; spinning: boolean }) {
  const t = useTranslations('liveDraw')
  const pins = revealed.map(r => {
    const denom = Math.pow(10, r.digitWidth)
    const frac = denom > 0 ? Number(r.winningNumber) / denom : 0
    return { place: r.place, left: Math.min(97, Math.max(3, frac * 100)) }
  })
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase mb-2" style={{ letterSpacing: '0.1em', color: 'rgba(255,255,255,0.4)' }}>
        {t('weightedLine')}
      </p>
      <div
        className="relative"
        style={{
          height: 30,
          borderRadius: 999,
          background: 'linear-gradient(90deg, rgba(139,209,175,0.16), rgba(232,197,120,0.16))',
          border: '1px solid rgba(255,255,255,0.1)',
          overflow: 'hidden',
        }}
      >
        {/* ticks */}
        <div aria-hidden className="absolute inset-0" style={{ backgroundImage: 'repeating-linear-gradient(90deg, transparent 0 9.9%, rgba(255,255,255,0.08) 9.9% 10%)' }} />
        {/* sweep while drawing */}
        {spinning && (
          <div
            aria-hidden
            className="absolute top-0 bottom-0"
            style={{ width: '40%', background: 'linear-gradient(90deg, transparent, rgba(232,197,120,0.5), transparent)', animation: 'clover-sweep 1.1s ease-in-out infinite' }}
          />
        )}
        {/* pins */}
        {pins.map(p => (
          <div key={p.place} className="absolute" style={{ left: `${p.left}%`, top: 0, bottom: 0, transform: 'translateX(-50%)' }}>
            <div style={{ width: 3, height: '100%', background: rankColor(p.place), boxShadow: `0 0 8px ${rankColor(p.place)}` }} />
            <span
              className="absolute flex items-center justify-center font-bold"
              style={{ top: -9, left: '50%', transform: 'translateX(-50%)', width: 18, height: 18, borderRadius: 999, fontSize: 10, color: '#13301d', background: rankColor(p.place), border: '1.5px solid #16361F', animation: 'clover-pin-drop 0.5s cubic-bezier(.2,.7,.3,1) both' }}
            >
              {p.place}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── the stage ────────────────────────────────────────────────────────────────
export default function DrawStage({ vm, symbol, title, lotteryId }: { vm: DrawViewModel; symbol: string; title?: string; lotteryId?: string }) {
  const t = useTranslations('liveDraw')

  const [burst, setBurst] = useState(0)
  // A running replay owns the display via a timed sequence; null → follow the live view model.
  const [replayView, setReplayView] = useState<{ focus: Focus | null; shown: number[] } | null>(null)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const prevPhase = useRef(vm.phase)

  const byPlace = useMemo(() => {
    const m = new Map<number, RevealedPlace>()
    vm.revealed.forEach(r => m.set(r.place, r))
    return m
  }, [vm.revealed])

  // Live display — a pure projection of the view model (no effects). The center slot machine focuses
  // the place being drawn (spinning) or, when idle, the most recently locked place (grand prize last).
  const derived = useMemo<{ focus: Focus | null; shown: number[] }>(() => {
    if (vm.phase === 'countdown') return { focus: null, shown: [] }
    let focus: Focus | null = null
    if (vm.spinning) focus = { place: vm.spinning.place, digitWidth: vm.spinning.digitWidth, number: null }
    else if (vm.revealed.length) {
      const latest = vm.revealed.reduce((a, b) => (b.place < a.place ? b : a))
      focus = { place: latest.place, digitWidth: latest.digitWidth, number: latest.winningNumber }
    }
    return { focus, shown: vm.revealed.map(r => r.place) }
  }, [vm])

  const view = replayView ?? derived
  const focus = view.focus
  const replaying = replayView !== null

  // Confetti on the transition into completion (ref guard → once per transition). Reading a ref inside
  // an effect is fine; this mirrors the app's existing realtime/effect idiom (Header, AdminSidebar).
  useEffect(() => {
    if (prevPhase.current !== 'complete' && vm.phase === 'complete' && !replaying) setBurst(b => b + 1)
    prevPhase.current = vm.phase
  }, [vm.phase, replaying])

  // clear any in-flight replay timers on unmount
  useEffect(() => {
    const list = timers
    return () => {
      list.current.forEach(clearTimeout)
      list.current = []
    }
  }, [])

  const replay = () => {
    if (!vm.revealed.length) return
    timers.current.forEach(clearTimeout)
    timers.current = []
    setReplayView({ focus: null, shown: [] })
    const order = [...vm.revealed].sort((a, b) => b.place - a.place) // grand prize last
    let acc = 350
    order.forEach(r => {
      timers.current.push(
        setTimeout(
          () => setReplayView(v => ({ focus: { place: r.place, digitWidth: r.digitWidth, number: null }, shown: v?.shown ?? [] })),
          acc,
        ),
      )
      acc += 1300
      timers.current.push(
        setTimeout(
          () =>
            setReplayView(v => ({
              focus: { place: r.place, digitWidth: r.digitWidth, number: r.winningNumber },
              shown: [...(v?.shown ?? []), r.place],
            })),
          acc,
        ),
      )
      acc += 850
    })
    timers.current.push(
      setTimeout(() => {
        setReplayView(null) // hand back to the live view (now fully revealed)
        setBurst(b => b + 1)
      }, acc + 200),
    )
  }

  const podium = view.shown
    .map(p => byPlace.get(p))
    .filter((r): r is RevealedPlace => !!r)
    .sort((a, b) => a.place - b.place)
  const cell = focus ? (focus.digitWidth >= 5 ? 'clamp(24px,7vw,42px)' : 'clamp(32px,9vw,56px)') : '48px'
  const live = vm.phase === 'live' || vm.phase === 'complete'

  // phase badge
  const badge =
    vm.phase === 'countdown'
      ? { label: t('sealed'), color: 'var(--gold-lite)', bg: 'rgba(232,197,120,0.12)', border: 'rgba(232,197,120,0.3)', pulse: false }
      : vm.phase === 'live'
        ? { label: t('live'), color: '#ff6b6b', bg: 'rgba(255,107,107,0.14)', border: 'rgba(255,107,107,0.4)', pulse: true }
        : { label: t('complete'), color: 'var(--gold-lite)', bg: 'rgba(232,197,120,0.12)', border: 'rgba(232,197,120,0.3)', pulse: false }

  const headline = vm.phase === 'countdown' ? t('sealedTitle') : vm.phase === 'live' ? t('liveTitle') : t('completeTitle')

  return (
    <div
      className="clover-reduce-motion rounded-3xl overflow-hidden relative"
      style={{
        background: 'linear-gradient(150deg,#1C3F2A 0%,#16361F 55%,#102b19 100%)',
        border: '1px solid rgba(199,146,38,0.28)',
        boxShadow: '0 18px 50px -22px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.05)',
      }}
    >
      {(vm.phase === 'complete' || vm.phase === 'live') && burst > 0 && <Confetti key={burst} burst={burst} />}

      {/* ambient glow */}
      <div aria-hidden className="absolute pointer-events-none" style={{ top: 0, right: 0, width: 340, height: 340, background: 'radial-gradient(circle, rgba(232,197,120,0.14) 0%, transparent 68%)', transform: 'translate(26%,-34%)' }} />

      {/* header */}
      <div className="relative flex items-center gap-3 px-5 sm:px-6 pt-5 pb-4">
        {vm.phase === 'countdown'
          ? <LottieIcon src="/lottie/premium1.json" style={{ width: 34, height: 34, flexShrink: 0 }} />
          : <span aria-hidden style={{ fontSize: 26, lineHeight: 1 }}>{vm.phase === 'complete' ? '🏆' : '🎰'}</span>}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-bold" style={{ color: 'var(--gold-lite)', letterSpacing: '0.16em' }}>{headline}</p>
          <p className="text-xs mt-0.5 truncate" style={{ color: 'rgba(255,255,255,0.5)' }}>
            {title ? title : t('winnersLine', { count: vm.winnerCount })}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full font-semibold flex-shrink-0" style={{ background: badge.bg, border: `1px solid ${badge.border}`, color: badge.color }}>
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: badge.color, animation: badge.pulse ? 'clover-glow 1.1s ease-in-out infinite' : undefined }} />
          {badge.label}
        </span>
      </div>

      <div className="h-px mx-5 sm:mx-6" style={{ background: 'linear-gradient(90deg,transparent,rgba(232,197,120,0.35),transparent)' }} />

      {/* center stage */}
      <div className="relative px-5 sm:px-6 py-6 flex flex-col items-center gap-4">
        {vm.phase === 'countdown' ? (
          <>
            <div className="relative flex items-center justify-center" style={{ width: 96, height: 96 }}>
              <div aria-hidden className="absolute inset-0 rounded-full" style={{ background: 'radial-gradient(circle at 40% 35%, rgba(232,197,120,0.4), rgba(28,63,42,0.1) 70%)', border: '1px solid rgba(232,197,120,0.35)', animation: 'clover-glow 2.4s ease-in-out infinite' }} />
              <LottieIcon src="/lottie/otp_Interaction.json" style={{ width: 64, height: 64 }} />
            </div>
            <p className="text-center" style={{ fontSize: 13, color: 'rgba(255,255,255,0.6)', maxWidth: 380, lineHeight: 1.5 }}>{t('sealedSubtitle')}</p>
            <p className="text-[11px] font-semibold uppercase" style={{ letterSpacing: '0.14em', color: 'var(--gold-lite)' }}>{t('countdownLabel')}</p>
            <Countdown target={vm.drawScheduledAt} />
          </>
        ) : (
          <>
            {focus ? (
              <div className="flex flex-col items-center gap-3">
                <div className="flex items-center gap-2">
                  <RankLogo place={focus.place} size={20} />
                  <span className="text-sm font-semibold" style={{ color: focus.number === null ? 'rgba(255,255,255,0.65)' : 'var(--gold-lite)' }}>
                    {focus.number === null ? t('drawingPlace', { place: focus.place }) : focus.place === 1 ? t('grandPrize') : t('placeLabel', { place: focus.place })}
                  </span>
                </div>
                <SlotMachine value={focus.number} width={focus.digitWidth} cell={cell} tone={focus.place === 1 ? 'gold' : 'green'} />
              </div>
            ) : (
              <span aria-hidden style={{ fontSize: 40 }}>🎰</span>
            )}
            {vm.revealed.length > 0 && (
              <div className="w-full" style={{ maxWidth: 520 }}>
                <DrawLine revealed={podium} spinning={!!(focus && focus.number === null)} />
              </div>
            )}
          </>
        )}
      </div>

      {/* podium */}
      {live && podium.length > 0 && (
        <div className="relative px-4 sm:px-5 pb-2 flex flex-col gap-1.5">
          {podium.map(p => (
            <WinnerCard key={p.place} data={p} symbol={symbol} />
          ))}
        </div>
      )}

      {/* replay */}
      {vm.phase === 'complete' && vm.revealed.length > 0 && (
        <div className="relative px-5 sm:px-6 pt-2 pb-1 flex justify-center">
          <button
            onClick={replay}
            disabled={replaying}
            className="inline-flex items-center gap-2 text-sm font-semibold px-4 py-2 rounded-full transition-colors"
            style={{ background: replaying ? 'rgba(255,255,255,0.06)' : 'rgba(232,197,120,0.14)', border: '1px solid rgba(232,197,120,0.35)', color: 'var(--gold-lite)', cursor: replaying ? 'default' : 'pointer', opacity: replaying ? 0.7 : 1 }}
          >
            <span aria-hidden>{replaying ? '⏳' : '↺'}</span>
            {replaying ? t('replaying') : t('replay')}
          </button>
        </div>
      )}

      {/* provably-fair */}
      <div className="relative px-4 sm:px-5 pb-5 pt-3">
        <ProvablyFairPanel fair={vm.fair} lotteryId={lotteryId} />
      </div>
    </div>
  )
}
