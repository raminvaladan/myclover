'use client'

/**
 * MY CLOVER — the Tournament room, across every game.
 *
 * ── What this is, at this step ───────────────────────────────────────────────────────────────────
 * The shell, and deliberately only the shell. The working tournament surface already exists at
 * `/play/backgammon/tournaments` and is untouched by this file — nothing here reads it, replaces it
 * or competes with it. This is the separate section the sidebar now points at, so the UI/UX rebuild
 * that follows has a room to be built in rather than a page to be retrofitted.
 *
 * 🚨 It therefore renders NO tournament data on purpose. An empty room is honest; a room showing a
 * half-wired list would be a second, drifting copy of a surface that currently works.
 *
 * ── The two things it does do ────────────────────────────────────────────────────────────────────
 * It paints the section's own deep forest (so arriving here does not feel like a third product), and
 * it calls {@link useDarkDashboard} — without which the dashboard header's icons, which are pure-black
 * PNGs on an ivory app with no dark mode, are invisible dark-on-dark. That is a reported bug on every
 * dark page this app has, not a theoretical one.
 */

import { useTranslations } from 'next-intl'
import { useDarkDashboard } from '../../useDarkDashboard'
import './tournaments-hub.css'

export default function TournamentsHubClient() {
  const t = useTranslations('tournamentsHub')

  // This page paints its own deep forest, which leaves the dashboard header's dark icons invisible.
  useDarkDashboard()

  return (
    <div className="th">
      <div className="th-in">
        <header className="th-head">
          {/* The tile is dark green and `/icons/tournament.png` is pure-black line art on transparent,
              so painted as a plain <img> it would be invisible. The mask uses the PNG only as a SHAPE
              and fills it with `currentColor` — the same correction `hub.css` makes for the dice. */}
          <span className="th-mark" aria-hidden="true"><span className="th-mark-ico" /></span>
          <div>
            <h1 className="th-title">{t('title')}</h1>
            <p className="th-lede">{t('lede')}</p>
          </div>
        </header>

        <section className="th-empty">
          <span aria-hidden="true">🏆</span>
          <h2>{t('emptyTitle')}</h2>
          <p>{t('emptyBody')}</p>
        </section>
      </div>
    </div>
  )
}
