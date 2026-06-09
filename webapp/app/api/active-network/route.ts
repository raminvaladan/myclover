import { NextResponse } from 'next/server'
import { getActiveNetwork } from '@/lib/admin/network'

// Tells the client which TRON network the platform is currently on, so user-facing
// views (e.g. the dashboard activity feed) can scope themselves to the active network —
// matching the balance/on-chain reads, which follow it via the wallet service. Not
// sensitive (the same flag is shown on /admin/network and drives every lottery page).
export async function GET() {
  const net = await getActiveNetwork()
  return NextResponse.json(
    { code: net.code, dbValue: net.dbValue, label: net.short, isTestnet: net.isTestnet },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
