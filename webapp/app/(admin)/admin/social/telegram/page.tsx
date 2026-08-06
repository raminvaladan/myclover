import { redirect } from 'next/navigation'
import { getAdminContext } from '@/lib/admin/guard'
import { canSee, stateOf } from '@/lib/admin/capabilities'
import { getTelegramStatus } from '@/lib/admin/telegram'
import { createAdminClient } from '@/lib/supabase/admin'
import { fmtDateTime, num } from '../../ui'
import TelegramComposer from './TelegramComposer'

export const dynamic = 'force-dynamic'

/** One published post, read back from the audit trail — the only record of what actually went out. */
interface SentPost {
  id: string
  when: string
  text: string
  hasImage: boolean
  silent: boolean
  url: string | null
}

/**
 * There is no "posts" table and there should not be one: the channel is the system of record for its own
 * content, and a second copy would drift the moment anyone edited or deleted a post in Telegram. The audit
 * row is the thing worth keeping — WHO published WHAT, at a time, from here.
 */
async function listSentPosts(): Promise<SentPost[]> {
  const { data } = await createAdminClient()
    .from('audit_logs')
    .select('id, created_at, metadata')
    .eq('action', 'telegram.post')
    .order('created_at', { ascending: false })
    .limit(20)

  return (data || []).map((r) => {
    const m = (r.metadata || {}) as Record<string, unknown>
    return {
      id: r.id as string,
      when: r.created_at as string,
      text: String(m.text ?? ''),
      hasImage: !!m.hasImage,
      silent: !!m.silent,
      url: (m.url as string) || null,
    }
  })
}

export default async function AdminTelegramPage() {
  // canSee, not requireCapability: an admin whose grant is `approval` must be able to reach the composer
  // and submit a draft — that IS their half of the approval flow. requireCapability demands `allow` and
  // would redirect them away from the only page that can queue the request.
  const { access } = await getAdminContext()
  if (!canSee(access, 'broadcast.telegram')) redirect('/admin')

  const [status, sent] = await Promise.all([getTelegramStatus(), listSentPosts()])

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Telegram channel</h1>
          <p>Publish to the public channel. A post here cannot be unsent.</p>
        </div>
      </header>

      {/* Connection panel — the health check, performed by reading the channel rather than posting to it. */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Connection</h3>
          <span className={`adm-pill ${status.ready ? 'active' : 'failed'}`}>
            {status.ready ? 'ready' : status.configured ? 'not ready' : 'not configured'}
          </span>
        </div>

        {status.error && <div className={status.ready ? 'adm-warn' : 'adm-err'}>{status.error}</div>}

        {status.ready && (
          <div className="adm-kpis">
            <div className="adm-kpi">
              <div className="adm-kpi-label">Channel</div>
              <div className="adm-kpi-val" style={{ fontSize: 18 }}>{status.channelTitle || '—'}</div>
              <div className="adm-kpi-sub">
                {status.channelUrl
                  ? <a href={status.channelUrl} target="_blank" rel="noreferrer">@{status.channelUsername}</a>
                  : 'private channel'}
              </div>
            </div>
            <div className="adm-kpi">
              <div className="adm-kpi-label">Subscribers</div>
              <div className="adm-kpi-val">{status.memberCount != null ? num(status.memberCount) : '—'}</div>
              <div className="adm-kpi-sub">people who receive every post</div>
            </div>
            <div className="adm-kpi">
              <div className="adm-kpi-label">Bot</div>
              <div className="adm-kpi-val" style={{ fontSize: 18 }}>@{status.botUsername}</div>
              <div className="adm-kpi-sub">{status.botStatus}</div>
            </div>
            <div className="adm-kpi">
              <div className="adm-kpi-label">Rights</div>
              <div className="adm-kpi-val" style={{ fontSize: 18 }}>
                {[status.canPostMessages && 'post', status.canEditMessages && 'edit', status.canDeleteMessages && 'delete']
                  .filter(Boolean).join(' · ') || 'none'}
              </div>
              <div className="adm-kpi-sub">what the bot may do in the channel</div>
            </div>
          </div>
        )}

        <p className="adm-fieldhint">
          Checked by reading the channel — <code>getMe</code>, <code>getChat</code>, <code>getChatMemberCount</code>,{' '}
          <code>getChatMember</code>. Opening this page publishes nothing.
        </p>
      </div>

      <TelegramComposer
        ready={status.ready}
        memberCount={status.memberCount}
        channelTitle={status.channelTitle}
        needsApproval={stateOf(access, 'broadcast.telegram') === 'approval'}
      />

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Published from here</h3><span>{num(sent.length)}</span></div>
        {sent.length === 0 ? (
          <div className="adm-empty">Nothing published from the panel yet 📣</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Post</th><th>Type</th><th>When</th><th></th></tr>
            </thead>
            <tbody>
              {sent.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="adm-ucell-sub" style={{ maxWidth: 480, whiteSpace: 'pre-wrap' }}>
                      {p.text.length > 200 ? `${p.text.slice(0, 200)}…` : p.text}
                    </div>
                  </td>
                  <td className="muted">{[p.hasImage ? 'photo' : 'text', p.silent && 'silent'].filter(Boolean).join(' · ')}</td>
                  <td className="muted">{fmtDateTime(p.when)}</td>
                  <td>{p.url && <a href={p.url} target="_blank" rel="noreferrer">open ↗</a>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-fieldhint">
          Read back from the audit trail. Posts made directly in Telegram, and later edits or deletions made
          there, do not appear here — the channel is the record of its own content.
        </p>
      </div>
    </>
  )
}
