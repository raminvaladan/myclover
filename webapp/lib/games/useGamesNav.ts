'use client'

/**
 * MY CLOVER — should this surface show a Games entry, and where should it point? (Games Phase 9.)
 *
 * ── The rule this does NOT re-implement ─────────────────────────────────────────────────────────
 * Whether the Games section exists for a given person is decided in exactly three places (the RLS
 * policies, `GamesService`'s SQL, and `lib/games/registry.ts` for rendering) and this is not a fourth.
 * It asks `GET /api/v1/games` with whatever identity the browser has and reads the answer. The server
 * has already applied the master switch, the per-game status and the per-group visibility, so:
 *
 *   • a dark section returns an empty list and no entry is drawn,
 *   • an admin sees it while it is dark, because the API tells admins the truth,
 *   • flipping the switch makes it appear on the next page load, with nothing to deploy.
 *
 * The failure direction is deliberate: an unreachable API means no entry. A menu item that 404s is a
 * worse outcome than one that is briefly missing — the same posture as `lib/games/public.ts`.
 *
 * ── Two different questions, which is why there are two fields ──────────────────────────────────
 * `visible` is "does the section exist for you" and governs the marketing link into `/games`, where a
 * `coming_soon` teaser is a perfectly good destination. `hubHref`/`playHref` answer "is there a table
 * you can sit at", and are null for a section that is visible but has nothing playable — the app's own
 * menu must not send someone to a game that will refuse to deal.
 *
 * ── Why the menu points at the hub and not at a table ───────────────────────────────────────────
 * `hubHref` is `/play`, the room that lists every game; `playHref` is the first playable game's own
 * table. The in-app menu uses the former, because the moment there are two games a menu entry that
 * goes straight to a table has to pick a favourite — and would keep pointing at yesterday's favourite
 * after the second game shipped. `playHref` stays for the callers that genuinely mean "the table".
 *
 * ── Why a client-side check on the landing page ─────────────────────────────────────────────────
 * The landing page's body already awaits `getTranslations` and renders a CLIENT component. Adding a
 * network fetch to that body is the exact shape that strands a client sibling behind this app's async
 * next-intl root layout — a blank screen with no console error. So the nav link resolves after mount
 * instead. Crawlers lose nothing: `/games` is already in the sitemap, in `llms.txt` and linked from
 * `/browse`, all server-rendered.
 */

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { canPlay, type GamesRegistry } from './registry'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

export interface GamesNavState {
  /** The section has at least one game this viewer may see. Governs the public `/games` link. */
  visible: boolean
  /** The in-app Games hub (`/play`) when there is something playable, else null. */
  hubHref: string | null
  /** A table this viewer may actually sit at, e.g. `/play/backgammon`, or null. */
  playHref: string | null
  slug: string | null
}

const NOTHING: GamesNavState = { visible: false, hubHref: null, playHref: null, slug: null }

export function useGamesNav(): GamesNavState {
  const [state, setState] = useState<GamesNavState>(NOTHING)

  useEffect(() => {
    let alive = true

    ;(async () => {
      try {
        const { data: { session } } = await createClient().auth.getSession()
        // Sent when we have it, omitted when we do not. An anonymous read is a valid question with a
        // valid answer ("what may a guest see?") — it simply is not the one an admin wants.
        const res = await fetch(`${API}/api/v1/games`, {
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
          cache: 'no-store',
        })
        if (!res.ok || !alive) return

        const registry = (await res.json()) as GamesRegistry
        if (!alive) return

        const games = registry.games ?? []
        const playable = games.find(canPlay)
        setState({
          visible: games.length > 0,
          hubHref: playable ? '/play' : null,
          playHref: playable ? `/play/${playable.slug}` : null,
          slug: playable?.slug ?? null,
        })
      } catch {
        /* no entry — see the header */
      }
    })()

    return () => { alive = false }
  }, [])

  return state
}
