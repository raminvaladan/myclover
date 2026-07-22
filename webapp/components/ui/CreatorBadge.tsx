/**
 * CreatorBadge — the platform's "verified creator" mark.
 *
 * Replaces the old textual "Creator" role pill everywhere a user's name is shown
 * next to their role (dashboard greeting, public profile, follower lists, the
 * lottery "hosted by" card). It is the green sibling of /icons/verified-bold.png:
 * the PNG seal is recoloured to the site's green theme via a CSS mask (so it stays
 * pixel-identical in shape) and a crisp white check is drawn on top so the tick
 * reads on any background — the light dashboard as well as the dark-green profile
 * hero. Purely presentational, so it works in both server and client components.
 *
 * Styles live in app/globals.css under `.creator-badge` (loaded app-wide).
 */
export default function CreatorBadge({
  size = 16,
  title,
  className,
  style,
}: {
  size?: number
  /** Accessible label / tooltip, e.g. t('roles.creator'). Omit for a purely decorative tick. */
  title?: string
  className?: string
  style?: React.CSSProperties
}) {
  return (
    <span
      className={`creator-badge${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size, ...style }}
      {...(title ? { role: 'img', 'aria-label': title, title } : { 'aria-hidden': true })}
    >
      {/* seal: green-gradient recolour of the verified-bold.png silhouette */}
      <span className="creator-badge-seal" />
      {/* white check, aligned to the seal's centre and independent of the page background */}
      <svg className="creator-badge-check" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <polyline
          points="7.5 11.9 10.3 14.7 15.4 8.6"
          stroke="#fff"
          strokeWidth="2.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  )
}
