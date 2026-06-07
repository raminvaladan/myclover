import Link from 'next/link'
import LocaleSwitcher from '@/components/LocaleSwitcher'
import './auth.css'
// Fonts self-hosted via Fontsource, registered in app/layout.tsx; --font-* vars in globals.css.

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="au">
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
