import type { Metadata } from 'next'
import { Geist, Vazirmatn, Heebo, Noto_Sans, Noto_Sans_SC } from 'next/font/google'
import { NextIntlClientProvider } from 'next-intl'
import { getLocale, getMessages } from 'next-intl/server'
import './globals.css'

// latin-ext covers Romanian (ș ț ă î â) and other Latin-script diacritics;
// cyrillic covers Russian (ru) and Ukrainian (uk).
const geist = Geist({ subsets: ['latin', 'latin-ext', 'cyrillic'], variable: '--font-geist', display: 'swap' })
// Vazirmatn covers both Persian (fa) and Arabic (ar) — same Arabic script.
const vazirmatn = Vazirmatn({ subsets: ['arabic'], variable: '--font-vazir', display: 'swap' })
// Heebo covers Hebrew (he).
const heebo = Heebo({ subsets: ['hebrew'], variable: '--font-heebo', display: 'swap' })
// Noto Sans covers Greek (el) — Geist has no `greek` subset.
const notoGreek = Noto_Sans({ subsets: ['greek'], variable: '--font-noto-greek', display: 'swap' })
// Noto Sans SC covers Simplified Chinese (zh-CN + zh-SG). It's a variable font (no explicit
// weight needed); the Hanzi load via unicode-range — there is no named CJK `subsets` value.
const notoSC = Noto_Sans_SC({ subsets: ['latin'], variable: '--font-noto-sc', display: 'swap' })

export const metadata: Metadata = {
  title: 'MY CLOVER — Host Lotteries. Build Fortune.',
  description: 'Create, share, and run transparent lotteries on the TRON blockchain. Instant USDT prizes, fair draws, and a community built on every ticket.',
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
    <html lang={locale} dir="ltr" className={`${geist.variable} ${vazirmatn.variable} ${heebo.variable} ${notoGreek.variable} ${notoSC.variable}`}>
      <body className="bg-[#F8FAFC] text-[#0F172A] antialiased">
        <NextIntlClientProvider locale={locale} messages={messages}>
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  )
}
