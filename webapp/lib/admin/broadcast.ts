import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — admin broadcast (announcements). SERVER-ONLY.
 *
 * A broadcast inserts one `notifications` row (type 'admin_announcement') per
 * targeted user — the same feed the bell/notification UI already renders in
 * realtime. Each batch shares a `data.broadcast_id` so past broadcasts can be
 * grouped back together with delivery / read counts.
 */

export type Audience = 'all' | 'active' | 'creators' | 'pro'

export const AUDIENCE_LABEL: Record<Audience, string> = {
  all: 'All users',
  active: 'Active users',
  creators: 'Creators',
  pro: 'Pro members',
}

export interface AudienceCounts { all: number; active: number; creators: number; pro: number }

export async function getAudienceCounts(): Promise<AudienceCounts> {
  const db = createAdminClient()
  const head = { count: 'exact' as const, head: true }
  const [all, active, creators, pro] = await Promise.all([
    db.from('users').select('id', head),
    db.from('users').select('id', head).eq('status', 'active'),
    db.from('users').select('id', head).eq('role', 'creator'),
    db.from('profiles').select('id', head).gt('pro_expires_at', new Date().toISOString()),
  ])
  return { all: all.count || 0, active: active.count || 0, creators: creators.count || 0, pro: pro.count || 0 }
}

export interface BroadcastSummary {
  id: string
  title: string
  body: string
  audience: string
  recipients: number
  read: number
  sentAt: string
}

export async function listBroadcasts(limit = 15): Promise<BroadcastSummary[]> {
  const db = createAdminClient()
  const { data } = await db
    .from('notifications')
    .select('title, body, data, is_read, created_at')
    .eq('type', 'admin_announcement')
    .order('created_at', { ascending: false })
    .limit(4000)

  const groups = new Map<string, BroadcastSummary>()
  for (const n of (data || []) as any[]) {
    const id = n.data?.broadcast_id || n.created_at
    const g = groups.get(id) || {
      id, title: n.title, body: n.body,
      audience: AUDIENCE_LABEL[(n.data?.audience as Audience)] || n.data?.audience || 'All users',
      recipients: 0, read: 0, sentAt: n.created_at,
    }
    g.recipients += 1
    if (n.is_read) g.read += 1
    if (n.created_at > g.sentAt) g.sentAt = n.created_at
    groups.set(id, g)
  }
  return [...groups.values()].sort((a, b) => b.sentAt.localeCompare(a.sentAt)).slice(0, limit)
}
