'use client'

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

  if (cats === null) return <div className="sup-root"><PageLoader /></div>

  const activeCat = cats.find((c) => c.id === categoryId)

  return (
    <div className="sup-root">
      <div className="sup-header">
        <button onClick={() => router.push('/support')} className="sup-back">← {t('back')}</button>
        <h1 className="sup-title">{t('formTitle')}</h1>
      </div>

      <div className="sup-wrap">
        {error && <div className="sup-banner err"><p>{error}</p></div>}

        <div className="sup-card">
          <p className="sup-card-sub">{t('formSubtitle')}</p>

          {/* category */}
          <div className="sup-field">
            <label>{t('categoryLabel')}</label>
            <div className="sup-cats">
              {cats.map((c) => (
                <button type="button" key={c.id}
                  className={`sup-catbtn ${categoryId === c.id ? 'on' : ''}`}
                  onClick={() => setCategoryId(c.id)}>
                  <span className="sup-catbtn-ico">{c.icon || '📩'}</span>
                  <span className="sup-catbtn-name">{pickI18n(c.name_i18n, locale, c.slug)}</span>
                </button>
              ))}
            </div>
            {activeCat && <p className="sup-hint">{pickI18n(activeCat.description_i18n, locale)}</p>}
          </div>

          {/* priority */}
          <div className="sup-field">
            <label>{t('priorityLabel')}</label>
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
            <label>{t('subjectLabel')}</label>
            <input className="sup-input" value={subject} maxLength={160}
              onChange={(e) => setSubject(e.target.value)} placeholder={t('subjectPlaceholder')} />
          </div>

          {/* message */}
          <div className="sup-field">
            <label>{t('messageLabel')}</label>
            <textarea className="sup-textarea" value={message} rows={6} maxLength={8000}
              onChange={(e) => setMessage(e.target.value)} placeholder={t('messagePlaceholder')} />
          </div>

          {/* attachments */}
          <div className="sup-field">
            <label>{t('attachLabel')}</label>
            <input ref={fileRef} type="file" multiple hidden
              accept="image/*,video/mp4,video/quicktime,video/webm,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
              onChange={(e) => addFiles(e.target.files)} />
            <button type="button" className="sup-attach-add" disabled={files.length >= MAX_ATTACHMENTS_PER_MESSAGE}
              onClick={() => fileRef.current?.click()}>📎 {t('attachAdd')}</button>
            <p className="sup-hint">{t('attachHint')}</p>
            {files.length > 0 && (
              <div className="sup-files">
                {files.map((f, i) => (
                  <div className="sup-file" key={i}>
                    <span className="sup-file-name">{f.name}</span>
                    <span className="sup-file-size">{formatBytes(f.size)}</span>
                    <button type="button" className="sup-file-x" onClick={() => removeFile(i)} aria-label={t('remove')}>✕</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button className="sup-btn-primary" onClick={submit} disabled={busy}>
            {phase === 'uploading' ? t('uploading') : phase === 'submitting' ? t('submitting') : t('submit')}
          </button>
        </div>
      </div>

      <style>{`
        .sup-root { min-height: 100vh; background: var(--bg-primary); padding-bottom: 40px; }
        .sup-header { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px; padding: 14px 18px; background: rgba(246,244,237,.82); backdrop-filter: blur(14px); border-bottom: 1px solid var(--border); }
        .sup-back { font-size: 13px; padding: 6px 12px; border-radius: 9px; cursor: pointer; background: rgba(0,0,0,.03); border: 1px solid var(--border); color: var(--text-secondary); transition: background .15s, color .15s; }
        .sup-back:hover { background: var(--accent-glow); color: var(--accent); }
        .sup-title { font-family: var(--font-cormorant), 'Cormorant Garamond', serif; font-size: 1.5rem; font-weight: 600; color: var(--accent); }
        .sup-wrap { max-width: 640px; margin: 0 auto; padding: 20px 16px 8px; }

        .sup-banner { border-radius: 14px; padding: 12px 16px; margin-bottom: 14px; }
        .sup-banner.err { background: rgba(192,73,47,.08); border: 1px solid rgba(192,73,47,.28); }
        .sup-banner.err p { color: var(--error); font-size: 13.5px; }

        .sup-card { background: var(--bg-card); border: 1px solid var(--border); border-radius: 20px; padding: 22px; display: flex; flex-direction: column; gap: 16px; box-shadow: 0 6px 30px rgba(28,63,42,.05); }
        .sup-card-sub { font-size: 13px; color: var(--text-secondary); line-height: 1.5; }
        .sup-field { display: flex; flex-direction: column; gap: 8px; }
        .sup-field > label { font-size: 12.5px; font-weight: 700; color: var(--text-secondary); }
        .sup-hint { font-size: 11.5px; line-height: 1.5; color: var(--text-secondary); }
        .sup-input, .sup-textarea { background: var(--bg-input); border: 1px solid var(--border); color: var(--text-primary); border-radius: 12px; padding: 11px 14px; width: 100%; outline: none; font-size: 14px; font-family: inherit; transition: border-color .18s, box-shadow .18s; }
        .sup-input:focus, .sup-textarea:focus { border-color: var(--border-focus); box-shadow: 0 0 0 3px var(--accent-glow); }
        .sup-textarea { resize: vertical; min-height: 120px; line-height: 1.55; }

        .sup-cats { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        .sup-catbtn { display: flex; align-items: center; gap: 10px; text-align: left; padding: 12px 14px; border-radius: 14px; border: 1.5px solid var(--border); background: var(--bg-input); cursor: pointer; transition: border-color .15s, background .15s; }
        .sup-catbtn:hover { border-color: var(--accent-hover); }
        .sup-catbtn.on { border-color: transparent; background: linear-gradient(180deg, rgba(46,107,80,.08), var(--bg-card)); box-shadow: 0 0 0 2px var(--accent-hover); }
        .sup-catbtn-ico { font-size: 20px; flex-shrink: 0; }
        .sup-catbtn-name { font-size: 13px; font-weight: 600; color: var(--text-primary); }

        .sup-prios { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
        .sup-priobtn { padding: 9px 6px; border-radius: 11px; border: 1.5px solid var(--border); background: var(--bg-input); cursor: pointer; font-size: 12.5px; font-weight: 700; color: var(--text-secondary); transition: border-color .15s, background .15s, color .15s; }
        .sup-priobtn:hover { border-color: var(--accent-hover); }
        .sup-priobtn.on { border-color: transparent; color: #fff; box-shadow: 0 4px 12px rgba(0,0,0,.12); }
        .sup-priobtn.low.on { background: #8a857a; }
        .sup-priobtn.normal.on { background: linear-gradient(135deg,#2E6B50,#1C3F2A); }
        .sup-priobtn.high.on { background: #C79226; }
        .sup-priobtn.urgent.on { background: #C0492F; }

        .sup-attach-add { align-self: flex-start; padding: 9px 16px; border-radius: 12px; border: 1.5px dashed var(--border); background: var(--bg-input); color: var(--text-secondary); font-size: 13px; font-weight: 600; cursor: pointer; transition: border-color .15s, color .15s; }
        .sup-attach-add:hover:not(:disabled) { border-color: var(--accent-hover); color: var(--accent); }
        .sup-attach-add:disabled { opacity: .5; cursor: not-allowed; }
        .sup-files { display: flex; flex-direction: column; gap: 6px; }
        .sup-file { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-radius: 10px; background: var(--bg-input); border: 1px solid var(--border); }
        .sup-file-name { flex: 1; min-width: 0; font-size: 12.5px; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .sup-file-size { font-size: 11px; color: var(--text-secondary); flex-shrink: 0; }
        .sup-file-x { flex-shrink: 0; width: 22px; height: 22px; border-radius: 6px; border: none; background: rgba(192,73,47,.1); color: var(--error); cursor: pointer; font-size: 11px; }
        .sup-file-x:hover { background: rgba(192,73,47,.18); }

        .sup-btn-primary { margin-top: 4px; padding: 13px; border-radius: 14px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 14px; font-weight: 700; cursor: pointer; box-shadow: 0 6px 18px rgba(28,63,42,.24); transition: transform .14s, opacity .18s; }
        .sup-btn-primary:hover:not(:disabled) { transform: translateY(-2px); }
        .sup-btn-primary:disabled { opacity: .6; cursor: not-allowed; }

        @media (max-width: 480px) {
          .sup-cats { grid-template-columns: 1fr; }
          .sup-prios { grid-template-columns: 1fr 1fr; }
        }
      `}</style>
    </div>
  )
}
