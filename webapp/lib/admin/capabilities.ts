/**
 * MY CLOVER — admin capability catalog (single source of truth).
 *
 * Pure data + pure helpers, importable from BOTH server and client (no server-only imports,
 * no JSX). The database (`admin_access.permissions`) only stores a map of capabilityKey → state;
 * the meaning of each key lives here.
 *
 * 3-state model:
 *   allow    → the admin performs the action immediately
 *   approval → the admin files a request a senior admin must approve; it then executes
 *   block    → hidden / denied
 *
 * `approvable:false` capabilities are 2-state (allow/block only). View capabilities are never
 * approvable. A handful of incident-response actions (ban/suspend/sessions) are intentionally
 * non-approvable too — a delayed ban defeats its purpose. `ownerOnly` capabilities can only ever
 * be held by the platform owner and are never offered when editing another admin.
 */

export type PermState = 'allow' | 'approval' | 'block'

export interface Capability {
  key: string
  label: string
  description: string
  approvable: boolean
  ownerOnly?: boolean
}

export interface Section {
  key: string
  label: string
  blurb: string
  /** capability that gates merely *seeing* the section's page(s); undefined ⇒ gate on any cap */
  viewCap?: string
  capabilities: Capability[]
}

export const SECTIONS: Section[] = [
  {
    key: 'users',
    label: 'Users',
    blurb: 'Accounts, profiles, roles, balances and moderation.',
    viewCap: 'users.view',
    capabilities: [
      { key: 'users.view', label: 'View users', description: 'Browse the user list and open any profile.', approvable: false },
      { key: 'users.edit', label: 'Edit profile & credentials', description: 'Change display name, username, email, password, avatar and send password resets.', approvable: true },
      { key: 'users.role', label: 'Change role', description: 'Promote or demote between user and creator.', approvable: true },
      { key: 'users.points', label: 'Adjust points', description: 'Add or remove loyalty points.', approvable: true },
      { key: 'users.creator_grants', label: 'Gift lottery packages', description: 'Gift a creator a plan or extra lotteries, and take unspent gifts back. Creators only.', approvable: true },
      { key: 'users.funds', label: 'Funds controls', description: 'Disable withdrawals and freeze balances.', approvable: true },
      { key: 'users.moderate', label: 'Moderate & sessions', description: 'Suspend, ban or reactivate accounts; force-logout and end sessions.', approvable: false },
      { key: 'users.message', label: 'Message users', description: 'Send a direct message and read a user’s conversations.', approvable: true },
    ],
  },
  {
    key: 'lotteries',
    label: 'Lotteries',
    blurb: 'Lottery content, visibility and on-chain lifecycle.',
    viewCap: 'lotteries.view',
    capabilities: [
      { key: 'lotteries.view', label: 'View lotteries', description: 'Browse every lottery and open its details.', approvable: false },
      { key: 'lotteries.edit', label: 'Edit lottery', description: 'Change cover image, title, description, ticket price and end date.', approvable: true },
      { key: 'lotteries.moderate', label: 'Pin & hide', description: 'Feature or hide a lottery from the public site.', approvable: true },
      { key: 'lotteries.lifecycle', label: 'Draw & cancel (on-chain)', description: 'Force the provably-fair draw + payouts, or cancel an empty lottery.', approvable: true },
      { key: 'lotteries.draw_config', label: 'Draw settings', description: 'Retune the provably-fair draw knobs (points boost, whale cap, countdown).', approvable: true },
    ],
  },
  {
    key: 'creators',
    label: 'Creators',
    blurb: 'Creator applications, onboarding, plans and policy.',
    viewCap: 'creators.view',
    capabilities: [
      { key: 'creators.view', label: 'View creators', description: 'Browse creator applications, the plan catalog, invites and subscriptions.', approvable: false },
      { key: 'creators.review', label: 'Review applications', description: 'Approve or reject creator applications — approving grants creator access.', approvable: true },
      { key: 'creators.config', label: 'Plans & policy', description: 'Edit the creator plan catalog, intake throttle and invite/application policy.', approvable: true },
    ],
  },
  {
    key: 'comments',
    label: 'Comments',
    blurb: 'Comment moderation and bans.',
    viewCap: 'comments.view',
    capabilities: [
      { key: 'comments.view', label: 'View comments', description: 'Browse comments and moderation history.', approvable: false },
      { key: 'comments.moderate', label: 'Moderate comments', description: 'Delete or restore comments and manage comment bans.', approvable: true },
    ],
  },
  {
    key: 'support',
    label: 'Support',
    blurb: 'Support tickets, the triage queue and hidden internal notes.',
    viewCap: 'support.view',
    capabilities: [
      { key: 'support.view', label: 'View tickets', description: 'Browse the support queue and open any ticket.', approvable: false },
      { key: 'support.reply', label: 'Reply & resolve', description: 'Post replies to users and change a ticket’s status.', approvable: false },
      { key: 'support.assign', label: 'Assign & triage', description: 'Assign a ticket to an admin and set its priority and category.', approvable: false },
      { key: 'support.notes', label: 'Internal notes', description: 'Write hidden admin-only notes on a ticket for other admins.', approvable: false },
      { key: 'support.categories', label: 'Manage categories', description: 'Create, rename, reorder and enable or disable support categories.', approvable: true },
    ],
  },
  {
    key: 'games',
    label: 'Games',
    blurb: 'The Games section: registry, visibility, live matches and disputed results.',
    viewCap: 'games.view',
    capabilities: [
      { key: 'games.view', label: 'View games', description: 'Browse the game registry, live matches and match history.', approvable: false },
      { key: 'games.manage', label: 'Registry & visibility', description: 'Turn the section on or off, set each game’s status, per-group visibility, stake limits and rake.', approvable: true },
      { key: 'games.moderate', label: 'Live ops', description: 'Inspect matches in progress and void a broken one (refunding both players).', approvable: true },
      // Deciding who wins a disputed staked match moves real TRX between two accounts, and the loser
      // is by definition someone who thinks they were robbed. It gets the same treatment as every
      // other money verdict here: default it to `approval` when granting, never plain `allow`.
      { key: 'games.adjudicate', label: 'Adjudicate disputes', description: 'Rule on disputed matches — award the pot to a player or void and refund. Moves real funds.', approvable: true },
    ],
  },
  {
    key: 'marketplace',
    label: 'Marketplace',
    blurb: 'Product-prize deliveries: the parcels in flight, and the disputes about them.',
    viewCap: 'marketplace.view',
    capabilities: [
      { key: 'marketplace.view', label: 'View deliveries', description: 'Browse product deliveries, their deadlines and their disputes.', approvable: false },
      { key: 'marketplace.moderate', label: 'Delivery ops', description: 'Read a dispute in full, including the evidence both sides filed.', approvable: true },
      // A delivery verdict decides where an escrowed pot goes - to the seller, to the winner as
      // compensation, or back into a re-draw. Somebody loses money whichever way it lands, and the
      // loser is by definition a person who believes they were robbed. It gets the same treatment as
      // `games.adjudicate` and every other money verdict here: it defaults to `approval` when
      // granted, so a second admin normally has to agree before it executes.
      { key: 'marketplace.adjudicate', label: 'Rule on disputes', description: 'Decide a disputed delivery - release the escrow to the seller, compensate the winner, or send the lottery back to a re-draw. Moves real funds.', approvable: true },
    ],
  },
  {
    key: 'broadcast',
    label: 'Broadcast',
    blurb: 'Platform-wide announcements and the public Telegram channel.',
    viewCap: 'broadcast.send',
    capabilities: [
      { key: 'broadcast.send', label: 'Send broadcast', description: 'Push an announcement to users’ notification feeds.', approvable: true },
      // A separate grant from broadcast.send on purpose. A feed notification reaches signed-up users
      // inside the product and can be read later; a channel post is published to thousands of outside
      // subscribers, is quoted and forwarded, and cannot be meaningfully unsent. Different blast radius,
      // different permission — and approvable, like every other action with an audience.
      { key: 'broadcast.telegram', label: 'Post to Telegram', description: 'Publish a post to the public @mycloverwin Telegram channel.', approvable: true },
    ],
  },
  {
    key: 'finance',
    label: 'Finance',
    blurb: 'Platform wallets, fees, accounting and treasury.',
    viewCap: 'finance.view',
    capabilities: [
      { key: 'finance.view', label: 'View finances', description: 'See platform wallets, fees, accounting and treasury status.', approvable: false },
      { key: 'finance.settings', label: 'Settings & sweeps', description: 'Change sweep/treasury settings and trigger wallet sweeps.', approvable: true },
      { key: 'finance.fees', label: 'Fee splits', description: 'Change what the platform, creators and winners each take — on lotteries, product lotteries, auctions, games and tournaments. Applies to entities created afterwards; never to existing ones.', approvable: true },
    ],
  },
  {
    key: 'system',
    label: 'System',
    blurb: 'Alerts, health, network and the audit trail.',
    capabilities: [
      { key: 'system.alerts', label: 'Alerts', description: 'View, acknowledge and resolve system alerts.', approvable: false },
      { key: 'system.monitoring', label: 'System health', description: 'View host and platform health monitoring.', approvable: false },
      { key: 'system.network', label: 'Network switch', description: 'Switch the platform between testnet and mainnet.', approvable: false, ownerOnly: true },
      { key: 'system.audit', label: 'Audit log', description: 'View the full admin audit trail.', approvable: false },
    ],
  },
  {
    key: 'access',
    label: 'Admin access',
    blurb: 'Who can administer the platform, and how.',
    capabilities: [
      { key: 'access.manage', label: 'Manage admins', description: 'Add, remove and set permissions for other admins.', approvable: false, ownerOnly: true },
      { key: 'access.approve', label: 'Approve requests', description: 'Review and approve or reject pending admin action requests.', approvable: false },
    ],
  },
]

/* ───────────────────────── derived lookups ───────────────────────── */

export const ALL_CAPS: Capability[] = SECTIONS.flatMap((s) => s.capabilities)
export const ALL_CAP_KEYS: string[] = ALL_CAPS.map((c) => c.key)
const BY_KEY = new Map(ALL_CAPS.map((c) => [c.key, c]))
const SECTION_OF = new Map(SECTIONS.flatMap((s) => s.capabilities.map((c) => [c.key, s])))

export const capByKey = (key: string): Capability | undefined => BY_KEY.get(key)
export const sectionOfCap = (key: string): Section | undefined => SECTION_OF.get(key)

/** A snapshot of one admin's grants — the serializable shape passed to client components. */
export interface AccessSnapshot {
  isOwner: boolean
  permissions: Record<string, PermState>
}

/** Collapse `approval` → `block` for any capability that is not approvable (defensive). */
export function normalizeState(capKey: string, state: PermState): PermState {
  const cap = BY_KEY.get(capKey)
  if (!cap) return 'block'
  if (state === 'approval' && !cap.approvable) return 'block'
  if (state !== 'allow' && state !== 'approval' && state !== 'block') return 'block'
  return state
}

/** Effective state of a capability for an admin (owner ⇒ always allow; default ⇒ block). */
export function stateOf(a: AccessSnapshot, capKey: string): PermState {
  if (a.isOwner) return 'allow'
  return normalizeState(capKey, a.permissions[capKey] ?? 'block')
}

/** Can perform now (no approval needed). */
export const can = (a: AccessSnapshot, capKey: string): boolean => stateOf(a, capKey) === 'allow'

/** Can at least initiate (allow OR approval) — used to decide nav/section visibility. */
export const canSee = (a: AccessSnapshot, capKey: string): boolean => a.isOwner || stateOf(a, capKey) !== 'block'

/** Capabilities offered when EDITING a given admin (owner-only caps hidden for non-owners). */
export function editableCapabilities(section: Section, targetIsOwner: boolean): Capability[] {
  return section.capabilities.filter((c) => targetIsOwner || !c.ownerOnly)
}

/* ───────────────────────── group presets ───────────────────────── */

export type GroupPreset = 'full' | 'view' | 'approval' | 'block' | 'custom'

export const GROUP_PRESETS: { key: Exclude<GroupPreset, 'custom'>; label: string }[] = [
  { key: 'full', label: 'Full access' },
  { key: 'view', label: 'View only' },
  { key: 'approval', label: 'Needs approval' },
  { key: 'block', label: 'No access' },
]

/** The state a preset assigns to one capability within a section. */
export function presetStateFor(section: Section, cap: Capability, preset: Exclude<GroupPreset, 'custom'>): PermState {
  switch (preset) {
    case 'full':
      return 'allow'
    case 'block':
      return 'block'
    case 'view':
      return cap.key === section.viewCap ? 'allow' : 'block'
    case 'approval':
      // approvable actions require approval; view / non-approvable caps stay usable
      return cap.approvable ? 'approval' : 'allow'
  }
}

/** Which preset (if any) the current draft matches for a section — else 'custom'. */
export function detectGroupPreset(section: Section, draft: Record<string, PermState>, targetIsOwner: boolean): GroupPreset {
  const caps = editableCapabilities(section, targetIsOwner)
  for (const preset of GROUP_PRESETS) {
    const matches = caps.every((c) => (draft[c.key] ?? 'block') === presetStateFor(section, c, preset.key))
    if (matches) return preset.key
  }
  return 'custom'
}

/* ───────────────────────── permission builders ───────────────────────── */

export function fullPermissions(): Record<string, PermState> {
  const p: Record<string, PermState> = {}
  for (const c of ALL_CAPS) if (!c.ownerOnly) p[c.key] = 'allow'
  return p
}

export function viewOnlyPermissions(): Record<string, PermState> {
  const p: Record<string, PermState> = {}
  for (const s of SECTIONS) if (s.viewCap) p[s.viewCap] = 'allow'
  return p
}

export function emptyPermissions(): Record<string, PermState> {
  return {}
}

/** Drop unknown keys, normalize states, and strip owner-only caps (never granted to a non-owner). */
export function sanitizePermissions(input: Record<string, unknown>): Record<string, PermState> {
  const out: Record<string, PermState> = {}
  for (const c of ALL_CAPS) {
    if (c.ownerOnly) continue
    const raw = input?.[c.key]
    if (raw === 'allow' || raw === 'approval' || raw === 'block') {
      const s = normalizeState(c.key, raw)
      if (s !== 'block') out[c.key] = s // store only non-default states (block is the default)
    }
  }
  return out
}

/* ───────────────────────── summaries ───────────────────────── */

/** Short human label for an admin's overall access, e.g. "Users only", "3 sections". */
export function summarizeAccess(a: AccessSnapshot): string {
  if (a.isOwner) return 'Full access · owner'

  const visible = SECTIONS.filter((s) => s.capabilities.some((c) => !c.ownerOnly && stateOf(a, c.key) !== 'block'))
  if (visible.length === 0) return 'No access'

  const everyCapAllowed = ALL_CAPS.every((c) => c.ownerOnly || stateOf(a, c.key) === 'allow')
  if (everyCapAllowed) return 'Full access'

  const anyApproval = ALL_CAPS.some((c) => stateOf(a, c.key) === 'approval')
  const base = visible.length === 1 ? `${visible[0].label} only` : `${visible.length} sections`
  return anyApproval ? `${base} · some need approval` : base
}
