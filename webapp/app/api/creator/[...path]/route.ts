import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

// Proxy /api/creator/* → the .NET backend /api/v1/creator/* with the caller's Supabase
// access token (same pattern as /api/lottery). Powers the "Become a Creator" hub + the
// Path-1 application flow (start / submit / cancel).
const BACKEND = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, await params, 'GET')
}
export async function POST(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, await params, 'POST')
}

async function proxyRequest(req: NextRequest, params: { path: string[] }, method: string) {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()

  const path = params.path.join('/')
  const url = `${BACKEND}/api/v1/creator/${path}`

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`

  let body: string | undefined
  if (method !== 'GET') {
    try { body = await req.text() } catch { body = undefined }
  }

  const res = await fetch(url, { method, headers, body })
  const data = await res.json().catch(() => ({}))
  return NextResponse.json(data, { status: res.status })
}
