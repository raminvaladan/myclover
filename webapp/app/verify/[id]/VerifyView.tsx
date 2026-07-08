'use client'

/**
 * Presenter for the public verify page — pure, driven by props so it can be previewed with a mock bundle.
 * The container (page.tsx) fetches GET /api/lottery/:id/verify and runs the open-source checker.
 */

import { useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { type VerifyBundle, type VerifyReport, type CheckId } from '@/lib/draw-verify'
import { explorerBlockUrl, networkFromDbValue } from '@/lib/network'

export type VerifyPhase = 'loading' | 'done' | 'notVerifiable' | 'notFound' | 'error'

const CHECK_ORDER: CheckId[] = ['commitment', 'participantsHash', 'weights', 'masterSeed', 'winners']

function short(h?: string, head = 16, tail = 12): string {
  if (!h) return '—'
  return h.length <= head + tail + 1 ? h : `${h.slice(0, head)}…${h.slice(-tail)}`
}

function Copy({ value }: { value?: string | null }) {
  const t = useTranslations('verify')
  const [done, setDone] = useState(false)
  if (!value) return null
  return (
    <button
      onClick={() => navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }, () => {})}
      className="text-[11px] px-1.5 py-0.5 rounded-md transition-colors flex-shrink-0"
      style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: done ? 'var(--success)' : 'var(--text-secondary)', cursor: 'pointer' }}
    >
      {done ? t('copied') : t('copy')}
    </button>
  )
}

function HashField({ label, value, children }: { label: string; value?: string | null; children?: React.ReactNode }) {
  return (
    <div className="py-2.5" style={{ borderTop: '1px solid var(--border)' }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase" style={{ letterSpacing: '0.07em', color: 'var(--text-secondary)' }}>{label}</span>
        <div className="flex items-center gap-2">
          {children}
          <Copy value={value} />
        </div>
      </div>
      <p className="font-mono mt-1 break-all" style={{ fontSize: 12, color: 'var(--text-primary)' }}>{value || '—'}</p>
    </div>
  )
}

function Verdict({ ok }: { ok: boolean }) {
  return (
    <span
      className="inline-flex items-center justify-center rounded-full flex-shrink-0 font-bold"
      style={{ width: 22, height: 22, fontSize: 13, color: '#fff', background: ok ? 'var(--success)' : 'var(--error)' }}
    >
      {ok ? '✓' : '✕'}
    </span>
  )
}

function Notice({ tone, text, onRetry, retryLabel }: { tone: 'muted' | 'error'; text: string; onRetry?: () => void; retryLabel?: string }) {
  return (
    <div className="rounded-2xl p-5 flex items-center justify-between gap-3" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
      <p style={{ fontSize: 14, color: tone === 'error' ? 'var(--error)' : 'var(--text-secondary)' }}>{text}</p>
      {onRetry && (
        <button onClick={onRetry} className="text-sm px-3 py-1.5 rounded-lg flex-shrink-0" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: 'pointer' }}>
          {retryLabel}
        </button>
      )}
    </div>
  )
}

export default function VerifyView({
  id,
  phase,
  bundle,
  report,
  status,
  onRetry,
}: {
  id: string
  phase: VerifyPhase
  bundle: VerifyBundle | null
  report: VerifyReport | null
  status: string
  onRetry: () => void
}) {
  const t = useTranslations('verify')
  const netCode = networkFromDbValue(bundle?.beacon?.network)
  const blockHeight = bundle?.beacon?.block_height ?? null

  return (
    <div className="min-h-screen" style={{ background: 'var(--bg-primary)' }}>
      <div className="max-w-2xl mx-auto px-4 py-8 sm:py-12">
        {/* header */}
        <div className="flex items-center gap-2 mb-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" width={22} height={22} style={{ display: 'block' }} onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
          <span className="text-xs font-bold uppercase" style={{ letterSpacing: '0.14em', color: 'var(--accent)' }}>MY CLOVER</span>
        </div>
        <h1 className="font-bold" style={{ fontSize: 26, color: 'var(--text-primary)' }}>{t('title')}</h1>
        <p className="mt-1" style={{ fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.5 }}>{t('tagline')}</p>
        {bundle?.title && (
          <Link href={`/lottery/${id}`} className="inline-flex items-center gap-1.5 mt-3 text-sm font-medium hover:underline" style={{ color: 'var(--accent-hover)' }}>
            ← {bundle.title}
          </Link>
        )}

        <div className="mt-6">
          {phase === 'loading' && (
            <div className="flex items-center gap-3 rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
              <div className="rounded-full" style={{ width: 22, height: 22, border: '3px solid var(--border)', borderTopColor: 'var(--accent)', animation: 'clover-spin-slow 0.8s linear infinite' }} />
              <span style={{ fontSize: 14, color: 'var(--text-secondary)' }}>{t('verifying')}</span>
            </div>
          )}

          {phase === 'notFound' && <Notice tone="muted" text={t('notFound')} />}
          {phase === 'error' && <Notice tone="error" text={t('loadError')} onRetry={onRetry} retryLabel="↻" />}
          {phase === 'notVerifiable' && (
            <div className="rounded-2xl p-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
              <p className="font-bold" style={{ fontSize: 15, color: 'var(--text-primary)' }}>🔒 {t('notVerifiableTitle')}</p>
              <p className="mt-1.5" style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{t('notVerifiableNote')}</p>
              {status && <p className="mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>status: <span className="font-mono">{status}</span></p>}
            </div>
          )}

          {phase === 'done' && report && (
            <>
              {/* overall verdict */}
              <div
                className="rounded-2xl p-5 mb-5"
                style={{
                  background: report.ok ? 'linear-gradient(135deg, rgba(46,107,80,0.10), rgba(46,107,80,0.03))' : 'rgba(192,73,47,0.06)',
                  border: `1px solid ${report.ok ? 'rgba(46,107,80,0.35)' : 'rgba(192,73,47,0.35)'}`,
                }}
              >
                <div className="flex items-center gap-3">
                  <span style={{ fontSize: 30, lineHeight: 1 }}>{report.ok ? '🛡️' : '⚠️'}</span>
                  <div>
                    <p className="font-bold" style={{ fontSize: 17, color: report.ok ? 'var(--success)' : 'var(--error)' }}>
                      {report.ok ? t('verifiedTitle') : t('failedTitle')}
                    </p>
                    <p className="mt-0.5" style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      {report.ok ? t('verifiedNote') : t('failedNote')}
                    </p>
                  </div>
                </div>
              </div>

              {/* the checks */}
              <div className="rounded-2xl overflow-hidden" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                {CHECK_ORDER.map((cid, i) => {
                  const c = report.checks.find(x => x.id === cid)
                  if (!c) return null
                  return (
                    <div key={cid} className="p-4" style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border)' }}>
                      <div className="flex items-start gap-3">
                        <Verdict ok={c.ok} />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <p className="font-semibold" style={{ fontSize: 14.5, color: 'var(--text-primary)' }}>{t(`${cid}Title`)}</p>
                            <span
                              className="text-[11px] px-2 py-0.5 rounded-full font-semibold flex-shrink-0"
                              style={{ color: c.ok ? 'var(--success)' : 'var(--error)', background: c.ok ? 'rgba(46,107,80,0.1)' : 'rgba(192,73,47,0.1)' }}
                            >
                              {c.ok ? t('pass') : t('fail')}
                            </span>
                          </div>
                          <p className="mt-1" style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>{t(`${cid}Desc`)}</p>
                          {cid === 'weights' && c.info && (
                            <p className="mt-1.5 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('entriesVerified', { count: c.info.entries ?? 0 })}</p>
                          )}
                          {cid === 'winners' && c.info && (
                            <p className="mt-1.5 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('winnersMatched', { count: c.info.count ?? 0 })}</p>
                          )}
                          {(cid === 'commitment' || cid === 'participantsHash' || cid === 'masterSeed') && (
                            <p className="mt-1.5 font-mono break-all" style={{ fontSize: 11, color: c.ok ? 'var(--text-secondary)' : 'var(--error)' }}>{short(c.actual)}</p>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* recomputed winners */}
              {report.winners.length > 0 && (
                <div className="rounded-2xl overflow-hidden mt-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <p className="px-4 pt-4 pb-2 text-[11px] font-semibold uppercase" style={{ letterSpacing: '0.08em', color: 'var(--text-secondary)' }}>{t('recomputedWinners')}</p>
                  {report.winners.map(w => (
                    <div key={w.place} className="flex items-center justify-between gap-3 px-4 py-2.5" style={{ borderTop: '1px solid var(--border)' }}>
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="inline-flex items-center justify-center rounded-full flex-shrink-0 font-bold" style={{ width: 24, height: 24, fontSize: 11, background: 'var(--bg-input)', color: 'var(--accent)' }}>{w.place}</span>
                        <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('place', { place: w.place })}</span>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <span className="font-mono font-bold tabular-nums" style={{ fontSize: 15, color: 'var(--text-primary)' }}>{w.winningNumber}</span>
                        <Verdict ok={w.matches} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* public inputs */}
              <div className="rounded-2xl p-4 mt-5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <p className="text-[11px] font-semibold uppercase mb-1" style={{ letterSpacing: '0.08em', color: 'var(--text-secondary)' }}>{t('inputsTitle')}</p>
                <HashField label={t('commitment')} value={bundle?.commitment} />
                <HashField label={t('serverSeed')} value={bundle?.server_seed} />
                <HashField label={t('masterSeed')} value={bundle?.master_seed} />
                <HashField label={t('participantsHash')} value={bundle?.participants_hash} />
                <HashField label={t('beaconBlock')} value={bundle?.beacon?.block_hash}>
                  {blockHeight != null && (
                    <a href={explorerBlockUrl(blockHeight, netCode)} target="_blank" rel="noopener noreferrer" className="text-[11px] hover:underline" style={{ color: 'var(--accent-hover)' }}>
                      #{blockHeight} · {t('viewBlock')} ↗
                    </a>
                  )}
                </HashField>
              </div>

              {/* explainer */}
              <div className="mt-5 rounded-2xl p-4" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <p className="font-semibold mb-2" style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>{t('howTitle')}</p>
                <ol className="space-y-1.5" style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.55, listStyle: 'decimal', paddingLeft: 18 }}>
                  <li>{t('how1')}</li>
                  <li>{t('how2')}</li>
                  <li>{t('how3')}</li>
                  <li>{t('how4')}</li>
                </ol>
                <p className="mt-3 pt-3 text-xs" style={{ borderTop: '1px solid var(--border)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>🔎 {t('openSource')}</p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
