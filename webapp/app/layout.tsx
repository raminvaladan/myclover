import type { Metadata } from 'next'
import { Geist, Vazirmatn } from 'next/font/google'
import { NextIntlClientProvider } from 'next-intl'
import { getLocale, getMessages } from 'next-intl/server'
import { dirFor } from '@/i18n/config'
import './globals.css'

const geist = Geist({ subsets: ['latin'], variable: '--font-geist', display: 'swap' })
const vazirmatn = Vazirmatn({ subsets: ['arabic'], variable: '--font-vazir', display: 'swap' })

export const metadata: Metadata = {
  title: 'MY CLOVER — Host Lotteries. Build Fortune.',
  description: 'Create, share, and run transparent lotteries on the TRON blockchain. Instant USDT prizes, fair draws, and a community built on every ticket.',
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale()
  const messages = await getMessages()
  const dir = dirFor(locale)

  return (
    <html lang={locale} dir={dir} className={`${geist.variable} ${vazirmatn.variable}`}>
      <body className="bg-[#F8FAFC] text-[#0F172A] antialiased">
        <NextIntlClientProvider locale={locale} messages={messages}>
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  )
}
