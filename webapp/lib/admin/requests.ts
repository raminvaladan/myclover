import { createAdminClient } from '@/lib/supabase/admin'
import { registryEntry } from './registry'

/**
 * MY CLOVER — approval-queue readers (server-only, service-role).
 *
 * Hydrates `admin_action_requests` rows with the requester/reviewer names, a human-readable action
 * summary (from the registry's describe()), and a freshly-resolved target label.
 */

export interface RequestRow {
  id: string
  requesterId: string
  requesterName: string
  actionKey: string
  capability: string
  summary: string
  targetType: string | null
  targetId: string | null
  targetLabel: string | null
  reason: string | null
  status: string
  createdAt: string
  expiresAt: string | null
  reviewerName: string | null
  reviewedAt: string | null
  decisionNote: string | null
  result: unknown
}

const nameOf = (u: { display_name?: string | null; username?: string | null; email?: string | null } | undefined) =>
  u?.display_name || u?.username || u?.email || '—'

async function hydrate(rows: any[]): Promise<RequestRow[]> {
  if (!rows.length) return []
  const db = createAdminClient()

  const userIds = new Set<string>()
  const lotteryIds = new Set<string>()
  const gameIds = new Set<string>()
  for (const r of rows) {
    if (r.requester_id) userIds.add(r.requester_id)
    if (r.reviewed_by) userIds.add(r.reviewed_by)
    if (r.target_type === 'user' && r.target_id) userIds.add(r.target_id)
    if (r.target_type === 'lottery' && r.target_id) lotteryIds.add(r.target_id)
    if (r.target_type === 'game' && r.target_id) gameIds.add(r.target_id)
  }

  const [usersR, lotsR, gamesR] = await Promise.all([
    userIds.size
      ? db.from('users').select('id, username, display_name, email').in('id', [...userIds])
      : Promise.resolve({ data: [] as any[] }),
    lotteryIds.size
      ? db.from('lotteries').select('id, title').in('id', [...lotteryIds])
      : Promise.resolve({ data: [] as any[] }),
    // A registry edit is a money control (rake, stake bounds), so the queue names the game rather than
    // making an approver open the payload to find out which one they are being asked about.
    gameIds.size
      ? db.from('games').select('id, slug').in('id', [...gameIds])
      : Promise.resolve({ data: [] as any[] }),
  ])
  const userById = new Map((usersR.data || []).map((u: any) => [u.id, u]))
  const lotById = new Map((lotsR.data || []).map((l: any) => [l.id, l]))
  const gameById = new Map((gamesR.data || []).map((g: any) => [g.id, g]))

  return rows.map((r) => {
    const entry = registryEntry(r.action_key)
    let targetLabel: string | null = null
    if (r.target_type === 'user' && r.target_id) targetLabel = nameOf(userById.get(r.target_id))
    else if (r.target_type === 'lottery' && r.target_id) targetLabel = lotById.get(r.target_id)?.title || null
    else if (r.target_type === 'game' && r.target_id) targetLabel = gameById.get(r.target_id)?.slug || null
    else if (r.target_type === 'game_match' && r.target_id) targetLabel = `match ${String(r.target_id).slice(0, 8)}`

    return {
      id: r.id,
      requesterId: r.requester_id,
      requesterName: nameOf(userById.get(r.requester_id)),
      actionKey: r.action_key,
      capability: r.capability,
      summary: entry ? entry.describe(r.payload) : r.action_key,
      targetType: r.target_type,
      targetId: r.target_id,
      targetLabel,
      reason: r.reason,
      status: r.status,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      reviewerName: r.reviewed_by ? nameOf(userById.get(r.reviewed_by)) : null,
      reviewedAt: r.reviewed_at,
      decisionNote: r.decision_note,
      result: r.result,
    }
  })
}

export async function listPendingRequests(): Promise<RequestRow[]> {
  const { data } = await createAdminClient()
    .from('admin_action_requests').select('*').eq('status', 'pending').order('created_at', { ascending: true })
  return hydrate((data || []) as any[])
}

export async function listDecidedRequests(limit = 25): Promise<RequestRow[]> {
  const { data } = await createAdminClient()
    .from('admin_action_requests').select('*').neq('status', 'pending').order('created_at', { ascending: false }).limit(limit)
  return hydrate((data || []) as any[])
}

export async function listMyRequests(userId: string, limit = 25): Promise<RequestRow[]> {
  const { data } = await createAdminClient()
    .from('admin_action_requests').select('*').eq('requester_id', userId).order('created_at', { ascending: false }).limit(limit)
  return hydrate((data || []) as any[])
}
