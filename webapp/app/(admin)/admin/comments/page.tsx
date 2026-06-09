import Link from 'next/link'
import { num, Kpi } from '../ui'
import {
  listComments, getCommentModeration, listCommentBans, getCommentStats,
  type CommentFilter, type CommentSort,
} from '@/lib/admin/comments'
import CommentsModeration from './CommentsModeration'
import CommentBans from './CommentBans'
import CommentsToolbar from './CommentsToolbar'
import CommentsTable from './CommentsTable'
import { requireCapability } from '@/lib/admin/guard'

export const dynamic = 'force-dynamic'

const I = {
  chat: <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></>,
  trash: <><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>,
  mute: <><path d="M11 5 6 9H2v6h4l5 4V5Z" /><line x1="23" y1="9" x2="17" y2="15" /><line x1="17" y1="9" x2="23" y2="15" /></>,
}
const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)

export default async function AdminCommentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  await requireCapability('comments.view')
  const sp = await searchParams
  const page = Math.max(1, Number(sp.page || 1) || 1)

  const [stats, rules, bans, list] = await Promise.all([
    getCommentStats(),
    getCommentModeration(),
    listCommentBans(),
    listComments({
      search: sp.q || '',
      filter: (sp.filter as CommentFilter) || 'all',
      sort: (sp.sort as CommentSort) || 'recent',
      page,
    }),
  ])

  const { rows, total, perPage, counts } = list
  const pages = Math.max(1, Math.ceil(total / perPage))
  const fromN = total === 0 ? 0 : (page - 1) * perPage + 1
  const toN = Math.min(page * perPage, total)
  const qs = (p: number) => {
    const u = new URLSearchParams()
    if (sp.q) u.set('q', sp.q)
    if (sp.filter && sp.filter !== 'all') u.set('filter', sp.filter)
    if (sp.sort && sp.sort !== 'recent') u.set('sort', sp.sort)
    u.set('page', String(p))
    return `?${u.toString()}`
  }

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Comments</h1>
          <p>Moderate lottery comments, mute abusers, and filter spam.</p>
        </div>
      </header>

      <div className="adm-kpis">
        <Kpi label="Total comments" value={num(stats.total)} icon={<Svg>{I.chat}</Svg>} />
        <Kpi label="Visible" value={num(stats.visible)} icon={<Svg>{I.eye}</Svg>} />
        <Kpi label="Deleted" value={num(stats.deleted)} icon={<Svg>{I.trash}</Svg>} />
        <Kpi label="Muted users" value={num(stats.bannedUsers)} icon={<Svg>{I.mute}</Svg>} gold />
      </div>

      <CommentsModeration
        initial={{
          blockLinks: rules.block_links,
          blockedDomains: rules.blocked_domains,
          blockedWords: rules.blocked_words,
        }}
      />

      <CommentBans bans={bans} />

      <CommentsToolbar counts={counts} />

      <CommentsTable rows={rows} />

      {total > perPage && (
        <div className="adm-pager">
          <span className="muted">{fromN}–{toN} of {num(total)}</span>
          <div className="adm-pager-btns">
            {page > 1
              ? <Link href={qs(page - 1)} className="adm-pgbtn">← Prev</Link>
              : <span className="adm-pgbtn disabled">← Prev</span>}
            <span className="adm-pgnow">{page} / {pages}</span>
            {page < pages
              ? <Link href={qs(page + 1)} className="adm-pgbtn">Next →</Link>
              : <span className="adm-pgbtn disabled">Next →</span>}
          </div>
        </div>
      )}
    </>
  )
}
