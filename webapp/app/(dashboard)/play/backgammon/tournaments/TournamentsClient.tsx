'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { countryName, flagClass, isCountryCode } from '@/lib/countries'
import {
  tournamentApi, byesFor, bracketSizeFor, trx,
  type CountryFacet, type Tournament, type TournamentOptions,
} from '@/lib/games/tournaments'
import CreateTournament from './CreateTournament'
import './tournaments.css'

/**
 * /play/backgammon/tournaments — the room. Tournaments Phase 1, redesigned 2026-08-01.
 *
 * ── Why the fetching looks like this ─────────────────────────────────────────────────────────────
 * The room is built for a table that grows. Every narrowing — the search, the country filter, the
 * paging — happens in SQL, and this page holds exactly the rows it is showing. The tempting shape is
 * to fetch everything once and filter in a `useMemo`: it is less code, it feels instant, and its cost
 * is not the loop but the FETCH, which has to grow to the size of the table for the loop to be
 * correct. At a thousand tournaments that is a several-megabyte download before the first paint, on
 * a page whose whole job is to show twelve of them.
 *
 * ── What is deliberately NOT here ────────────────────────────────────────────────────────────────
 * No polling. The list page is a browsing surface, not a live one — the tournament's OWN page polls
 * while it is running, which is where a seat can appear under you. A room that re-fetched every ten
 * seconds would be re-running a search the reader is in the middle of typing.
 *
 * 🌐 Every string is in the shared `tournaments` namespace — the same one the public bracket pages
 * fill, so a status means the same word wherever it is shown.
 */

/** Twelve: three rows of four at the widest, two of six on a laptop, and a short first paint. */
const PAGE_SIZE = 12

/** Long enough that typing a word is one request, short enough to feel like it is keeping up. */
const SEARCH_DEBOUNCE_MS = 350

export default function TournamentsClient() {
  // 🩸 NO `useDarkDashboard()` here — this page went IVORY on 2026-08-03. That hook exists to
  // make the header's black PNG icons visible ON a dark page; calling it on an ivory one
  // inverts them to white-on-ivory and causes the exact bug it was written to fix.
  const t = useTranslations('tournaments.room')
  const locale = useLocale()

  const [items, setItems] = useState<Tournament[]>([])
  const [total, setTotal] = useState(0)
  const [countries, setCountries] = useState<CountryFacet[]>([])
  const [open, setOpen] = useState(true)
  const [options, setOptions] = useState<TournamentOptions | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  const [query, setQuery] = useState('')
  const [debouncedQ, setDebouncedQ] = useState('')
  const [country, setCountry] = useState('')

  /**
   * 🚨 The out-of-order guard, and it is not optional.
   *
   * Typing "tournament" fires several overlapping requests, and they do not come back in the order
   * they left. Without a token, a slow answer to "tour" lands after the fast answer to "tournament"
   * and the reader watches their own results be replaced by staler ones. Every response checks that
   * it is still the newest question before it is allowed to write.
   */
  const reqRef = useRef(0)

  /**
   * The question currently on screen, as one comparable value.
   *
   * 🩸 `loading` is DERIVED from it rather than being its own state set at the top of the effect.
   * The obvious shape — `setPhase('loading')` as the first line of the fetch effect — is a
   * synchronous setState inside an effect body, which eslint's `react-hooks/set-state-in-effect`
   * refuses and `next build` does not. Deriving it is also simply more correct: a `loading` flag and
   * the rows on screen are two states that can disagree, and this one cannot — the page is loading
   * exactly while what it holds was fetched for a different question.
   */
  /**
   * 🩸 `reload` is part of the question, and it fixes a bug Ramin hit: a tournament a creator had
   * just made did not appear until they refreshed the page.
   *
   * `onCreated` called `clearFilters()` and trusted that to re-fetch. It does — but only when a
   * filter was actually SET. With an empty search and no country, which is the ordinary case,
   * clearing writes the same values back, `question` is unchanged, `loadedFor === question` stays
   * true, and the effect never re-runs. The room kept showing the list it had fetched before the
   * tournament existed.
   *
   * A nonce inside the cache key is the honest fix rather than a second "refresh" flag: `question`
   * already IS "what is on screen an answer to", so asking again is exactly a new question.
   */
  const [reload, setReload] = useState(0)
  const question = `${debouncedQ.trim()} ${country} #${reload}`
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const loading = loadedFor !== question

  /** Debounce the box, not the request: `query` drives the input, `debouncedQ` drives the fetch. */
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  /**
   * The first page for the current question. Runs on mount and on every change of search or country.
   *
   * The async IIFE with an `alive` flag is this section's standard shape: an effect body that sets
   * state synchronously cascades renders and eslint refuses it.
   */
  useEffect(() => {
    let alive = true
    const token = ++reqRef.current
    ;(async () => {
      try {
        const data = await tournamentApi.list('backgammon', {
          limit: PAGE_SIZE, offset: 0, q: debouncedQ, country,
        })
        if (!alive || token !== reqRef.current) return
        setItems(data?.tournaments ?? [])
        setTotal(data?.total ?? 0)
        setCountries(data?.countries ?? [])
        setOpen(data?.open ?? false)
        setError(null)
      } catch (e) {
        if (alive && token === reqRef.current) setError(e instanceof Error ? e.message : t('loadError'))
      } finally {
        // Marks the question ANSWERED — including when it failed, or the error would sit under a
        // skeleton grid forever.
        if (alive && token === reqRef.current) setLoadedFor(question)
      }
    })()
    return () => { alive = false }
    // `t` is in the deps because the fallback message reads it. next-intl's translator is stable for
    // a given locale, so this re-runs on a language switch and never otherwise — which is right.
  }, [debouncedQ, country, question, t])

  /** Whether this viewer may host is the server's answer, never a guess from a role in a JWT. */
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const o = await tournamentApi.options()
        if (alive) setOptions(o)
      } catch {
        /* not signed in, or not a creator: the button simply does not appear */
      }
    })()
    return () => { alive = false }
  }, [])

  /** Append the next page. Offset is the length we HOLD, so it stays correct after any filter change. */
  const loadMore = useCallback(async () => {
    const token = reqRef.current
    setLoadingMore(true)
    try {
      const data = await tournamentApi.list('backgammon', {
        limit: PAGE_SIZE, offset: items.length, q: debouncedQ, country,
      })
      // A page that arrives after the question changed is answering the wrong question — drop it
      // rather than appending rows from a search nobody is looking at any more.
      if (token !== reqRef.current) return
      setItems((prev) => [...prev, ...(data?.tournaments ?? [])])
      setTotal(data?.total ?? 0)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('loadError'))
    } finally {
      setLoadingMore(false)
    }
  }, [items.length, debouncedQ, country, t])

  const filtering = debouncedQ.trim().length > 0 || country.length > 0
  const clearFilters = () => { setQuery(''); setDebouncedQ(''); setCountry('') }

  return (
    <div className="tn">
      <div className="tn-in">
        <header className="tn-head">
          <div className="tn-mark" aria-hidden="true"><i className="tn-mark-ico" /></div>
          <div className="tn-head-txt">
            <h1>{t('heading')}</h1>
            <p>{t('lede')}</p>
          </div>
          {options?.can_host && !creating && (
            <button className="tn-btn tn-btn-primary tn-head-cta" onClick={() => setCreating(true)}>
              {t('host')}
            </button>
          )}
        </header>

        {!open && !loading && <div className="tn-note">{t('adminOnly')}</div>}
        {error && <div className="tn-note tn-note-error">{error}</div>}

        {creating && options && (
          <CreateTournament
            options={options}
            onClose={() => setCreating(false)}
            // Clear any filter that would hide the new draft, AND bump the nonce so the room
            // actually re-asks — clearing alone is a no-op when nothing was filtered.
            onCreated={() => { setCreating(false); clearFilters(); setReload((n) => n + 1) }}
          />
        )}

        <Toolbar
          query={query} onQuery={setQuery}
          country={country} onCountry={setCountry}
          countries={countries} locale={locale}
          total={total} shown={items.length}
          busy={loading}
          filtering={filtering} onClear={clearFilters}
        />

        {loading ? (
          <div className="tn-list" aria-hidden="true">
            {Array.from({ length: 4 }, (_, i) => <div className="tn-skel" key={i} />)}
          </div>
        ) : items.length === 0 ? (
          // Two different nothings, and they need two different answers. "No tournaments exist" is a
          // fact about the platform; "nothing matched" is a fact about what you just typed, and
          // showing the first when the second is true tells a reader the room is empty when it is not.
          <div className="tn-empty">
            <span className="tn-empty-mark" aria-hidden="true">{filtering ? '🔍' : '🏆'}</span>
            <h2>{filtering ? t('noMatchTitle') : t('emptyTitle')}</h2>
            <p>{filtering ? t('noMatchBody') : options?.can_host ? t('emptyHost') : t('empty')}</p>
            {filtering && (
              <button className="tn-btn tn-btn-quiet" onClick={clearFilters}>{t('clearFilters')}</button>
            )}
          </div>
        ) : (
          <>
            <div className="tn-list">
              {items.map((item) => <TournamentCard key={item.id} t={item} locale={locale} />)}
            </div>

            {items.length < total && (
              <div className="tn-more">
                <button className="tn-btn" onClick={() => void loadMore()} disabled={loadingMore}>
                  {loadingMore ? t('loading') : t('loadMore', { shown: items.length, total })}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/* ───────────────────────── the toolbar ───────────────────────── */

function Toolbar({
  query, onQuery, country, onCountry, countries, locale, total, shown, busy, filtering, onClear,
}: {
  query: string
  onQuery: (v: string) => void
  country: string
  onCountry: (v: string) => void
  countries: CountryFacet[]
  locale: string
  total: number
  shown: number
  busy: boolean
  filtering: boolean
  onClear: () => void
}) {
  const t = useTranslations('tournaments.room')

  /**
   * The options, named in the reader's own language and sorted that way too.
   *
   * The server orders the facet by COUNT, which is the right order for deciding what to offer; a
   * human scanning a list wants it alphabetical in their own alphabet. Both are true, so the count
   * decides membership and `Intl.Collator` decides order.
   */
  const opts = useMemo(() => {
    const collator = new Intl.Collator(locale)
    return countries
      .filter((c) => isCountryCode(c.code))
      .map((c) => ({ ...c, name: countryName(c.code, locale) }))
      .sort((a, b) => collator.compare(a.name, b.name))
  }, [countries, locale])

  return (
    <div className="tn-tools">
      <div className="tn-search">
        <span className="tn-search-ico" aria-hidden="true">🔍</span>
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchPlaceholder')}
        />
      </div>

      {/* The dropdown carries only countries that actually host something — the server sends the
          facet for exactly that reason. Offering all 249 would be a list where almost every choice
          returns nothing, which is a filter that mostly punishes using it.
          Hidden entirely when there is nothing to choose between: a select with one option is a
          control that cannot do anything. */}
      {opts.length > 1 && (
        <div className="tn-cfilter">
          <span className={`tn-cfilter-flag ${country ? flagClass(country) : 'is-globe'}`} aria-hidden="true" />
          <select value={country} onChange={(e) => onCountry(e.target.value)} aria-label={t('countryLabel')}>
            <option value="">{t('allCountries')}</option>
            {opts.map((c) => (
              <option key={c.code} value={c.code}>{c.name} ({c.count})</option>
            ))}
          </select>
        </div>
      )}

      <p className="tn-count" aria-live="polite">
        {busy ? t('searching')
          : filtering ? t('resultsFiltered', { total })
          : t('results', { total })}
        {!busy && shown < total ? ` · ${t('showing', { shown })}` : ''}
      </p>

      {filtering && !busy && (
        <button className="tn-chip-clear" onClick={onClear}>{t('clearFilters')}</button>
      )}
    </div>
  )
}

/* ───────────────────────── the card ───────────────────────── */

function TournamentCard({ t: item, locale }: { t: Tournament; locale: string }) {
  const tr = useTranslations('tournaments.room')
  const ts = useTranslations('tournaments.status')

  /*
   * 🩸 SEAT questions read `entries_held`; FIELD and MONEY questions read `entries_confirmed`.
   * `RegisterAsync` refuses on `confirming + confirmed`, so a card showing anything else can promise
   * a free seat the server will turn down. `SealAsync` builds the field from `confirmed` alone, so
   * the minimum, the bracket and the byes stay with the money that is proven.
   */
  const filled = item.capacity > 0 ? Math.min(100, (item.entries_held / item.capacity) * 100) : 0
  const byes = byesFor(item.entries_confirmed)
  const cc = isCountryCode(item.creator?.country) ? item.creator!.country!.toUpperCase() : null
  const openForEntry = item.status === 'registration'
  const live = item.status === 'running'

  /**
   * What is actually played for, as a DISPLAY figure. Before the field is sealed there is no pool
   * yet, so the projection is what has been collected so far less the locked cuts; afterwards the
   * server's own `prize_pool_sun` is the answer.
   *
   * 🚨 Never the thing that decides a payout — that division happens in `settle_game_tournament`
   * against the money that provably arrived.
   */
  const collected = openForEntry ? item.entries_confirmed * item.buy_in_sun : item.prize_pool_sun
  const pool = Math.max(0, collected - Math.floor((collected * (item.rake_bps + item.creator_fee_bps)) / 10000))

  return (
    <Link href={`/play/backgammon/tournaments/${item.id}`} className={`tn-card tn-card-${item.status}`}>
      <div className="tn-card-head">
        <div className="tn-card-id">
          <h2 className="tn-card-title">{item.title}</h2>
          <p className="tn-card-by">
            {/* The host's flag. A tournament is hosted by a person, and where that person is says
                something a title cannot — it is the difference between "a bracket" and "a bracket
                run by someone in your evening". Rendered from the two-letter code, so the name in
                the tooltip is in the reader's language, not the host's. */}
            {cc && (
              <span className={`tn-flag ${flagClass(cc)}`} title={countryName(cc, locale)} />
            )}
            <span className="tn-card-host">
              {tr('by', { name: item.creator?.username ?? tr('aCreator') })}
            </span>
            {item.viewer.is_creator && <span className="tn-tag tn-tag-yours">{tr('yours')}</span>}
            {item.viewer.entry_status === 'confirmed' && (
              <span className="tn-tag tn-tag-in">{tr('youAreIn')}</span>
            )}
          </p>
        </div>
        <StatusPill status={item.status} label={ts(item.status)} live={live} />
      </div>

      {/* The four facts a reader compares tournaments ON. A tile grid rather than a run-on line:
          scanning a column of "8/16" against another card's "3/8" is a glance, and scanning the same
          two numbers buried in a sentence is reading. */}
      <div className="tn-stats">
        <Stat v={`${item.entries_held}/${item.capacity}`} l={tr('statField')} />
        <Stat
          v={item.is_free ? tr('free') : `${trx(item.buy_in_sun)}`}
          l={item.is_free ? tr('statEntry') : tr('statEntryTrx')}
          tone={item.is_free ? 'free' : undefined}
        />
        <Stat
          v={pool > 0 ? trx(pool) : '—'}
          l={tr('statPrize')}
          tone={pool > 0 ? 'gold' : undefined}
        />
        <Stat v={`${item.match_lengths?.final ?? 1}`} l={tr('statFinal')} />
      </div>

      <div className="tn-card-foot">
        <span className="tn-badge">{tr(item.type === 'scheduled' ? 'formatScheduled' : 'formatLive')}</span>
        <span className="tn-badge tn-badge-quiet">{item.speed}</span>
        {item.cube_enabled && <span className="tn-badge tn-badge-quiet">{tr('cubeOn')}</span>}
        {item.status === 'finished' && item.bracket_size != null && (
          <span className="tn-badge tn-badge-quiet">{tr('bracketOf', { size: item.bracket_size })}</span>
        )}
      </div>

      {openForEntry && (
        <div className="tn-meter">
          <div className="tn-meter-bar">
            <div className={`tn-meter-fill${filled >= 100 ? ' is-full' : ''}`} style={{ width: `${filled}%` }} />
          </div>
          <p className="tn-meter-note">
            {tr('seatsTaken', { taken: item.entries_held, total: item.capacity })}
            {/* A field that is not a power of two is filled out with byes drawn by the same
                provably-fair permutation as the pairings — nobody who entered is turned away. */}
            {item.entries_confirmed >= 2 && byes > 0 &&
              ` · ${tr(byes === 1 ? 'wouldDrawOneBye' : 'wouldDrawByes',
                { size: bracketSizeFor(item.entries_confirmed), byes })}`}
            {item.entries_confirmed < item.min_players &&
              ` · ${tr('needsMore', { n: item.min_players - item.entries_confirmed })}`}
            {/* Names the gap between the two counts out loud, rather than leaving a meter that is
                a seat ahead of the minimum for no visible reason. */}
            {item.entries_paying > 0 &&
              ` · ${tr(item.entries_paying === 1 ? 'onePaying' : 'nPaying', { n: item.entries_paying })}`}
          </p>
          {item.registration_closes_at && (
            <Deadline iso={item.registration_closes_at} locale={locale} />
          )}
        </div>
      )}
    </Link>
  )
}

function Stat({ v, l, tone }: { v: string; l: string; tone?: 'gold' | 'free' }) {
  return (
    <div className={`tn-stat${tone ? ` tn-stat-${tone}` : ''}`}>
      <span className="tn-stat-v">{v}</span>
      <span className="tn-stat-l">{l}</span>
    </div>
  )
}

/**
 * The status, coloured by what it MEANS rather than by a palette rotation.
 *
 * `registration` is emerald because it is the only one a reader can act on. `running` is red and
 * carries a pulsing dot, because it is the one that is happening while they look at it. `finished` is
 * a cool, filled slate — an archive reads as settled, not as a failure, which is what a grey-on-red
 * "finished" ends up looking like next to a live event. `cancelled` is the only rose one, so the two
 * ways a tournament can stop are never the same colour.
 */
function StatusPill({ status, label, live }: { status: string; label: string; live: boolean }) {
  return (
    <span className={`tn-pill tn-pill-${status}`}>
      {live && <span className="tn-pill-dot" aria-hidden="true" />}
      {label}
    </span>
  )
}

/* ───────────────────────── the shared clock ─────────────────────────
 *
 * ONE timer for the whole page, not one per card.
 *
 * 🩸 Two separate rules pushed this here, and the second one matters more than the first.
 *   1. `Date.now()` in a render body is impure — eslint's `react-hooks/purity` refuses it, and it
 *      would also differ between the server render and the first client render, which is a
 *      hydration mismatch. And `setNow(Date.now())` at the top of an effect is a synchronous
 *      setState in an effect body, which `react-hooks/set-state-in-effect` refuses. Neither is
 *      caught by `next build`.
 *   2. The obvious fix — a `useState` + `setInterval` inside each card — gives a hundred-card page a
 *      hundred intervals all firing on their own phase. On a room built to survive a growing table
 *      that is precisely the wrong shape.
 *
 * `useSyncExternalStore` is what React provides for reading a mutable external source, and the
 * clock is exactly that. The store is lazy: the interval starts with the first subscriber and is
 * cleared when the last one leaves, so a page with no open registration ticks nothing at all.
 *
 * The server snapshot is 0, which every reader treats as "I do not know what time it is" and renders
 * the absolute date instead — true, stable, and identical on both sides of hydration.
 */

let clockNow = 0
const clockSubscribers = new Set<() => void>()
let clockTimer: ReturnType<typeof setInterval> | null = null

function subscribeToClock(notify: () => void): () => void {
  clockSubscribers.add(notify)
  if (clockTimer === null) {
    // Set before returning: React re-reads the snapshot immediately after subscribing, so this is
    // what turns the server's 0 into a real time on the first client paint.
    clockNow = Date.now()
    clockTimer = setInterval(() => {
      clockNow = Date.now()
      clockSubscribers.forEach((fn) => fn())
    }, 60_000) // a minute — the smallest unit any of this prints
  }
  return () => {
    clockSubscribers.delete(notify)
    if (clockSubscribers.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer)
      clockTimer = null
    }
  }
}

const clockSnapshot = () => clockNow
const clockServerSnapshot = () => 0

/** How long is left, in the reader's own clock. */
function Deadline({ iso, locale }: { iso: string; locale: string }) {
  const tr = useTranslations('tournaments.room')
  const now = useSyncExternalStore(subscribeToClock, clockSnapshot, clockServerSnapshot)

  const at = new Date(iso).getTime()
  if (!now) return <p className="tn-deadline">{tr('closesAt', { when: new Date(iso).toLocaleString() })}</p>

  const left = at - now
  if (left <= 0) return <p className="tn-deadline is-over">{tr('closed')}</p>

  const mins = Math.floor(left / 60_000)
  const hours = Math.floor(mins / 60)
  const days = Math.floor(hours / 24)
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const rel = days >= 1 ? rtf.format(days, 'day')
    : hours >= 1 ? rtf.format(hours, 'hour')
    : rtf.format(Math.max(1, mins), 'minute')

  // Under an hour is the only state worth shouting about: it is the last window in which pressing
  // "enter" still does anything.
  return (
    <p className={`tn-deadline${left < 3_600_000 ? ' is-soon' : ''}`}>
      {tr('closesRelative', { when: rel })}
    </p>
  )
}
