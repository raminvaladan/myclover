'use client'

/**
 * Presenter for the public verify page — pure, driven by props so it can be previewed with a mock bundle.
 * The container (page.tsx) fetches GET /api/lottery/:id/verify and runs the open-source checker.
 * A premium "provably-fair audit" layout: a verdict hero (animated success seal), a verification
 * timeline for each recomputed check, and elegant public-input hash blocks — all on the brand palette.
 */

import { useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'
import PageLoader from '@/components/PageLoader'
import { type VerifyBundle, type VerifyReport, type CheckId, type VerifyBundlePayment } from '@/lib/draw-verify'
import { explorerAddressUrl, explorerBlockUrl, explorerTxUrl, networkFromDbValue } from '@/lib/network'

export type VerifyPhase = 'loading' | 'done' | 'notVerifiable' | 'notFound' | 'error'

const CHECK_ORDER: CheckId[] = ['commitment', 'participantsHash', 'weights', 'masterSeed', 'winners']
const Check = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4 4L19 7" /></svg>
)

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
      className="vf-copy" style={done ? { color: 'var(--success)', borderColor: 'rgba(46,107,80,0.4)' } : undefined}
    >
      {done ? t('copied') : t('copy')}
    </button>
  )
}

function HashField({ label, value, children }: { label: string; value?: string | null; children?: React.ReactNode }) {
  return (
    <div className="vf-hash">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="vf-hash-label">{label}</span>
        <div className="flex items-center gap-2">{children}<Copy value={value} /></div>
      </div>
      <p className="font-mono break-all" style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.5 }}>{value || '—'}</p>
    </div>
  )
}

function Dot({ ok }: { ok: boolean }) {
  return (
    <span className="vf-dot" style={{ background: ok ? 'var(--success)' : 'var(--error)' }}>
      {ok ? <Check /> : '✕'}
    </span>
  )
}

function Notice({ tone, text, onRetry, retryLabel }: { tone: 'muted' | 'error'; text: string; onRetry?: () => void; retryLabel?: string }) {
  return (
    <div className="vf-card flex items-center justify-between gap-3" style={{ padding: '18px 20px' }}>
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
  const passed = report ? report.checks.filter(c => c.ok).length : 0
  const total = report ? report.checks.length : 0

  // On-chain payments: the bundle carries totals + a bounded first page; the rest is paged on demand so the
  // page never renders tens of thousands of rows at once. `loaded` = preview ⧺ whatever the user pulled.
  const [extraPayments, setExtraPayments] = useState<VerifyBundlePayment[]>([])
  const [loadingMore, setLoadingMore] = useState(false)
  const payments = [...(bundle?.payments ?? []), ...extraPayments]
  const totalPayments = bundle?.payments_summary?.total_payments ?? payments.length
  const ticketTotal = bundle?.payments_summary?.total_tickets ?? payments.reduce((n, p) => n + p.ticket_count, 0)
  const hasMorePayments = payments.length < totalPayments

  async function loadMorePayments() {
    if (loadingMore) return
    setLoadingMore(true)
    try {
      const res = await fetch(`/api/lottery/${id}/payments?offset=${payments.length}&limit=50`, { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        if (Array.isArray(data?.items)) {
          // Dedupe by tx_hash on append: a stray double-invoke can't produce duplicate React keys or rows.
          setExtraPayments(prev => {
            const seen = new Set([...(bundle?.payments ?? []), ...prev].map(p => p.tx_hash))
            const fresh = (data.items as VerifyBundlePayment[]).filter(p => !seen.has(p.tx_hash))
            return fresh.length ? [...prev, ...fresh] : prev
          })
        }
      }
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <div className="min-h-screen" style={{ background: 'var(--bg-primary)' }}>
      <div className="max-w-2xl mx-auto px-4 py-8 sm:py-12">
        {/* header */}
        <div className="vf-head">
          <div className="flex items-center gap-2 mb-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="" width={22} height={22} style={{ display: 'block' }} onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
            <span className="vf-brand">MY CLOVER</span>
          </div>
          <h1 className="vf-title">{t('title')}</h1>
          <p className="vf-tagline">{t('tagline')}</p>
          {bundle?.title && (
            <Link href={`/lottery/${id}`} className="vf-back">← {bundle.title}</Link>
          )}
        </div>

        <div className="mt-7">
          {phase === 'loading' && (
            <div className="vf-card vf-loading">
              <PageLoader minHeight="132px" size={104} />
              <span className="vf-loading-t">{t('verifying')}</span>
            </div>
          )}

          {phase === 'notFound' && <Notice tone="muted" text={t('notFound')} />}
          {phase === 'error' && <Notice tone="error" text={t('loadError')} onRetry={onRetry} retryLabel="↻" />}
          {phase === 'notVerifiable' && (
            <div className="vf-card" style={{ padding: '22px 22px' }}>
              <div className="flex items-center gap-3">
                <LottieIcon src="/lottie/otp_Interaction.json" style={{ width: 44, height: 34, flexShrink: 0 }} />
                <p className="font-bold" style={{ fontSize: 15, color: 'var(--text-primary)' }}>{t('notVerifiableTitle')}</p>
              </div>
              <p className="mt-2" style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{t('notVerifiableNote')}</p>
              {status && <p className="mt-2.5 text-xs" style={{ color: 'var(--text-secondary)' }}>status: <span className="font-mono">{status}</span></p>}
            </div>
          )}

          {phase === 'done' && report && (
            <>
              {/* ── verdict hero ── */}
              <div className={`vf-hero ${report.ok ? 'ok' : 'bad'}`}>
                <div className="vf-hero-glow" aria-hidden />
                <div className="vf-seal">
                  {report.ok
                    ? <LottieIcon src="/lottie/success_status.json" style={{ width: 78, height: 78 }} />
                    : <span aria-hidden style={{ fontSize: 46 }}>⚠️</span>}
                </div>
                <p className="vf-verdict">{report.ok ? t('verifiedTitle') : t('failedTitle')}</p>
                <p className="vf-verdict-note">{report.ok ? t('verifiedNote') : t('failedNote')}</p>
                {total > 0 && (
                  <span className="vf-pill" style={report.ok ? undefined : { background: 'rgba(192,73,47,0.16)', borderColor: 'rgba(192,73,47,0.4)', color: '#f0a08c' }}>
                    <Check /> {passed}/{total}
                  </span>
                )}
              </div>

              {/* ── verification timeline ── */}
              <div className="vf-timeline">
                {CHECK_ORDER.map((cid, i) => {
                  const c = report.checks.find(x => x.id === cid)
                  if (!c) return null
                  return (
                    <div className="vf-step" key={cid} style={{ animationDelay: `${i * 70}ms` }}>
                      <div className="vf-rail">
                        <div className={`vf-node ${c.ok ? 'ok' : 'bad'}`}>{c.ok ? <Check /> : <span style={{ fontSize: 13, fontWeight: 700 }}>✕</span>}</div>
                        <div className="vf-line" />
                      </div>
                      <div className="vf-step-body">
                        <div className="vf-card" style={{ padding: '13px 16px' }}>
                          <div className="flex items-center justify-between gap-2">
                            <p className="vf-check-title">{t(`${cid}Title`)}</p>
                            <span className={`vf-badge ${c.ok ? 'ok' : 'bad'}`}>{c.ok ? t('pass') : t('fail')}</span>
                          </div>
                          <p className="vf-check-desc">{t(`${cid}Desc`)}</p>
                          {cid === 'weights' && c.info && <p className="vf-check-info">{t('entriesVerified', { count: c.info.entries ?? 0 })}</p>}
                          {cid === 'winners' && c.info && <p className="vf-check-info">{t('winnersMatched', { count: c.info.count ?? 0 })}</p>}
                          {(cid === 'commitment' || cid === 'participantsHash' || cid === 'masterSeed') && (
                            <p className="vf-check-hash" style={c.ok ? undefined : { color: 'var(--error)' }}>{short(c.actual)}</p>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* ── recomputed winners ── */}
              {report.winners.length > 0 && (
                <div className="vf-section">
                  <p className="vf-section-title">{t('recomputedWinners')}</p>
                  {report.winners.map(w => (
                    <div key={w.place} className="vf-winner">
                      <span className="vf-place">{w.place}</span>
                      <span className="vf-place-label">{t('place', { place: w.place })}</span>
                      <span style={{ flex: 1 }} />
                      <span className="vf-winnum">{w.winningNumber}</span>
                      <Dot ok={w.matches} />
                    </div>
                  ))}
                </div>
              )}

              {/* ── public inputs ── */}
              <div className="vf-section">
                <p className="vf-section-title">{t('inputsTitle')}</p>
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

              {/* ── on-chain payments: the entry set, reconciled against the chain (paged for big draws) ── */}
              {totalPayments > 0 && (
                <div className="vf-section">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="vf-section-title">{t('paymentsTitle')}</p>
                    <span className="vf-pay-sum">{t('paymentsSummary', { tickets: ticketTotal, payments: totalPayments })}</span>
                  </div>
                  <p className="vf-pay-note">{t('paymentsNote')}</p>
                  {/* capped-height + scroll so even a bounded page can't stretch the layout */}
                  <div className="vf-pay-scroll">
                    {payments.map(p => {
                      const code = networkFromDbValue(p.network)
                      return (
                        <div key={p.tx_hash} className="vf-pay">
                          <div className="vf-pay-row">
                            <a href={explorerTxUrl(p.tx_hash, code)} target="_blank" rel="noopener noreferrer" className="vf-pay-hash" title={t('viewTx')}>
                              {short(p.tx_hash, 12, 10)} ↗
                            </a>
                            <span className="vf-pay-count">{t('paymentsTickets', { count: p.ticket_count })}</span>
                          </div>
                          {p.from_address && (
                            <div className="vf-pay-payer">
                              <span>{t('payer')}</span>
                              <a href={explorerAddressUrl(p.from_address, code)} target="_blank" rel="noopener noreferrer">{short(p.from_address, 8, 6)} ↗</a>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  {hasMorePayments && (
                    <button type="button" className="vf-pay-more" onClick={loadMorePayments} disabled={loadingMore}>
                      {loadingMore ? t('loadingMore') : t('loadMore', { count: totalPayments - payments.length })}
                    </button>
                  )}
                </div>
              )}

              {/* ── how it works ── */}
              <div className="vf-how">
                <p className="vf-section-title" style={{ marginBottom: 14 }}>{t('howTitle')}</p>
                <div className="vf-steps">
                  {[t('how1'), t('how2'), t('how3'), t('how4')].map((s, i) => (
                    <div key={i} className="vf-how-step">
                      <span className="vf-how-num">{i + 1}</span>
                      <p>{s}</p>
                    </div>
                  ))}
                </div>
                <p className="vf-open">🔎 {t('openSource')}</p>
              </div>
            </>
          )}
        </div>
      </div>

      <style>{`
        .vf-brand { font-size: 12px; font-weight: 800; letter-spacing: 0.16em; color: var(--accent); text-transform: uppercase; }
        .vf-title { font-family: var(--font-cormorant), 'Cormorant Garamond', serif; font-size: 34px; font-weight: 600; color: var(--accent); margin: 3px 0 0; letter-spacing: .01em; line-height: 1.1; }
        .vf-tagline { font-size: 14px; color: var(--text-secondary); line-height: 1.55; margin: 8px 0 0; max-width: 520px; }
        .vf-back { display: inline-flex; align-items: center; gap: 6px; margin-top: 14px; font-size: 14px; font-weight: 600; color: var(--accent-hover); text-decoration: none; }
        .vf-back:hover { text-decoration: underline; }

        .vf-card { background: var(--bg-card); border: 1px solid var(--border); border-radius: 16px; box-shadow: 0 2px 12px rgba(28,63,42,0.05); }
        /* the clover keeps turning while the checker recomputes the draw — same loader as every page */
        .vf-loading { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 22px 20px 26px; }
        .vf-loading-t { font-size: 14px; color: var(--text-secondary); }

        /* verdict hero */
        .vf-hero { position: relative; overflow: hidden; border-radius: 24px; padding: 32px 24px 26px; display: flex; flex-direction: column; align-items: center; text-align: center; animation: vfIn .5s cubic-bezier(.2,.7,.2,1) both; }
        .vf-hero.ok { background: linear-gradient(150deg,#1C3F2A 0%,#16361F 55%,#102b19 100%); border: 1px solid rgba(199,146,38,0.30); box-shadow: 0 22px 60px -26px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.05); }
        .vf-hero.bad { background: linear-gradient(150deg,#3a1c16 0%,#2a1310 100%); border: 1px solid rgba(192,73,47,0.4); }
        .vf-hero-glow { position: absolute; top: 0; right: 0; width: 320px; height: 320px; pointer-events: none; background: radial-gradient(circle, rgba(232,197,120,0.16) 0%, transparent 68%); transform: translate(26%,-34%); }
        .vf-seal { position: relative; width: 108px; height: 108px; display: flex; align-items: center; justify-content: center; border-radius: 50%; margin-bottom: 12px; background: radial-gradient(circle at 40% 35%, rgba(232,197,120,0.26), rgba(28,63,42,0.08) 72%); border: 1px solid rgba(232,197,120,0.28); }
        .vf-verdict { position: relative; font-family: var(--font-cormorant), 'Cormorant Garamond', serif; font-size: 25px; font-weight: 600; color: var(--gold-lite); margin: 0; }
        .vf-hero.bad .vf-verdict { color: #f0a08c; }
        .vf-verdict-note { position: relative; font-size: 13.5px; color: rgba(255,255,255,0.62); line-height: 1.55; margin: 8px 0 0; max-width: 440px; }
        .vf-pill { position: relative; display: inline-flex; align-items: center; gap: 6px; margin-top: 16px; padding: 5px 14px; border-radius: 999px; font-size: 13px; font-weight: 800; background: rgba(232,197,120,0.14); border: 1px solid rgba(232,197,120,0.34); color: var(--gold-lite); font-variant-numeric: tabular-nums; }

        /* timeline */
        .vf-timeline { margin-top: 22px; }
        .vf-step { display: flex; gap: 14px; animation: vfIn .45s cubic-bezier(.2,.7,.2,1) both; }
        .vf-rail { display: flex; flex-direction: column; align-items: center; flex-shrink: 0; }
        .vf-node { width: 30px; height: 30px; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: #fff; flex-shrink: 0; box-shadow: 0 3px 10px rgba(28,63,42,0.24); }
        .vf-node.ok { background: linear-gradient(135deg,#1C3F2A,#2E6B50); }
        .vf-node.bad { background: var(--error); }
        .vf-line { flex: 1; width: 2px; min-height: 14px; background: linear-gradient(var(--accent-hover), rgba(28,63,42,0.12)); margin: 3px 0; }
        .vf-step:last-child .vf-line { display: none; }
        .vf-step-body { flex: 1; min-width: 0; padding-bottom: 14px; }
        .vf-check-title { font-size: 14.5px; font-weight: 700; color: var(--text-primary); margin: 0; }
        .vf-badge { font-size: 11px; font-weight: 700; padding: 2px 9px; border-radius: 999px; flex-shrink: 0; white-space: nowrap; }
        .vf-badge.ok { color: var(--success); background: rgba(46,107,80,0.12); border: 1px solid rgba(46,107,80,0.25); }
        .vf-badge.bad { color: var(--error); background: rgba(192,73,47,0.1); border: 1px solid rgba(192,73,47,0.25); }
        .vf-check-desc { font-size: 12.5px; color: var(--text-secondary); line-height: 1.55; margin: 6px 0 0; }
        .vf-check-info { font-size: 12px; font-weight: 600; color: var(--accent-hover); margin: 8px 0 0; }
        .vf-check-hash { font-family: monospace; font-size: 11px; color: var(--text-secondary); margin: 8px 0 0; word-break: break-all; }

        /* sections */
        .vf-section { margin-top: 20px; background: var(--bg-card); border: 1px solid var(--border); border-radius: 18px; padding: 18px 20px; box-shadow: 0 2px 12px rgba(28,63,42,0.05); animation: vfIn .5s both; }
        .vf-section-title { font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.1em; color: var(--text-secondary); margin: 0 0 4px; }
        .vf-winner { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-top: 1px solid var(--border); }
        .vf-winner:first-of-type { border-top: none; }
        .vf-place { width: 24px; height: 24px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 800; background: var(--bg-input); color: var(--accent); flex-shrink: 0; }
        .vf-place-label { font-size: 12.5px; color: var(--text-secondary); }
        .vf-winnum { font-family: monospace; font-weight: 700; font-size: 15px; color: var(--text-primary); font-variant-numeric: tabular-nums; letter-spacing: 0.04em; }
        .vf-dot { width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; color: #fff; font-size: 12px; flex-shrink: 0; }

        /* on-chain payments */
        .vf-pay-sum { font-size: 11.5px; font-weight: 700; color: var(--accent-hover); font-variant-numeric: tabular-nums; white-space: nowrap; }
        .vf-pay-note { font-size: 12.5px; color: var(--text-secondary); line-height: 1.55; margin: 6px 0 4px; }
        /* cap the height so a big draw's payments scroll inside the card instead of stretching the page */
        .vf-pay-scroll { max-height: 420px; overflow-y: auto; margin: 0 -4px; padding: 0 4px; }
        .vf-pay { padding: 10px 0; border-top: 1px solid var(--border); }
        .vf-pay-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        .vf-pay-hash { font-family: monospace; font-size: 12px; color: var(--accent-hover); text-decoration: none; word-break: break-all; }
        .vf-pay-hash:hover { text-decoration: underline; }
        .vf-pay-count { font-size: 11px; font-weight: 700; padding: 2px 9px; border-radius: 999px; flex-shrink: 0; white-space: nowrap; color: var(--accent); background: var(--bg-input); border: 1px solid var(--border); }
        .vf-pay-payer { display: flex; align-items: center; gap: 7px; margin-top: 5px; font-size: 11px; color: var(--text-secondary); }
        .vf-pay-payer a { font-family: monospace; color: var(--text-secondary); text-decoration: none; }
        .vf-pay-payer a:hover { color: var(--accent); text-decoration: underline; }
        .vf-pay-more { width: 100%; margin-top: 12px; padding: 9px 12px; border-radius: 10px; font-size: 12.5px; font-weight: 700; color: var(--accent); background: var(--bg-input); border: 1px solid var(--border); cursor: pointer; transition: color .15s, border-color .15s; }
        .vf-pay-more:hover:not(:disabled) { color: var(--accent-hover); border-color: var(--accent-hover); }
        .vf-pay-more:disabled { opacity: 0.6; cursor: default; }

        /* hashes */
        .vf-hash { padding: 11px 0; border-top: 1px solid var(--border); }
        .vf-hash:first-of-type { border-top: none; padding-top: 4px; }
        .vf-hash-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.07em; color: var(--text-secondary); }
        .vf-copy { font-size: 11px; padding: 3px 9px; border-radius: 8px; background: var(--bg-input); border: 1px solid var(--border); color: var(--text-secondary); cursor: pointer; transition: color .15s, border-color .15s; }
        .vf-copy:hover { color: var(--accent); border-color: var(--accent-hover); }

        /* how it works */
        .vf-how { margin-top: 20px; background: var(--bg-input); border: 1px solid var(--border); border-radius: 18px; padding: 18px 20px; }
        .vf-steps { display: flex; flex-direction: column; gap: 13px; }
        .vf-how-step { display: flex; gap: 12px; align-items: flex-start; }
        .vf-how-num { width: 24px; height: 24px; border-radius: 50%; flex-shrink: 0; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 800; color: #fff; background: linear-gradient(135deg,#1C3F2A,#2E6B50); }
        .vf-how-step p { font-size: 12.5px; color: var(--text-secondary); line-height: 1.55; margin: 2px 0 0; }
        .vf-open { font-size: 12px; color: var(--text-secondary); line-height: 1.5; margin: 15px 0 0; padding-top: 13px; border-top: 1px solid var(--border); }

        @keyframes vfIn { from { opacity: 0; transform: translateY(12px) } to { opacity: 1; transform: none } }
      `}</style>
    </div>
  )
}
