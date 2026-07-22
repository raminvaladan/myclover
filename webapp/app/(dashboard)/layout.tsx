import Sidebar from './Sidebar'
import Header from './Header'
import MobileNav from './MobileNav'
import DashboardTour from './DashboardTour'
import './dashboard.css'
// Fonts self-hosted via Fontsource, registered in app/layout.tsx; --font-* vars in globals.css.

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="db">
      <Sidebar />
      <Header />
      <div className="db-main">{children}</div>
      <MobileNav />
      <DashboardTour />
    </div>
  )
}
