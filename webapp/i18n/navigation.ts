import { createNavigation } from 'next-intl/navigation'
import { routing } from './routing'

// Locale-aware navigation APIs (Link / redirect / useRouter / usePathname), bound to the Phase 5
// routing. Use these on PUBLIC pages so the /{locale} prefix stays sticky as the visitor clicks
// around: a plain next/link to "/browse" from /fa/browse would drop the prefix, and because we run
// with localeDetection: false an unprefixed path resolves to the DEFAULT locale (en), not the
// cookie's — so the language would silently reset. These wrappers prepend the active locale for you.
//
// The authed app keeps using next/link + next/navigation directly: its routes are never prefixed, so
// locale-awareness there would be wrong (we do not want /fa/dashboard).
export const { Link, redirect, usePathname, useRouter, getPathname } = createNavigation(routing)
