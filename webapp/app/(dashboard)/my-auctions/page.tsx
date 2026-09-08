'use client'

import { useCallback, useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import Link from 'next/link'
import { localePrefix } from '@/i18n/config'
import PageLoader from '@/components/PageLoader'
import { coinLabel, type AuctionCard } from '@/lib/marketplace/auctions'
import {
  deleteSavedSearch, listMyListings, listSavedSearches, listWatchlist, saveSearch, type SavedSearch,
} from '@/lib/marketplace/auctions-client'
import { createClient } from '@/lib/supabase/client'

/**
 * MY CLOVER — `/my-auctions`: the things a bidder keeps. Marketplace A5.
 *
 * ── ⚠️ The route name is load-bearing ───────────────────────────────────────────────────────────
 * **Not `/auctions/mine`.** `proxy.ts` `localizedRoutes` matches on PREFIX and RETURNS on a match,
 * before any auth logic runs — so an authed page under `/auction` or `/auctions` would be swallowed
 * by the intl middleware and served with no guard at all. This is the `/lottery` (public) versus
 * `/lotteries` (authed) arrangement the codebase already uses, and `/my-auctions` shares a prefix
 * with neither. It has its own `protectedRoutes` entry — the step `/fulfilments` missed at M3, which
 * is why that page answered 200 to logged-out requests until a deploy probe found it.
 *
 * ── Why this page is client-side ────────────────────────────────────────────────────────────────
 * The same rule `/fulfilments` states: an `await` in the BODY of a server `page.tsx` blank-screens
 * its client sibling during hydration. Every authed dashboard page here fetches from the browser.
 *
 * ── 🩸 The watchlist finally has a consumer ─────────────────────────────────────────────────────
 * A3 shipped `?watching=true` on the list endpoint and never built anything that called it. This is
 * that caller. It goes through the SAME endpoint as the public list, which is what keeps the
 * `auctions_enabled` switch in one place — a separate "my watched auctions" reader would have had to
 * restate the switch, and a restated switch is a switch that can be forgotten.
 *
 * ── A saved search notifies nobody, and that is a decision ──────────────────────────────────────
 * There is no "email me when something matches". That is a sweeper, a digest and a delivery
 * preference — its own phase — and bolting it onto a bookmark table is how a feature ends up
 * half-built. Written down here so the next reader knows it was chosen rather than forgotten.
 */
export default function MyAuctionsPage() {
  const t = useTranslations('auctions')
  const tc = useTranslations('common')
  const tn = useTranslations('nav')
  const locale = useLocale()
  const lp = localePrefix(locale)

  const [loading, setLoading] = useState(true)
  const [searches, setSearches] = useState<SavedSearch[]>([])
  const [watching, setWatching] = useState<AuctionCard[]>([])
  /** The viewer's own scheduled + live listings — the answer to "did my auction go up?". */
  const [listings, setListings] = useState<AuctionCard[]>([])
  const [nowMs, setNowMs] = useState(0)
  const [busy, setBusy] = useState('')
  /**
   * A5. The search `/auctions` handed over, if any.
   *
   * 🩸 Read from `window.location.search` inside the load effect rather than with
   * `useSearchParams()`. That hook opts the whole route out of static rendering and, in this app's
   * async-layout arrangement, wants a `<Suspense>` boundary of its own — the exact shape that
   * stranded `/browse` in a boundary that never revealed. This page is client-only and already has
   * an async load; reading the string there costs nothing and adds no boundary.
   */
  const [pending, setPending] = useState<{ q: string | null; category: string | null; sort: string } | null>(null)
  const [label, setLabel] = useState('')

  const load = useCallback(async () => {
    // The seller filter is by USERNAME (A5), so the viewer's own name is read first; a member with
    // no username yet (mid-onboarding) simply has no listings section to fill, not an error.
    const myUsername = async (): Promise<string> => {
      try {
        const supabase = createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) return ''
        const { data } = await supabase.from('users').select('username').eq('id', user.id).maybeSingle()
        return typeof data?.username === 'string' ? data.username : ''
      } catch { return '' }
    }
    const [s, w, l] = await Promise.all([
      listSavedSearches(),
      listWatchlist(),
      myUsername().then(listMyListings),
    ])
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search)
      // `save` is the flag; without it a bare visit to this page does not offer to save "everything".
      if (sp.has('save')) {
        const q = sp.get('q')?.trim() || null
        const category = sp.get('category')?.trim() || null
        const sort = sp.get('sort')?.trim() || 'ending'
        setPending({ q, category, sort })
        // A default the member can overwrite: whatever they searched for, or the category, or the
        // honest fallback. A blank label field is a form somebody abandons.
        setLabel(q || category || '')
      }
    }
    setSearches(s)
    setWatching(w.items)
    setListings(l.items)
    // 🩸 The SERVER's clock, out of the list payload — never `Date.now()` in render. Every card on
    // this page then counts down from one instant, and `react-hooks/purity` has nothing to refuse.
    setNowMs(w.now ? new Date(w.now).getTime() : 0)
    setLoading(false)
  }, [])

  useEffect(() => {
    let live = true
    void (async () => { if (live) await load() })()
    return () => { live = false }
  }, [load])

  /** Rebuild the listing URL from the saved PARTS. A stored URL would break with the route. */
  const hrefFor = (s: SavedSearch) => {
    const base = s.category ? `${lp}/auctions/${s.category}` : `${lp}/auctions`
    const p = new URLSearchParams()
    if (s.q) p.set('q', s.q)
    if (s.sort && s.sort !== 'ending') p.set('sort', s.sort)
    const qs = p.toString()
    return qs ? `${base}?${qs}` : base
  }

  async function keep() {
    if (!pending) return
    setBusy('new')
    try {
      await saveSearch({
        label: label.trim() || pending.q || pending.category || 'auctions',
        q: pending.q,
        category: pending.category,
        sort: pending.sort,
      })
      setPending(null)
      setLabel('')
      await load()
    } catch {
      // The cap (twenty) comes back as a 409 with a sentence; the list below is still correct, so
      // the honest thing is to leave the card up rather than pretend the save happened.
      setPending(null)
    } finally {
      setBusy('')
    }
  }

  async function forget(id: string) {
    setBusy(id)
    try {
      await deleteSavedSearch(id)
      // Re-read rather than splice: the server is the only thing that knows what is left, and a
      // spliced copy is a second source for a list that another tab may also be editing.
      await load()
    } catch {
      /* leave the row — the next load settles it */
    } finally {
      setBusy('')
    }
  }

  if (loading) return <PageLoader />

  return (
    <div style={{ maxWidth: 760, margin: '0 auto', padding: '1.5rem 1rem 3rem' }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 .35rem' }}>
        {t('mine.title')}
      </h1>
      <p style={{ fontSize: '.85rem', color: 'var(--text-secondary)', margin: '0 0 1rem' }}>
        {t('mine.subtitle')}
      </p>
      {/* The way to START one. This page is where the sidebar sends anybody interested in auctions,
          so the door to listing an item belongs here as well as in the menu — a seller should not
          have to learn that "my auctions" and "create one" live in different places. Unprefixed
          route: it is a dashboard page, like `/create`. Non-creators are redirected there. */}
      <Link
        href="/create/auction"
        style={{
          display: 'inline-block', marginBottom: '1.5rem', textDecoration: 'none',
          background: 'var(--accent)', color: '#fff', borderRadius: 10,
          padding: '9px 16px', fontSize: 14, fontWeight: 600,
        }}
      >
        + {tn('createAuction')}
      </Link>

      {/* ── your listings ──
          First, above the searches: the seller who just pressed "List it" came here to find out
          whether it went up, and a page that answered with "nothing saved yet" read as "no". What the
          PUBLIC sees under your name — scheduled and live; an ended listing leaves this list when it
          stops taking bids (see `listMyListings`). */}
      <h2 style={H2}>{t('mine.listings')}</h2>
      {listings.length === 0
        ? <p style={EMPTY}>{t('mine.noListings')}</p>
        : (
          <ul style={{ listStyle: 'none', margin: '0 0 2rem', padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {listings.map(renderCard)}
          </ul>
        )}

      {/* ── the search `/auctions` sent over, waiting to be named ──
          A card rather than a silent save: a bookmark with no name is a bookmark nobody can tell
          apart from the next one, and this is the only moment the member remembers what they were
          looking for. */}
      {pending && (
        <div
          style={{
            border: '1px solid var(--accent)', borderRadius: 12, padding: '12px 14px',
            display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: '1.25rem',
          }}
        >
          <label htmlFor="cl-ss-label" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
            {t('mine.nameIt')}
          </label>
          <input
            id="cl-ss-label"
            type="text"
            maxLength={80}
            value={label}
            disabled={busy === 'new'}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={pending.q || pending.category || t('mine.everything')}
            style={{
              flex: 1, minWidth: 160, borderRadius: 10, border: '1px solid var(--border)',
              background: 'var(--bg-input)', color: 'var(--text-primary)', padding: '8px 10px', fontSize: 14,
            }}
          />
          <button
            type="button"
            disabled={busy === 'new'}
            onClick={() => void keep()}
            style={{
              background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 10,
              padding: '9px 16px', fontSize: 14, fontWeight: 600,
              cursor: busy === 'new' ? 'default' : 'pointer',
            }}
          >
            {t('mine.save')}
          </button>
        </div>
      )}

      {/* ── saved searches ── */}
      <h2 style={{ ...H2, marginTop: '2rem' }}>{t('mine.searches')}</h2>
      {searches.length === 0
        ? (
          <p style={EMPTY}>
            {t('mine.noSearches')}{' '}
            <a href={`${lp}/auctions`} style={{ color: 'var(--accent)' }}>{t('mine.browse')}</a>
          </p>
        )
        : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {searches.map((s) => (
              <li
                key={s.id}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px',
                  border: '1px solid var(--border)', borderRadius: 12,
                }}
              >
                <a href={hrefFor(s)} style={{ flex: 1, color: 'var(--text-primary)', fontWeight: 600, fontSize: 14 }}>
                  {s.label}
                </a>
                {/* What the search actually IS, so a label somebody typed months ago is not the only
                    clue about what it will show. */}
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {[s.q, s.category, s.sort !== 'ending' ? t(`sort.${SORT_KEY[s.sort] ?? 'ending'}`) : null]
                    .filter(Boolean).join(' · ') || t('mine.everything')}
                </span>
                <button
                  type="button"
                  disabled={busy === s.id}
                  onClick={() => void forget(s.id)}
                  style={{
                    background: 'none', border: 'none', color: 'var(--text-secondary)',
                    cursor: busy === s.id ? 'default' : 'pointer', fontSize: 13,
                  }}
                >
                  {tc('delete')}
                </button>
              </li>
            ))}
          </ul>
        )}

      {/* ── the watchlist ── */}
      <h2 style={{ ...H2, marginTop: '2rem' }}>{t('mine.watching')}</h2>
      {watching.length === 0
        ? <p style={EMPTY}>{t('mine.noWatching')}</p>
        : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {watching.map(renderCard)}
          </ul>
        )}
    </div>
  )

  /** One row, shared by "your listings" and the watchlist: same card, same price expression. */
  function renderCard(a: AuctionCard) {
    return (
      <li key={a.id}>
        <a
          href={`${lp}/auction/${a.id}`}
          style={{
            display: 'flex', alignItems: 'center', gap: 12, padding: 10,
            border: '1px solid var(--border)', borderRadius: 12, color: 'var(--text-primary)',
          }}
        >
          {a.image
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={a.image} alt="" width={48} height={48} style={{ objectFit: 'cover', borderRadius: 8 }} />
            : <span style={{ width: 48, height: 48, borderRadius: 8, background: 'var(--bg-input)' }} />}
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: 'block', fontWeight: 600, fontSize: 14 }}>{a.title}</span>
            {/* ONE price expression, the same one every other auction surface uses. */}
            <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)' }}>
              {coinLabel(a.current_bid_sun ?? a.start_price_sun, locale)} TRX
              {' · '}{t('bidCount', { count: a.bid_count })}
              {a.buy_now_available && a.buy_now_price_sun !== null && (
                <> {' · '}{t('buyNow.card', { price: coinLabel(a.buy_now_price_sun, locale) })}</>
              )}
            </span>
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {a.status === 'scheduled'
              ? t('startsSoon')
              : nowMs > 0 && new Date(a.ends_at).getTime() > nowMs
                ? t('endsInShort', { time: shortLeft(new Date(a.ends_at).getTime() - nowMs, t) })
                : t('verdict.closing')}
          </span>
        </a>
      </li>
    )
  }
}

const H2: React.CSSProperties = {
  fontSize: 13, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em',
  color: 'var(--text-secondary)', margin: '0 0 .75rem',
}

const EMPTY: React.CSSProperties = {
  border: '1px dashed var(--border)', borderRadius: 16, padding: '1.25rem',
  textAlign: 'center', color: 'var(--text-secondary)', fontSize: 14, margin: 0,
}

/** The stored sort name → the `auctions.sort.*` key. A sort is a NAME; the mapping is stated once. */
const SORT_KEY: Record<string, string> = {
  ending: 'ending', new: 'newest', price: 'priceLow', price_high: 'priceHigh',
}

/** "2d 4h", "3h 12m", "45m" — the same coarse shape `AuctionCardSsr` uses, for the same reason. */
function shortLeft(ms: number, t: ReturnType<typeof useTranslations>): string {
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return t('leftDH', { d, h })
  if (h > 0) return t('leftHM', { h, m })
  return t('leftM', { m: Math.max(m, 1) })
}
