/**
 * JSON-LD structured-data builders (SEO Phase 4).
 *
 * Pure functions: each takes a public snapshot (or nothing) and returns plain schema.org
 * objects for <JsonLd /> to serialise. No DB, no `server-only` — the callers are the server
 * `page.tsx` bodies, which already hold the snapshot from their Suspense hero child.
 *
 * Types come from ./snapshots as TYPE-ONLY imports so this module does not inherit that file's
 * `import 'server-only'` (a value import would). `ogImageUrl` is isomorphic (pure string work).
 */
import type { LotterySnapshot, ProfileSnapshot, VerifySnapshot } from './snapshots'
import { ogImageUrl } from '@/lib/image-url'
import { SITE_URL } from '@/lib/site'
// A VALUE import, and only safe because it comes from the client-safe chain registry rather than from
// ./snapshots — see the note on nativeSymbolForNetwork in lib/chains.ts.
import { nativeSymbolForNetwork } from '@/lib/chains'

const BRAND_DESC =
  "A crypto-native, creator-hosted lottery platform. Verified creators launch transparent, " +
  "provably-fair lotteries; entries and prizes settle on-chain in the network's native coin."

/** Lottery statuses that mean the event will not (or did not) happen as scheduled. */
const CANCELLED_STATUSES = new Set(['cancelled', 'refunded', 'refunding'])

/** Narrow an index-signature `unknown` field (created_at/ends_at arrive via select('*')) to a non-empty string. */
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** schema.org BreadcrumbList from an ordered list of crumbs. */
function breadcrumbList(items: { name: string; url: string }[]): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: it.name,
      item: it.url,
    })),
  }
}

/** Home: Organization + WebSite. `sameAs` socials are added in Phase 7 when those profiles exist. */
export function siteJsonLd(): object[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'MY CLOVER',
      url: SITE_URL,
      logo: `${SITE_URL}/logo-green.png`,
      description: BRAND_DESC,
    },
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'MY CLOVER',
      url: SITE_URL,
    },
  ]
}

/** /lottery/[id]: Event (with Offer + organizer) + BreadcrumbList. */
export function lotteryJsonLd(snap: LotterySnapshot): object[] {
  const canonical = `${SITE_URL}/lottery/${snap.id}`
  const image = ogImageUrl(snap.cover_image) || `${SITE_URL}/opengraph-image`
  const ticketUsd = (Number(snap.ticket_price) || 0) / 1_000_000
  const creator = snap.creator

  const event: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: snap.title,
    url: canonical,
    image: [image],
    // The draw runs online — this is what pairs with a VirtualLocation and clears the Rich
    // Results "location" expectation for a virtual event.
    eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
    eventStatus: CANCELLED_STATUSES.has(snap.status)
      ? 'https://schema.org/EventCancelled'
      : 'https://schema.org/EventScheduled',
    location: { '@type': 'VirtualLocation', url: canonical },
    organizer: creator
      ? { '@type': 'Person', name: creator.display_name || `@${creator.username}`, url: `${SITE_URL}/u/${creator.username}` }
      : { '@type': 'Organization', name: 'MY CLOVER', url: SITE_URL },
  }
  const description = snap.description?.trim()
  if (description) event.description = description.slice(0, 500)
  const startDate = str(snap.created_at)
  const endDate = str(snap.ends_at)
  if (startDate) event.startDate = startDate
  if (endDate) event.endDate = endDate
  if (ticketUsd > 0) {
    event.offers = {
      '@type': 'Offer',
      price: ticketUsd.toFixed(2),
      priceCurrency: 'USD',
      url: canonical,
      availability: snap.status === 'active' ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
    }
  }

  const breadcrumb = breadcrumbList([
    { name: 'Home', url: `${SITE_URL}/` },
    { name: 'Browse', url: `${SITE_URL}/browse` },
    { name: snap.title, url: canonical },
  ])

  // Marketplace P2 — a product lottery is ALSO a physical item, so it gets a Product node.
  const product = productPrizeJsonLd(snap, canonical)
  return product ? [event, product, breadcrumb] : [event, breadcrumb]
}

/**
 * The `Product` (+ nested `Offer`) node for a product-prize lottery. Null for a cash one.
 *
 * ── Why the Offer's price is the TICKET price, not the item's value ──────────────────────────────
 * What is actually for sale on this page is an entry, at `ticket_price`; the item's
 * `estimated_value_sun` is what a winner is compensated if it never arrives. Publishing the item's
 * worth as the offer price would advertise a PS5 for $500 on a page where nothing costs $500 — a
 * misrepresentation to a shopping crawler, and one that would price-compare against real listings.
 * The worth is still stated, as the schema.org field that actually means it (`valueAddedTaxIncluded`
 * is not it either): a `PriceSpecification` on the offer, labelled as the item's value.
 *
 * ── availability ────────────────────────────────────────────────────────────────────────────────
 * `InStock` only while the lottery is `active`. Every other status — sealed, drawing, completed,
 * cancelled — means no further entry is possible, and a crawler that kept showing it as buyable would
 * send people to a closed page.
 *
 * `image` is the product's own gallery (sorted, so [0] is the cover), NOT the lottery cover: those are
 * different pictures, and the item's photos are the ones a Product node is about.
 */
function productPrizeJsonLd(snap: LotterySnapshot, canonical: string): object | null {
  const p = snap.product
  if (!p) return null

  const images = (p.product_images ?? [])
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((i) => i.url)
    .filter(Boolean)

  const ticketUsd = (Number(snap.ticket_price) || 0) / 1_000_000
  const valueCoin = Number(p.estimated_value_sun) / 1_000_000

  const node: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.title,
    url: canonical,
    // The five labels `products.condition` accepts, mapped onto the schema.org enumeration. `used_good`
    // and `used_fair` both land on UsedCondition — schema.org has no grading, and inventing one would
    // put a value in there no consumer understands.
    itemCondition: ({
      new: 'https://schema.org/NewCondition',
      like_new: 'https://schema.org/UsedCondition',
      used_good: 'https://schema.org/UsedCondition',
      used_fair: 'https://schema.org/UsedCondition',
      refurbished: 'https://schema.org/RefurbishedCondition',
    } as Record<string, string>)[p.condition] ?? 'https://schema.org/UsedCondition',
  }
  if (images.length) node.image = images
  const desc = p.description?.trim()
  if (desc) node.description = desc.slice(0, 500)
  if (p.category?.name) node.category = p.category.name

  if (ticketUsd > 0) {
    const offer: Record<string, unknown> = {
      '@type': 'Offer',
      price: ticketUsd.toFixed(2),
      priceCurrency: 'USD',
      url: canonical,
      availability: snap.status === 'active' ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
    }
    // Where the item can actually go. `shippingDestination` is the only field that carries this, and
    // it is the machine-readable half of the country gate: worldwide DOMINATES, so a worldwide product
    // publishes no country list at all rather than the (kept, non-empty) `ships_to` behind the flag.
    offer.shippingDetails = p.ships_worldwide
      ? { '@type': 'OfferShippingDetails', shippingDestination: { '@type': 'DefinedRegion', name: 'Worldwide' } }
      : {
          '@type': 'OfferShippingDetails',
          shippingDestination: (p.ships_to ?? []).map((c) => ({ '@type': 'DefinedRegion', addressCountry: c })),
        }
    if (valueCoin > 0) {
      offer.priceSpecification = {
        '@type': 'PriceSpecification',
        name: 'Estimated value of the prize',
        price: valueCoin.toFixed(2),
        priceCurrency: nativeSymbolForNetwork(snap.network),
      }
    }
    node.offers = offer
  }

  return node
}

/** /u/[username]: ProfilePage wrapping a Person + BreadcrumbList. */
export function profileJsonLd(snap: ProfileSnapshot): object[] {
  const canonical = `${SITE_URL}/u/${snap.username}`
  const name = snap.display_name || `@${snap.username}`
  const image = ogImageUrl(snap.avatar_url, 640, 640)

  const person: Record<string, unknown> = {
    '@type': 'Person',
    name,
    alternateName: `@${snap.username}`,
    identifier: snap.username,
    url: canonical,
  }
  if (image) person.image = image
  const bio = snap.bio?.trim()
  if (bio) person.description = bio.slice(0, 500)

  const profilePage: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    mainEntity: person,
  }
  if (snap.created_at) profilePage.dateCreated = snap.created_at

  const breadcrumb = breadcrumbList([
    { name: 'Home', url: `${SITE_URL}/` },
    { name, url: canonical },
  ])
  return [profilePage, breadcrumb]
}

/** /verify/[id]: a BreadcrumbList placing the proof page under its lottery. */
export function verifyJsonLd(snap: VerifySnapshot): object[] {
  const canonical = `${SITE_URL}/verify/${snap.id}`
  return [
    breadcrumbList([
      { name: 'Home', url: `${SITE_URL}/` },
      { name: snap.title, url: `${SITE_URL}/lottery/${snap.id}` },
      { name: 'Verify draw', url: canonical },
    ]),
  ]
}

/** /browse: an ItemList of the lotteries on the current page. `offset` = (page-1)*perPage. */
export function browseItemListJsonLd(items: { id: string; title: string }[], offset: number): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: items.map((l, i) => ({
      '@type': 'ListItem',
      position: offset + i + 1,
      url: `${SITE_URL}/lottery/${l.id}`,
      name: l.title,
    })),
  }
}

/** /how-it-works: a BreadcrumbList placing the guide under Home (SEO Phase 7). */
export function howItWorksJsonLd(): object[] {
  return [
    breadcrumbList([
      { name: 'Home', url: `${SITE_URL}/` },
      { name: 'How it works', url: `${SITE_URL}/how-it-works` },
    ]),
  ]
}

/* ═══════════════════════ games (Games Phase 8) ═══════════════════════ */

/** /games: a CollectionPage listing the visible games + BreadcrumbList. */
export function gamesHubJsonLd(games: { slug: string; name: string; description: string }[]): object[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Games on MY CLOVER',
      url: `${SITE_URL}/games`,
      description:
        'Skill games you can play free or for native-crypto stakes, with provably-fair dice anyone can verify.',
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: games.map((g, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: g.name,
          url: `${SITE_URL}/games/${g.slug}`,
        })),
      },
    },
    breadcrumbList([
      { name: 'Home', url: `${SITE_URL}/` },
      { name: 'Games', url: `${SITE_URL}/games` },
    ]),
  ]
}

/**
 * /games/[slug]: schema.org `Game` + BreadcrumbList.
 *
 * `Game` and not `VideoGame`: this is a board game played through a browser, and VideoGame carries
 * platform/genre semantics that would be a stretch here. `numberOfPlayers` is exact rather than a
 * range — backgammon is two players, always, and a QuantitativeValue that says so is more useful to a
 * parser than prose that implies it.
 */
export function gameJsonLd(game: {
  slug: string
  name: string
  description: string
  playable: boolean
}): object[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'Game',
      name: game.name,
      url: `${SITE_URL}/games/${game.slug}`,
      description: game.description,
      gameItem: 'Checkers and two six-sided dice',
      numberOfPlayers: { '@type': 'QuantitativeValue', minValue: 2, maxValue: 2 },
      publisher: { '@type': 'Organization', name: 'MY CLOVER', url: SITE_URL },
      // Only claim playability when the registry actually says the game is playable — the same flag
      // the API derives, so this cannot advertise a coming-soon teaser as live.
      ...(game.playable ? { playMode: 'MultiPlayer' } : {}),
    },
    breadcrumbList([
      { name: 'Home', url: `${SITE_URL}/` },
      { name: 'Games', url: `${SITE_URL}/games` },
      { name: game.name, url: `${SITE_URL}/games/${game.slug}` },
    ]),
  ]
}

/**
 * /tournaments/[id]: schema.org `SportsEvent` + BreadcrumbList. Tournaments Phase 5.
 *
 * `SportsEvent` rather than plain `Event`: a bracket with competitors, a winner and a prize is
 * exactly what that subtype is for, and it lets the champion be published as a real `Person` instead
 * of buried in prose. Every field here is already public on the page itself — nothing is disclosed to
 * a parser that a visitor cannot read.
 *
 * ⚠️ `offers` is the BUY-IN, not the prize, and it is emitted only while entry is actually open. A
 * finished tournament advertising an in-stock offer would be a lie a crawler could act on.
 */
export function tournamentJsonLd(t: {
  id: string
  title: string
  description: string | null
  status: string
  creatorUsername: string | null
  buyInTrx: number
  prizePoolTrx: number
  capacity: number
  entriesConfirmed: number
  startsAt: string | null
  registrationClosesAt: string | null
  finishedAt: string | null
  championUsername: string | null
  championName: string | null
  /** Localised labels so the structured data matches the page a crawler is reading. */
  labels: { home: string; games: string; tournaments: string }
}): object[] {
  const canonical = `${SITE_URL}/tournaments/${t.id}`

  const event: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'SportsEvent',
    name: t.title,
    url: canonical,
    sport: 'Backgammon',
    eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
    // schema.org has no "completed" state — a finished event stays EventScheduled, and `endDate`
    // is what tells a parser it is over. Only a cancellation changes the status.
    eventStatus: t.status === 'cancelled'
      ? 'https://schema.org/EventCancelled'
      : 'https://schema.org/EventScheduled',
    location: { '@type': 'VirtualLocation', url: canonical },
    organizer: t.creatorUsername
      ? { '@type': 'Person', name: `@${t.creatorUsername}`, url: `${SITE_URL}/u/${t.creatorUsername}` }
      : { '@type': 'Organization', name: 'MY CLOVER', url: SITE_URL },
    maximumAttendeeCapacity: t.capacity,
  }

  const description = t.description?.trim()
  if (description) event.description = description.slice(0, 500)
  if (t.startsAt) event.startDate = t.startsAt
  else if (t.registrationClosesAt) event.startDate = t.registrationClosesAt
  if (t.finishedAt) event.endDate = t.finishedAt
  if (t.entriesConfirmed > 0) event.remainingAttendeeCapacity = Math.max(0, t.capacity - t.entriesConfirmed)

  // The buy-in, and only while a stranger could still act on it. Free entry is published as a zero
  // price rather than omitted — "free" is information, and an absent offer would not carry it.
  if (t.status === 'registration') {
    event.offers = {
      '@type': 'Offer',
      price: t.buyInTrx.toFixed(6).replace(/\.?0+$/, ''),
      priceCurrency: 'TRX',
      url: canonical,
      availability: t.entriesConfirmed >= t.capacity
        ? 'https://schema.org/SoldOut'
        : 'https://schema.org/InStock',
    }
  }

  if (t.prizePoolTrx > 0) {
    event.award = `${t.prizePoolTrx.toLocaleString('en-US', { maximumFractionDigits: 6 })} TRX prize pool`
  }

  // A champion only exists once the tournament is over. Publishing one before then would be a claim
  // the bracket has not made yet.
  if (t.status === 'finished' && t.championUsername) {
    event.winner = {
      '@type': 'Person',
      name: t.championName || `@${t.championUsername}`,
      url: `${SITE_URL}/u/${t.championUsername}`,
    }
  }

  return [
    event,
    breadcrumbList([
      { name: t.labels.home, url: `${SITE_URL}/` },
      { name: t.labels.games, url: `${SITE_URL}/games` },
      { name: t.labels.tournaments, url: `${SITE_URL}/tournaments` },
      { name: t.title, url: canonical },
    ]),
  ]
}

/** /tournaments: an ItemList of the tournaments a logged-out visitor may see. Tournaments Phase 5. */
export function tournamentListJsonLd(items: { id: string; title: string }[]): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: `${SITE_URL}/tournaments/${it.id}`,
      name: it.title,
    })),
  }
}

/**
 * A FAQPage for any page that shows Q&As, with its own breadcrumb trail. Same rule as `faqJsonLd`:
 * the answer text MUST be the text a human sees on the page.
 */
export function faqSectionJsonLd(items: { q: string; a: string }[], crumbs: { name: string; url: string }[]): object[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: items.map((it) => ({
        '@type': 'Question',
        name: it.q,
        acceptedAnswer: { '@type': 'Answer', text: it.a },
      })),
    },
    breadcrumbList(crumbs),
  ]
}

/**
 * /faq: FAQPage + BreadcrumbList (SEO Phase 7). `items` are the on-page Q&As; the answer text MUST be
 * the plain text that is visible on the page (Google requires FAQ structured data to match the page).
 */
export function faqJsonLd(items: { q: string; a: string }[]): object[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: items.map((it) => ({
        '@type': 'Question',
        name: it.q,
        acceptedAnswer: { '@type': 'Answer', text: it.a },
      })),
    },
    breadcrumbList([
      { name: 'Home', url: `${SITE_URL}/` },
      { name: 'FAQ', url: `${SITE_URL}/faq` },
    ]),
  ]
}

/**
 * `/browse/[category]`: a CollectionPage naming the category, its lotteries as an ItemList, and a
 * breadcrumb placing it under Browse (marketplace M1).
 *
 * CollectionPage rather than a bare ItemList because the page IS the collection — the title, the
 * count and the items describe one named set. That is also what lets a search engine show the
 * category as a destination rather than as an anonymous list of links.
 */
export function categoryPageJsonLd(
  category: { slug: string; name: string },
  items: { id: string; title: string }[],
  offset: number,
): object[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: category.name,
      url: `${SITE_URL}/browse/${category.slug}`,
      isPartOf: { '@type': 'WebSite', url: SITE_URL, name: 'MY CLOVER' },
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: items.length,
        itemListElement: items.map((l, i) => ({
          '@type': 'ListItem',
          position: offset + i + 1,
          url: `${SITE_URL}/lottery/${l.id}`,
          name: l.title,
        })),
      },
    },
    breadcrumbList([
      { name: 'Home', url: `${SITE_URL}/` },
      { name: 'Browse', url: `${SITE_URL}/browse` },
      { name: category.name, url: `${SITE_URL}/browse/${category.slug}` },
    ]),
  ]
}

/* ═══════════════════════════ auctions (marketplace A3) ═══════════════════════════ */

/**
 * A `Product` with an `Offer` for one live auction. Marketplace A3.
 *
 * 🩸 **`price` is what the auction ACTUALLY costs right now** — the standing bid, or the opening
 * price when nobody has bid. Publishing the opening price on an auction that has already run to ten
 * times it would be a false price in structured data, which is the one thing Google penalises here
 * harder than having none at all.
 *
 * 🩸 **The reserve is never emitted, not even as `priceSpecification`.** A reserve whose number is
 * public is not a reserve, and structured data is more public than the page: it is machine-read,
 * cached and re-syndicated. `AuctionBoardService` refuses to serve the number at all, so this could
 * not leak it even by accident — stated here so nobody "improves" it later.
 *
 * `priceValidUntil` is the auction's end. After that the offer genuinely expires: whatever the item
 * sells for, it is no longer available at this price, and an offer with no expiry on a page that
 * stops being true is a stale rich result.
 */
export function auctionJsonLd(a: {
  id: string
  title: string
  description: string | null
  image: string | null
  condition: string | null
  status: string
  endsAt: string
  priceSun: number
  sellerName: string | null
  category: string | null
}): object[] {
  // schema.org wants a decimal in the offer's currency. The platform settles in TRX, and `sun` is
  // 1e-6 of it — the same one conversion the whole app uses, never a second formula.
  const price = (a.priceSun / 1_000_000).toString()

  // Live and scheduled auctions are in stock; anything else is not. `sold` is deliberately
  // SoldOut rather than Discontinued: the item existed and went, which is a different claim.
  const availability =
    a.status === 'live' || a.status === 'scheduled' ? 'https://schema.org/InStock'
    : a.status === 'sold' || a.status === 'settling' ? 'https://schema.org/SoldOut'
    : 'https://schema.org/OutOfStock'

  const CONDITIONS: Record<string, string> = {
    new: 'https://schema.org/NewCondition',
    like_new: 'https://schema.org/NewCondition',
    refurbished: 'https://schema.org/RefurbishedCondition',
    used_good: 'https://schema.org/UsedCondition',
    used_fair: 'https://schema.org/UsedCondition',
  }

  return [
    {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: a.title,
      ...(a.description ? { description: a.description.slice(0, 500) } : {}),
      ...(a.image ? { image: [a.image] } : {}),
      ...(a.category ? { category: a.category } : {}),
      url: `${SITE_URL}/auction/${a.id}`,
      offers: {
        '@type': 'Offer',
        url: `${SITE_URL}/auction/${a.id}`,
        price,
        priceCurrency: 'TRX',
        priceValidUntil: a.endsAt,
        availability,
        ...(a.condition && CONDITIONS[a.condition] ? { itemCondition: CONDITIONS[a.condition] } : {}),
        ...(a.sellerName ? { seller: { '@type': 'Person', name: a.sellerName } } : {}),
      },
    },
    breadcrumbList([
      { name: 'MY CLOVER', url: SITE_URL },
      { name: 'Auctions', url: `${SITE_URL}/auctions` },
      { name: a.title, url: `${SITE_URL}/auction/${a.id}` },
    ]),
  ]
}

/**
 * The `/auctions` list as an ItemList. Emitted only when the list is non-empty — a structured-data
 * list advertising an empty section is a request to index nothing.
 *
 * `lp` is the locale prefix so the URLs match the page's own links and its canonical cluster.
 */
export function auctionListJsonLd(items: { id: string; title: string }[], lp = ''): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: `${SITE_URL}${lp}/auction/${it.id}`,
      name: it.title,
    })),
  }
}
