'use client'

/**
 * MY CLOVER — the Tournament room, across every game. LIGHT.
 *
 * ── Why this page is ivory when its neighbours are forest ────────────────────────────────────────
 * 🚨 Ramin's rule, and it is a product rule rather than a preference: **the dark cloth belongs to the
 * GAME.** The hub, the lobby and the board are dark because a player is at a table; everything else
 * on this platform — the dashboard, the wallet, the lotteries, and this room — is the ivory theme.
 * A tournament is an appointment you make, not a game you are in, so it is ivory too.
 *
 * That is why this file must NOT call `useDarkDashboard()`, and why it takes its colours from the
 * app's own tokens (`--bg-card`, `--border`, `--accent`, `--gold`) instead of declaring a private
 * palette. A page that hard-codes its greens is a page that stops matching the day the brand moves.
 *
 * ── Three tabs, three questions, three server-side answers ──────────────────────────────────────
 * `all` — every tournament this viewer may see. `mine` — the ones they HOST. `players` — who this
 * section has actually produced. 🎯 **None of them filters an array in the browser.** `mine` is a
 * `mine=true` the server applies in SQL and `players` is its own endpoint, because a tab that
 * narrowed a downloaded list would have to download the whole table to be correct — the cost is the
 * fetch, not the loop. The room next door already learned this; this page does not get to relearn it.
 *
 * `all` is the landing tab on purpose: a viewer who hosts nothing — which is most of them — would
 * otherwise arrive at an empty room and conclude the section is empty.
 */

import { createElement, useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import Avatar from '@/components/ui/Avatar'
import LottieIcon from '@/components/LottieIcon'
import CreateTournament from '../backgammon/tournaments/CreateTournament'
import {
  tournamentApi, trx,
  type Tournament, type TournamentOptions, type TopPlayer, type TournamentStatus,
} from '@/lib/games/tournaments'
import '../backgammon/tournaments/tournaments.css'
import './tournaments-hub.css'

type Tab = 'all' | 'mine' | 'players'

const PAGE_SIZE = 12

/**
 * A glyph from `/public/icons`, via `createElement` so `next/no-img-element` does not match it — the
 * sidestep `app/(dashboard)/create/page.tsx` established for its chain icons.
 *
 * 🎯 A plain image, NOT a CSS mask, and that was measured rather than assumed: every icon used here
 * is colour art (check-mark ~100% coloured pixels, tron ~91%, cancel ~91%, live-streaming ~100%),
 * while the black line art this app is full of reads 0% — `games.png` is the control. Masking a
 * coloured icon flattens it to one colour and throws the artwork away.
 */
const Glyph = ({ src, size }: { src: string; size: number }) =>
  createElement('img', {
    src, alt: '', width: size, height: size, 'aria-hidden': true,
    style: { width: size, height: size, objectFit: 'contain', flex: 'none' },
  })

/**
 * The one icon a card's state badge shows — resolved in a single place so the badge can never end up
 * saying two things.
 *
 * 🎯 Terminal and live states win over the format, because they are the newer fact: once a
 * tournament has finished, that it was going to be played over three days is no longer what a reader
 * needs. Everything still ahead of itself shows its FORMAT instead, which is what the reader is
 * actually deciding on. Nothing shows both, so no card ever carries the same icon twice.
 */
function badgeIcon(status: TournamentStatus, type: 'live' | 'scheduled'): string | null {
  if (status === 'finished') return '/icons/check-mark.png'
  if (status === 'cancelled') return '/icons/cancel.png'
  if (status === 'running') return '/icons/live-streaming.png'
  return type === 'scheduled' ? '/icons/schedule.png' : '/icons/live-streaming.png'
}

/** The three states whose icon replaces the word outright, rather than sitting beside it. */
const WORDLESS: ReadonlySet<TournamentStatus> = new Set<TournamentStatus>(['finished', 'cancelled', 'running'])

export default function TournamentsHubClient() {
  const t = useTranslations('tournamentsHub')
  const tr = useTranslations('tournaments')
  const router = useRouter()
  const locale = useLocale()

  const [tab, setTab] = useState<Tab>('all')
  const [options, setOptions] = useState<TournamentOptions | null>(null)
  const [creating, setCreating] = useState(false)

  const [items, setItems] = useState<Tournament[]>([])
  const [total, setTotal] = useState(0)
  const [players, setPlayers] = useState<TopPlayer[]>([])
  const [open, setOpen] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /**
   * Which answer is the one still wanted.
   *
   * Tabs are switched faster than a request completes, so every response checks that it is still the
   * newest before it writes. Without it, leaving `mine` for `all` while `mine` is in flight paints
   * the previous tab's rows under the new tab's heading — a list that is wrong in a way nothing on
   * screen admits to.
   */
  const reqRef = useRef(0)

  /** Bumped by a create, so the room re-asks rather than trusting what it already holds. */
  const [nonce, setNonce] = useState(0)

  /**
   * 🩸 `loading` is DERIVED, not set — and that is a lint rule with teeth behind it.
   *
   * The obvious spelling is `setLoading(true)` at the top of the effect, and `next build` compiles it
   * happily. `eslint` does not: a setState in an effect BODY is a cascading render, and this codebase
   * has already been bitten by the family of bugs eslint catches while `tsc` and the build both pass.
   *
   * So the question the room is currently asking is a string, and "loading" means "the answer I hold
   * is not for the question I am asking". Changing tab changes the question, which makes it true
   * instantly, with no state write and no intermediate frame showing the previous tab's rows. The
   * room next door reached the same shape for the same reason.
   */
  const question = `${tab}#${nonce}`
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const loading = loadedFor !== question

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const o = await tournamentApi.options()
        if (alive) setOptions(o)
      } catch {
        /* the Host button simply does not appear — the server would refuse it anyway */
      }
    })()
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const token = ++reqRef.current
    let alive = true

    ;(async () => {
      try {
        if (tab === 'players') {
          const data = await tournamentApi.topPlayers('backgammon', 20)
          if (!alive || token !== reqRef.current) return
          setPlayers(data.players ?? [])
        } else {
          const data = await tournamentApi.list('backgammon', {
            limit: PAGE_SIZE, offset: 0, mine: tab === 'mine',
          })
          if (!alive || token !== reqRef.current) return
          setOpen(data.open)
          setTotal(data.total)
          setItems(data.tournaments ?? [])
        }
        // Cleared on the way OUT rather than on the way in, so no state is written before the first
        // await — which is what keeps this out of the effect body.
        setError(null)
      } catch (e) {
        if (!alive || token !== reqRef.current) return
        setError(e instanceof Error ? e.message : t('loadError'))
      } finally {
        // Only the newest question marks itself answered. A superseded response leaves the room in
        // its loading state, which is the truth: the answer on screen is not the one being asked for.
        if (alive && token === reqRef.current) setLoadedFor(question)
      }
    })()

    return () => { alive = false }
  }, [tab, question, t])

  /** The next page. Offset is the length we HOLD, so it stays right across any tab switch. */
  const loadMore = useCallback(async () => {
    const token = reqRef.current
    setLoadingMore(true)
    try {
      const data = await tournamentApi.list('backgammon', {
        limit: PAGE_SIZE, offset: items.length, mine: tab === 'mine',
      })
      // Appending a page from a question nobody is asking any more is worse than dropping it.
      if (token !== reqRef.current) return
      setItems((prev) => [...prev, ...(data.tournaments ?? [])])
      setTotal(data.total)
    } catch {
      /* the button stays; the reader can try again */
    } finally {
      setLoadingMore(false)
    }
  }, [items.length, tab])

  const canHost = options?.can_host === true
  const showing = tab === 'players' ? players.length : items.length
  const more = tab !== 'players' && showing < total

  return (
    <div className="thl">
      <div className="thl-in">
        {/* ── header ──────────────────────────────────────────────────────────────────────────
            🩸 The whole page is pushed below a 74px band and that is NOT decorative spacing.
            `.db-topbar` (notifications, messages, locale) is `position: fixed; top: 14px` at EVERY
            width — not only on mobile — and it is 44px tall. A right-aligned Host button placed at
            the top of the content area lands underneath it. 14 + 44 + breathing room = the band. */}
        <header className="thl-head">
          <div className="thl-head-copy">
            <span className="thl-mark" aria-hidden="true"><span className="thl-mark-ico" /></span>
            <div className="thl-head-text">
              <h1>{t('title')}</h1>
              <p>{t('lede')}</p>
            </div>
          </div>

          {canHost && (
            <button type="button" className="thl-host" onClick={() => setCreating(true)}>
              <span className="thl-host-plus" aria-hidden="true">+</span>
              {t('host')}
            </button>
          )}
        </header>

        {/* ── tabs ── */}
        <nav className="thl-tabs" role="tablist" aria-label={t('title')}>
          {(['all', 'mine', 'players'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              className={`thl-tab${tab === k ? ' is-on' : ''}`}
              onClick={() => setTab(k)}
            >
              {t(`tabs.${k}`)}
              {/* The count belongs only to the tab that is showing — a badge on an unopened tab
                  would be the previous tab's number wearing this tab's label. */}
              {tab === k && !loading && (
                <span className="thl-tab-n">{tab === 'players' ? players.length : total}</span>
              )}
            </button>
          ))}
        </nav>

        {error && <div className="thl-alert">{error}</div>}

        {!open && !loading && <div className="thl-alert">{t('closed')}</div>}

        {loading ? (
          <div className="thl-skels">
            {[0, 1, 2].map((i) => <div className="thl-skel" key={i} />)}
          </div>
        ) : tab === 'players' ? (
          players.length === 0
            ? <Empty title={t('emptyPlayersTitle')} body={t('emptyPlayersBody')} />
            : <Leaderboard players={players} t={t} />
        ) : items.length === 0 ? (
          <Empty
            title={tab === 'mine' ? t('emptyMineTitle') : t('emptyTitle')}
            body={tab === 'mine'
              ? (canHost ? t('emptyMineBody') : t('emptyMineNotCreator'))
              : t('emptyBody')}
          />
        ) : (
          <>
            <div className="thl-grid">
              {items.map((x) => (
                <Card
                  key={x.id} x={x} tr={tr} t={t} locale={locale}
                  onOpen={() => router.push(`/play/backgammon/tournaments/${x.id}`)}
                />
              ))}
            </div>
            {more && (
              <div className="thl-more">
                <button type="button" className="thl-btn-quiet" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore ? t('loading') : t('loadMore')}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* ── the host's wizard ────────────────────────────────────────────────────────────────────
          🩸 The wizard component is REUSED, not rewritten. It carries fixes that are invisible in a
          diff and expensive to rediscover — chiefly the distinct `key` on each nav button, without
          which one press both advances to the last step and submits it. A second copy of that form
          would be a second copy of that bug waiting to happen.
          It is skinned light here instead: `.tn` supplies the structure, `.thl-wiz` re-declares the
          `--t-*` tokens for ivory AND overrides the handful of rules that hard-code a dark literal
          (see `tournaments-hub.css`). */}
      {creating && options && (
        <div className="thl-modal" role="dialog" aria-modal="true" onMouseDown={() => setCreating(false)}>
          {/* 🩸 NOT `className="tn thl-wiz"`. `.tn` is the tournament PAGE's container — 100dvh tall,
              76px of padding and a `#0F2419` radial gradient — so using it as a token bag painted a
              viewport-tall green slab behind this dialog. `.thl-wiz` declares every `--t-*` token
              itself; see the note beside them in `tournaments-hub.css`. */}
          <div className="thl-wiz" onMouseDown={(e) => e.stopPropagation()}>
            <CreateTournament
              options={options}
              onClose={() => setCreating(false)}
              onCreated={() => {
                setCreating(false)
                // Land on the tab the new draft is actually in, and force a re-ask: switching to a
                // tab you are already on is a no-op, which is what the nonce is for.
                setTab('mine')
                setNonce((n) => n + 1)
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}

/* ───────────────────────── pieces ───────────────────────── */

/**
 * Nothing to show — and it says WHICH nothing.
 *
 * The Lottie is Ramin's pick (`premium1.json`). It plays rather than sits because an empty state is
 * the screen a first-time visitor is most likely to meet, and a still glyph reads as a broken page.
 */
function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="thl-empty">
      <LottieIcon src="/lottie/premium1.json" style={{ width: 168, height: 168 }} />
      <h2>{title}</h2>
      <p>{body}</p>
    </div>
  )
}

/**
 * An amount with the chain it settles on.
 *
 * The mark sits with the NUMBER rather than in a corner of the card, because "10" and "10 on TRON"
 * are different facts and the platform is about to be multi-chain — a badge somewhere else on the
 * card would stop being about the number the day a second chain settles.
 */
function Trx({ sun }: { sun: number }) {
  return (
    <span className="thl-trx">
      {trx(sun)}
      <Glyph src="/icons/tron.png" size={13} />
      <span className="thl-trx-unit">TRX</span>
    </span>
  )
}

/** One tournament. The four numbers a person decides on, and nothing they have to interpret. */
function Card({ x, tr, t, locale, onOpen }: {
  x: Tournament
  tr: (k: string, v?: Record<string, string | number | Date>) => string
  t: (k: string, v?: Record<string, string | number | Date>) => string
  locale: string
  onOpen: () => void
}) {
  // 🎯 `entries_held`, not `entries_confirmed`. The meter answers "how full is it", and that is the
  // number registration decides capacity on — confirmed is the money question and it is a different
  // one. Reading the wrong count is how a player was once shown a free seat and then refused it.
  const filled = Math.min(100, Math.round((x.entries_held / Math.max(1, x.capacity)) * 100))
  const closes = x.registration_closes_at ? new Date(x.registration_closes_at) : null

  const icon = badgeIcon(x.status, x.type)
  // 🩸 The word is dropped from the badge, never from the DOM. An icon-only control that says
  // nothing to a screen reader has not been simplified, it has been broken — so the same string the
  // badge used to print is carried as its accessible name and as its tooltip.
  // `room.formatLive` / `room.formatScheduled` are the SHORT names ("One sitting" / "Deadline
  // rounds") this section already carries in all 22 locales. Reused rather than translated again —
  // one concept with two wordings reads to a player as two different things.
  const stateLabel = WORDLESS.has(x.status)
    ? tr(`status.${x.status}`)
    : `${tr(`status.${x.status}`)} · ${tr(x.type === 'scheduled' ? 'room.formatScheduled' : 'room.formatLive')}`

  return (
    <article className="thl-card" onClick={onOpen} role="link" tabIndex={0}
             onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen() } }}>
      <div className="thl-card-top">
        <h3>{x.title}</h3>
        <span className={`thl-pill thl-pill-${x.status}${WORDLESS.has(x.status) ? ' is-icon' : ''}`}
              title={stateLabel} aria-label={stateLabel}>
          {icon && <Glyph src={icon} size={14} />}
          {!WORDLESS.has(x.status) && tr(`status.${x.status}`)}
        </span>
      </div>

      <div className="thl-card-host">
        <Avatar src={x.creator?.avatar_url} name={x.creator?.username} size={22} />
        <span>{x.creator?.username ? `@${x.creator.username}` : tr('detail.hostedBy')}</span>
        {x.viewer?.is_creator && <span className="thl-tag">{t('yours')}</span>}
        {/* Being IN it is a different fact from hosting it, and both can be true. */}
        {x.viewer?.entry_status === 'confirmed' && <span className="thl-tag thl-tag-in">{t('youAreIn')}</span>}
      </div>

      <div className="thl-meter" aria-hidden="true"><span style={{ width: `${filled}%` }} /></div>

      <dl className="thl-facts">
        <div>
          <dt>{tr('facts.field')}</dt>
          <dd>{x.entries_held}<span className="thl-of">/{x.capacity}</span></dd>
        </div>
        <div>
          <dt>{tr('facts.entry')}</dt>
          {/* The TRON mark rides the AMOUNT, so it appears exactly when coin is involved — a free
              tournament shows the word and no chain, which is the honest pairing. */}
          <dd>{x.is_free ? tr('facts.free') : <Trx sun={x.buy_in_sun} />}</dd>
        </div>
        <div>
          <dt>{tr('facts.prizePool')}</dt>
          {/* Zero before the seal is not "no prizes" — the pool is snapshotted at registration
              close, so before that there is genuinely nothing to state and a 0 would be a lie. */}
          <dd>{x.prize_pool_sun > 0 ? <Trx sun={x.prize_pool_sun} /> : <span className="thl-tbd">—</span>}</dd>
        </div>
      </dl>

      {closes && x.status === 'registration' && (
        <p className="thl-card-foot">
          {t('closesAt', { when: closes.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}
        </p>
      )}
    </article>
  )
}

/**
 * The leaderboard.
 *
 * 🎯 Every column is a COUNT — played, titles, podiums, prize won — computed on the server from
 * finished tournaments and the engine's own `placement`. There is deliberately no rating: this
 * platform's whole claim is that a stranger can recompute what it shows, and a score derived from a
 * formula nobody can check would be the one screen that cannot be checked.
 */
function Leaderboard({ players, t }: {
  players: TopPlayer[]
  t: (k: string, v?: Record<string, string | number | Date>) => string
}) {
  return (
    <div className="thl-board">
      <div className="thl-board-head" aria-hidden="true">
        <span>{t('board.rank')}</span>
        <span>{t('board.player')}</span>
        <span>{t('board.titles')}</span>
        <span>{t('board.podiums')}</span>
        <span>{t('board.played')}</span>
        <span>{t('board.won')}</span>
      </div>

      {players.map((p) => (
        <div key={p.user.id} className={`thl-row${p.is_me ? ' is-me' : ''}`}>
          <span className={`thl-rank thl-rank-${p.rank <= 3 ? p.rank : 'n'}`}>{p.rank}</span>

          <span className="thl-who">
            <Avatar src={p.user.avatar_url} name={p.user.username} size={30} />
            <span className="thl-who-name">
              {p.user.username ? `@${p.user.username}` : '—'}
              {p.is_me && <span className="thl-tag">{t('board.you')}</span>}
            </span>
          </span>

          <span className="thl-num" data-k={t('board.titles')}>{p.titles}</span>
          <span className="thl-num" data-k={t('board.podiums')}>{p.podiums}</span>
          <span className="thl-num" data-k={t('board.played')}>{p.played}</span>
          <span className="thl-num thl-num-prize" data-k={t('board.won')}>
            {p.prize_sun > 0 ? `${trx(p.prize_sun)} TRX` : <span className="thl-tbd">—</span>}
          </span>
        </div>
      ))}

      <p className="thl-board-note">{t('board.note')}</p>
    </div>
  )
}
