'use client'

/**
 * MY CLOVER — watch a finished match again (Games Phase 9).
 *
 * ── Why this is not the verify page ─────────────────────────────────────────────────────────────
 * /verify/game/[id] answers "was this fair?" and is built like an audit: checks, published inputs, a
 * verdict banner, and a board that is there to show WHERE a check failed. This answers "what
 * happened?" — the same transcript, presented as a game to watch. Different question, different page.
 *
 * ── Why it still runs the verifier ──────────────────────────────────────────────────────────────
 * `verifyMatch` is the only thing in the browser that turns a transcript into positions: it replays
 * every ply through the ported rules engine, which is exactly the work a replay needs. Writing a
 * second, "lighter" replay would be a second implementation of the rules — one that could disagree
 * with the board the players actually saw, which is the one thing a replay must never do.
 *
 * A pleasant consequence: if a position cannot be reproduced, this page knows. It stops there and says
 * so instead of drawing a board nobody ever played.
 */

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import BackgammonBoard from '@/components/games/backgammon/BackgammonBoard'
import { parseBoard, type Side } from '@/lib/games/backgammon-board'
import { verifyMatch, type VerifyPayload, type VerifyReport } from '@/lib/games/backgammon-verify'
import './replay.css'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
const EMPTY = 'pts=|barA=0|barB=0|offA=0|offB=0'

/** Milliseconds per ply on autoplay. Slow enough to follow a hit, fast enough to sit through. */
const TEMPO = 1100

type Phase = 'loading' | 'ready' | 'notFound' | 'error'

export default function ReplayClient({ id }: { id: string }) {
  const t = useTranslations('games')

  const [phase, setPhase] = useState<Phase>('loading')
  const [payload, setPayload] = useState<VerifyPayload | null>(null)
  const [report, setReport] = useState<VerifyReport | null>(null)
  const [step, setStep] = useState(0)
  const [seat, setSeat] = useState<Side>('a')
  const [playing, setPlaying] = useState(false)
  const [rotated, setRotated] = useState(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`${API}/api/v1/games/matches/${id}/verify`, { cache: 'no-store' })
        if (cancelled) return
        // 404 is both "no such match" and "still being played" — a live match is deliberately not
        // published, because its seed would let either player compute every roll still to come.
        if (res.status === 404) { setPhase('notFound'); return }
        if (!res.ok) { setPhase('error'); return }

        const body = (await res.json()) as VerifyPayload
        const checked = await verifyMatch(body)
        if (cancelled) return
        setPayload(body)
        setReport(checked)
        setPhase('ready')
      } catch {
        if (!cancelled) setPhase('error')
      }
    })()
    return () => { cancelled = true }
  }, [id])

  // Same quarter-turn rule as the live table: upright on a phone the checkers land at about 22px.
  useEffect(() => {
    const media = window.matchMedia('(max-width: 720px) and (orientation: portrait)')
    const apply = () => setRotated(media.matches)
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])

  const last = (report?.replay.length ?? 1) - 1
  const atEnd = step >= last

  /**
   * Autoplay: one timer per ply, cancelled by the effect's own cleanup.
   *
   * `atEnd` stops it by making the effect a no-op rather than by flipping `playing` from inside —
   * setting state in an effect body is a cascading render, and here it also meant the end of the game
   * was stored in two places that could disagree. The end of the replay is `step >= last`; nothing
   * else needs to remember it.
   */
  useEffect(() => {
    if (!playing || atEnd) return
    const id = setTimeout(() => setStep((s) => Math.min(last, s + 1)), TEMPO)
    return () => clearTimeout(id)
  }, [playing, step, last, atEnd])

  const go = useCallback((next: number) => {
    setPlaying(false)
    setStep(Math.max(0, Math.min(last, next)))
  }, [last])

  // Pressing play at the end watches it again, rather than being a disabled button on the one screen
  // where "again" is the obvious thing to want. It does not loop on its own — that would be a
  // carousel, and the player came here for one game.
  const toggle = useCallback(() => {
    if (atEnd) { setStep(0); setPlaying(true); return }
    setPlaying((p) => !p)
  }, [atEnd])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(step + 1)
      else if (e.key === 'ArrowLeft') go(step - 1)
      else if (e.key === ' ') { e.preventDefault(); toggle() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, step, toggle])

  if (phase === 'loading') return <Shell><p className="rp-muted">{t('replay.loading')}</p></Shell>

  if (phase === 'notFound') {
    return (
      <Shell>
        <h1 className="rp-title">{t('replay.notFound')}</h1>
        <p className="rp-muted">{t('replay.notFoundBody')}</p>
        <Link className="rp-btn" href="/play/backgammon/history">{t('replay.back')}</Link>
      </Shell>
    )
  }

  if (phase === 'error' || !payload || !report) {
    return (
      <Shell>
        <h1 className="rp-title">{t('replay.error')}</h1>
        <Link className="rp-btn" href="/play/backgammon/history">{t('replay.back')}</Link>
      </Shell>
    )
  }

  const steps = report.replay
  const current = steps[Math.min(step, last)]
  const nameA = payload.players.a?.displayName || payload.players.a?.username || t('replay.playerA')
  const nameB = payload.players.b?.displayName || payload.players.b?.username || t('replay.playerB')
  const winnerName = payload.winner === 'a' ? nameA : payload.winner === 'b' ? nameB : null

  return (
    <Shell>
      <header className="rp-head">
        <div>
          <h1 className="rp-title">{t('replay.title', { a: nameA, b: nameB })}</h1>
          <p className="rp-muted">
            {winnerName
              ? t('replay.wonBy', { name: winnerName })
              : t('replay.noResult')}
            {payload.stakeSun === 0 && ` · ${t('lobby.free')}`}
          </p>
        </div>
        <Link className="rp-btn" href="/play/backgammon/history">{t('replay.back')}</Link>
      </header>

      {/* The one place the audit shows through, and only when it has something to say. A replay of a
          transcript that does not reconcile is not entertainment; it is a finding. */}
      {!report.ok && <p className="rp-warn">⚠ {t('replay.doesNotCheckOut')}</p>}

      <BackgammonBoard
        board={current?.board ?? parseBoard(EMPTY)}
        viewer={seat}
        turn={current?.turn ?? null}
        dice={current?.dice ? { values: current.dice } : null}
        rotated={rotated}
      />

      <div className="rp-controls">
        <button className="rp-btn" onClick={() => go(0)} disabled={step === 0} aria-label={t('replay.restart')}>⟲</button>
        <button className="rp-btn" onClick={() => go(step - 1)} disabled={step === 0} aria-label={t('replay.prev')}>◀</button>
        <button
          className="rp-btn rp-play"
          onClick={toggle}
          aria-label={playing && !atEnd ? t('replay.pause') : t('replay.play')}
        >
          {playing && !atEnd ? '❚❚' : '▶'}
        </button>
        <button className="rp-btn" onClick={() => go(step + 1)} disabled={step >= last} aria-label={t('replay.next')}>▶</button>
        <input
          className="rp-scrub"
          type="range"
          min={0}
          max={Math.max(0, last)}
          value={Math.min(step, last)}
          onChange={(e) => go(Number(e.currentTarget.value))}
          aria-label={t('replay.scrub')}
        />
        <span className="rp-step">{Math.min(step, last)} / {last}</span>
        <button className="rp-btn" onClick={() => setSeat(seat === 'a' ? 'b' : 'a')}>
          {t('replay.seat', { name: seat === 'a' ? nameA : nameB })}
        </button>
      </div>

      <p className="rp-caption">
        {current?.kind === 'roll' && t('replay.plyRoll', {
          ply: current.ply,
          who: current.side === 'a' ? nameA : nameB,
          dice: current.dice?.join('–') ?? '',
        })}
        {(current?.kind === 'move' || current?.kind === 'pass') && t('replay.plyMove', {
          ply: current.ply,
          who: current.side === 'a' ? nameA : nameB,
          play: current.play ?? '',
        })}
        {current?.kind === 'system' && t('replay.opening')}
        {(current?.kind === 'resign' || current?.kind === 'timeout') && t(`replay.ply_${current.kind}`, {
          who: current.side === 'a' ? nameA : nameB,
        })}
        {current?.problem && <span className="rp-problem"> ⚠ {current.problem}</span>}
      </p>

      <p className="rp-foot">
        {t('replay.foot')}{' '}
        <Link className="rp-link" href={`/verify/game/${id}`} target="_blank" rel="noopener">
          {t('fair.verify')} ↗
        </Link>
      </p>
    </Shell>
  )
}

const Shell = ({ children }: { children: React.ReactNode }) => (
  <main className="rp-shell">{children}</main>
)
