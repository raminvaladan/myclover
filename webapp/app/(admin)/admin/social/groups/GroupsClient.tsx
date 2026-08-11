'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { TelegramGroup, TelegramGroupsSnapshot } from '@/lib/admin/social-types'
import { adminSocialSetPolling, adminSocialSetGroupSwitch } from '@/lib/admin/social-actions'
import type { TelegramGroupSwitch } from '@/lib/admin/social'
import { fmtDateTime } from '../../ui'

/**
 * One house rule, as the admin reads it.
 *
 * `on` and `blurb` are functions of the group rather than fixed strings because the sentence that helps
 * is the one about THIS group — "members cannot rename My Clover Iran" says more than "the name is
 * locked", and a switch whose effect is invisible is a switch nobody trusts.
 */
const RULES: {
  key: TelegramGroupSwitch
  label: string
  on: (g: TelegramGroup) => boolean
  blurb: (g: TelegramGroup) => string
}[] = [
  {
    key: 'guardBots',
    label: 'No bot may post',
    on: (g) => g.guardBots,
    blurb: () =>
      'Anything a bot other than ours posts is deleted the moment it arrives — an admin badge on a bot makes no difference. Read the note below for what Telegram does not let any bot see.',
  },
  {
    key: 'guardBotAdds',
    label: 'Remove bots that members add',
    on: (g) => g.guardBotAdds,
    blurb: () =>
      'A bot a member adds is banned as its join notice arrives, and the notice goes with it. There is a second or two between the two events that nothing can close.',
  },
  {
    key: 'guardLinks',
    label: 'No links from members, except ours',
    on: (g) => g.guardLinks,
    blurb: () =>
      'A member’s message carrying a link is deleted, unless every link in it points at myclover.win — members share their own lottery and match links, and those are the point of the group. Group admins are exempt entirely, so moderators can still post any link on purpose.',
  },
  {
    key: 'lockTitle',
    label: 'Lock the group name',
    on: (g) => g.lockTitle,
    blurb: (g) =>
      g.lockedTitle
        ? `Members cannot rename the group, and a rename by an admin is put back to “${g.lockedTitle}”.`
        : 'Members cannot rename the group. The name to hold it to is captured when this is switched on.',
  },
  {
    key: 'cleanupJoins',
    label: 'Clear join and leave notices',
    on: (g) => g.cleanupJoins,
    blurb: () => 'The “X joined the group” lines are deleted as Telegram reports them.',
  },
  {
    key: 'blockMemberInvites',
    label: 'Members may add nobody at all',
    on: (g) => g.blockMemberInvites,
    blurb: () =>
      'The airtight version of “no member may add a bot” — but it also stops members inviting real people. Off unless you want that trade.',
  },
]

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
          <p>Groups the bot administers, and the house rules it enforces in each of them.</p>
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
              The worker asks Telegram for updates and enforces the rules below. Nothing on this page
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
          <b>It reads link addresses, and nothing else anyone writes.</b> Letting our own links through is
          a rule about where a link <i>points</i>, so the guard has to be able to see one — for a pasted
          address that means the message text, because that is the only place Telegram puts it. One piece
          of code cuts out the spans Telegram itself marked as links and reads only those; the words around
          them are never kept, never written to a log and never stored, and a test feeds a sentence with a
          name and a phone number through it to prove only the address comes back. A link written behind
          other words is judged by where it actually goes, not by what it says.
        </p>
      </div>

      {/* ── the groups ── */}
      {snapshot.groups.length === 0 ? (
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Groups</h3><span>0</span></div>
          <div className="adm-empty">
            No groups yet. Add the bot to a group as an administrator with permission to delete
            messages, ban users and change group info — it appears here on its own within a minute of the
            switch above being on 👥
          </div>
        </div>
      ) : snapshot.groups.map((g) => {
        // Only an administrator can delete anyone else's message, remove anyone, or set permissions.
        // Saying so beside the switches beats letting someone turn them on and wonder why nothing happens.
        const canModerate = g.botStatus === 'administrator'
        return (
          <div className="adm-panel adm-mb" key={g.chatId}>
            <div className="adm-panel-h">
              <h3>{g.title || 'Untitled group'}</h3>
              <span className={`adm-pill ${canModerate ? 'active' : 'failed'}`}>{g.botStatus || 'unknown'}</span>
            </div>

            <div className="adm-ucell-sub" style={{ marginBottom: '.6rem' }}>
              {g.chatId} · seen {fmtDateTime(g.discoveredAt)}
            </div>

            {!canModerate && (
              <div className="adm-warn">
                The bot is not an administrator here, so it can enforce none of this. Give it{' '}
                <b>Delete messages</b>, <b>Ban users</b> and <b>Change group info</b> in Telegram.
              </div>
            )}

            {RULES.map((rule) => {
              const on = rule.on(g)
              return (
                <div className="adm-toggle-row" key={rule.key}>
                  <div className="adm-toggle-txt">
                    <b>{rule.label}</b>
                    <span>{rule.blurb(g)}</span>
                  </div>
                  <button type="button" className="adm-switch"
                    data-on={on} aria-pressed={on} aria-label={rule.label}
                    disabled={!canEdit || busy || !canModerate}
                    onClick={() => run(
                      () => adminSocialSetGroupSwitch(g.chatId, rule.key, !on),
                      on ? `${rule.label} — off.` : `${rule.label} — on.`)} />
                </div>
              )
            })}
          </div>
        )
      })}

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>What these rules can and cannot do</h3></div>

        <div className="adm-alert warn">
          <span className="ic">⚠️</span>
          <div>
            <b>Telegram does not show a bot another bot&apos;s messages.</b> The Bot API says so outright,
            and it holds even for an admin bot, which otherwise receives everything. So a post made{' '}
            <i>directly</i> by a third-party bot never reaches ours and cannot be deleted by it. What{' '}
            <b>No bot may post</b> does catch is bot content a <b>person</b> puts in the chat through an
            inline bot, which is what most group ad-spam actually is: a plain account cannot attach the
            inline buttons those &ldquo;join&rdquo; posts carry. <b>Remove bots that members add</b> is the
            answer to the rest — a bot that cannot be silenced can still be thrown out.
            <br /><br />
            <b>If spam is coming from an account with the</b> <i>admin</i> <b>badge, no bot can stop it</b>
            {' '}— an administrator&apos;s posts are theirs to make, and the link rule exempts them on
            purpose. That is fixed by removing the administrator, in Telegram, by you.
          </div>
        </div>

        <p className="adm-fieldhint">
          A message is deleted as soon as Telegram reports it, which clears it from the chat. If a
          member&apos;s phone had already made a sound in those few seconds, that part is the client&apos;s
          and cannot be taken back — but the group history stays clean.
        </p>
      </div>
    </>
  )
}
