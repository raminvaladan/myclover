import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — admin read model for a single user's CREATOR LOTTERY QUOTA. SERVER-ONLY.
 *
 * Backs the "Lottery package" tool on /admin/users/[id]. Mirrors what the .NET
 * SubscriptionService computes for the creator themselves, so the panel and the publish gate can
 * never disagree:
 *
 *   cap    = the active creator_subscriptions plan's monthly_lottery_cap, else the free `starter`
 *            tier. NULL = unlimited. Resets each calendar month.
 *   bonus  = live creator_lottery_grants rows (admin gift or the automatic welcome bonus). Spent
 *            only after the cap is used up.
 *
 * Writes live in the action registry (registry.ts), gated by `users.creator_grants`. Everything is
 * read with the service role — the creator_* tables are RLS-locked to no_client_access.
 */

export interface CreatorGrantRow {
  id: string
  extra: number
  used: number
  remaining: number
  source: 'admin_manual' | 'welcome_bonus'
  note: string | null
  grantedByName: string | null
  expiresAt: string
  revokedAt: string | null
  createdAt: string
  /** live = still spendable right now; the rest are shown as history. */
  status: 'live' | 'spent' | 'expired' | 'revoked'
}

export interface CreatorQuotaView {
  isCreator: boolean
  /** Effective plan for THIS month — the active subscription's, else the free base tier. */
  planCode: string
  planName: string
  /** null = unlimited (the plan cap, before any bonus). */
  monthlyCap: number | null
  usedThisMonth: number
  /** Sum of the remaining units across live grants. */
  bonusRemaining: number
  /** null when the plan is unlimited. */
  remainingTotal: number | null
  activeSub: { planCode: string; planName: string; billingPeriod: string; expiresAt: string } | null
  grants: CreatorGrantRow[]
}

function grantStatus(g: { used: number; extra: number; revokedAt: string | null; expiresAt: string }, now: number): CreatorGrantRow['status'] {
  if (g.revokedAt) return 'revoked'
  if (g.used >= g.extra) return 'spent'
  if (new Date(g.expiresAt).getTime() <= now) return 'expired'
  return 'live'
}

export async function getUserCreatorQuota(userId: string): Promise<CreatorQuotaView> {
  const db = createAdminClient()
  const nowIso = new Date().toISOString()
  const now = Date.now()

  const [userR, subR, plansR, grantsR, countR] = await Promise.all([
    db.from('users').select('role').eq('id', userId).maybeSingle(),
    db.from('creator_subscriptions')
      .select('plan_code, billing_period, expires_at')
      .eq('user_id', userId).eq('status', 'active').gt('expires_at', nowIso)
      .order('expires_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('creator_plans').select('code, name, monthly_lottery_cap'),
    db.from('creator_lottery_grants')
      .select('id, extra_lotteries, used_lotteries, source, note, granted_by, expires_at, revoked_at, created_at')
      .eq('user_id', userId).order('created_at', { ascending: false }).limit(25),
    // the same month-to-date count the publish gate uses (cancelled lotteries don't count)
    db.rpc('lottery_count_this_month', { p_user_id: userId }),
  ])

  const role = (userR.data?.role as string) || 'user'
  const isCreator = role === 'creator' || role === 'admin'

  const planByCode = new Map(
    ((plansR.data || []) as Record<string, unknown>[]).map((p) => [
      p.code as string,
      { name: p.name as string, cap: p.monthly_lottery_cap == null ? null : Number(p.monthly_lottery_cap) },
    ]),
  )

  const sub = subR.data as { plan_code: string; billing_period: string; expires_at: string } | null
  const planCode = sub?.plan_code || 'starter'
  const plan = planByCode.get(planCode)
  const monthlyCap = plan ? plan.cap : null

  const rawGrants = (grantsR.data || []) as Record<string, unknown>[]

  // batch-hydrate the granting admin's handle; the welcome bonus has none (granted by the system)
  const adminIds = Array.from(new Set(rawGrants.map((g) => g.granted_by).filter(Boolean) as string[]))
  const nameById = new Map<string, string>()
  if (adminIds.length > 0) {
    const { data: admins } = await db.from('users').select('id, username, display_name').in('id', adminIds)
    for (const a of (admins || []) as Record<string, unknown>[]) {
      nameById.set(a.id as string, ((a.username as string) || (a.display_name as string) || '') || '')
    }
  }

  const grants: CreatorGrantRow[] = rawGrants.map((g) => {
    const extra = Number(g.extra_lotteries ?? 0)
    const used = Number(g.used_lotteries ?? 0)
    const row = {
      id: g.id as string,
      extra,
      used,
      remaining: Math.max(0, extra - used),
      source: (g.source as CreatorGrantRow['source']) ?? 'admin_manual',
      note: (g.note as string) ?? null,
      grantedByName: g.granted_by ? nameById.get(g.granted_by as string) || null : null,
      expiresAt: g.expires_at as string,
      revokedAt: (g.revoked_at as string) ?? null,
      createdAt: g.created_at as string,
    }
    return { ...row, status: grantStatus(row, now) }
  })

  const bonusRemaining = grants
    .filter((g) => g.status === 'live')
    .reduce((s, g) => s + g.remaining, 0)

  const usedThisMonth = Number(countR.data ?? 0)

  return {
    isCreator,
    planCode,
    planName: plan?.name || planCode,
    monthlyCap,
    usedThisMonth,
    bonusRemaining,
    remainingTotal: monthlyCap == null ? null : Math.max(0, monthlyCap - usedThisMonth) + bonusRemaining,
    activeSub: sub
      ? {
          planCode: sub.plan_code,
          planName: planByCode.get(sub.plan_code)?.name || sub.plan_code,
          billingPeriod: sub.billing_period,
          expiresAt: sub.expires_at,
        }
      : null,
    grants,
  }
}
