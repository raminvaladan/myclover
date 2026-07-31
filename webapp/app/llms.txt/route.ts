import { SITE_URL } from '@/lib/site'
import { getPublicRegistry } from '@/lib/games/public'
import { listPublicTournaments } from '@/lib/games/tournaments-public'

// Served at /llms.txt — a plain-text guide for LLM/AI crawlers (llmstxt.org). A route handler
// (not public/llms.txt) so SITE_URL stays the single source of the canonical origin. robots.ts allows
// the root, so this file is crawlable; only /api/ is disallowed.
//
// Games Phase 8 made this dynamic. It was `force-static`, which was right while every line of it was
// a constant — but the Games section is dark-launchable, and a static file cannot describe a section
// that may or may not be public. Announcing a dark section to AI crawlers would leak exactly what the
// 404-not-403 rule elsewhere exists to protect. The cost is one cached API call per fetch of a file
// crawlers read rarely; the sitemap has been paying the same price, for the same reason, since Phase 1.
export const dynamic = 'force-dynamic'

const BODY = `# MY CLOVER

> Host Lotteries. Build Fortune. A crypto-native, creator-hosted lottery platform where verified creators launch transparent, provably-fair lotteries that settle on-chain in each network's native coin (TRX on TRON today).

MY CLOVER lets verified creators host lotteries and raffles whose entries and prizes settle on the blockchain — not a private database — as the source of truth. Ticket prices are set in USD and charged in the native coin at the live exchange rate at the moment of purchase. Every draw is provably fair: winners are computed from public seeds committed before entries close, combined with an on-chain TRON block-hash beacon that nobody can predict or control, so anyone can independently recompute the outcome.

## Key pages

- [Browse lotteries](${SITE_URL}/browse): Every public open and recently-completed lottery, each linking to its own detail page.
- [Verify a draw](${SITE_URL}/verify): Independently recompute any completed draw from its published seeds and the on-chain block beacon.
- [Become a creator](${SITE_URL}/become-creator): How to get verified and host lotteries.
- [Terms of Service](${SITE_URL}/terms)
- [Privacy Policy](${SITE_URL}/privacy)

## How it works

- Provably-fair draws: a secret server seed is committed (its SHA-256 hash published) before entries close. The final randomness combines that seed with a future TRON block hash chosen at seal time, so the result is fixed by data nobody can control. After the draw, both seeds are published and the winners can be recomputed by anyone.
- On-chain settlement: entries and prize payouts happen on-chain in the network's native coin. The blockchain — not a database — is the source of truth.
- Native-coin only: prizes settle in the chain's native coin (TRX on TRON). Ticket prices are quoted in USD and converted to the native coin at the live rate at purchase.

## Notes

- The public API under /api/ is disallowed for crawling (see ${SITE_URL}/robots.txt); the pages above are the canonical, crawlable surface.
- Sitemap: ${SITE_URL}/sitemap.xml
`

/**
 * The Games block, or nothing at all. `getPublicRegistry` asks the API with no credentials, so it sees
 * what a crawler sees: while the section is dark it returns no games and this contributes not one word.
 */
async function gamesSection(): Promise<string> {
  try {
    const registry = await getPublicRegistry()
    if (registry.games.length === 0) return ''
    // Tournaments Phase 5 — the same gate for the same reason: an empty list is what a dark surface
    // looks like from outside, and announcing one to AI crawlers would leak exactly what the
    // 404-not-403 rule protects. Only the hub is named, never individual brackets: the sitemap is
    // where a crawler enumerates, and llms.txt is where it learns what the section IS.
    const tournaments = await listPublicTournaments()
    const tournamentLines = tournaments.length > 0
      ? `\n- [Tournaments](${SITE_URL}/tournaments): Creator-hosted knockout tournaments. The bracket is drawn from a seed committed before the deciding TRON block existed, every round is played out in public, and the prize division is asserted to balance before any coin moves. Watching and verifying need no account.`
      : ''
    const links = registry.games
      .map((g) => {
        const name = g.name?.en || g.slug
        const desc = g.description?.en || ''
        const how = g.staking ? 'Playable free or for TRX stakes.' : 'Playable free.'
        return `- [${name}](${SITE_URL}/games/${g.slug}): ${desc} ${how}`
      })
      .join('\n')
    return `
## Games

MY CLOVER also hosts skill games played against other people, free or for a stake in the network's native coin. The dice are provably fair by the same method the lotteries use: the server publishes a SHA-256 commitment to its secret seed and pins the match to a TRON block that has not been produced yet, so no seed can be shopped for in advance. Both players contribute their own seed. Every finished match has a permanent public page that recomputes each roll and replays each move in the reader's browser, with no account.

- [Games hub](${SITE_URL}/games): Every game currently open to the public.
${links}${tournamentLines}

Playing requires an account; watching and verifying do not.
`
  } catch {
    return ''
  }
}

export async function GET(): Promise<Response> {
  const games = await gamesSection()
  // Inserted before the "## Notes" trailer so the sitemap/robots lines stay last.
  const body = games ? BODY.replace('\n## Notes\n', `${games}\n## Notes\n`) : BODY
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}
