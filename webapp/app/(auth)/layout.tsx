import { Cormorant_Garamond, DM_Sans } from 'next/font/google'
import Link from 'next/link'
import LocaleSwitcher from '@/components/LocaleSwitcher'
import './auth.css'

const cormorant = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  style: ['normal', 'italic'],
  variable: '--font-cormorant',
  display: 'swap',
})

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600'],
  variable: '--font-dmsans',
  display: 'swap',
})

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`au ${cormorant.variable} ${dmSans.variable}`}>
      <div className="au-topbar">
        <LocaleSwitcher />
      </div>
      <div className="au-aurora" aria-hidden="true">
        <span className="au-blob au-blob-1"></span>
        <span className="au-blob au-blob-2"></span>
      </div>
      <div className="au-grain" aria-hidden="true"></div>

      <main className="au-shell">
        <Link href="/" className="au-brand">
          <img src="/logo-green.png" alt="" className="au-brand-mark" width={38} height={38} />
          <span className="au-brand-name">MY CLOVER</span>
        </Link>
        {children}
      </main>
    </div>
  )
}
