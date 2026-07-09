import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — admin read model for Creator Access, Path 1 (creator applications). SERVER-ONLY.
 *
 * Backs /admin/creator-applications. Reads `creator_applications` with the service role (the table
 * is RLS-locked / backend-served) and joins the applicant (and reviewer) by a batched id lookup —
 * robust against FK-embed naming. The approve/reject actions + the role grant live in the admin
 * action registry (registry.ts), gated by the `creators.review` capability.
 */

export interface CreatorApplicationRow {
  id: string
  status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'cancelled'
  socialPlatform: string | null
  socialHandle: string | null
  socialUrl: string | null
  followerCount: number | null
  avgParticipation: string | null
  postUrl: string | null
  screenshotUrl: string | null
  description: string | null
  uniqueCode: string
  rejectReason: string | null
  submittedAt: string | null
  reviewedAt: string | null
  createdAt: string
  // applicant
  userId: string
  username: string | null
  displayName: string | null
  email: string | null
  avatarUrl: string | null
  userRole: string | null
  userJoinedAt: string | null
  // reviewer (decided only)
  reviewerName: string | null
}

interface AppRecord {
  id: string
  status: CreatorApplicationRow['status']
  social_platform: string | null
  social_handle: string | null
  social_url: string | null
  follower_count: number | null
  avg_participation: string | null
  post_url: string | null
  screenshot_url: string | null
  description: string | null
  unique_code: string
  reject_reason: string | null
  submitted_at: string | null
  reviewed_at: string | null
  reviewed_by: string | null
  created_at: string
  user_id: string
}

async function hydrate(apps: AppRecord[]): Promise<CreatorApplicationRow[]> {
  if (apps.length === 0) return []
  const db = createAdminClient()
  const ids = Array.from(new Set([
    ...apps.map((a) => a.user_id),
    ...apps.map((a) => a.reviewed_by).filter(Boolean) as string[],
  ]))
  const { data: users } = await db
    .from('users')
    .select('id, username, display_name, email, avatar_url, role, created_at')
    .in('id', ids)
  const byId = new Map((users || []).map((u) => [u.id, u as Record<string, unknown>]))

  return apps.map((a) => {
    const u = byId.get(a.user_id)
    const rv = a.reviewed_by ? byId.get(a.reviewed_by) : null
    return {
      id: a.id,
      status: a.status,
      socialPlatform: a.social_platform,
      socialHandle: a.social_handle,
      socialUrl: a.social_url,
      followerCount: a.follower_count,
      avgParticipation: a.avg_participation,
      postUrl: a.post_url,
      screenshotUrl: a.screenshot_url,
      description: a.description,
      uniqueCode: a.unique_code,
      rejectReason: a.reject_reason,
      submittedAt: a.submitted_at,
      reviewedAt: a.reviewed_at,
      createdAt: a.created_at,
      userId: a.user_id,
      username: (u?.username as string) ?? null,
      displayName: (u?.display_name as string) ?? null,
      email: (u?.email as string) ?? null,
      avatarUrl: (u?.avatar_url as string) ?? null,
      userRole: (u?.role as string) ?? null,
      userJoinedAt: (u?.created_at as string) ?? null,
      reviewerName: rv ? ((rv.display_name as string) || (rv.username as string) || 'admin') : null,
    }
  })
}

/** Applications waiting for review (submitted), oldest first. */
export async function listPendingApplications(): Promise<CreatorApplicationRow[]> {
  const { data } = await createAdminClient()
    .from('creator_applications')
    .select('*')
    .eq('status', 'submitted')
    .order('submitted_at', { ascending: true })
  return hydrate((data || []) as AppRecord[])
}

/** Recently decided applications (approved / rejected / cancelled), newest first. */
export async function listDecidedApplications(limit = 25): Promise<CreatorApplicationRow[]> {
  const { data } = await createAdminClient()
    .from('creator_applications')
    .select('*')
    .in('status', ['approved', 'rejected', 'cancelled'])
    .order('reviewed_at', { ascending: false, nullsFirst: false })
    .order('updated_at', { ascending: false })
    .limit(limit)
  return hydrate((data || []) as AppRecord[])
}
