'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { adminSaveCommentModeration } from '@/lib/admin/comment-actions'

interface Rules { blockLinks: boolean; blockedDomains: string[]; blockedWords: string[] }

/** Chip-style tag editor: type + Enter/comma to add, × to remove. */
function TagEditor({
  label, hint, placeholder, tags, onChange, disabled,
}: {
  label: string
  hint: string
  placeholder: string
  tags: string[]
  onChange: (next: string[]) => void
  disabled: boolean
}) {
  const [draft, setDraft] = useState('')

  const add = () => {
    const parts = draft.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    if (parts.length) onChange(Array.from(new Set([...tags, ...parts])))
    setDraft('')
  }
  const remove = (t: string) => onChange(tags.filter((x) => x !== t))

  return (
    <div className="adm-field">
      <span>{label} <i className="adm-fieldhint">{hint}</i></span>
      <div className="adm-tags">
        {tags.map((t) => (
          <span key={t} className="adm-tag">
            {t}
            <button type="button" onClick={() => remove(t)} disabled={disabled} aria-label={`Remove ${t}`}>×</button>
          </span>
        ))}
        <input
          className="adm-tag-input"
          value={draft}
          placeholder={tags.length ? '' : placeholder}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add() }
            else if (e.key === 'Backspace' && !draft && tags.length) remove(tags[tags.length - 1])
          }}
          onBlur={add}
        />
      </div>
    </div>
  )
}

export default function CommentsModeration({ initial }: { initial: Rules }) {
  const router = useRouter()
  const [blockLinks, setBlockLinks] = useState(initial.blockLinks)
  const [domains, setDomains] = useState<string[]>(initial.blockedDomains)
  const [words, setWords] = useState<string[]>(initial.blockedWords)
  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const save = () => {
    setMsg(null)
    start(async () => {
      const r = await adminSaveCommentModeration({ blockLinks, blockedDomains: domains, blockedWords: words })
      if (!r.ok) { setMsg({ kind: 'err', text: r.error }); return }
      if (r.pending) { setMsg({ kind: 'ok', text: 'Submitted for approval — a senior admin will review it.' }); return }
      setMsg({ kind: 'ok', text: 'Filter rules saved.' }); router.refresh()
    })
  }

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>Moderation filter</h3>
        <span>applied to new comments &amp; replies</span>
      </div>

      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '.8rem' }}>{msg.text}</div>}

      <div className="adm-toggle-row" style={{ paddingTop: 0 }}>
        <div className="adm-toggle-txt">
          <b>Block all links</b>
          <span>Reject any comment that contains a URL or web address — stops link spam outright.</span>
        </div>
        <button
          type="button" className="adm-switch" data-on={blockLinks} aria-pressed={blockLinks}
          disabled={pending} onClick={() => setBlockLinks((v) => !v)}
        />
      </div>

      <TagEditor
        label="Blocked domains"
        hint="block specific sites even if links are allowed"
        placeholder="t.me, bit.ly, example.com — Enter to add"
        tags={domains}
        onChange={setDomains}
        disabled={pending}
      />

      <TagEditor
        label="Blocked words"
        hint="whole-word, case-insensitive (works for Persian too)"
        placeholder="type a word, Enter to add"
        tags={words}
        onChange={setWords}
        disabled={pending}
      />

      <button type="button" className="adm-btn primary" disabled={pending} onClick={save} style={{ marginTop: '.4rem' }}>
        {pending ? 'Saving…' : 'Save filter rules'}
      </button>
    </div>
  )
}
