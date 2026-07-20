import { getLocale } from 'next-intl/server'
import { SITE_URL } from '@/lib/site'
import type { ProfileSnapshot } from '@/lib/seo/snapshots'
import { localePrefix } from '@/i18n/config'

/**
 * Server-rendered above-the-fold block for /u/[username] — real HTML for crawlers (and first paint).
 * Hidden via the `ssr-hydrated` class once the client profile mounts. Static only: name, handle,
 * bio, and real <a> links to the creator's hosted lotteries (feeds the crawl graph, Phase 3).
 */
export default async function SsrProfileHero({ snap }: { snap: ProfileSnapshot }) {
  const name = snap.display_name || `@${snap.username}`
  // Keep the crawlable hosted-lottery links on the visitor's locale (SEO Phase 5a-2).
  const lp = localePrefix(await getLocale())

  return (
    <div className="ssr-hero" style={{ maxWidth: 720, margin: '0 auto', padding: '24px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
        {snap.avatar_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={snap.avatar_url}
            alt={name}
            width={72}
            height={72}
            style={{ borderRadius: '50%', objectFit: 'cover', display: 'block' }}
          />
        ) : (
          <div
            aria-hidden
            style={{
              width: 72, height: 72, borderRadius: '50%', display: 'grid', placeItems: 'center',
              background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', fontSize: 28, fontWeight: 700,
            }}
          >
            {name.charAt(0).toUpperCase()}
          </div>
        )}
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.2 }}>{name}</h1>
          <p style={{ color: 'var(--accent)', fontSize: 14, marginTop: 2 }}>@{snap.username}</p>
        </div>
      </div>

      {snap.bio && (
        <p style={{ marginTop: 14, color: 'var(--text-secondary)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
          {snap.bio}
        </p>
      )}

      {snap.hosted_lotteries.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            Hosted lotteries
          </p>
          <ul style={{ marginTop: 8, listStyle: 'none', padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {snap.hosted_lotteries.map((l) => (
              <li key={l.id}>
                <a href={`${SITE_URL}${lp}/lottery/${l.id}`} style={{ color: 'var(--accent)', fontSize: 15 }}>
                  {l.title}
                </a>{' '}
                <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>· {l.status}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
