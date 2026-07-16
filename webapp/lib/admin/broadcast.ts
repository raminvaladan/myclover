import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — admin broadcast (announcements). SERVER-ONLY.
 *
 * A broadcast inserts one `notifications` row (type 'admin_announcement') per
 * targeted user — the same feed the bell/notification UI already renders in
 * realtime. Each batch shares a `data.broadcast_id` so past broadcasts can be
 * grouped back together with delivery / read counts.
 */

// `plan` replaced the old `pro` audience, which filtered on profiles.pro_expires_at — a column the
// retired USDT Pro purchase used to stamp and nothing has written since, so it always resolved to
// zero recipients. Creators on a live creator_subscriptions plan are the real equivalent.
export type Audience = 'all' | 'active' | 'creators' | 'plan'

export const AUDIENCE_LABEL: Record<Audience, string> = {
  all: 'All users',
  active: 'Active users',
  creators: 'Creators',
  plan: 'Creators on a plan',
}

/** Labels for audiences that no longer exist, so old broadcasts still render a name. */
const LEGACY_AUDIENCE_LABEL: Record<string, string> = { pro: 'Pro members (retired)' }

export interface AudienceCounts { all: number; active: number; creators: number; plan: number }

export async function getAudienceCounts(): Promise<AudienceCounts> {
  const db = createAdminClient()
  const head = { count: 'exact' as const, head: true }
  const [all, active, creators, planR] = await Promise.all([
    db.from('users').select('id', head),
    db.from('users').select('id', head).eq('status', 'active'),
    db.from('users').select('id', head).eq('role', 'creator'),
    // one creator can only hold one live plan (partial unique index), so rows == people
    db.from('creator_subscriptions').select('id', head).eq('status', 'active').gt('expires_at', new Date().toISOString()),
  ])
  return { all: all.count || 0, active: active.count || 0, creators: creators.count || 0, plan: planR.count || 0 }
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
      audience: AUDIENCE_LABEL[(n.data?.audience as Audience)]
        || LEGACY_AUDIENCE_LABEL[n.data?.audience as string]
        || n.data?.audience || 'All users',
      recipients: 0, read: 0, sentAt: n.created_at,
    }
    g.recipients += 1
    if (n.is_read) g.read += 1
    if (n.created_at > g.sentAt) g.sentAt = n.created_at
    groups.set(id, g)
  }
  return [...groups.values()].sort((a, b) => b.sentAt.localeCompare(a.sentAt)).slice(0, limit)
}
