'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { TelegramGroupsSnapshot } from '@/lib/admin/social-types'
import { adminSocialSetPolling, adminSocialSetGroupCleanup, adminSocialSetGroupBotGuard } from '@/lib/admin/social-actions'
import { fmtDateTime } from '../../ui'

export default function GroupsClient({
  snapshot, canEdit,
}: {
  snapshot: TelegramGroupsSnapshot
  canEdit: boolean
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, okMsg: string) => {
    setErr(null); setOk(null); setBusy(true)
    try {
      const r = await fn()
      if (!r.ok) { setErr(r.error || 'Failed'); return }
      setOk(okMsg)
      router.refresh()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed')
    } finally { setBusy(false) }
  }

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Groups</h1>
          <p>Groups the bot administers, and whether it clears their join and leave notices.</p>
        </div>
      </header>

      {err && <div className="adm-err adm-mb">{err}</div>}
      {ok && <div className="adm-ok adm-mb">{ok}</div>}

      {/* ── the master switch ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Receiving from Telegram</h3>
          <span className={`adm-pill ${snapshot.pollingEnabled ? 'active' : 'draft'}`}>
            {snapshot.pollingEnabled ? 'listening' : 'off'}
          </span>
        </div>

        {snapshot.blockedReason && <div className="adm-warn">{snapshot.blockedReason}</div>}

        <div className="adm-toggle-row">
          <div className="adm-toggle-txt">
            <b>Let the bot read updates</b>
            <span>
              The worker asks Telegram for updates and clears the notices below. Nothing on this page
              works while this is off.
            </span>
          </div>
          <button type="button" className="adm-switch"
            data-on={snapshot.pollingEnabled} aria-pressed={snapshot.pollingEnabled}
            disabled={!canEdit || busy}
            onClick={() => run(() => adminSocialSetPolling(!snapshot.pollingEnabled),
              snapshot.pollingEnabled ? 'The bot has stopped listening.' : 'The bot is listening.')} />
        </div>

        <p className="adm-fieldhint">
          The worker <b>asks</b> Telegram for updates — Telegram is never given a way to call us. Nothing
          new listens on the server, so this changes what the platform reads, not what can reach it.
          <br /><br />
          <b>What it can read is narrow, in three independent ways:</b> the bot&apos;s privacy mode is on,
          so Telegram does not send it members&apos; ordinary messages; it asks only for service messages
          and its own membership changes; and the code has no field for message text, so it could not
          store a conversation even if the first two were changed.
        </p>
      </div>

      {/* ── the groups ── */}
      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Groups</h3><span>{snapshot.groups.length}</span></div>

        {snapshot.groups.length === 0 ? (
          <div className="adm-empty">
            No groups yet. Add the bot to a group as an administrator with permission to delete
            messages — it appears here on its own within a minute of the switch above being on 👥
          </div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Group</th><th>Bot</th><th>Clear join &amp; leave notices</th><th>Block other bots</th><th>Seen</th></tr>
            </thead>
            <tbody>
              {snapshot.groups.map((g) => {
                // Only an administrator can delete anyone else's message. Saying so beside the switch
                // beats letting someone turn it on and wonder why nothing happens.
                const canDelete = g.botStatus === 'administrator'
                return (
                  <tr key={g.chatId}>
                    <td>
                      <div className="adm-ucell-name">{g.title || 'Untitled group'}</div>
                      <div className="adm-ucell-sub">{g.chatId}</div>
                    </td>
                    <td>
                      <span className={`adm-pill ${canDelete ? 'active' : 'failed'}`}>
                        {g.botStatus || 'unknown'}
                      </span>
                    </td>
                    <td>
                      <button type="button" className="adm-switch"
                        data-on={g.cleanupJoins} aria-pressed={g.cleanupJoins}
                        disabled={!canEdit || busy || !canDelete}
                        onClick={() => run(() => adminSocialSetGroupCleanup(g.chatId, !g.cleanupJoins),
                          g.cleanupJoins ? 'Notices will stay.' : 'Notices will be cleared.')} />
                      {!canDelete && (
                        <div className="adm-ucell-sub">needs admin rights in the group</div>
                      )}
                    </td>
                    <td>
                      <button type="button" className="adm-switch"
                        data-on={g.guardBots} aria-pressed={g.guardBots}
                        disabled={!canEdit || busy || !canDelete}
                        onClick={() => run(() => adminSocialSetGroupBotGuard(g.chatId, !g.guardBots),
                          g.guardBots ? 'Bot posts will stay.' : 'Bot posts will be deleted.')} />
                    </td>
                    <td className="muted">{fmtDateTime(g.discoveredAt)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}

        <p className="adm-fieldhint">
          The bot deletes the notice as soon as Telegram reports it, which clears the message from the
          chat. If a member&apos;s phone had already made a sound in those few seconds, that part is the
          client&apos;s and cannot be taken back — but the group history stays clean.
        </p>

        <div className="adm-alert warn" style={{ marginTop: '.9rem' }}>
          <span className="ic">⚠️</span>
          <div>
            <b>What &ldquo;block other bots&rdquo; can and cannot do.</b> Telegram does not let a bot see
            another bot&apos;s messages — the Bot API says so outright, and it holds even for an admin bot,
            which otherwise receives everything. So a post made <i>directly</i> by a third-party bot never
            reaches ours and cannot be deleted by it. What this switch does catch is bot content a{' '}
            <b>person</b> puts in the chat through an inline bot, which is what most group ad-spam
            actually is: a plain account cannot attach the inline buttons those &ldquo;join&rdquo; posts
            carry.
            <br />
            <b>If spam is coming from an account with the</b> <i>admin</i> <b>badge, no bot can stop it</b>
            {' '}— an administrator&apos;s posts are theirs to make. That is fixed by removing the
            administrator, in Telegram, by you.
          </div>
        </div>
      </div>
    </>
  )
}
