import { createAdminClient } from '@/lib/supabase/admin'
import { pickI18n, type SupportStatus, type SupportPriority } from '@/lib/support'

/**
 * MY CLOVER — admin support data layer (server-only, service role → bypasses RLS).
 *
 * Reads for the /admin/support queue + ticket detail + category manager. All display shaping
 * (names, localized category, grouping) happens here so the pages/clients stay thin.
 */

const PER_PAGE = 20
const ACTIVE_STATUSES: SupportStatus[] = ['open', 'in_progress', 'waiting_user']

type UserLite = { id: string; display_name: string | null; username: string | null; avatar_url?: string | null } | null
const nameOf = (u: UserLite) => (u?.display_name || u?.username || 'Unknown')

export interface AdminTicketRow {
  id: string
  ticketNumber: number
  subject: string
  status: SupportStatus
  priority: SupportPriority
  userPriority: SupportPriority
  categoryName: string | null
  reporter: { id: string; name: string; username: string | null; avatarUrl: string | null }
  assignee: { id: string; name: string } | null
  lastMessageAt: string
  lastMessageBy: 'user' | 'admin' | null
  awaitingReply: boolean
  createdAt: string
}

export type StatusFilter = 'active' | SupportStatus | 'all'
export type AssigneeFilter = 'all' | 'mine' | 'unassigned'

export interface ListTicketParams {
  status?: StatusFilter
  priority?: SupportPriority | 'all'
  assignee?: AssigneeFilter
  categoryId?: string | 'all'
  q?: string
  page?: number
  viewerId: string
}

export async function listTickets(p: ListTicketParams): Promise<{
  rows: AdminTicketRow[]; total: number; perPage: number; page: number
  counts: Record<string, number>
}> {
  const db = createAdminClient()
  const page = Math.max(1, p.page || 1)
  const status = p.status || 'active'
  const locale = 'en' // admin UI is English

  let q = db
    .from('support_tickets')
    .select(
      `id, ticket_number, subject, status, priority, user_priority, assigned_to,
       last_message_at, last_message_by, created_at,
       reporter:users!support_tickets_user_id_fkey(id, display_name, username, avatar_url),
       assignee:users!support_tickets_assigned_to_fkey(id, display_name, username),
       category:support_categories!support_tickets_category_id_fkey(id, slug, name_i18n)`,
      { count: 'exact' },
    )

  if (status === 'active') q = q.in('status', ACTIVE_STATUSES)
  else if (status !== 'all') q = q.eq('status', status)
  if (p.priority && p.priority !== 'all') q = q.eq('priority', p.priority)
  if (p.assignee === 'mine') q = q.eq('assigned_to', p.viewerId)
  else if (p.assignee === 'unassigned') q = q.is('assigned_to', null)
  if (p.categoryId && p.categoryId !== 'all') q = q.eq('category_id', p.categoryId)
  if (p.q) {
    const safe = p.q.replace(/[^\w\s@.-]/g, '').trim().slice(0, 60)
    if (safe) {
      const asNum = /^\d+$/.test(safe) ? safe : null
      q = asNum ? q.or(`subject.ilike.%${safe}%,ticket_number.eq.${asNum}`) : q.ilike('subject', `%${safe}%`)
    }
  }

  const from = (page - 1) * PER_PAGE
  q = q.order('last_message_at', { ascending: false }).range(from, from + PER_PAGE - 1)

  const { data, count } = await q
  const rows: AdminTicketRow[] = ((data as unknown as Record<string, unknown>[]) || []).map((r) => {
    const reporter = r.reporter as UserLite
    const assignee = r.assignee as UserLite
    const category = r.category as { slug: string; name_i18n: Record<string, string> } | null
    const st = r.status as SupportStatus
    return {
      id: r.id as string,
      ticketNumber: r.ticket_number as number,
      subject: r.subject as string,
      status: st,
      priority: r.priority as SupportPriority,
      userPriority: r.user_priority as SupportPriority,
      categoryName: category ? pickI18n(category.name_i18n, locale, category.slug) : null,
      reporter: { id: reporter?.id || '', name: nameOf(reporter), username: reporter?.username || null, avatarUrl: reporter?.avatar_url || null },
      assignee: assignee ? { id: assignee.id, name: nameOf(assignee) } : null,
      lastMessageAt: r.last_message_at as string,
      lastMessageBy: (r.last_message_by as 'user' | 'admin' | null) ?? null,
      awaitingReply: r.last_message_by === 'user' && !['resolved', 'closed'].includes(st),
      createdAt: r.created_at as string,
    }
  })

  // status counts for the filter chips (unfiltered; capped read is fine at support scale)
  const { data: allStatuses } = await db.from('support_tickets').select('status')
  const counts: Record<string, number> = { all: 0, active: 0, open: 0, in_progress: 0, waiting_user: 0, resolved: 0, closed: 0 }
  for (const row of (allStatuses as { status: SupportStatus }[]) || []) {
    counts.all++
    counts[row.status] = (counts[row.status] || 0) + 1
    if (ACTIVE_STATUSES.includes(row.status)) counts.active++
  }

  return { rows, total: count || 0, perPage: PER_PAGE, page, counts }
}

export interface AdminTicketMessage {
  id: string; authorRole: 'user' | 'admin'; body: string; createdAt: string
  author: { id: string; name: string; avatarUrl: string | null } | null
  attachments: { id: string; fileName: string; mimeType: string; sizeBytes: number; kind: string }[]
}
export interface AdminInternalNote {
  id: string; body: string; createdAt: string
  author: { id: string; name: string } | null
  attachments: { id: string; fileName: string; mimeType: string; sizeBytes: number; kind: string }[]
}
export interface AdminTicketDetail {
  id: string; ticketNumber: number; subject: string
  status: SupportStatus; priority: SupportPriority; userPriority: SupportPriority
  categoryId: string | null; categoryName: string | null
  reporter: { id: string; name: string; username: string | null; email: string | null; avatarUrl: string | null }
  assignee: { id: string; name: string } | null
  createdAt: string; firstResponseAt: string | null; resolvedAt: string | null; closedAt: string | null
  messages: AdminTicketMessage[]
  notes: AdminInternalNote[]
}

export async function getTicketDetail(id: string): Promise<AdminTicketDetail | null> {
  const db = createAdminClient()
  const { data: t } = await db
    .from('support_tickets')
    .select(
      `id, ticket_number, subject, status, priority, user_priority, category_id,
       created_at, first_response_at, resolved_at, closed_at,
       reporter:users!support_tickets_user_id_fkey(id, display_name, username, email, avatar_url),
       assignee:users!support_tickets_assigned_to_fkey(id, display_name, username),
       category:support_categories!support_tickets_category_id_fkey(id, slug, name_i18n)`,
    )
    .eq('id', id)
    .maybeSingle()
  if (!t) return null
  const row = t as unknown as Record<string, unknown>

  const [{ data: msgs }, { data: notes }, { data: atts }] = await Promise.all([
    db.from('support_messages')
      .select('id, author_role, body, created_at, author:users!support_messages_author_id_fkey(id, display_name, username, avatar_url)')
      .eq('ticket_id', id).order('created_at', { ascending: true }),
    db.from('support_internal_notes')
      .select('id, body, created_at, author:users!support_internal_notes_author_id_fkey(id, display_name, username)')
      .eq('ticket_id', id).order('created_at', { ascending: true }),
    db.from('support_attachments')
      .select('id, message_id, note_id, file_name, mime_type, size_bytes, kind')
      .eq('ticket_id', id).order('created_at', { ascending: true }),
  ])

  const attList = (atts as { id: string; message_id: string | null; note_id: string | null; file_name: string; mime_type: string; size_bytes: number; kind: string }[]) || []
  const attsFor = (opts: { messageId?: string; noteId?: string }) =>
    attList
      .filter((a) => (opts.messageId ? a.message_id === opts.messageId : a.note_id === opts.noteId))
      .map((a) => ({ id: a.id, fileName: a.file_name, mimeType: a.mime_type, sizeBytes: a.size_bytes, kind: a.kind }))

  const reporter = row.reporter as (UserLite & { email?: string | null })
  const assignee = row.assignee as UserLite
  const category = row.category as { slug: string; name_i18n: Record<string, string> } | null

  return {
    id: row.id as string,
    ticketNumber: row.ticket_number as number,
    subject: row.subject as string,
    status: row.status as SupportStatus,
    priority: row.priority as SupportPriority,
    userPriority: row.user_priority as SupportPriority,
    categoryId: (row.category_id as string) ?? null,
    categoryName: category ? pickI18n(category.name_i18n, 'en', category.slug) : null,
    reporter: {
      id: reporter?.id || '', name: nameOf(reporter), username: reporter?.username || null,
      email: reporter?.email || null, avatarUrl: reporter?.avatar_url || null,
    },
    assignee: assignee ? { id: assignee.id, name: nameOf(assignee) } : null,
    createdAt: row.created_at as string,
    firstResponseAt: (row.first_response_at as string) ?? null,
    resolvedAt: (row.resolved_at as string) ?? null,
    closedAt: (row.closed_at as string) ?? null,
    messages: ((msgs as unknown as Record<string, unknown>[]) || []).map((m) => {
      const author = m.author as UserLite
      return {
        id: m.id as string,
        authorRole: m.author_role as 'user' | 'admin',
        body: m.body as string,
        createdAt: m.created_at as string,
        author: author ? { id: author.id, name: nameOf(author), avatarUrl: author.avatar_url || null } : null,
        attachments: attsFor({ messageId: m.id as string }),
      }
    }),
    notes: ((notes as unknown as Record<string, unknown>[]) || []).map((n) => {
      const author = n.author as UserLite
      return {
        id: n.id as string,
        body: n.body as string,
        createdAt: n.created_at as string,
        author: author ? { id: author.id, name: nameOf(author) } : null,
        attachments: attsFor({ noteId: n.id as string }),
      }
    }),
  }
}

export interface AdminCategory {
  id: string; slug: string; name: string; description: string
  icon: string | null; sortOrder: number; isActive: boolean; ticketCount: number
}

export async function listSupportCategoriesAdmin(): Promise<AdminCategory[]> {
  const db = createAdminClient()
  const [{ data: cats }, { data: tks }] = await Promise.all([
    db.from('support_categories').select('id, slug, name_i18n, description_i18n, icon, sort_order, is_active').order('sort_order', { ascending: true }),
    db.from('support_tickets').select('category_id'),
  ])
  const countByCat = new Map<string, number>()
  for (const t of (tks as { category_id: string | null }[]) || []) {
    if (t.category_id) countByCat.set(t.category_id, (countByCat.get(t.category_id) || 0) + 1)
  }
  return ((cats as unknown as Record<string, unknown>[]) || []).map((c) => ({
    id: c.id as string,
    slug: c.slug as string,
    name: pickI18n(c.name_i18n as Record<string, string>, 'en', c.slug as string),
    description: pickI18n(c.description_i18n as Record<string, string>, 'en'),
    icon: (c.icon as string) ?? null,
    sortOrder: c.sort_order as number,
    isActive: c.is_active as boolean,
    ticketCount: countByCat.get(c.id as string) || 0,
  }))
}

/** Admins available as ticket assignees. */
export async function listAdmins(): Promise<{ id: string; name: string }[]> {
  const db = createAdminClient()
  const { data } = await db.from('users').select('id, display_name, username').eq('role', 'admin').order('display_name', { ascending: true })
  return ((data as UserLite[]) || []).map((u) => ({ id: u!.id, name: nameOf(u) }))
}
