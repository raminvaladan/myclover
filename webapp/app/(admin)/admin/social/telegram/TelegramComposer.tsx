'use client'

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { adminTelegramPost } from '@/lib/admin/telegram-actions'
import {
  TOOLS, applyTag, clearFormatting, highlight, isWrappedWith, scan, visibleLength,
  type Edit, type MarkupNode, type TagFamily, type Tool,
} from '@/lib/admin/telegram-markup'

/** Telegram's own caps, counted in VISIBLE characters. A photo caption gets a quarter of a text post's budget. */
const TEXT_LIMIT = 4096
const CAPTION_LIMIT = 1024

/** What each colour means, for the legend under the editor. */
const FAMILY_LABEL: Record<TagFamily, string> = {
  b: 'bold', i: 'italic', u: 'underline', s: 'strike',
  code: 'mono', quote: 'quote', spoiler: 'spoiler', link: 'link',
}

/**
 * How each control is drawn.
 *
 * <p>B/I/U/S are letterforms because every editor ever made uses them and nothing is clearer. The other
 * four are inline SVG rather than glyphs: `🔗` is a colour emoji that would ignore the button's own hue
 * and sit oddly beside four letters, and block characters like `▚` render at whatever weight the
 * platform font happens to have. Drawn here, all eight inherit `currentColor` — which is the tag's
 * colour — and are the same size on every machine.</p>
 */
const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
const ICON: Partial<Record<TagFamily, ReactNode>> = {
  code: (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path {...stroke} d="M6 3.6 2.2 8 6 12.4M10 3.6 13.8 8 10 12.4" />
    </svg>
  ),
  quote: (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path {...stroke} d="M2.6 3.2v9.6M6.4 4.8h7.2M6.4 8h7.2M6.4 11.2h4.4" />
    </svg>
  ),
  spoiler: (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path {...stroke} d="M1.4 8S3.8 3.8 8 3.8 14.6 8 14.6 8 12.2 12.2 8 12.2 1.4 8 1.4 8Z" />
      <circle {...stroke} cx="8" cy="8" r="1.9" />
      <path {...stroke} d="M2.6 13.4 13.4 2.6" />
    </svg>
  ),
  link: (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path {...stroke} d="M6.4 9.6 9.6 6.4" />
      <path {...stroke} d="M7.1 4.7 8.7 3.1a2.7 2.7 0 0 1 3.8 3.8l-1.6 1.6" />
      <path {...stroke} d="M8.9 11.3l-1.6 1.6a2.7 2.7 0 0 1-3.8-3.8l1.6-1.6" />
    </svg>
  ),
}

/** The letterforms, for the four controls every editor spells out. */
const LETTER: Partial<Record<TagFamily, string>> = { b: 'B', i: 'I', u: 'U', s: 'S' }

/**
 * Compose and publish one channel post.
 *
 * <p><b>The editor is a highlighted source editor, not a WYSIWYG one</b>, and the distinction is the
 * whole design. The textarea holds the exact characters the server will sanitize — `<b>bold</b>`,
 * whether typed by hand or written by the toolbar — and a `<pre>` underneath paints that same string in
 * colour. Nothing is translated on the way in or the way out, so there is no second representation of
 * the post to fall out of step with what gets sent.</p>
 *
 * <p><b>Why this is allowed where a live preview was not.</b> A preview claims to show the rendered
 * post; the day it drifted from `TelegramText.cs` it would lie about what goes out, and an admin would
 * have no way to notice. The highlighter makes a far weaker claim — "the server will read these
 * characters as a tag" — and that claim is pinned: `telegram-markup-fixtures.json` is one corpus that
 * `TelegramMarkupFixtureTests` holds the C# sanitizer to and `npm run telegram:markup-check` holds this
 * component's library to. The server still owns the sanitizer, and still has the last word on length.</p>
 *
 * <p>Unpaired markup is painted as a warning rather than hidden, because that is exactly what the server
 * does with it: an unclosed `<b>` reaches 5,432 subscribers as the four characters the author typed.</p>
 *
 * <p>Still deliberately not here: a "send test post" button. The channel is the audience.</p>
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

  const taRef = useRef<HTMLTextAreaElement>(null)
  const hlRef = useRef<HTMLPreElement>(null)
  /** Where the caret should land once React has committed an edit the browser would not make for us. */
  const pendingSel = useRef<[number, number] | null>(null)
  /** The selection the link button captured, held while the URL row has focus. */
  const [linkAt, setLinkAt] = useState<{ start: number; end: number } | null>(null)
  const [linkUrl, setLinkUrl] = useState('')
  const linkRef = useRef<HTMLInputElement>(null)

  const hasImage = imageUrl.trim().length > 0
  const limit = hasImage ? CAPTION_LIMIT : TEXT_LIMIT
  // Counted the way Telegram counts: formatting lives in entities rather than in the text, so an
  // honoured tag costs nothing. Counting the raw draft instead would start refusing legal posts the
  // moment an author used the link button — a URL is ~30 characters for four the reader sees.
  const visible = visibleLength(text)
  const overLimit = visible > limit
  const disabled = !ready || busy

  const tree = highlight(text)
  const inert = scan(text).filter((t) => !t.honoured).length
  const used = usedFamilies(tree)

  const audience = memberCount != null ? `${memberCount.toLocaleString()} subscriber${memberCount === 1 ? '' : 's'}` : 'the channel'

  /* ── the editor ─────────────────────────────────────────────────────────────────────────────── */

  // The painted layer is a separate scroll box, so it has to be dragged along by hand.
  const syncScroll = useCallback(() => {
    const ta = taRef.current, hl = hlRef.current
    if (ta && hl) { hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft }
  }, [])

  // One pass after every change to the draft: place the caret where the edit asked for it, then drag
  // the paint back under the text. In that order — moving the caret can scroll the textarea, and a sync
  // done before it would leave the two layers apart.
  useEffect(() => {
    const ta = taRef.current
    const want = pendingSel.current
    if (ta && want) { pendingSel.current = null; ta.focus(); ta.setSelectionRange(want[0], want[1]) }
    syncScroll()
  }, [text, syncScroll])

  // Focus the URL field once the row exists, rather than on a timer that races the render.
  useEffect(() => { if (linkAt) linkRef.current?.select() }, [linkAt])

  /**
   * Put an edit into the textarea.
   *
   * <p>Routed through `execCommand` when the browser still honours it, purely so the browser's own undo
   * stack sees the change: without it, one Ctrl+Z after pressing Bold discards the entire draft rather
   * than the wrapper, which on a 4,000-character announcement is the kind of loss that ends the
   * session. The manual path is the fallback, and the check is what the DOM actually holds afterwards
   * rather than what `execCommand` claims.</p>
   */
  const runEdit = (next: Edit) => {
    const ta = taRef.current
    if (!ta) return
    ta.focus()

    const d = minimalDiff(ta.value, next.text)
    let applied = false
    try {
      ta.setSelectionRange(d.start, d.end)
      applied = d.insert === ''
        ? document.execCommand('delete')
        : document.execCommand('insertText', false, d.insert)
    } catch { applied = false }

    if (applied && ta.value === next.text) {
      ta.setSelectionRange(next.selStart, next.selEnd)
      setText(ta.value)
    } else {
      pendingSel.current = [next.selStart, next.selEnd]
      setText(next.text)
    }
  }

  const press = (tool: Tool) => {
    const ta = taRef.current
    if (!ta || disabled) return
    const start = ta.selectionStart
    const end = ta.selectionEnd

    // A link already wrapping the selection comes apart on the second press — asking for a URL to build
    // a wrapper we are about to delete would be theatre.
    if (tool.needsUrl && !isWrappedWith(ta.value, start, end, tool.tag)) {
      setLinkAt({ start, end })
      setLinkUrl('https://')
      setErr(null)
      return
    }
    runEdit(applyTag(ta.value, start, end, tool.tag))
  }

  const commitLink = () => {
    const url = linkUrl.trim()
    if (!linkAt) return
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setErr('A link needs a full http:// or https:// address — Telegram drops anything else.')
      return
    }
    setErr(null)
    const at = linkAt
    setLinkAt(null)
    runEdit(applyTag(text, at.start, at.end, 'a', url))
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    const tool = TOOLS.find((t) => t.key && t.key === e.key.toLowerCase())
    if (!tool) return
    e.preventDefault()
    press(tool)
  }

  /* ── publishing ─────────────────────────────────────────────────────────────────────────────── */

  const send = async () => {
    setErr(null); setOk(null)
    if (!text.trim() && !hasImage) { setErr('Write something, or add an image.'); return }
    if (overLimit) { setErr(`Too long — ${visible} characters, Telegram allows ${limit} on ${hasImage ? 'a photo caption' : 'a text post'}.`); return }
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
    <div className="adm-panel adm-mb tge">
      <div className="adm-panel-h">
        <h3>Compose post</h3>
        <span>{hasImage ? 'photo with caption' : 'text post'}</span>
      </div>

      {!ready && (
        <div className="adm-warn">
          The channel connection is not ready — see the panel above. Publishing is disabled until it is.
        </div>
      )}

      {/* A plain label rather than the usual .adm-field wrapper: wrapping the toolbar in a <label> would
          forward every button click to the textarea as well. */}
      <label className="tge-lbl" htmlFor="tge-ta">{hasImage ? 'Caption' : 'Post'}</label>

      <div className="tge-bar">
        {TOOLS.map((tool) => (
          <button
            key={tool.tag}
            type="button"
            className={`tge-tool ${tool.family}`}
            style={{ '--c': `var(--tge-${tool.family})` } as CSSProperties}
            title={`${tool.label}${tool.key ? `  (Ctrl+${tool.key.toUpperCase()})` : ''}`}
            aria-label={tool.label}
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}  /* keep the selection the button is about to wrap */
            onClick={() => press(tool)}
          >
            {LETTER[tool.family] ?? ICON[tool.family]}
          </button>
        ))}
        <span className="tge-bar-sep" />
        <button
          type="button" className="tge-clear" disabled={disabled}
          title="Remove the formatting touching the selection — text you typed is left alone"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const ta = taRef.current
            if (ta && !disabled) runEdit(clearFormatting(ta.value, ta.selectionStart, ta.selectionEnd))
          }}
        >
          Clear
        </button>
      </div>

      {linkAt && (
        <div className="tge-linkrow">
          <input
            ref={linkRef} className="adm-input" value={linkUrl} placeholder="https://myclover.win/browse"
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); commitLink() }
              if (e.key === 'Escape') { e.preventDefault(); setLinkAt(null) }
            }}
          />
          <button type="button" className="adm-btn primary" onClick={commitLink}>Link</button>
          <button type="button" className="adm-btn ghost" onClick={() => setLinkAt(null)}>Cancel</button>
        </div>
      )}

      <div className={`tge-stack${overLimit ? ' over' : ''}${disabled ? ' off' : ''}`}>
        {/* Painted underneath. `aria-hidden` because the textarea already carries the text for a screen
            reader, and reading the draft twice would be worse than not colouring it at all. */}
        <pre className="tge-hl" ref={hlRef} aria-hidden="true">
          {paint(tree)}
          {/* A draft ending in a newline renders one line shorter than the textarea without this. */}
          {'\n'}
        </pre>
        <textarea
          id="tge-ta"
          ref={taRef}
          className="tge-ta"
          rows={8}
          value={text}
          disabled={disabled}
          spellCheck
          placeholder={'Write the post…\n\nSelect text and use the buttons above. Blank lines and line breaks are kept exactly as typed.'}
          onChange={(e) => setText(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={onKeyDown}
        />
      </div>

      <div className="tge-foot">
        <div className="tge-legend">
          {used.map((f) => (
            <b key={f} style={{ '--c': `var(--tge-${f})` } as CSSProperties}>{FAMILY_LABEL[f]}</b>
          ))}
          {inert > 0 && (
            <span className="warn">
              {inert} tag{inert === 1 ? '' : 's'} {inert === 1 ? 'is' : 'are'} not a complete pair — {inert === 1 ? 'it goes' : 'they go'} out as plain text
            </span>
          )}
        </div>
        <span className={`tge-count${overLimit ? ' over' : ''}`}>
          {visible}/{limit}
          {visible !== text.length && <em> · {text.length} typed</em>}
        </span>
      </div>

      <p className="adm-fieldhint">
        The buttons write Telegram&apos;s own HTML, so you can type it directly too:{' '}
        <code>&lt;b&gt;</code>, <code>&lt;i&gt;</code>, <code>&lt;u&gt;</code>, <code>&lt;s&gt;</code>,{' '}
        <code>&lt;code&gt;</code>, <code>&lt;pre&gt;</code>, <code>&lt;blockquote&gt;</code>,{' '}
        <code>&lt;tg-spoiler&gt;</code> and <code>&lt;a href=&quot;https://…&quot;&gt;</code>. Anything
        else is posted as plain text, so a stray <code>&lt;</code> or <code>&amp;</code> is safe to type —
        and anything the editor did not colour is text, not formatting.
      </p>

      <label className="adm-field"><span>Image URL <em className="muted">— optional</em></span>
        <input
          className="adm-input" value={imageUrl} disabled={disabled}
          placeholder="https://myclover.win/…  (Telegram fetches it, so it must be publicly reachable)"
          onChange={(e) => setImageUrl(e.target.value)}
        />
      </label>

      <div className="adm-grid" style={{ gridTemplateColumns: '1fr 2fr', gap: '.8rem' }}>
        <label className="adm-field"><span>Button label <em className="muted">— optional</em></span>
          <input className="adm-input" value={buttonText} maxLength={40} disabled={disabled}
            placeholder="Open on MY CLOVER" onChange={(e) => setButtonText(e.target.value)} /></label>
        <label className="adm-field"><span>Button link</span>
          <input className="adm-input" value={buttonUrl} disabled={disabled}
            placeholder="https://myclover.win/browse" onChange={(e) => setButtonUrl(e.target.value)} /></label>
      </div>

      <div className="adm-toggle-row">
        <div className="adm-toggle-txt">
          <b>Link preview</b>
          <span>Show a preview card for the first link in the post. Ignored on a photo post.</span>
        </div>
        <button type="button" className="adm-switch" data-on={linkPreview} aria-pressed={linkPreview}
          disabled={disabled || hasImage} onClick={() => setLinkPreview((v) => !v)} />
      </div>

      <div className="adm-toggle-row">
        <div className="adm-toggle-txt">
          <b>Silent</b>
          <span>Deliver without a notification sound — for minor updates that need not buzz {audience}.</span>
        </div>
        <button type="button" className="adm-switch" data-on={silent} aria-pressed={silent}
          disabled={disabled} onClick={() => setSilent((v) => !v)} />
      </div>

      {err && <div className="adm-err">{err}</div>}
      {ok && (
        <div className="adm-ok">
          {ok.message}{' '}
          {ok.link && <a href={ok.link} target="_blank" rel="noreferrer">View the post ↗</a>}
        </div>
      )}

      <div className="adm-modal-foot">
        <button className="adm-btn primary" disabled={disabled || overLimit} onClick={send}>
          {busy ? 'Publishing…' : needsApproval ? 'Submit for approval' : `Publish to ${audience}`}
        </button>
      </div>
    </div>
  )
}

/**
 * Paint the draft.
 *
 * <p>Every node carries the characters the author typed, delimiters included and casing untouched — the
 * editor colours the draft, it never rewrites it. The mark itself only ever sets properties that leave
 * glyph metrics alone, because this layer has to land character-for-character on the textarea above it;
 * see the note above the `.tge` rules in admin.css.</p>
 */
function paint(nodes: MarkupNode[], prefix = ''): ReactNode[] {
  return nodes.map((n, i) => {
    const key = `${prefix}${i}`
    if (n.kind === 'text') return <span key={key}>{n.text}</span>
    if (n.kind === 'inert') return <span key={key} className="tge-inert">{n.text}</span>
    return (
      <span
        key={key}
        className={`tge-m ${n.family}`}
        style={{ '--c': `var(--tge-${n.family})` } as CSSProperties}
        title={n.href ?? undefined}
      >
        <span className="tge-d">{n.open}</span>
        <span className="tge-body">{paint(n.children, `${key}-`)}</span>
        <span className="tge-d">{n.close}</span>
      </span>
    )
  })
}

/** Which colours are actually in play, so the legend explains this draft rather than the whole grammar. */
function usedFamilies(nodes: MarkupNode[], out: TagFamily[] = []): TagFamily[] {
  for (const n of nodes) {
    if (n.kind !== 'mark') continue
    if (!out.includes(n.family)) out.push(n.family)
    usedFamilies(n.children, out)
  }
  return out
}

/**
 * The one replaced range between two strings — the common prefix and suffix trimmed off.
 *
 * <p>The toolbar hands back a whole new draft because that is the shape that is easy to reason about
 * and easy to test; the browser's undo stack wants a range and a replacement. This converts one to the
 * other.</p>
 */
function minimalDiff(a: string, b: string): { start: number; end: number; insert: string } {
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  let e = 0
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++
  return { start: s, end: a.length - e, insert: b.slice(s, b.length - e) }
}
