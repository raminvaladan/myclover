import Link from 'next/link'
import { redirect } from 'next/navigation'
import { requireCapability } from '@/lib/admin/guard'
import { canSee } from '@/lib/admin/capabilities'
import { getDrawSettings } from '@/lib/admin/draws'
import DrawSettingsClient from './DrawSettingsClient'

export const dynamic = 'force-dynamic'

export default async function DrawSettingsPage() {
  // need lotteries.view to reach the control room, and at least `approval` on lotteries.draw_config to
  // use the form (block ⇒ bounce back to the monitor).
  const { access } = await requireCapability('lotteries.view')
  if (!canSee(access, 'lotteries.draw_config')) redirect('/admin/draws')
  const settings = await getDrawSettings()

  return (
    <>
      <Link href="/admin/draws" className="adm-back">← Back to draws</Link>
      <header className="adm-head">
        <div>
          <h1>Draw settings</h1>
          <p>Tune the provably-fair draw engine — changes apply to the NEXT lottery that seals</p>
        </div>
      </header>
      <DrawSettingsClient settings={settings} />
    </>
  )
}
