import { Cormorant_Garamond, DM_Sans } from 'next/font/google'
import Sidebar from './Sidebar'
import Header from './Header'
import MobileNav from './MobileNav'
import './dashboard.css'

const cormorant = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-cormorant',
  display: 'swap',
})

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600'],
  variable: '--font-dmsans',
  display: 'swap',
})

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`db ${cormorant.variable} ${dmSans.variable}`}>
      <Sidebar />
      <Header />
      <div className="db-main">{children}</div>
      <MobileNav />
    </div>
  )
}
