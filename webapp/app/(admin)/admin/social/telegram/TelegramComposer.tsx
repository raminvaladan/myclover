'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminTelegramPost } from '@/lib/admin/telegram-actions'

/** Telegram's own caps. A photo caption gets a quarter of a text post's budget. */
const TEXT_LIMIT = 4096
const CAPTION_LIMIT = 1024

/**
 * Compose and publish one channel post.
 *
 * <p>Deliberately NOT here: a live formatting preview. Rendering one would mean a second copy of the
 * escaping rules in TypeScript, and the moment the two drifted the preview would start lying about what
 * goes out — the failure being harder to notice than having no preview at all. The server owns the
 * sanitizer; this form owns the draft.</p>
 *
 * <p>Also deliberately not here: a "send test post" button. The channel is the audience.</p>
 */
export default function TelegramComposer({
  ready,
  memberCount,
  channelTitle,
  needsApproval,
}: {
  ready: boolean
  memberCount: number | null
  channelTitle: string | null
  needsApproval: boolean
}) {
  const router = useRouter()
  const [text, setText] = useState('')
  const [imageUrl, setImageUrl] = useState('')
  const [buttonText, setButtonText] = useState('')
  const [buttonUrl, setButtonUrl] = useState('')
  const [linkPreview, setLinkPreview] = useState(true)
  const [silent, setSilent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<{ message: string; link?: string } | null>(null)

  const hasImage = imageUrl.trim().length > 0
  const limit = hasImage ? CAPTION_LIMIT : TEXT_LIMIT
  // The count is of what was TYPED. Telegram counts what a reader sees, so a post full of links is shorter
  // to Telegram than it looks here — the server does that arithmetic exactly and reports the real number
  // if a draft is genuinely too long. An approximation that disagreed with the server would be worse.
  const typed = text.length
  const overLimit = typed > limit

  const audience = memberCount != null ? `${memberCount.toLocaleString()} subscriber${memberCount === 1 ? '' : 's'}` : 'the channel'

  const send = async () => {
    setErr(null); setOk(null)
    if (!text.trim() && !hasImage) { setErr('Write something, or add an image.'); return }
    if (overLimit) { setErr(`Too long — ${typed} characters, Telegram allows ${limit} on ${hasImage ? 'a photo caption' : 'a text post'}.`); return }
    if (buttonText.trim() && !buttonUrl.trim()) { setErr('A button needs a link.'); return }

    const warning = needsApproval
      ? `Submit this post for approval?\n\nOnce approved it goes to ${audience} on ${channelTitle || 'the channel'}.`
      : `Publish to ${audience} on ${channelTitle || 'the channel'}?\n\nThis cannot be unsent.`
    if (!confirm(warning)) return

    setBusy(true)
    try {
      const r = await adminTelegramPost({
        text,
        imageUrl: imageUrl.trim() || undefined,
        linkPreview,
        silent,
        buttonText: buttonText.trim() || undefined,
        buttonUrl: buttonUrl.trim() || undefined,
      })
      if (!r.ok) { setErr(r.error); return }
      if (r.pending) {
        setOk({ message: '📨 Submitted for approval — a senior admin will review it before it is published.' })
        setText(''); setImageUrl(''); setButtonText(''); setButtonUrl('')
        return
      }
      setOk({ message: '📣 Published to the channel.', link: r.link })
      setText(''); setImageUrl(''); setButtonText(''); setButtonUrl('')
      router.refresh()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to publish')
    } finally { setBusy(false) }
  }

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>Compose post</h3>
        <span>{hasImage ? 'photo with caption' : 'text post'}</span>
      </div>

      {!ready && (
        <div className="adm-warn">
          The channel connection is not ready — see the panel above. Publishing is disabled until it is.
        </div>
      )}

      <label className="adm-field"><span>{hasImage ? 'Caption' : 'Post'}</span>
        <textarea
          className="adm-input adm-textarea"
          rows={8}
          value={text}
          disabled={!ready || busy}
          placeholder={'Write the post…\n\nBlank lines and line breaks are kept exactly as typed.'}
          onChange={(e) => setText(e.target.value)}
        />
        <span className="adm-charcount" style={overLimit ? { color: 'var(--err)' } : undefined}>
          {typed}/{limit}
        </span>
      </label>

      <p className="adm-fieldhint">
        Formatting: <code>&lt;b&gt;bold&lt;/b&gt;</code>, <code>&lt;i&gt;italic&lt;/i&gt;</code>,{' '}
        <code>&lt;u&gt;underline&lt;/u&gt;</code>, <code>&lt;s&gt;strike&lt;/s&gt;</code>,{' '}
        <code>&lt;code&gt;mono&lt;/code&gt;</code>, <code>&lt;blockquote&gt;…&lt;/blockquote&gt;</code>,{' '}
        <code>&lt;tg-spoiler&gt;hidden&lt;/tg-spoiler&gt;</code> and{' '}
        <code>&lt;a href=&quot;https://…&quot;&gt;link&lt;/a&gt;</code>. Anything else is posted as plain
        text, so a stray <code>&lt;</code> or <code>&amp;</code> is safe to type.
      </p>

      <label className="adm-field"><span>Image URL <em className="muted">— optional</em></span>
        <input
          className="adm-input" value={imageUrl} disabled={!ready || busy}
          placeholder="https://myclover.win/…  (Telegram fetches it, so it must be publicly reachable)"
          onChange={(e) => setImageUrl(e.target.value)}
        />
      </label>

      <div className="adm-grid" style={{ gridTemplateColumns: '1fr 2fr', gap: '.8rem' }}>
        <label className="adm-field"><span>Button label <em className="muted">— optional</em></span>
          <input className="adm-input" value={buttonText} maxLength={40} disabled={!ready || busy}
            placeholder="Open on MY CLOVER" onChange={(e) => setButtonText(e.target.value)} /></label>
        <label className="adm-field"><span>Button link</span>
          <input className="adm-input" value={buttonUrl} disabled={!ready || busy}
            placeholder="https://myclover.win/browse" onChange={(e) => setButtonUrl(e.target.value)} /></label>
      </div>

      <div className="adm-toggle-row">
        <div className="adm-toggle-txt">
          <b>Link preview</b>
          <span>Show a preview card for the first link in the post. Ignored on a photo post.</span>
        </div>
        <button type="button" className="adm-switch" data-on={linkPreview} aria-pressed={linkPreview}
          disabled={!ready || busy || hasImage} onClick={() => setLinkPreview((v) => !v)} />
      </div>

      <div className="adm-toggle-row">
        <div className="adm-toggle-txt">
          <b>Silent</b>
          <span>Deliver without a notification sound — for minor updates that need not buzz {audience}.</span>
        </div>
        <button type="button" className="adm-switch" data-on={silent} aria-pressed={silent}
          disabled={!ready || busy} onClick={() => setSilent((v) => !v)} />
      </div>

      {err && <div className="adm-err">{err}</div>}
      {ok && (
        <div className="adm-ok">
          {ok.message}{' '}
          {ok.link && <a href={ok.link} target="_blank" rel="noreferrer">View the post ↗</a>}
        </div>
      )}

      <div className="adm-modal-foot">
        <button className="adm-btn primary" disabled={!ready || busy || overLimit} onClick={send}>
          {busy ? 'Publishing…' : needsApproval ? 'Submit for approval' : `Publish to ${audience}`}
        </button>
      </div>
    </div>
  )
}
