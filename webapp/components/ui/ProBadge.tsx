/**
 * Gold "verified" tick shown next to the name of users with an active Pro plan.
 * The PNG (a solid glyph) is used as an alpha mask and filled with the brand gold
 * gradient — the same masking trick the winners' RankLogo uses — so the badge
 * always picks up the theme gold regardless of the source image's colour.
 */
export default function ProBadge({
  size = 15,
  title = 'Pro member',
  className,
}: {
  size?: number
  title?: string
  className?: string
}) {
  return (
    <span
      role="img"
      aria-label={title}
      title={title}
      className={className}
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        flexShrink: 0,
        verticalAlign: 'middle',
        background: 'linear-gradient(135deg,#C79226,#E8C578)',
        WebkitMaskImage: 'url(/icons/verified-bold.png)',
        maskImage: 'url(/icons/verified-bold.png)',
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
        filter: 'drop-shadow(0 1px 1.5px rgba(199,146,38,0.35))',
      }}
    />
  )
}
