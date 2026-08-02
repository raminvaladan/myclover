import Sidebar from './Sidebar'
import Header from './Header'
import MobileNav from './MobileNav'
import DashboardTour from './DashboardTour'
import { TableCallProvider, TableCallBar } from './TableCall'
import './dashboard.css'
// Fonts self-hosted via Fontsource, registered in app/layout.tsx; --font-* vars in globals.css.

/**
 * 🎯 `TableCallProvider` wraps the whole shell rather than sitting beside it, and that is the point:
 * a tournament puts a player on a forfeit clock they did not start, so the app has to carry that
 * obligation onto EVERY page — not only the tournament's own, which is exactly the page somebody who
 * has lost their way cannot find. The header reads it for its quiet pill, the bar shouts when a board
 * is actually dealt, and both come from one fetch. See `TableCall.tsx`.
 */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <TableCallProvider>
      <div className="db">
        <Sidebar />
        <Header />
        <div className="db-main">{children}</div>
        <MobileNav />
        <DashboardTour />
        <TableCallBar />
      </div>
    </TableCallProvider>
  )
}
