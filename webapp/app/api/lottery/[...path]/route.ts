import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

const BACKEND = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, await params, 'GET')
}
export async function POST(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, await params, 'POST')
}
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, await params, 'PATCH')
}
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, await params, 'DELETE')
}

async function proxyRequest(req: NextRequest, params: { path: string[] }, method: string) {
  const supabase = await createClient()
  const { data: { session } } = await supabase.auth.getSession()

  const path = params.path.join('/')
  // Forward the query string. Every caller so far happened to put everything in the path or the body, so
  // dropping it was invisible — until the first GET that carries a parameter (the gift recipient lookup,
  // `?q=`), which would have reached the backend with no query at all and answered "no such user" for
  // every name ever typed. A proxy that silently discards half the request is a trap for the next one too.
  const qs = req.nextUrl.search
  const url = `${BACKEND}/api/v1/lottery/${path}${qs}`

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`
  }

  let body: string | undefined
  if (method !== 'GET' && method !== 'DELETE') {
    try { body = await req.text() } catch { body = undefined }
  }

  const res = await fetch(url, { method, headers, body })
  const data = await res.json().catch(() => ({}))

  return NextResponse.json(data, { status: res.status })
}
