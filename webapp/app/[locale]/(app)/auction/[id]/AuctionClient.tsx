'use client'

import { useEffect, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { countryName, flagClass } from '@/lib/countries'
import { productShipsTo } from '@/lib/marketplace/products'
import { coinLabel, isBiddable, type AuctionBid, type AuctionBoard } from '@/lib/marketplace/auctions'
import { useAuctionBoard, useNow, msRemaining, setWatching } from '@/lib/marketplace/auctions-client'
import BidBox from './BidBox'
import SecondChancePanel from './SecondChancePanel'
import QandA from './QandA'

/**
 * /auction/[id] — the live auction page. Marketplace A2.
 *
 * Polls the board (see `auctions-client.ts` for why there is no realtime socket here, read off the
 * live database rather than assumed), renders the price, the clock and the history, and hands the
 * money half to `BidBox`.
 *
 * 🩸 **Read the WHOLE page, not the diff.** P2's scar was four money-shaped sections on one product
 * page, three of them still claiming "0.00 TRX" after the fourth was fixed, because each had its own
 * copy of the question. There is exactly ONE price expression on this page — `current_bid_sun ??
 * start_price_sun`, formatted by `coinLabel` — and the server hero uses the same one. If a second
 * appears, that is the bug.
 */
export default function AuctionClient({ id }: { id: string }) {
  const t = useTranslations('auctions')
  // 🎯 The condition labels already exist under `marketplace.condition.*` (M2) and are read from there
  // rather than copied into this namespace. One product, one answer — a second spelling of "Like new"
  // is a second thing to translate into 22 languages and keep in step.
  const tm = useTranslations('marketplace')
  const locale = useLocale()

  const { board, loading, skewMs, refresh } = useAuctionBoard(id)
  const [viewerCountry, setViewerCountry] = useState<string | null>(null)

  // Hide the server-rendered SEO hero only once the live view has something to put in its place.
  // Flipped here rather than on mount: mount happens before the first read returns, so hiding it then
  // would replace a complete summary with "Loading…" and leave the page empty entirely if the API
  // never answers. Same reasoning as `PublicBracketClient`.
  useEffect(() => {
    if (board) document.documentElement.classList.add('ssr-hydrated')
  }, [board])

  // The viewer's own country, for the "can this reach me?" verdict.
  //
  // Read through the viewer's OWN Supabase client — `users` RLS is own-row, so this is the pattern
  // `/onboarding` and the product-lottery page already use, and it widens no server route into
  // handing out other people's countries. Null while unknown (nobody signed in, or the read is still
  // in flight), which renders the coverage list with no verdict at all: telling a stranger we cannot
  // post to them before knowing where they are is worse than saying nothing.
  useEffect(() => {
    let alive = true
    void (async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || !alive) return
      const { data: me } = await supabase.from('users').select('country').eq('id', user.id).maybeSingle()
      if (alive) setViewerCountry((me?.country as string | null) ?? null)
    })()
    return () => { alive = false }
  }, [])

  // The clock is state, ticking once a second, and the arithmetic happens here — see `useNow`
  // for why the hook cannot do the subtraction itself.
  const now = useNow()
  const msLeft = msRemaining(board?.ends_at, now, skewMs)

  if (loading) return <div className="cl-au-wrap"><p className="cl-au-dim">{t('loading')}</p></div>

  // 404 through the API covers "no such auction", "still a draft" and "the surface is dark" without
  // distinguishing them — and neither does this. Telling them apart would make the page an oracle.
  if (!board) {
    return (
      <div className="cl-au-wrap">
        <h1 className="cl-au-title">{t('notAvailable.title')}</h1>
        <p className="cl-au-dim">{t('notAvailable.body')}</p>
      </div>
    )
  }

  const p = board.product
  const price = board.current_bid_sun ?? board.start_price_sun
  const opening = board.current_bid_sun === null
  const live = isBiddable(board, skewMs)
  const covered = viewerCountry
    ? productShipsTo({ shipsWorldwide: p.ships_worldwide, shipsTo: p.ships_to ?? [] }, viewerCountry)
    : undefined

  return (
    <div className="cl-au-wrap">
      <Gallery product={p} />

      <div className="cl-au-main">
        <header className="cl-au-head">
          {p.category && <span className="cl-au-cat">{p.category.icon} {p.category.name}</span>}
          <h1 className="cl-au-title">{p.title}</h1>
        </header>

        {/* ── the board ── */}
        <section className="cl-au-price">
          <span className="cl-au-price-label">{opening ? t('openingBid') : t('currentBid')}</span>
          <span className="cl-au-price-value">{coinLabel(price, locale)} <em>TRX</em></span>

          <p className="cl-au-price-meta">
            {/* 🩸 The zero case is its own string rather than an ICU `=0` branch. `i18n:check` reads
                placeholders with /\{\s*(\w+)/, which cannot tell a plural BRANCH from a variable — so
                `=0 {No bids yet}` registers a phantom placeholder called "No" and every locale that
                opens that branch with a different word fails parity. Every plural in this codebase
                starts its branches with `#` for exactly that reason. */}
            {board.bid_count === 0 ? t('noBids') : t('bidCount', { count: board.bid_count })}
            {board.bidder_count > 0 && <> {' · '}{t('bidderCount', { count: board.bidder_count })}</>}
            {/* Whether a reserve exists and whether it is met — never the number. */}
            {board.has_reserve && (
              <> {' · '}
                <span className={board.reserve_met ? 'cl-au-ok' : 'cl-au-warn'}>
                  {board.reserve_met ? t('reserveMet') : t('reserveNotMet')}
                </span>
              </>
            )}
          </p>

          {/* ── A5: the Buy-It-Now price, in the PRICE block rather than only in the bid box ──────
              Everybody sees it — a logged-out visitor deciding whether to sign up, a spectator on a
              closed auction. The BUTTON is in `BidBox`, where the money lives; this is the number. */}
          {board.buy_now_price_sun !== null && (
            <p className={`cl-au-binline${board.buy_now_available ? '' : ' is-closed'}`}>
              {board.buy_now_available
                ? t('buyNow.price', { price: coinLabel(board.buy_now_price_sun, locale) })
                : t('buyNow.priceClosed', { price: coinLabel(board.buy_now_price_sun, locale) })}
            </p>
          )}

          {/* ── A5: reserve UX ───────────────────────────────────────────────────────────────────
              🩸 Two audiences, two sentences, and never the number to a stranger. A bidder is told
              what an unmet reserve MEANS for them — the seller is not obliged to sell — because
              "Reserve not met" above is a label and not an explanation. The SELLER is told their own
              figure, which they typed, and how far the board is from it. `your_reserve_sun` is null
              for everybody else; `AuctionBoardService` scopes it, since RLS cannot hide a column. */}
          {board.has_reserve && !board.reserve_met && !board.you.is_seller && (
            <p className="cl-au-note cl-au-note--dim">{t('reserveExplainer')}</p>
          )}
          {board.your_reserve_sun !== null && (
            <p className="cl-au-note">
              {t('yourReserve', { reserve: coinLabel(board.your_reserve_sun, locale) })}
              {!board.reserve_met && (
                <> {' · '}
                  <span className="cl-au-warn">
                    {t('reserveGap', {
                      gap: coinLabel(board.your_reserve_sun - (board.current_bid_sun ?? 0), locale),
                    })}
                  </span>
                </>
              )}
            </p>
          )}

          <Clock board={board} msLeft={msLeft} live={live} t={t} />
          <WatchButton board={board} onDone={refresh} t={t} />
        </section>

        {/* A4. Above the verdict, because for the one person who can see it this IS the verdict —
            and it carries a deadline. Renders null for everybody else, always. */}
        <SecondChancePanel auction={board} skewMs={skewMs} onDone={refresh} />

        {live && <BidBox auction={board} onDone={refresh} />}
        {!live && <Verdict board={board} t={t} locale={locale} />}

        {/* ── the item ── */}
        {p.description && <section className="cl-au-desc">{p.description}</section>}

        <dl className="cl-au-facts">
          {p.condition && (
            <div><dt>{t('facts.condition')}</dt><dd>{tm(`condition.${p.condition}`)}</dd></div>
          )}
          {p.estimated_value_sun !== null && (
            <div><dt>{t('facts.worth')}</dt><dd>{coinLabel(p.estimated_value_sun, locale)} TRX</dd></div>
          )}
          <div>
            <dt>{t('facts.shipping')}</dt>
            <dd>
              {p.ships_worldwide
                ? t('shipsWorldwide')
                : (p.ships_to ?? []).map((c) => countryName(c, locale)).join(', ') || '—'}
              {/* Only a verdict when we know who is looking. "We cannot send to you", aimed at a
                  stranger we have not identified, is worse than saying nothing. */}
              {covered === true && <span className="cl-au-ok"> · {t('coveredYou')}</span>}
              {covered === false && <span className="cl-au-warn"> · {t('notCoveredYou')}</span>}
            </dd>
          </div>
        </dl>

        <Seller board={board} t={t} locale={locale} />

        {/* A5. Below the item and the seller, above the price board — the order in which somebody
            deciding whether to bid actually reads the page. */}
        <QandA board={board} onDone={refresh} locale={locale} />

        <History bids={board.bids} t={t} locale={locale} />
      </div>
    </div>
  )
}

/* ───────────────────────────── pieces ───────────────────────────── */

function Gallery({ product }: { product: AuctionBoard['product'] }) {
  const [active, setActive] = useState(0)
  const images = product.images
  const cover = images[active] ?? images[0]
  if (!cover) return null
  return (
    <div className="cl-au-gallery">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="cl-au-hero" src={cover.url} alt={product.title} />
      {images.length > 1 && (
        <div className="cl-au-thumbs">
          {images.map((im, i) => (
            <button
              key={im.id}
              className={`cl-au-thumb${i === active ? ' is-active' : ''}`}
              onClick={() => setActive(i)}
              aria-label={`${i + 1}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={im.url} alt="" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The countdown.
 *
 * 🩸 It counts against the SERVER's clock (`skewMs` is already folded into `msLeft`). A device two
 * minutes fast would otherwise render an auction as over while it is still taking bids — and hide the
 * bid box during precisely the seconds an anti-snipe extension exists to keep open.
 */
function Clock({
  board, msLeft, live, t,
}: {
  board: AuctionBoard
  msLeft: number
  live: boolean
  t: ReturnType<typeof useTranslations>
}) {
  if (board.status === 'scheduled') {
    return <p className="cl-au-clock">{t('startsSoon')}</p>
  }
  if (!live) return null

  const s = Math.floor(msLeft / 1000)
  const d = Math.floor(s / 86400)
  const parts = [
    String(Math.floor((s % 86400) / 3600)).padStart(2, '0'),
    String(Math.floor((s % 3600) / 60)).padStart(2, '0'),
    String(s % 60).padStart(2, '0'),
  ].join(':')

  // "Ending" is judged by the auction's OWN anti-snipe window, because that is the window in which a
  // late bid pushes the clock back — a per-auction snapshot, never a global setting.
  const ending = board.anti_snipe_seconds > 0 && msLeft <= board.anti_snipe_seconds * 1000

  return (
    <div className={`cl-au-clock${ending ? ' is-ending' : ''}`}>
      <span className="cl-au-clock-label">{t('endsIn')}</span>
      <span className="cl-au-clock-value">{d > 0 ? t('daysAnd', { days: d, time: parts }) : parts}</span>
      {ending && <span className="cl-au-clock-note">{t('antiSnipeNote', { seconds: board.anti_snipe_seconds })}</span>}
      {board.extension_count > 0 && (
        <span className="cl-au-clock-note">{t('extended', { count: board.extension_count })}</span>
      )}
    </div>
  )
}

/**
 * Watch / unwatch, plus the count. Marketplace A3.
 *
 * 🩸 The count is taken from the server's answer rather than incremented locally. Two people watching
 * the same auction in the same second would each render a number one too low, and neither copy would
 * ever correct itself — the button is cheap to be right about, so it is.
 *
 * A logged-out visitor sees the count and no button: a bookmark needs somewhere to keep it.
 */
function WatchButton({
  board, onDone, t,
}: {
  board: AuctionBoard
  onDone: () => Promise<unknown>
  t: ReturnType<typeof useTranslations>
}) {
  const [busy, setBusy] = useState(false)

  // 🩸 NOTHING is mirrored into state. The obvious version keeps a local copy of the count and
  // syncs it from props in an effect — which `react-hooks/set-state-in-effect` refuses, and rightly:
  // two sources for one number is two numbers, and the copy is the one that goes stale when somebody
  // else watches the same auction. The board is the only source; `onDone()` re-reads it after a
  // press, so the button settles on the server's answer rather than on one this tab invented.
  const on = board.you.watching
  const count = board.watch_count

  if (!board.you.signed_in) {
    return count > 0 ? <p className="cl-au-note cl-au-note--dim">{t('watchCount', { count })}</p> : null
  }

  async function toggle() {
    setBusy(true)
    try {
      await setWatching(board.id, !on)
      await onDone()
    } catch {
      /* leave the button as it was — the next poll settles it */
    } finally {
      setBusy(false)
    }
  }

  return (
    <button className="cl-au-watch" onClick={() => void toggle()} disabled={busy} aria-pressed={on}>
      {on ? '★' : '☆'} {on ? t('watching') : t('watch')}
      {count > 0 && <span className="cl-au-watch-n">{count}</span>}
    </button>
  )
}

/** What happened, once the clock stopped. */
function Verdict({
  board, t, locale,
}: {
  board: AuctionBoard
  t: ReturnType<typeof useTranslations>
  locale: string
}) {
  if (board.status === 'scheduled') return null

  if (board.status === 'sold' || board.status === 'settling') {
    const w = board.winner
    return (
      <div className="cl-au-box cl-au-box--muted">
        <p className="cl-au-box-lead">
          {w?.is_you ? t('verdict.youWon') : t('verdict.sold', { price: coinLabel(w?.amount_sun ?? board.current_bid_sun, locale) })}
        </p>
        {/* Named to the seller and to the winner only — everybody else sees the price and no name. */}
        {w?.username && !w.is_you && (
          <p className="cl-au-note">{t('verdict.wonBy', { who: w.display_name || `@${w.username}` })}</p>
        )}
        {board.status === 'settling' && <p className="cl-au-note">{t('verdict.settling')}</p>}
      </div>
    )
  }

  if (board.status === 'unsold') {
    return (
      <div className="cl-au-box cl-au-box--muted">
        <p className="cl-au-box-lead">{t('verdict.unsold')}</p>
        <p className="cl-au-note">{t('verdict.holdsReleased')}</p>
      </div>
    )
  }

  if (board.status === 'cancelled') {
    return <div className="cl-au-box cl-au-box--muted">{t('verdict.cancelled')}</div>
  }

  // `live` with the clock at zero, or `ended`: the sweeper ticks every ten seconds and has not got
  // here yet. Saying so is better than a page that looks broken for those few seconds.
  return <div className="cl-au-box cl-au-box--muted">{t('verdict.closing')}</div>
}

function Seller({
  board, t, locale,
}: {
  board: AuctionBoard
  t: ReturnType<typeof useTranslations>
  locale: string
}) {
  const s = board.seller
  const r = board.reputation
  const rv = board.reviews
  // A brand-new seller and a seller who has failed everything both have `delivered = 0`. Rendering
  // "0 delivered" for the first is an accusation the data does not support — M4's rule, kept here.
  const settled = r ? r.delivered + r.failed : 0
  const known = !!r && (settled > 0 || r.strikes > 0)
  // 🩸 A5, and the SAME rule one layer up. `average` arrives null when nobody has rated this seller,
  // and it stays null: an empty five-star row says "nobody liked them" in exactly the way a first
  // listing must not. `count > 0` is the only thing that unlocks the stars.
  const rated = !!rv && rv.count > 0 && rv.average !== null

  return (
    <section className="cl-au-seller">
      <h2 className="cl-au-h2">{t('seller.title')}</h2>
      <div className="cl-au-seller-row">
        {s.username
          ? <a className="cl-au-seller-name" href={`/u/${s.username}`}>{s.display_name || `@${s.username}`}</a>
          : <span className="cl-au-seller-name">—</span>}
        {s.country && <span className={flagClass(s.country)} title={countryName(s.country, locale)} />}
      </div>

      {/* A5. The subjective layer, ABOVE the objective one because it is what a stranger looks for
          first — and rendered only when it exists. */}
      {rated && rv && (
        <p className="cl-au-stars">
          <Stars value={rv.average ?? 0} />
          <span className="cl-au-stars-num">{(rv.average ?? 0).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</span>
          <span className="cl-au-note cl-au-note--dim">{t('seller.reviewCount', { count: rv.count })}</span>
        </p>
      )}

      {known && r
        ? (
          <p className="cl-au-note">
            {t('seller.delivered', { delivered: r.delivered, settled })}
            {r.in_flight > 0 && <> {' · '}{t('seller.inFlight', { count: r.in_flight })}</>}
            {r.strikes > 0 && <> {' · '}<span className="cl-au-warn">{t('seller.strikes', { count: r.strikes })}</span></>}
          </p>
        )
        : <p className="cl-au-note cl-au-note--dim">{t('seller.firstItem')}</p>}
      {/* Said only when there IS a record but nobody has rated it. A first-time seller already has
          `seller.firstItem` above and does not need to be told twice that they are new. */}
      {!rated && known && <p className="cl-au-note cl-au-note--dim">{t('seller.noReviews')}</p>}
      <p className="cl-au-note cl-au-note--dim">{t('seller.escrowPromise')}</p>
    </section>
  )
}

/**
 * Five stars, filled to the nearest half. Marketplace A5.
 *
 * 🩸 `aria-hidden` on the glyphs and the number beside them carries the meaning: a screen reader
 * reading "★★★☆☆" gets four characters and no rating. The numeric label is the accessible one, which
 * is why it is never hidden behind a `title`.
 */
function Stars({ value }: { value: number }) {
  return (
    <span className="cl-au-starrow" aria-hidden>
      {[1, 2, 3, 4, 5].map((n) => (
        <span key={n} className={`cl-au-star${value >= n - 0.25 ? ' is-on' : value >= n - 0.75 ? ' is-half' : ''}`}>★</span>
      ))}
    </span>
  )
}

/**
 * The price board.
 *
 * 🎯 **Nobody is named.** A bidder is "bidder N" — the handle is stable for this auction so a reader
 * can follow a bidding war, and means nothing anywhere else. The reasoning is in
 * `AuctionBoardService`: naming losers alongside what they were willing to pay puts somebody's budget
 * on an indexed page permanently, and it cannot be undone afterwards. `is_you` is what lets a bidder
 * find themselves in the list.
 */
function History({
  bids, t, locale,
}: {
  bids: AuctionBid[]
  t: ReturnType<typeof useTranslations>
  locale: string
}) {
  if (!bids.length) return <p className="cl-au-dim">{t('history.none')}</p>
  return (
    <section className="cl-au-history">
      <h2 className="cl-au-h2">{t('history.title')}</h2>
      <ol className="cl-au-bids">
        {bids.map((b, i) => (
          <li key={`${b.seq}-${b.created_at}-${i}`} className={`cl-au-bid is-${b.status}`}>
            <span className="cl-au-bid-who">
              {b.is_you ? t('history.you') : t('history.bidder', { n: b.seq })}
            </span>
            <span className="cl-au-bid-amt">{coinLabel(b.amount_sun, locale)} TRX</span>
            <span className="cl-au-bid-when">
              {new Date(b.created_at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
            </span>
            {b.status !== 'active' && <span className="cl-au-bid-tag">{t(`history.status.${b.status}`)}</span>}
          </li>
        ))}
      </ol>
    </section>
  )
}
