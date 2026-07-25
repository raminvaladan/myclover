'use client'

/**
 * MY CLOVER — "there is also a Games section" on the long-form public pages. Games Phase 9.
 *
 * ── Why a client component on two server pages ──────────────────────────────────────────────────
 * `/how-it-works` and `/faq` pass their whole body as `children` to the CLIENT `ContentPage`. A server
 * body that awaited anything would sit in the same streaming boundary and never finish hydrating
 * behind this app's async next-intl root layout — a blank page with no console error, which this
 * codebase has already paid for once. So the visibility check happens after mount, in here, and the
 * pages themselves stay entirely static.
 *
 * ── Why it can render nothing ───────────────────────────────────────────────────────────────────
 * The section can be turned off from `/admin/games` at any moment. This asks the API rather than
 * knowing the rule, so a dark section produces no callout — the same inherited-visibility posture as
 * the public `/games` pages, which 404 for exactly the same reason.
 *
 * Copy is English here, deliberately: both host pages are English long-form content and live under
 * `[locale]` for the canonical + hreflang cluster, not for translation. Matching them is the
 * consistent choice; the translated copy lives where the translated surfaces are.
 */

import { useGamesNav } from '@/lib/games/useGamesNav'

export default function GamesCallout({ localePrefix = '' }: { localePrefix?: string }) {
  const games = useGamesNav()
  if (!games.visible) return null

  return (
    <div className="legal-callout">
      <div className="tag">Also on MY CLOVER</div>
      <p>
        Beyond lotteries, MY CLOVER has a <a href={`${localePrefix}/games`}>Games section</a> — skill
        games you play against another person, free or for a TRX stake. The same promise applies: the
        dice are <strong>provably fair</strong>, committed before the first roll and anchored to a
        blockchain block nobody had mined yet, and every match can be re-checked move by move by anyone.
      </p>
    </div>
  )
}
