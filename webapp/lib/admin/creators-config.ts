import { createAdminClient } from '@/lib/supabase/admin'

/**
 * MY CLOVER — admin read model for the Creator Access CONTROL ROOM (P6). SERVER-ONLY.
 *
 * Backs /admin/creators: the plan catalog (`creator_plans`), the tunable policy blobs in
 * `platform_settings` (creator_intake / creator_invites / creator_application), and a light monitor of
 * recent invites + subscriptions. Everything is read with the service role — the creator_* tables are
 * RLS-locked / backend-served. Writes live in the action registry (registry.ts), gated by
 * `creators.config`; the applicant review queue is the separate /admin/creator-applications page (P3).
 */

/* ── plan catalog ─────────────────────────────────────────────────────── */

export interface CreatorPlanRow {
  code: string
  name: string
  monthlyLotteryCap: number | null // null = unlimited
  priceUsdMonthly: number
  yearlyDiscountPercent: number
  sortOrder: number
  isActive: boolean
  isPurchasable: boolean
}

export async function getCreatorPlans(): Promise<CreatorPlanRow[]> {
  const { data } = await createAdminClient()
    .from('creator_plans')
    .select('code, name, monthly_lottery_cap, price_usd_monthly, yearly_discount_percent, sort_order, is_active, is_purchasable')
    .order('sort_order', { ascending: true })
  return (data || []).map((p) => ({
    code: p.code as string,
    name: p.name as string,
    monthlyLotteryCap: p.monthly_lottery_cap as number | null,
    priceUsdMonthly: Number(p.price_usd_monthly ?? 0),
    yearlyDiscountPercent: Number(p.yearly_discount_percent ?? 0),
    sortOrder: Number(p.sort_order ?? 0),
    isActive: !!p.is_active,
    isPurchasable: !!p.is_purchasable,
  }))
}

/* ── policy config (platform_settings jsonb blobs) ────────────────────── */

/** The ZIP an admin uploaded for applicants to download; null until one is uploaded. */
export interface MediaKitAsset {
  url: string
  name: string
  size: number
  updatedAt: string | null
}

export interface CreatorConfigView {
  intake: { mode: 'open' | 'paused'; weeklyApprovalCap: number; minFollowers: number }
  invites: {
    monthlyQuota: number
    establishedMinDays: number
    establishedMinLotteries: number
    paidPlatformFeePercent: number
    inviteExpiryDays: number
  }
  application: { codeTtlDays: number; mustStayPostedDays: number }
  /**
   * The automatic new-creator promo. Read at grant time by the SQL function
   * grant_creator_welcome_bonus(), so toggling it here takes effect with no redeploy. The defaults
   * below mirror that function's own fallbacks.
   */
  welcomeBonus: { enabled: boolean; extraLotteries: number; windowDays: number }
  /** `captionTemplate: ''` means /become-creator keeps using its localized default caption. */
  mediaKit: { captionTemplate: string; asset: MediaKitAsset | null }
}

/** Shared by the admin read model and the applicant-facing GET /api/creator-media-kit route. */
export function parseMediaKit(value: Record<string, unknown> | null | undefined): CreatorConfigView['mediaKit'] {
  const v = value ?? {}
  const url = (v.asset_url as string) || ''
  return {
    captionTemplate: (v.caption_template as string) || '',
    asset: url
      ? {
          url,
          name: (v.asset_name as string) || 'media-kit.zip',
          size: Number(v.asset_size ?? 0),
          updatedAt: (v.asset_updated_at as string) || null,
        }
      : null,
  }
}

export async function getCreatorConfig(): Promise<CreatorConfigView> {
  const { data } = await createAdminClient()
    .from('platform_settings')
    .select('key, value')
    .in('key', ['creator_intake', 'creator_invites', 'creator_application', 'creator_media_kit', 'creator_welcome_bonus'])
  const byKey = new Map((data || []).map((r) => [r.key as string, (r.value || {}) as Record<string, unknown>]))
  const intake = byKey.get('creator_intake') ?? {}
  const invites = byKey.get('creator_invites') ?? {}
  const application = byKey.get('creator_application') ?? {}
  const welcome = byKey.get('creator_welcome_bonus') ?? {}
  return {
    mediaKit: parseMediaKit(byKey.get('creator_media_kit')),
    welcomeBonus: {
      enabled: welcome.enabled === true, // absent ⇒ off, matching the SQL function's fallback
      extraLotteries: Number(welcome.extra_lotteries ?? 25),
      windowDays: Number(welcome.window_days ?? 30),
    },
    intake: {
      mode: intake.mode === 'paused' ? 'paused' : 'open',
      weeklyApprovalCap: Number(intake.weekly_approval_cap ?? 50),
      minFollowers: Number(intake.min_followers ?? 50000),
    },
    invites: {
      monthlyQuota: Number(invites.monthly_quota ?? 5),
      establishedMinDays: Number(invites.established_min_days ?? 7),
      establishedMinLotteries: Number(invites.established_min_lotteries ?? 1),
      paidPlatformFeePercent: Number(invites.paid_platform_fee_percent ?? 0),
      inviteExpiryDays: Number(invites.invite_expiry_days ?? 7),
    },
    application: {
      codeTtlDays: Number(application.code_ttl_days ?? 14),
      mustStayPostedDays: Number(application.must_stay_posted_days ?? 7),
    },
  }
}

/* ── monitor (recent invites + subscriptions + headline counts) ────────── */

export interface InviteMonitorRow {
  id: string
  inviterName: string | null
  inviteeName: string | null
  inviteeEmail: string
  mode: 'free' | 'paid'
  status: string
  priceSun: number | null
  createdAt: string
}

export interface SubMonitorRow {
  id: string
  userName: string | null
  planCode: string
  status: string
  billingPeriod: string
  priceSun: number
  startedAt: string | null
  expiresAt: string | null
}

export interface CreatorMonitorView {
  counts: { creators: number; activeSubs: number; pendingInvites: number; submittedApps: number }
  invites: InviteMonitorRow[]
  subscriptions: SubMonitorRow[]
}

export async function getCreatorMonitor(): Promise<CreatorMonitorView> {
  const db = createAdminClient()
  const nowIso = new Date().toISOString()

  const [invRes, subRes, creatorsC, activeC, pendingC, appsC] = await Promise.all([
    db.from('creator_invitations').select('id, inviter_id, invitee_id, invitee_email, mode, status, price_sun, created_at').order('created_at', { ascending: false }).limit(20),
    db.from('creator_subscriptions').select('id, user_id, plan_code, status, billing_period, price_sun, started_at, expires_at, created_at').order('created_at', { ascending: false }).limit(20),
    db.from('users').select('id', { count: 'exact', head: true }).eq('role', 'creator'),
    db.from('creator_subscriptions').select('id', { count: 'exact', head: true }).eq('status', 'active').gt('expires_at', nowIso),
    db.from('creator_invitations').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    db.from('creator_applications').select('id', { count: 'exact', head: true }).eq('status', 'submitted'),
  ])

  const invites = (invRes.data || []) as Record<string, unknown>[]
  const subs = (subRes.data || []) as Record<string, unknown>[]

  // batch-hydrate usernames for every user referenced by an invite or subscription
  const ids = Array.from(new Set([
    ...invites.flatMap((i) => [i.inviter_id, i.invitee_id]),
    ...subs.map((s) => s.user_id),
  ].filter(Boolean) as string[]))
  const nameById = new Map<string, string>()
  if (ids.length > 0) {
    const { data: users } = await db.from('users').select('id, username, display_name').in('id', ids)
    for (const u of (users || []) as Record<string, unknown>[]) {
      nameById.set(u.id as string, ((u.username as string) || (u.display_name as string) || '') || '')
    }
  }
  const nameOf = (id: unknown) => (id ? nameById.get(id as string) || null : null)

  return {
    counts: {
      creators: creatorsC.count ?? 0,
      activeSubs: activeC.count ?? 0,
      pendingInvites: pendingC.count ?? 0,
      submittedApps: appsC.count ?? 0,
    },
    invites: invites.map((i) => ({
      id: i.id as string,
      inviterName: nameOf(i.inviter_id),
      inviteeName: nameOf(i.invitee_id),
      inviteeEmail: (i.invitee_email as string) ?? '',
      mode: (i.mode as 'free' | 'paid') ?? 'free',
      status: (i.status as string) ?? '',
      priceSun: i.price_sun != null ? Number(i.price_sun) : null,
      createdAt: i.created_at as string,
    })),
    subscriptions: subs.map((s) => ({
      id: s.id as string,
      userName: nameOf(s.user_id),
      planCode: (s.plan_code as string) ?? '',
      status: (s.status as string) ?? '',
      billingPeriod: (s.billing_period as string) ?? '',
      priceSun: Number(s.price_sun ?? 0),
      startedAt: (s.started_at as string) ?? null,
      expiresAt: (s.expires_at as string) ?? null,
    })),
  }
}
