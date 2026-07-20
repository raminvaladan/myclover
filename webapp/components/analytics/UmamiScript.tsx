/**
 * Self-hosted umami analytics tracker (SEO Phase 4). Privacy-first + cookieless, so no consent
 * banner is needed. Server component.
 *
 * Renders the tracker <script> ONLY when `NEXT_PUBLIC_UMAMI_WEBSITE_ID` is set at build time — a
 * build without it (or before the umami website is created) simply omits analytics: zero effect,
 * no broken request. The script loads from and beacons to stats.myclover.win, which is whitelisted
 * in next.config.ts CSP (`script-src` + `connect-src`).
 *
 * NOTE: `NEXT_PUBLIC_*` is inlined at build time, so setting the id requires a rebuild to take
 * effect (it is baked into the bundle, not read at runtime).
 */
export default function UmamiScript() {
  const websiteId = process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID
  if (!websiteId) return null
  const src = process.env.NEXT_PUBLIC_UMAMI_SRC || 'https://stats.myclover.win/script.js'
  return <script defer src={src} data-website-id={websiteId} />
}
