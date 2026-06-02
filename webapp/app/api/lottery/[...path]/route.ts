import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

const BACKEND = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000'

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
  const url = `${BACKEND}/api/v1/lottery/${path}`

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
