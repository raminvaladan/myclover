'use client'

import '../support.css'
import { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import {
  pickI18n, SUPPORT_PRIORITIES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE,
  isAllowedAttachment, formatBytes, type SupportPriority,
} from '@/lib/support'
import PageLoader from '@/components/PageLoader'

interface Category { id: string; slug: string; name_i18n: Record<string, string>; description_i18n: Record<string, string>; icon: string | null }

// Brand PNG icons for the seed categories, keyed by slug. Any other (e.g.
// admin-created) category falls back to its DB emoji.
const CAT_ICON: Record<string, string> = {
  wallet: '/icons/wallet.png',
  lotteries: '/icons/ticket.png',
  creators: '/icons/users.png',
}

function fileIcon(mime: string): string {
  if (mime.startsWith('image/')) return '🖼️'
  if (mime.startsWith('video/')) return '🎬'
  if (mime.includes('pdf')) return '📄'
  if (mime.includes('sheet') || mime.includes('excel') || mime.includes('csv')) return '📊'
  if (mime.includes('word') || mime.includes('document')) return '📝'
  return '📎'
}

export default function NewTicketPage() {
  const t = useTranslations('support')
  const locale = useLocale()
  const router = useRouter()
  const fileRef = useRef<HTMLInputElement>(null)

  const [cats, setCats] = useState<Category[] | null>(null)
  const [categoryId, setCategoryId] = useState<string>('')
  const [priority, setPriority] = useState<SupportPriority>('normal')
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState<'' | 'submitting' | 'uploading'>('')
  const [error, setError] = useState('')
  const [over, setOver] = useState(false)

  const fetchCats = useCallback(async (): Promise<Category[]> => {
    const supabase = createClient()
    const { data } = await supabase
      .from('support_categories')
      .select('id, slug, name_i18n, description_i18n, icon')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
    return (data as unknown as Category[]) || []
  }, [])

  useEffect(() => {
    fetchCats().then((list) => { setCats(list); if (list.length) setCategoryId(list[0].id) })
  }, [fetchCats])

  const addFiles = (picked: FileList | null) => {
    if (!picked) return
    setError('')
    const next = [...files]
    for (const f of Array.from(picked)) {
      if (next.length >= MAX_ATTACHMENTS_PER_MESSAGE) break
      if (f.size > MAX_ATTACHMENT_BYTES) { setError(t('errors.fileTooBig')); continue }
      if (!isAllowedAttachment(f.type)) { setError(t('errors.fileType')); continue }
      next.push(f)
    }
    setFiles(next)
    if (fileRef.current) fileRef.current.value = ''
  }

  const removeFile = (i: number) => setFiles(files.filter((_, idx) => idx !== i))
  const atCap = files.length >= MAX_ATTACHMENTS_PER_MESSAGE

  const submit = async () => {
    setError('')
    if (!subject.trim()) { setError(t('errors.subjectRequired')); return }
    if (!message.trim()) { setError(t('errors.messageRequired')); return }
    if (!categoryId) { setError(t('errors.categoryRequired')); return }
    setBusy(true); setPhase('submitting')
    try {
      const res = await fetch('/api/support/tickets', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: subject.trim(), message: message.trim(), category_id: categoryId, priority }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (res.status === 429) throw new Error(t('errors.tooManyOpen'))
        throw new Error(mapErr(j.error))
      }
      // upload attachments against the first message
      if (files.length && j.message_id) {
        setPhase('uploading')
        for (const f of files) {
          const fd = new FormData()
          fd.append('ticket_id', j.id)
          fd.append('message_id', j.message_id)
          fd.append('file', f)
          const up = await fetch('/api/support/attachments', { method: 'POST', body: fd })
          if (!up.ok) { const e = await up.json().catch(() => ({})); throw new Error(mapErr(e.error)) }
        }
      }
      router.replace(`/support/${j.id}`)
    } catch (e) {
      setError((e as Error).message); setBusy(false); setPhase('')
    }
  }

  const mapErr = (code?: string): string => {
    switch (code) {
      case 'subjectRequired': return t('errors.subjectRequired')
      case 'messageRequired': return t('errors.messageRequired')
      case 'categoryRequired': return t('errors.categoryRequired')
      case 'tooManyOpen': return t('errors.tooManyOpen')
      case 'fileTooBig': return t('errors.fileTooBig')
      case 'fileType': return t('errors.fileType')
      default: return t('errors.generic')
    }
  }

  if (cats === null) return <div className="sup-shell"><PageLoader /></div>

  const activeCat = cats.find((c) => c.id === categoryId)

  return (
    <div className="sup-shell">
      <div className="sup-col">
        <button onClick={() => router.push('/support')} className="sup-back" style={{ marginBottom: 16 }}>← {t('back')}</button>
        <h1 className="sup-title" style={{ marginBottom: 22 }}>{t('formTitle')}</h1>

        {error && <div className="sup-banner">{error}</div>}

        <div className="sup-form">
          <p className="sup-form-lead">{t('formSubtitle')}</p>

          {/* category */}
          <div className="sup-field">
            <div className="sup-label"><span>{t('categoryLabel')}</span></div>
            <div className="sup-cats">
              {cats.map((c) => (
                <button type="button" key={c.id}
                  className={`sup-catbtn ${categoryId === c.id ? 'on' : ''}`}
                  onClick={() => setCategoryId(c.id)}>
                  <span className="sup-catbtn-ico">
                    {CAT_ICON[c.slug] ? <img src={CAT_ICON[c.slug]} alt="" /> : (c.icon || '📩')}
                  </span>
                  <span className="sup-catbtn-name">{pickI18n(c.name_i18n, locale, c.slug)}</span>
                  <span className="sup-catbtn-check" aria-hidden="true">✓</span>
                </button>
              ))}
            </div>
            {activeCat && <p className="sup-hint">{pickI18n(activeCat.description_i18n, locale)}</p>}
          </div>

          {/* priority */}
          <div className="sup-field">
            <div className="sup-label"><span>{t('priorityLabel')}</span></div>
            <div className="sup-prios">
              {SUPPORT_PRIORITIES.map((p) => (
                <button type="button" key={p}
                  className={`sup-priobtn ${p} ${priority === p ? 'on' : ''}`}
                  onClick={() => setPriority(p)}>
                  {t(`priority_${p}`)}
                </button>
              ))}
            </div>
            <p className="sup-hint">{t('priorityHint')}</p>
          </div>

          {/* subject */}
          <div className="sup-field">
            <div className="sup-label">
              <span>{t('subjectLabel')}</span>
              <span className="sup-count">{subject.length}/160</span>
            </div>
            <input className="sup-input" value={subject} maxLength={160}
              onChange={(e) => setSubject(e.target.value)} placeholder={t('subjectPlaceholder')} />
          </div>

          {/* message */}
          <div className="sup-field">
            <div className="sup-label">
              <span>{t('messageLabel')}</span>
              <span className="sup-count">{message.length}/8000</span>
            </div>
            <textarea className="sup-textarea" value={message} rows={6} maxLength={8000}
              onChange={(e) => setMessage(e.target.value)} placeholder={t('messagePlaceholder')} />
          </div>

          {/* attachments */}
          <div className="sup-field">
            <div className="sup-label"><span>{t('attachLabel')}</span></div>
            <input ref={fileRef} type="file" multiple hidden
              accept="image/*,video/mp4,video/quicktime,video/webm,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
              onChange={(e) => addFiles(e.target.files)} />
            <div
              className={`sup-drop ${over ? 'over' : ''} ${atCap ? 'disabled' : ''}`}
              onClick={() => { if (!atCap) fileRef.current?.click() }}
              onDragOver={(e) => { e.preventDefault(); if (!atCap) setOver(true) }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => { e.preventDefault(); setOver(false); if (!atCap) addFiles(e.dataTransfer.files) }}
              role="button" tabIndex={0}
              onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !atCap) { e.preventDefault(); fileRef.current?.click() } }}>
              <span className="sup-drop-ico" aria-hidden="true">📎</span>
              <span className="sup-drop-strong">{t('attachAdd')}</span>
              <span className="sup-drop-hint">{t('attachHint')}</span>
            </div>
            {files.length > 0 && (
              <div className="sup-files">
                {files.map((f, i) => (
                  <div className="sup-file" key={i}>
                    <span className="sup-file-ico" aria-hidden="true">{fileIcon(f.type)}</span>
                    <span className="sup-file-meta">
                      <span className="sup-file-name">{f.name}</span>
                      <span className="sup-file-size">{formatBytes(f.size)}</span>
                    </span>
                    <button type="button" className="sup-file-x" onClick={() => removeFile(i)} aria-label={t('remove')}>✕</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button className="sup-submit" onClick={submit} disabled={busy}>
            {phase === 'uploading' ? t('uploading') : phase === 'submitting' ? t('submitting') : t('submit')}
          </button>
        </div>
      </div>
    </div>
  )
}
