import { countryName, flagClass, isCountryCode } from '@/lib/countries'

/**
 * Flag + country name for an ISO 3166-1 alpha-2 code. Server-renderable (no hooks),
 * so it works in admin server components. Falls back to an em-dash for empty/unknown
 * codes. Pass `flagOnly` for tight table cells (name still shows on hover via title).
 */
export default function CountryTag({
  code,
  locale = 'en',
  flagOnly = false,
}: {
  code: string | null | undefined
  locale?: string
  flagOnly?: boolean
}) {
  if (!isCountryCode(code)) return <span className="muted">—</span>
  const cc = code.toUpperCase()
  const name = countryName(cc, locale)
  return (
    <span className="country-tag" title={name}>
      <span className={`country-flag ${flagClass(cc)}`} aria-hidden="true" />
      {!flagOnly && <span className="country-tag-name">{name}</span>}
    </span>
  )
}
