// MY CLOVER — country reference for the signup country picker.
//
// We store ONLY the ISO 3166-1 alpha-2 code (e.g. "IR", "US") on the user. From
// that single code we derive everything else at render time:
//   • the localised country name  → Intl.DisplayNames (built into the browser/Node,
//     so the picker translates into all 22 app languages for free — no name data to ship)
//   • the flag                    → flag-icons SVG sprite class `fi fi-<code-lowercased>`
//                                   (self-hosted, so it works on Windows where emoji
//                                   flags don't render, and stays CDN-independent)
//
// The list is the officially-assigned ISO 3166-1 alpha-2 set minus the handful of
// permanently-uninhabited territories (Antarctica, Bouvet I., Heard I., etc.) that
// nobody would pick as their country.

export const COUNTRY_CODES: readonly string[] = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR',
  'BS', 'BT', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM',
  'CN', 'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ',
  'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB',
  'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GT', 'GU', 'GW',
  'GY', 'HK', 'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS',
  'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY',
  'KZ', 'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD',
  'ME', 'MF', 'MG', 'MH', 'MK', 'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU',
  'MV', 'MW', 'MX', 'MY', 'MZ', 'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR',
  'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT',
  'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW', 'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH',
  'SI', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD',
  'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG',
  'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA',
  'ZM', 'ZW',
]

const VALID = new Set(COUNTRY_CODES)

/** True if `code` is a 2-letter code we know how to render a flag/name for. */
export function isCountryCode(code: string | null | undefined): code is string {
  return !!code && VALID.has(code.toUpperCase())
}

// One Intl.DisplayNames instance per locale (constructing them is not free).
const displayCache = new Map<string, Intl.DisplayNames | null>()

function displayNames(locale: string): Intl.DisplayNames | null {
  if (displayCache.has(locale)) return displayCache.get(locale)!
  let dn: Intl.DisplayNames | null = null
  try {
    if (typeof Intl !== 'undefined' && Intl.DisplayNames) {
      dn = new Intl.DisplayNames([locale, 'en'], { type: 'region' })
    }
  } catch {
    dn = null
  }
  displayCache.set(locale, dn)
  return dn
}

/**
 * Localised country name for an ISO alpha-2 code, e.g. countryName('IR', 'fa') → "ایران".
 * Falls back to the English name, then to the raw code, so it never renders blank.
 */
export function countryName(code: string, locale = 'en'): string {
  const cc = code.toUpperCase()
  const dn = displayNames(locale)
  if (dn) {
    try {
      const n = dn.of(cc)
      if (n && n !== cc) return n
    } catch {
      /* invalid region — fall through */
    }
  }
  return cc
}

/** flag-icons class for a code, e.g. flagClass('IR') → "fi fi-ir". */
export function flagClass(code: string): string {
  return `fi fi-${code.toLowerCase()}`
}
