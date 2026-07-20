import type { Metadata } from 'next'
// Webfonts are self-hosted via Fontsource (npm) instead of next/font/google. next/font fetches
// every font file from fonts.gstatic.com at BUILD time — for the CJK families that's 100+
// unicode-range chunks each (355+ files total), and Google rate-limiting/flaky downloads made
// `next build` fail intermittently. These imports register the @font-face rules from node_modules,
// so the build never touches the network; per-script unicode-range subsetting is preserved.
// The CSS variables that point at these family names live in app/globals.css (:root).
import '@fontsource-variable/geist'                              // --font-geist (Latin + Cyrillic UI default)
import '@fontsource-variable/vazirmatn'                          // --font-vazir (fa + ar, Arabic script)
import '@fontsource-variable/heebo'                              // --font-heebo (he, Hebrew script)
import '@fontsource-variable/noto-sans'                          // --font-noto-greek (el, Greek script)
import '@fontsource-variable/noto-sans-sc'                       // --font-noto-sc (zh-CN + zh-SG)
import '@fontsource-variable/noto-sans-jp'                       // --font-noto-jp (ja)
import '@fontsource-variable/noto-sans-kr'                       // --font-noto-kr (ko)
import '@fontsource-variable/noto-sans-thai'                     // --font-noto-thai (th)
import '@fontsource-variable/noto-sans-devanagari'               // --font-noto-deva (hi)
import '@fontsource-variable/dm-sans'                            // --font-dmsans (landing/dashboard body)
import '@fontsource-variable/cormorant-garamond'                 // --font-cormorant (display serif)
import '@fontsource-variable/cormorant-garamond/wght-italic.css' // italic <em> inside serif headings
import 'flag-icons/css/flag-icons.min.css'                       // country flags (self-hosted SVG; works on Windows where emoji flags don't)
import { NextIntlClientProvider } from 'next-intl'
import { getLocale, getMessages } from 'next-intl/server'
import { SITE_URL } from '@/lib/site'
import UmamiScript from '@/components/analytics/UmamiScript'
import './globals.css'

const DESCRIPTION =
  'Create, share, and run transparent, provably-fair lotteries on-chain. Instant crypto prizes, verifiable draws, and a community built on every ticket.'

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'MY CLOVER — Host Lotteries. Build Fortune.',
    template: '%s | MY CLOVER',
  },
  description: DESCRIPTION,
  applicationName: 'MY CLOVER',
  // Relative canonical: Next resolves './' against metadataBase + the current
  // path, so every route gets its own self-canonical (/ → home, /terms → /terms).
  alternates: { canonical: './' },
  openGraph: {
    type: 'website',
    siteName: 'MY CLOVER',
    title: 'MY CLOVER — Host Lotteries. Build Fortune.',
    description: DESCRIPTION,
    url: SITE_URL,
    locale: 'en_US',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'MY CLOVER — Host Lotteries. Build Fortune.',
    description: DESCRIPTION,
  },
  robots: { index: true, follow: true },
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale()
  const messages = await getMessages()

  // Layout is always LTR. RTL-script languages (fa/ar/he) are translated in place:
  // the text itself still renders correctly via the browser's bidi algorithm, but
  // the UI keeps its LTR layout — full RTL mirroring was dropped to avoid a costly
  // UI rewrite (see docs/i18n-plan.md). The right webfont per script is picked by
  // `lang` in CSS (fa/ar → Vazirmatn, he → Heebo).
  return (
    <html lang={locale} dir="ltr">
      <body className="bg-[#F8FAFC] text-[#0F172A] antialiased">
        <UmamiScript />
        <NextIntlClientProvider locale={locale} messages={messages}>
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  )
}
