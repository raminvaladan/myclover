import Sidebar from '../../(dashboard)/Sidebar'
import Header from '../../(dashboard)/Header'
import MobileNav from '../../(dashboard)/MobileNav'
import '../../(dashboard)/dashboard.css'
// Fonts self-hosted via Fontsource, registered in app/layout.tsx; --font-* vars in globals.css.

// The PUBLIC pages that render inside the app chrome (SEO Phase 5a-2): /lottery/[id] (+/transactions),
// /u/[username] and /become-creator. They are public + crawlable, but have always shown the dashboard
// shell — Sidebar/Header/MobileNav are auth-aware and degrade gracefully for a logged-out visitor.
// Moving them under [locale] for URL locales, this layout re-creates that exact shell so the rendered
// page is byte-for-byte what it was under (dashboard)/layout.tsx. The chrome's own links point at
// authed routes (/dashboard, /create, /login) which stay unprefixed, so they need no locale-awareness.
export default function LocalePublicAppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="db">
      <Sidebar />
      {/* urlMode: these pages are URL-locale-routed, so the language switcher must navigate to
          /{locale}/… rather than only flipping the cookie (which the URL-driven page would ignore). */}
      <Header urlMode />
      <div className="db-main">{children}</div>
      <MobileNav />
    </div>
  )
}
