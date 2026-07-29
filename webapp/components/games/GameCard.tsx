import type { ReactNode } from 'react'

/**
 * MY CLOVER — one game as a card. Shared by the public hub (`/games`) and the authed hub (`/play`).
 *
 * ── Presentational on purpose ────────────────────────────────────────────────────────────────────
 * No hooks, no fetching, no `'use client'` — so the SAME component renders inside a server page and
 * inside a client one. It receives finished strings: the two hubs disagree about almost everything
 * (English-only marketing copy versus 22-locale app copy, "Read more" versus "Play"), and the one
 * thing they must agree on is what the tile LOOKS like. Pushing the words out to the caller is what
 * keeps that true.
 *
 * ── Why a plain <img> ────────────────────────────────────────────────────────────────────────────
 * `cover_image_url` is registry data. An admin may point it at a Supabase bucket or any other origin
 * tomorrow, and `next/image` would need that host pre-declared in `next.config` — a remote URL nobody
 * remembered to allow-list does not degrade, it throws. A plain `<img>` renders whatever the row says,
 * which is the behaviour a data-driven registry needs.
 */

export type GameCardTone = 'live' | 'free' | 'soon'

export interface GameCardProps {
  /** Where the card goes. Omit to render an unclickable teaser (a `coming_soon` game). */
  href?: string
  name: string
  description: string
  /** Emoji from the registry row; drawn in the crest and in the art fallback. */
  icon: string | null
  /** `games.cover_image_url`. Null is a designed state, not a missing asset. */
  cover: string | null
  badge: { label: string; tone: GameCardTone }
  facts?: { label: string; value: string }[]
  /** Live activity line, e.g. "2 waiting · 1 in progress". Rendered only when supplied. */
  now?: { text: string; hot: boolean } | null
  cta: string
  /** Analytics hook for umami, matching the rest of the games surfaces. */
  umamiEvent?: string
}

function Arrow() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12h13m0 0l-5-5m5 5l-5 5" />
    </svg>
  )
}

export default function GameCard({
  href, name, description, icon, cover, badge, facts = [], now = null, cta, umamiEvent,
}: GameCardProps) {
  // `games.icon` is registry data and holds either an emoji or an image path — same column, so a new
  // game can switch between them without a deploy. A leading slash is the tell.
  const iconIsImage = !!icon && icon.startsWith('/')
  const iconNode: ReactNode = iconIsImage
    /* eslint-disable-next-line @next/next/no-img-element */
    ? <img src={icon!} alt="" loading="lazy" decoding="async" />
    : (icon || '🎲')

  const inner: ReactNode = (
    <>
      <div className="gc-art">
        {cover
          ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img src={cover} alt="" loading="lazy" decoding="async" />
          )
          : (
            <div className="gc-art-fb" aria-hidden="true"><span>{iconNode}</span></div>
          )}

        <span className={`gc-badge gc-badge-${badge.tone}`}>
          <i aria-hidden="true" />{badge.label}
        </span>

        <div className="gc-head">
          <span className="gc-icon" aria-hidden="true">{iconNode}</span>
          <h3 className="gc-name">{name}</h3>
        </div>
      </div>

      <div className="gc-body">
        <p className="gc-desc">{description}</p>

        {facts.length > 0 && (
          <dl className="gc-facts">
            {facts.map((f) => (
              <div className="gc-fact" key={f.label}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {now && (
          <p className={`gc-now ${now.hot ? 'gc-now-hot' : 'gc-now-idle'}`}>
            <span className="gc-pulse" aria-hidden="true" />
            {now.text}
          </p>
        )}

        <span className="gc-cta">
          {cta}
          {href && <Arrow />}
        </span>
      </div>
    </>
  )

  // A teaser is a <div>: it has no destination, and an <a href="#"> that goes nowhere is worse for a
  // keyboard or a screen reader than an element that never claimed to be a link.
  if (!href) return <div className="gc gc-locked">{inner}</div>

  return (
    <a className="gc" href={href} data-umami-event={umamiEvent}>{inner}</a>
  )
}
