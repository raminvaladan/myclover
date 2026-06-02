import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

const BACKEND = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000'

// GET /api/subscription/status
export async function GET(_req: NextRequest) {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const res = await fetch(`${BACKEND}/api/v1/subscription/status`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  const data = await res.json()
  return NextResponse.json(data, { status: res.status })
}

// POST /api/subscription/purchase-pro
export async function POST(_req: NextRequest) {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const res = await fetch(`${BACKEND}/api/v1/subscription/purchase-pro`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
  })
  const data = await res.json()
  return NextResponse.json(data, { status: res.status })
}
