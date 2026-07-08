/**
 * Rank medal styling shared across the Live Glass Draw — mirrors the winners card on the lottery
 * detail page (brand clover logo used as an alpha mask, filled by a per-rank metallic gradient):
 * gold · silver · copper · green (4th+).
 */

export function rankGradient(place: number): string {
  if (place === 1) return 'linear-gradient(135deg,#F7E08A,#C79226)'
  if (place === 2) return 'linear-gradient(135deg,#EDEEF2,#9BA1AC)'
  if (place === 3) return 'linear-gradient(135deg,#E7A977,#A85C2E)'
  return 'linear-gradient(135deg,#3E8C68,#1C3F2A)'
}

export function rankRing(place: number): string {
  if (place === 1) return 'rgba(232,197,120,0.55)'
  if (place === 2) return 'rgba(203,206,214,0.50)'
  if (place === 3) return 'rgba(214,140,90,0.50)'
  return 'rgba(62,140,104,0.50)'
}

/** Solid representative colour of a rank's metal (for pins / accents). */
export function rankColor(place: number): string {
  if (place === 1) return '#E8C578'
  if (place === 2) return '#CBCED6'
  if (place === 3) return '#D68C5A'
  return '#3E8C68'
}

export function RankLogo({ place, size = 26 }: { place: number; size?: number }) {
  return (
    <div
      aria-hidden
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        background: rankGradient(place),
        WebkitMaskImage: 'url(/logo-black.png)',
        maskImage: 'url(/logo-black.png)',
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
      }}
    />
  )
}
