'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { QRCodeSVG } from 'qrcode.react'
import { createClient } from '@/lib/supabase/client'

/**
 * MY CLOVER — two-factor authentication (TOTP) control, shown inside the
 * account Security card. Wraps Supabase MFA:
 *   off      → "Enable" button
 *   enroll   → QR + manual secret, then a 6-digit code to verify
 *   codes    → the 10 one-time recovery codes, shown exactly once
 *   on       → status, remaining recovery codes, regenerate, disable
 *
 * Recovery codes are minted/stored server-side (/api/account/2fa/recovery-codes)
 * because Supabase MFA has none of its own. Styled to match the premium account
 * cards (ivory · forest green · gold).
 */

const GREEN = '#1C3F2A', GREEN_MID = '#2E6B50', GOLD = '#C79226'

const P: Record<string, string[]> = {
  shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
  shieldCheck: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M9 12l2 2 4-4'],
  copy: ['M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'],
  check: ['M20 6 9 17l-5-5'],
  refresh: ['M23 4v6h-6', 'M1 20v-6h6', 'M3.51 9a9 9 0 0 1 14.85-3.36L23 10', 'M1 14l4.64 4.36A9 9 0 0 0 20.49 15'],
  key: ['M12.65 10A6 6 0 1 0 7 16a6 6 0 0 0 5.65-4H17l2-2-2-2h-4.35z', 'M15 12h.01'],
  smartphone: ['M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z', 'M12 18h.01'],
  x: ['M18 6 6 18', 'M6 6l12 12'],
}
function Ico({ name, size = 16, stroke = 2, style }: { name: string; size?: number; stroke?: number; style?: React.CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" style={style} aria-hidden>
      {(P[name] ?? []).map((d, i) => <path key={i} d={d} />)}
    </svg>
  )
}

type Step = 'loading' | 'off' | 'enroll' | 'codes' | 'on' | 'disable'

// group a base32 secret into 4-char blocks for readability
const prettySecret = (s: string) => s.replace(/(.{4})/g, '$1 ').trim()

export default function TwoFactorAuth({ onToast }: { onToast?: (msg: string, ok: boolean) => void }) {
  const t = useTranslations('account')
  const tc = useTranslations('common')

  const [step, setStep] = useState<Step>('loading')
  const [busy, setBusy] = useState(false)
  const [remaining, setRemaining] = useState<number | null>(null)

  // enroll working state
  const [factorId, setFactorId] = useState('')
  const [qrUri, setQrUri] = useState('')
  const [secret, setSecret] = useState('')
  const [code, setCode] = useState('')
  const [codeErr, setCodeErr] = useState('')

  // recovery-codes display
  const [codes, setCodes] = useState<string[]>([])
  const [fromRegen, setFromRegen] = useState(false)

  const refreshRemaining = useCallback(async () => {
    try {
      const res = await fetch('/api/account/2fa/recovery-codes', { cache: 'no-store' })
      if (res.ok) setRemaining((await res.json()).remaining ?? null)
    } catch { /* non-fatal */ }
  }, [])

  // initial: is a verified TOTP factor already attached?
  const load = useCallback(async () => {
    try {
      const supabase = createClient()
      const { data } = await supabase.auth.mfa.listFactors()
      if ((data?.totp?.length ?? 0) > 0) {
        setStep('on')
        refreshRemaining()
      } else {
        setStep('off')
      }
    } catch {
      setStep('off')
    }
  }, [refreshRemaining])

  useEffect(() => { load() }, [load])

  // ── enroll ──────────────────────────────────────────────────────────────────
  async function startEnroll() {
    setBusy(true); setCodeErr(''); setCode('')
    try {
      const supabase = createClient()
      // clear any half-finished (unverified) factors first so enroll can't collide
      const { data: list } = await supabase.auth.mfa.listFactors()
      for (const f of list?.all ?? []) {
        if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id })
      }
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp' })
      if (error || !data) { onToast?.(t('security.twoFactor.errGeneric'), false); return }
      setFactorId(data.id)
      setQrUri(data.totp.uri)
      setSecret(data.totp.secret)
      setStep('enroll')
    } finally {
      setBusy(false)
    }
  }

  async function verifyEnroll() {
    const clean = code.replace(/\D/g, '')
    if (clean.length !== 6) { setCodeErr(t('security.twoFactor.invalidCode')); return }
    setBusy(true); setCodeErr('')
    try {
      const supabase = createClient()
      const { data: challenge, error: cErr } = await supabase.auth.mfa.challenge({ factorId })
      if (cErr || !challenge) { setCodeErr(t('security.twoFactor.errGeneric')); return }
      const { error: vErr } = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code: clean })
      if (vErr) { setCodeErr(t('security.twoFactor.invalidCode')); return }

      // verified → session is now AAL2 → mint recovery codes
      const res = await fetch('/api/account/2fa/recovery-codes', { method: 'POST' })
      if (!res.ok) { onToast?.(t('security.twoFactor.errGeneric'), false); setStep('on'); refreshRemaining(); return }
      setCodes((await res.json()).codes ?? [])
      setFromRegen(false)
      setStep('codes')
      onToast?.(t('security.twoFactor.enabledToast'), true)
    } finally {
      setBusy(false)
    }
  }

  function cancelEnroll() {
    // best-effort cleanup of the unverified factor we just created
    if (factorId) createClient().auth.mfa.unenroll({ factorId }).catch(() => {})
    setStep('off'); setCode(''); setCodeErr(''); setFactorId(''); setQrUri(''); setSecret('')
  }

  // ── recovery codes ──────────────────────────────────────────────────────────
  async function regenerate() {
    setBusy(true)
    try {
      const res = await fetch('/api/account/2fa/recovery-codes', { method: 'POST' })
      if (!res.ok) { onToast?.(t('security.twoFactor.errGeneric'), false); return }
      setCodes((await res.json()).codes ?? [])
      setFromRegen(true)
      setStep('codes')
    } finally {
      setBusy(false)
    }
  }

  function copyCodes() {
    navigator.clipboard.writeText(codes.join('\n')).then(
      () => onToast?.(t('security.twoFactor.copiedToast'), true),
      () => onToast?.(t('security.twoFactor.errGeneric'), false),
    )
  }

  function downloadCodes() {
    const blob = new Blob([`MY CLOVER — 2FA recovery codes\n\n${codes.join('\n')}\n`], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'myclover-recovery-codes.txt'
    a.click()
    URL.revokeObjectURL(url)
  }

  function finishCodes() {
    setCodes([]); setStep('on'); setRemaining(codes.length || 10)
    refreshRemaining()
  }

  // ── disable ─────────────────────────────────────────────────────────────────
  // Turning 2FA off is a sensitive action, so we re-authenticate with a fresh
  // code first — a stale open session (or a borrowed device) can't silently
  // remove the factor.
  function startDisable() {
    setCode(''); setCodeErr(''); setStep('disable')
  }

  async function confirmDisable() {
    const clean = code.replace(/\D/g, '')
    if (clean.length !== 6) { setCodeErr(t('security.twoFactor.invalidCode')); return }
    setBusy(true); setCodeErr('')
    try {
      const supabase = createClient()
      const { data: list } = await supabase.auth.mfa.listFactors()
      const totp = list?.totp?.[0]
      if (!totp) { setStep('off'); setRemaining(null); return } // nothing to disable

      // step-up: verify a current code before removing anything
      const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({ factorId: totp.id })
      if (chErr || !ch) { setCodeErr(t('security.twoFactor.errGeneric')); return }
      const { error: vErr } = await supabase.auth.mfa.verify({ factorId: totp.id, challengeId: ch.id, code: clean })
      if (vErr) { setCodeErr(t('security.twoFactor.invalidCode')); return }

      // code verified → remove every TOTP factor + clear recovery codes
      let failed = false
      for (const f of list.totp ?? []) {
        const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id })
        if (error) failed = true
      }
      if (failed) { onToast?.(t('security.twoFactor.errDisable'), false); return }
      await fetch('/api/account/2fa/recovery-codes', { method: 'DELETE' }).catch(() => {})
      setStep('off'); setRemaining(null); setCode('')
      onToast?.(t('security.twoFactor.disabledToast'), true)
    } finally {
      setBusy(false)
    }
  }

  // ── render ──────────────────────────────────────────────────────────────────
  const box: React.CSSProperties = { background: 'var(--bg-input)', border: '1px solid var(--border)' }

  return (
    <div className="mt-3 pt-3.5" style={{ borderTop: '1px dashed var(--border)' }}>
      <div className="flex items-center justify-between mb-2.5 px-0.5">
        <p className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>
          {t('security.twoFactor.title')}
        </p>
        {step === 'on' && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold"
            style={{ background: 'rgba(46,107,80,0.14)', color: 'var(--success)', border: '1px solid rgba(46,107,80,0.3)' }}>
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--success)' }} />
            {t('security.twoFactor.statusOn')}
          </span>
        )}
      </div>

      {/* LOADING */}
      {step === 'loading' && (
        <div className="rounded-xl px-3.5 py-4 text-center text-[13px]" style={{ ...box, color: 'var(--text-secondary)' }}>
          {tc('loading')}
        </div>
      )}

      {/* OFF — enable CTA */}
      {step === 'off' && (
        <div className="rounded-xl px-3.5 py-3 flex items-center gap-3" style={box}>
          <div className="grid place-items-center rounded-xl flex-shrink-0" style={{ width: 40, height: 40, background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--accent)' }}>
            <Ico name="shield" size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('security.twoFactor.offTitle')}</p>
            <p className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('security.twoFactor.offDesc')}</p>
          </div>
          {/* .tfa-cta rather than inline styles: this control renders on the ivory dashboard AND in the
              dark auth shell, and the two need different ink on the accent. See --accent-ink. */}
          <button onClick={startEnroll} disabled={busy} className="tfa-cta">
            {busy ? '…' : t('security.twoFactor.enable')}
            {!busy && (
              <svg className="tfa-cta-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12h13M13 6l6 6-6 6" />
              </svg>
            )}
          </button>
        </div>
      )}

      {/* ENROLL — QR + secret + code */}
      {step === 'enroll' && (
        <div className="rounded-xl p-4" style={box}>
          <p className="text-sm font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>{t('security.twoFactor.enrollTitle')}</p>
          <p className="text-[12px] mb-3" style={{ color: 'var(--text-secondary)' }}>{t('security.twoFactor.enrollHint')}</p>

          <div className="flex justify-center mb-3">
            <div style={{ background: '#fff', padding: 12, borderRadius: 14, border: '1px solid var(--border)' }}>
              <QRCodeSVG value={qrUri} size={168} level="M" fgColor={GREEN} bgColor="#ffffff" />
            </div>
          </div>

          {/* manual key */}
          <p className="text-[11px] mb-1" style={{ color: 'var(--text-secondary)' }}>{t('security.twoFactor.manualKey')}</p>
          <div className="rounded-lg px-3 py-2 mb-3 font-mono text-[13px] tracking-wide text-center select-all"
            style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)', wordBreak: 'break-all' }}>
            {prettySecret(secret)}
          </div>

          {/* code input */}
          <label className="block">
            <span className="text-xs font-medium block mb-1.5" style={{ color: 'var(--text-secondary)' }}>{t('security.twoFactor.codeLabel')}</span>
            <input value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setCodeErr('') }}
              inputMode="numeric" autoComplete="one-time-code" placeholder="000000" maxLength={6}
              onKeyDown={(e) => { if (e.key === 'Enter' && !busy) verifyEnroll() }}
              className="w-full rounded-lg px-3 py-2.5 text-center text-lg font-mono tracking-[0.4em] outline-none"
              style={{ background: 'var(--bg-card)', border: `1px solid ${codeErr ? 'var(--error)' : 'var(--border)'}`, color: 'var(--text-primary)' }} />
            {codeErr && <p className="text-[11px] mt-1.5" style={{ color: 'var(--error)' }}>{codeErr}</p>}
          </label>

          <div className="flex gap-2 mt-3">
            <button onClick={verifyEnroll} disabled={busy || code.length !== 6}
              className="flex-1 py-2.5 rounded-lg text-sm font-semibold"
              style={{ background: `linear-gradient(135deg,${GREEN},${GREEN_MID})`, color: '#fff', cursor: busy || code.length !== 6 ? 'not-allowed' : 'pointer', opacity: busy || code.length !== 6 ? 0.6 : 1 }}>
              {busy ? t('security.twoFactor.verifying') : t('security.twoFactor.verify')}
            </button>
            <button onClick={cancelEnroll} disabled={busy} className="px-4 py-2.5 rounded-lg text-sm" style={{ color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>
              {tc('cancel')}
            </button>
          </div>
        </div>
      )}

      {/* CODES — one-time recovery codes */}
      {step === 'codes' && (
        <div className="rounded-xl p-4" style={box}>
          <div className="flex items-center gap-2 mb-1">
            <Ico name="key" size={17} style={{ color: GOLD }} />
            <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('security.twoFactor.recoveryTitle')}</p>
          </div>
          <p className="text-[12px] mb-3" style={{ color: 'var(--text-secondary)' }}>{t('security.twoFactor.recoveryIntro')}</p>

          <div className="grid grid-cols-2 gap-2 mb-3">
            {codes.map((c) => (
              <div key={c} className="rounded-lg px-3 py-2 font-mono text-[13px] text-center tracking-wide"
                style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>
                {c}
              </div>
            ))}
          </div>

          <div className="rounded-lg px-3 py-2 mb-3 text-[11px] flex items-start gap-1.5"
            style={{ background: 'rgba(199,146,38,0.09)', border: '1px solid rgba(199,146,38,0.25)', color: 'var(--text-secondary)' }}>
            <span style={{ color: GOLD, flexShrink: 0 }}>⚠</span>
            <span>{t('security.twoFactor.recoveryWarn')}</span>
          </div>

          <div className="flex gap-2">
            <button onClick={copyCodes} className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer' }}>
              <Ico name="copy" size={14} /> {t('security.twoFactor.copyCodes')}
            </button>
            <button onClick={downloadCodes} className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer' }}>
              <Ico name="download" size={14} /> {t('security.twoFactor.downloadCodes')}
            </button>
          </div>

          <button onClick={finishCodes} className="w-full mt-2 py-2.5 rounded-lg text-sm font-semibold" style={{ background: 'var(--accent)', color: 'var(--accent-ink)', cursor: 'pointer' }}>
            {t('security.twoFactor.savedContinue')}
          </button>
        </div>
      )}

      {/* ON — status + manage */}
      {step === 'on' && (
        <div className="rounded-xl px-3.5 py-3" style={box}>
          <div className="flex items-center gap-3">
            <div className="grid place-items-center rounded-xl flex-shrink-0" style={{ width: 40, height: 40, background: `linear-gradient(135deg,${GREEN},${GREEN_MID})`, color: '#fff' }}>
              <Ico name="shieldCheck" size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('security.twoFactor.onTitle')}</p>
              <p className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                {remaining !== null
                  ? t('security.twoFactor.codesRemaining', { count: remaining })
                  : t('security.twoFactor.onDesc')}
              </p>
            </div>
          </div>

          <div className="flex gap-2 mt-3">
            <button onClick={regenerate} disabled={busy} className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
              <Ico name="refresh" size={14} /> {t('security.twoFactor.regenerate')}
            </button>
            <button onClick={startDisable} disabled={busy} className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold" style={{ background: 'rgba(192,73,47,0.07)', border: '1px solid rgba(192,73,47,0.24)', color: 'var(--error)', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
              <Ico name="x" size={14} /> {t('security.twoFactor.disable')}
            </button>
          </div>
        </div>
      )}

      {/* DISABLE — re-authenticate with a fresh code before turning 2FA off */}
      {step === 'disable' && (
        <div className="rounded-xl p-4" style={box}>
          <p className="text-sm font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>{t('security.twoFactor.confirmDisable')}</p>
          <p className="text-[12px] mb-3" style={{ color: 'var(--text-secondary)' }}>{t('security.twoFactor.disableHint')}</p>
          <label className="block">
            <span className="text-xs font-medium block mb-1.5" style={{ color: 'var(--text-secondary)' }}>{t('security.twoFactor.codeLabel')}</span>
            <input value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setCodeErr('') }}
              inputMode="numeric" autoComplete="one-time-code" autoFocus placeholder="000000" maxLength={6}
              onKeyDown={(e) => { if (e.key === 'Enter' && !busy) confirmDisable() }}
              className="w-full rounded-lg px-3 py-2.5 text-center text-lg font-mono tracking-[0.4em] outline-none"
              style={{ background: 'var(--bg-card)', border: `1px solid ${codeErr ? 'var(--error)' : 'var(--border)'}`, color: 'var(--text-primary)' }} />
            {codeErr && <p className="text-[11px] mt-1.5" style={{ color: 'var(--error)' }}>{codeErr}</p>}
          </label>
          <div className="flex gap-2 mt-3">
            <button onClick={confirmDisable} disabled={busy || code.length !== 6}
              className="flex-1 py-2.5 rounded-lg text-sm font-semibold"
              style={{ background: 'rgba(192,73,47,0.9)', color: '#fff', cursor: busy || code.length !== 6 ? 'not-allowed' : 'pointer', opacity: busy || code.length !== 6 ? 0.6 : 1 }}>
              {busy ? t('security.twoFactor.verifying') : t('security.twoFactor.disable')}
            </button>
            <button onClick={() => { setStep('on'); setCode(''); setCodeErr('') }} disabled={busy} className="px-4 py-2.5 rounded-lg text-sm" style={{ color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>
              {tc('cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
