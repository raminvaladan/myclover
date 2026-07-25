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
  return [event, breadcrumb]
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
