'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  DISPUTE_EVIDENCE_MIME, MAX_DISPUTE_REASON, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_FILES,
  reasonIsValid, type Dispute, type DisputeEvidence,
} from '@/lib/marketplace/disputes'
import { fieldStyle, invalidField, labelStyle, hintStyle, errorStyle } from './formStyles'

/**
 * MY CLOVER — raising a dispute, and living with one (marketplace M4).
 *
 * ── The one thing this surface must be honest about ─────────────────────────────────────────────
 * Opening a dispute STOPS the clock. Every other state here resolves itself on a deadline — that is
 * the platform's promise that silence can never freeze money — and this is the single exception,
 * because "did the parcel actually arrive?" is a question no timer can answer. So the form says so
 * before it takes the complaint: from here, nothing happens until a person reads it.
 *
 * ── Why the other side's evidence is not listed ─────────────────────────────────────────────────
 * Both parties see how many files exist and their own file names, never the other side's. Before a
 * verdict, showing one party what the other filed turns evidence into a race — you would learn what
 * to answer. The arbiter sees both sides in full; they are the audience for it.
 */
export default function DisputePanel({
  fulfilmentId, dispute, disputable, onOpened,
}: {
  fulfilmentId: string
  /** Null until somebody raises one. */
  dispute: Dispute | null
  /** Whether this delivery is in a state that can be disputed at all. */
  disputable: boolean
  onOpened: () => void
}) {
  const t = useTranslations('marketplace')
  const inputRef = useRef<HTMLInputElement>(null)

  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [files, setFiles] = useState<DisputeEvidence[]>(dispute?.evidence ?? [])

  const say = (code: string) => {
    const known = ['wrongParty', 'wrongState', 'alreadyDisputed', 'alreadyRuled', 'notFound',
                   'fileTooBig', 'fileType', 'evidenceFull', 'reason']
    return known.includes(code) ? t(`errors.${code}`) : t('errors.generic')
  }

  async function submit() {
    setTouched(true)
    if (!reasonIsValid(reason)) return
    setError('')
    setBusy(true)
    try {
      const res = await fetch(`/api/fulfilments/${fulfilmentId}/dispute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(say(String(json.error ?? ''))); return }
      setOpen(false)
      // Re-read from the server rather than patching locally: opening a dispute also moved the
      // fulfilment to `disputed` and stopped its clock, and the card has to show that.
      onOpened()
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  async function upload(file: File) {
    setError('')
    if (file.size > MAX_EVIDENCE_BYTES) { setError(t('errors.fileTooBig')); return }
    if (!(DISPUTE_EVIDENCE_MIME as readonly string[]).includes(file.type)) { setError(t('errors.fileType')); return }

    setBusy(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch(`/api/fulfilments/${fulfilmentId}/dispute`, { method: 'PUT', body: fd })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(say(String(json.error ?? ''))); return }
      setFiles((list) => [...list, { ...(json.evidence as DisputeEvidence), mine: true }])
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  /* ── already ruled ── */
  if (dispute?.status === 'resolved') {
    return (
      <section style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
        <p style={{ ...labelStyle, marginBottom: 4 }}>{t('dispute.verdictTitle')}</p>
        <p style={{ fontSize: 14, color: 'var(--text-primary)', margin: 0 }}>
          {t(`dispute.verdict.${dispute.verdict ?? 'release_to_seller'}`)}
        </p>
        {dispute.arbiterNote && (
          <p style={{ ...hintStyle, whiteSpace: 'pre-wrap' }}>{dispute.arbiterNote}</p>
        )}
      </section>
    )
  }

  /* ── open, awaiting a verdict ── */
  if (dispute) {
    const mine = files.filter((f) => f.mine).length
    return (
      <section style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
        <p style={{ ...labelStyle, marginBottom: 4 }}>{t('dispute.openTitle')}</p>
        <p style={{ fontSize: 14, color: 'var(--text-primary)', margin: 0 }}>
          {t(dispute.openedByMe ? 'dispute.openedByYou' : 'dispute.openedByThem')}
        </p>
        <p style={{ ...hintStyle, whiteSpace: 'pre-wrap' }}>{dispute.reason}</p>
        <p style={hintStyle}>{t('dispute.clockStopped')}</p>

        <p style={{ ...labelStyle, marginTop: 12, marginBottom: 4 }}>
          {t('dispute.evidenceTitle')}
        </p>
        {/* Counts, not names, for the other side — see the note at the top of this file. */}
        <p style={hintStyle}>{t('dispute.evidenceCount', { mine, total: files.length })}</p>
        <ul style={{ margin: '6px 0 0', paddingInlineStart: 18, fontSize: 13, color: 'var(--text-primary)' }}>
          {files.filter((f) => f.mine).map((f) => (
            <li key={f.id}>{f.fileName} <span style={{ opacity: .6 }}>({Math.round(f.sizeBytes / 1024)} KB)</span></li>
          ))}
        </ul>

        <input
          ref={inputRef}
          type="file"
          accept={DISPUTE_EVIDENCE_MIME.join(',')}
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            // Cleared before awaiting: picking the SAME file twice fires no change event otherwise,
            // and the upload silently never happens.
            e.target.value = ''
            if (f) void upload(f)
          }}
        />
        <button
          type="button"
          disabled={busy || mine >= MAX_EVIDENCE_FILES}
          onClick={() => inputRef.current?.click()}
          style={{
            marginTop: 10, background: 'var(--bg-input)', border: '1px dashed var(--border)',
            color: 'var(--text-primary)', borderRadius: 12, padding: '9px 14px', fontSize: 13,
            cursor: busy || mine >= MAX_EVIDENCE_FILES ? 'default' : 'pointer',
            opacity: busy || mine >= MAX_EVIDENCE_FILES ? .6 : 1,
          }}
        >
          {busy ? t('dispute.uploading') : mine >= MAX_EVIDENCE_FILES ? t('dispute.evidenceFull') : t('dispute.addEvidence')}
        </button>

        {error && <p style={errorStyle}>{error}</p>}
      </section>
    )
  }

  /* ── none yet ── */
  if (!disputable) return null

  return (
    <section style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          style={{
            background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-secondary)',
            borderRadius: 12, padding: '9px 14px', fontSize: 13, cursor: 'pointer',
          }}
        >
          {t('dispute.raise')}
        </button>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <p style={{ ...labelStyle, marginBottom: 4 }}>{t('dispute.formTitle')}</p>
            {/* Said before the box, not after: this is the one action here that stops the clock. */}
            <p style={hintStyle}>{t('dispute.stopsTheClock')}</p>
          </div>
          <textarea
            value={reason}
            maxLength={MAX_DISPUTE_REASON}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('dispute.reasonPlaceholder')}
            rows={4}
            style={{
              ...(touched && !reasonIsValid(reason) ? invalidField : fieldStyle),
              resize: 'vertical',
            }}
          />
          {touched && !reasonIsValid(reason) && <p style={errorStyle}>{t('errors.reason')}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button" onClick={submit} disabled={busy}
              style={{
                background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 12,
                padding: '10px 16px', fontSize: 14, fontWeight: 600,
                cursor: busy ? 'default' : 'pointer', opacity: busy ? .6 : 1,
              }}
            >
              {busy ? t('dispute.sending') : t('dispute.submit')}
            </button>
            <button
              type="button" onClick={() => setOpen(false)} disabled={busy}
              style={{
                background: 'transparent', border: '1px solid var(--border)',
                color: 'var(--text-secondary)', borderRadius: 12, padding: '10px 16px', fontSize: 14,
                cursor: 'pointer',
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
          {error && <p style={errorStyle}>{error}</p>}
        </div>
      )}
    </section>
  )
}
