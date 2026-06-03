/**
 * Reusable circular avatar. Renders the user's photo when available, otherwise a
 * brand-green gradient disc with their initial. Used across comments, winners,
 * the public profile, follower lists and the dashboard header so avatars look
 * identical everywhere.
 */
export default function Avatar({
  src, name, size = 32, ring = false, className,
}: {
  src?: string | null
  name?: string | null
  size?: number
  ring?: boolean
  className?: string
}) {
  const initial = (name?.trim()?.[0] ?? '?').toUpperCase()
  return (
    <div
      className={className}
      style={{
        width: size, height: size, borderRadius: '50%', overflow: 'hidden', flexShrink: 0,
        display: 'grid', placeItems: 'center',
        background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)',
        border: ring ? '2px solid rgba(255,255,255,0.25)' : undefined,
      }}
    >
      {src
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={src} alt="" width={size} height={size} style={{ width: size, height: size, objectFit: 'cover' }} />
        : <span style={{ color: '#fff', fontWeight: 700, fontSize: Math.round(size * 0.42), lineHeight: 1 }}>{initial}</span>}
    </div>
  )
}
