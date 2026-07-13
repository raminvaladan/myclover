// International timezone helpers — all via the built-in `Intl` API, NO external libraries.
//
// Model B: a lottery's draw instant is stored in UTC (`ends_at`, timestamptz), and the lottery
// also carries the creator's canonical IANA timezone (`lotteries.timezone`, e.g. "Asia/Tehran").
// These helpers convert between a naked wall-clock string ("YYYY-MM-DDTHH:mm" — what
// <input type="datetime-local"> and our DateTimePicker emit) interpreted IN A GIVEN ZONE and a
// UTC instant, and format an instant for display in any zone with a short zone label.
//
// The golden rule this enforces: local<->UTC conversion happens explicitly against a KNOWN zone,
// never implicitly against wherever the code runs (the API host is in France).

/** The runtime's own IANA zone, e.g. "Asia/Tehran". Falls back to "UTC". */
export function detectTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** Offset (zone-local − UTC) in minutes for `timeZone` at the given instant. */
function zoneOffsetMinutes(instant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  const p: Record<string, string> = {}
  for (const part of dtf.formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = part.value
  }
  // Some engines render midnight as "24" — normalize to 0.
  const hour = p.hour === '24' ? 0 : Number(p.hour)
  const asUTC = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), hour, Number(p.minute), Number(p.second))
  return Math.round((asUTC - instant.getTime()) / 60000)
}

/**
 * Convert a naked wall-clock ("YYYY-MM-DDTHH:mm") that is MEANT in `timeZone` to a UTC ISO
 * instant. Returns "" for empty/invalid input. DST-safe: it re-checks the zone offset at the
 * resolved instant, which differs from the initial guess only across a DST transition.
 */
export function zonedInputToUtcIso(wall: string, timeZone: string): string {
  if (!wall) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(wall)
  if (!m) return ''
  const y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5]
  // Treat the wall-clock as if it were UTC, then subtract the zone's offset at that guess.
  const guessUTC = Date.UTC(y, mo - 1, d, h, mi)
  const offset = zoneOffsetMinutes(new Date(guessUTC), timeZone)
  let utc = guessUTC - offset * 60000
  const offset2 = zoneOffsetMinutes(new Date(utc), timeZone)
  if (offset2 !== offset) utc = guessUTC - offset2 * 60000
  return new Date(utc).toISOString()
}

/**
 * Inverse of {@link zonedInputToUtcIso}: format a UTC ISO instant as a naked wall-clock
 * ("YYYY-MM-DDTHH:mm") in `timeZone`, for pre-filling <input type="datetime-local"> / the picker.
 */
export function utcIsoToZonedInput(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  // en-CA formats as YYYY-MM-DD, giving us the pieces in a stable order.
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
  const p: Record<string, string> = {}
  for (const part of dtf.formatToParts(d)) {
    if (part.type !== 'literal') p[part.type] = part.value
  }
  const hour = p.hour === '24' ? '00' : p.hour
  return `${p.year}-${p.month}-${p.day}T${hour}:${p.minute}`
}

/**
 * Format an instant for display in a given zone, e.g. "Jul 15, 2026, 8:00 PM GMT+3:30".
 * `timeZone` null/undefined → the viewer's own local zone. Invalid zone → viewer-local fallback.
 */
export function formatInZone(
  iso: string | null | undefined,
  timeZone: string | null | undefined,
  locale: string,
  opts?: Intl.DateTimeFormatOptions,
): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '—'
  const base: Intl.DateTimeFormatOptions = {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    ...opts,
  }
  try {
    return new Intl.DateTimeFormat(locale, timeZone ? { ...base, timeZone } : base).format(d)
  } catch {
    // Bad IANA zone (e.g. a legacy/typo value) — fall back to the viewer's local zone.
    return new Intl.DateTimeFormat(locale, base).format(d)
  }
}

/** Short zone label for an instant, e.g. "GMT+3:30" / "PST". Used to annotate a picker. */
export function zoneLabel(timeZone: string, iso?: string | null, locale = 'en'): string {
  const d = iso ? new Date(iso) : new Date(0)
  const at = isNaN(d.getTime()) ? new Date(0) : d
  try {
    const parts = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short', hour: 'numeric' }).formatToParts(at)
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone
  } catch {
    return timeZone
  }
}

/** The full IANA timezone list for a picker; falls back to a curated shortlist on old runtimes. */
export function listTimeZones(): string[] {
  try {
    const sv = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf
    const all = sv?.('timeZone')
    if (all && all.length) return all
  } catch {
    /* fall through */
  }
  return [
    'UTC', 'Asia/Tehran', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Istanbul',
    'Africa/Cairo', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
    'America/Sao_Paulo', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka',
    'Asia/Shanghai', 'Asia/Singapore', 'Asia/Tokyo', 'Asia/Seoul', 'Australia/Sydney', 'Pacific/Auckland',
  ]
}
