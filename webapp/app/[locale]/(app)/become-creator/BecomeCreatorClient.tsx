'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { createClient, authedRealtime } from '@/lib/supabase/client'
import { useTranslations, useLocale } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'
import PageLoader from '@/components/PageLoader'

/* ── shapes returned by GET /api/creator/access ── */
interface CreatorApplication {
  id: string
  status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'cancelled'
  social_platform: string | null
  social_handle: string | null
  social_url: string | null
  follower_count: number | null
  avg_participation: string | null
  post_url: string | null
  screenshot_url: string | null
  description: string | null
  unique_code: string
  code_expires_at: string
  reject_reason: string | null
  reviewed_at: string | null
  submitted_at: string | null
  created_at: string
}
interface PendingInvite {
  id: string
  inviter_username: string | null
  mode: 'paid'
  price_sun: number | null
  expires_at: string
  created_at: string
}
interface AccessData {
  is_creator: boolean
  creator_source: string | null
  intake: { mode?: string; min_followers?: number; weekly_approval_cap?: number }
  config: { code_ttl_days?: number; must_stay_posted_days?: number }
  application: CreatorApplication | null
  pending_invites: PendingInvite[]
  native_symbol: string
  native_decimals: number
}

/* ── shape returned by GET /api/creator-media-kit (admin-authored, see /admin/creators) ── */
interface MediaKit {
  captionTemplate: string // '' ⇒ keep the localized default below
  asset: { url: string; name: string; size: number; updatedAt: string | null } | null
}

const PLATFORMS = ['instagram', 'youtube', 'telegram', 'tiktok', 'x', 'other'] as const
type Platform = (typeof PLATFORMS)[number]

const PLATFORM_ICONS: Record<Platform, string> = {
  instagram: '/icons/instagram.png',
  youtube: '/icons/youtube.png',
  telegram: '/icons/telegram.png',
  tiktok: '/icons/tiktok.png',
  x: '/icons/x-twitter.png',
  other: '/icons/link.png',
}

const fmtBytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

export default function BecomeCreatorPage() {
  const router = useRouter()
  const t = useTranslations('creatorAccess')
  const locale = useLocale()

  const [data, setData] = useState<AccessData | null>(null)
  const [kit, setKit] = useState<MediaKit | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState<'code' | 'caption' | null>(null)
  const [invBusy, setInvBusy] = useState<string | null>(null) // invite id being acted on
  const [processing, setProcessing] = useState(false)          // a paid invite is settling on-chain
  const [showOptions, setShowOptions] = useState(false)        // draft user stepped back to review the paths (non-destructive)

  // submission form state
  const [platform, setPlatform] = useState<Platform>('instagram')
  const [handle, setHandle] = useState('')
  const [socialUrl, setSocialUrl] = useState('')
  const [followers, setFollowers] = useState('')
  const [postUrl, setPostUrl] = useState('')
  const [avgPart, setAvgPart] = useState('')
  const [description, setDescription] = useState('')
  const [shotFile, setShotFile] = useState<File | null>(null)
  const [shotPreview, setShotPreview] = useState('')

  const site = typeof window !== 'undefined' ? window.location.origin : 'https://myclover.win'

  // Bootstrap fetch — returns the data (no setState) so the mount effect can drive state from a
  // .then() callback (the pattern the create page uses; keeps setState out of the effect body).
  const fetchAccess = useCallback(async (): Promise<AccessData> => {
    const res = await fetch('/api/creator/access', { cache: 'no-store' })
    const j = await res.json()
    if (!res.ok) throw new Error((j as { message?: string }).message || t('errors.generic'))
    return j as AccessData
  }, [t])

  useEffect(() => {
    fetchAccess()
      // creators don't belong here — send them to the create wizard
      .then((j) => { if (j.is_creator) router.replace('/create'); else setData(j) })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [fetchAccess, router])

  // The admin-authored media kit is cosmetic — a failure here must not block the application flow,
  // so it loads on its own and simply leaves the localized defaults in place if it never arrives.
  useEffect(() => {
    fetch('/api/creator-media-kit', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: MediaKit | null) => { if (j) setKit(j) })
      .catch(() => { /* keep the built-in caption, hide the download */ })
  }, [])

  // Live decision: when the admin approves (users.role → creator) this fires and we re-fetch —
  // approval then redirects straight to /create instead of leaving the user on a stale "In review".
  // Subscribes to our own users row (in the realtime publication); authedRealtime() first so the
  // channel joins with our JWT and RLS lets the row through.
  useEffect(() => {
    const supabase = createClient()
    let ch: ReturnType<typeof supabase.channel> | null = null
    let cancelled = false
    ;(async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (cancelled || !user) return
      await authedRealtime(supabase)
      if (cancelled) return
      ch = supabase.channel('become-creator-live')
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'users', filter: `id=eq.${user.id}` }, () => {
          fetchAccess()
            .then((j) => { if (j.is_creator) router.replace('/create'); else setData(j) })
            .catch(() => {})
        })
        .subscribe()
    })()
    return () => { cancelled = true; if (ch) supabase.removeChannel(ch) }
  }, [fetchAccess, router])

  const app = data?.application ?? null
  const minFollowers = data?.intake?.min_followers ?? 50000
  const mustStayDays = data?.config?.must_stay_posted_days ?? 7
  const intakeOpen = (data?.intake?.mode ?? 'open') === 'open'
  // A closed application (rejected / cancelled) means the user may start a fresh one.
  const hasOpenApp = app?.status === 'draft' || app?.status === 'submitted'

  // Path 2 (invitee side): pending PAID invites waiting for me.
  const invites = data?.pending_invites ?? []
  const sym = data?.native_symbol || 'TRX'
  const dec = data?.native_decimals ?? 6
  const priceTrx = (sun: number | null) => (sun == null ? '' : (sun / 10 ** dec).toLocaleString(undefined, { maximumFractionDigits: 6 }))

  // An admin-authored caption wins over the translated default (one text for every locale, by design).
  // Substitution is a literal replace, which is why the admin form rejects any token but {code}/{site}.
  const code = app?.unique_code ?? ''
  const caption = kit?.captionTemplate
    ? kit.captionTemplate.replace(/\{\s*code\s*\}/g, code).replace(/\{\s*site\s*\}/g, site)
    : t('mediaKit.captionText', { code, site })

  const copy = async (kind: 'code' | 'caption', text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(kind)
      setTimeout(() => setCopied(null), 1600)
    } catch { /* clipboard blocked — no-op */ }
  }

  const api = async (path: string) => {
    const res = await fetch(`/api/creator/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(j.message || t('errors.generic'))
    return j
  }

  const startApplication = async () => {
    setError(''); setBusy(true)
    try {
      const created = (await api('application/start')) as CreatorApplication
      setData((d) => (d ? { ...d, application: created } : d))
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  const startOver = async () => {
    setError(''); setBusy(true)
    try {
      await api('application/cancel')
      const created = (await api('application/start')) as CreatorApplication
      resetForm()
      setData((d) => (d ? { ...d, application: created } : d))
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  const withdraw = async () => {
    setError(''); setBusy(true)
    try {
      await api('application/cancel')
      resetForm()
      const j = await fetchAccess()
      if (j.is_creator) { router.replace('/create'); return }
      setData(j)
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  // Poll a few times for the on-chain settlement → creator grant, then redirect to the create wizard.
  const pollUntilCreator = () => {
    let tries = 0
    const tick = async () => {
      tries++
      try {
        const acc = await fetchAccess()
        if (acc.is_creator) { router.replace('/create'); return }
        setData(acc)
      } catch { /* transient — keep polling */ }
      if (tries < 12) setTimeout(tick, 3000)
      else setProcessing(false)
    }
    setTimeout(tick, 3000)
  }

  // Pay a pending paid invite (money path). Returns {status:'processing'}; the worker settles it and
  // grants creator, after which the poll above redirects to /create.
  const payInvite = async (id: string) => {
    setError(''); setInvBusy(id)
    try {
      const res = await fetch(`/api/creator/invites/${id}/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.message || t('errors.generic'))
      setProcessing(true)
      pollUntilCreator()
    } catch (e) { setError((e as Error).message) }
    finally { setInvBusy(null) }
  }

  const declineInvite = async (id: string) => {
    setError(''); setInvBusy(id)
    try {
      const res = await fetch(`/api/creator/invites/${id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.message || t('errors.generic'))
      setData(await fetchAccess())
    } catch (e) { setError((e as Error).message) }
    finally { setInvBusy(null) }
  }

  const resetForm = () => {
    setPlatform('instagram'); setHandle(''); setSocialUrl(''); setFollowers('')
    setPostUrl(''); setAvgPart(''); setDescription(''); setShotFile(null); setShotPreview('')
  }

  const onPickShot = (file: File | null) => {
    setError('')
    if (!file) { setShotFile(null); setShotPreview(''); return }
    if (!file.type.startsWith('image/')) { setError(t('errors.pickImage')); return }
    if (file.size > 5 * 1024 * 1024) { setError(t('errors.imageSize')); return }
    setShotFile(file)
    setShotPreview(URL.createObjectURL(file))
  }

  const submit = async () => {
    if (!socialUrl.trim()) { setError(t('form.errUrl')); return }
    if (!followers || Number(followers) <= 0) { setError(t('form.errFollowers')); return }
    if (Number(followers) < minFollowers) { setError(t('form.errMinFollowers', { count: minFollowers.toLocaleString() })); return }
    if (!postUrl.trim()) { setError(t('form.errPostUrl')); return }
    if (!shotFile) { setError(t('form.errScreenshot')); return }

    setError(''); setBusy(true)
    try {
      // 1) upload the proof screenshot (service-role route) → public URL
      const fd = new FormData()
      fd.append('file', shotFile)
      if (app?.id) fd.append('applicationId', app.id)
      const upRes = await fetch('/api/creator-screenshot', { method: 'POST', body: fd })
      const upJson = await upRes.json().catch(() => ({}))
      if (!upRes.ok) throw new Error(upJson.error || t('errors.uploadFailed'))

      // 2) submit the application
      const res = await fetch('/api/creator/application/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          social_platform: platform,
          social_handle: handle.trim() || undefined,
          social_url: socialUrl.trim(),
          follower_count: Number(followers),
          avg_participation: avgPart.trim() || undefined,
          post_url: postUrl.trim(),
          screenshot_url: upJson.url,
          description: description.trim() || undefined,
        }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.message || t('errors.generic'))
      setData((d) => (d ? { ...d, application: j as CreatorApplication } : d))
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  // Header back button. From the draft FORM, step back to the intro/options view so the applicant can
  // review the paths again (and see a pending paid invite) WITHOUT losing their draft or its code —
  // "Start my application" there simply resumes it. Anywhere else, back leaves the page as usual.
  const onBack = () => {
    if (app?.status === 'draft' && !showOptions) { setShowOptions(true); return }
    router.back()
  }

  /* ───────────────────────── render ───────────────────────── */

  if (loading) {
    return (
      <div className="bc-root">
        <PageLoader />
      </div>
    )
  }

  return (
    <div className="bc-root">
      <div className="bc-header">
        <button onClick={onBack} className="bc-back">{t('back')}</button>
        <h1 className="bc-title">{t('title')}</h1>
      </div>

      <div className="bc-wrap">
        {error && (
          <div className="bc-banner err"><p>{error}</p></div>
        )}

        {/* a paid invite is settling on-chain */}
        {processing && (
          <div className="bc-card bc-status pending">
            <div className="bc-status-ico"><LottieIcon src="/lottie/otp_Interaction.json" style={{ width: 92, height: 92 }} /></div>
            <h3>{t('invited.processingTitle')}</h3>
            <p>{t('invited.processingBody')}</p>
          </div>
        )}

        {/* Path 2 (invitee side): a creator sent you a PAID invite. Surfaced at the top in EVERY state
            (not only the intro) so it stays reachable even while a Path-1 application is a draft or in
            review — it's a money path and must never be hidden behind the application flow. */}
        {invites.length > 0 && !processing && (
          <div className="bc-card bc-invited">
            <div className="bc-invited-head">
              <LottieIcon src="/lottie/approve.json" style={{ width: 54, height: 54 }} />
              <div>
                <h3>{t('invited.title')}</h3>
                <p>{t('invited.subtitle')}</p>
              </div>
            </div>
            {invites.map((inv) => (
              <div className="bc-invite" key={inv.id}>
                <div className="bc-invite-txt">
                  <div className="bc-invite-from">{t('invited.from', { inviter: inv.inviter_username ? '@' + inv.inviter_username : t('invited.aCreator') })}</div>
                  <div className="bc-invite-price">{priceTrx(inv.price_sun)} {sym}</div>
                </div>
                <div className="bc-invite-actions">
                  <button className="bc-btn-primary sm" disabled={invBusy === inv.id} onClick={() => payInvite(inv.id)}>
                    {invBusy === inv.id ? t('invited.paying') : t('invited.pay')}
                  </button>
                  <button className="bc-link-btn danger" disabled={invBusy === inv.id} onClick={() => declineInvite(inv.id)}>
                    {t('invited.decline')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ══ INTRO / options — no open application, or a draft applicant stepped back to review the paths ══ */}
        {(!hasOpenApp || (app?.status === 'draft' && showOptions)) && !processing && (
          <>
            <div className="bc-hero">
              <LottieIcon src="/lottie/diamond.json" style={{ width: 96, height: 96 }} />
              <h2>{t('intro.heading')}</h2>
              <p>{t('intro.body')}</p>
            </div>

            {/* rejected / cancelled banner from a previous try */}
            {app?.status === 'rejected' && (
              <div className="bc-card bc-status bad">
                <h3>{t('status.rejectedTitle')}</h3>
                <p>{t('status.rejectedBody')}</p>
                {app.reject_reason && <div className="bc-reason">“{app.reject_reason}”</div>}
              </div>
            )}

            {/* the two paths */}
            <div className="bc-paths">
              <div className="bc-path on">
                <div className="bc-path-badge">1</div>
                <h4>{t('intro.path1Title')}</h4>
                <p>{t('intro.path1Body', { count: minFollowers.toLocaleString() })}</p>
              </div>
              <div className="bc-path">
                <div className="bc-path-badge">2</div>
                <h4>{t('intro.path2Title')}</h4>
                <p>{t('intro.path2Body')}</p>
              </div>
            </div>

            {/* how it works */}
            <div className="bc-card">
              <h3 className="bc-card-h">{t('steps.title')}</h3>
              <ol className="bc-steps">
                <li><span>1</span>{t('steps.s1')}</li>
                <li><span>2</span>{t('steps.s2', { days: mustStayDays })}</li>
                <li><span>3</span>{t('steps.s3')}</li>
              </ol>
            </div>

            {intakeOpen ? (
              app?.status === 'draft' ? (
                // Reached the intro only by stepping back from an existing draft → resume it (same code),
                // never spawn a second application.
                <button onClick={() => setShowOptions(false)} className="bc-btn-primary">
                  {t('intro.start')}
                </button>
              ) : (
                <button onClick={startApplication} disabled={busy} className="bc-btn-primary">
                  {busy ? t('form.submitting') : app?.status === 'rejected' ? t('status.applyAgain') : t('intro.start')}
                </button>
              )
            ) : (
              <div className="bc-card bc-status muted">
                <h3>{t('paused.title')}</h3>
                <p>{t('paused.body')}</p>
              </div>
            )}
          </>
        )}

        {/* ══ DRAFT — media kit + submission form ══ */}
        {app?.status === 'draft' && !showOptions && !processing && (
          <>
            {/* media kit */}
            <div className="bc-card">
              <div className="bc-card-head">
                <h3 className="bc-card-h">{t('mediaKit.title')}</h3>
                <p className="bc-card-sub">{t('mediaKit.subtitle')}</p>
              </div>

              <div className="bc-code-box">
                <div className="bc-code-label">{t('mediaKit.codeLabel')}</div>
                <div className="bc-code">{app.unique_code}</div>
                <button className="bc-copy" onClick={() => copy('code', app.unique_code)}>
                  {copied === 'code' ? t('mediaKit.copied') : t('mediaKit.copy')}
                </button>
              </div>
              <p className="bc-code-hint">{t('mediaKit.codeHint')}</p>

              <div className="bc-caption-box">
                <div className="bc-caption-top">
                  <span>{t('mediaKit.captionLabel')}</span>
                  <button className="bc-copy sm" onClick={() => copy('caption', caption)}>
                    {copied === 'caption' ? t('mediaKit.copied') : t('mediaKit.copy')}
                  </button>
                </div>
                <p className="bc-caption-text">{caption}</p>
              </div>

              <div className="bc-guide">
                <div className="bc-guide-h">{t('mediaKit.guidelinesTitle')}</div>
                <ul>
                  <li>{t('mediaKit.g1')}</li>
                  <li>{t('mediaKit.g2')}</li>
                  <li>{t('mediaKit.g3', { days: mustStayDays })}</li>
                  <li>{t('mediaKit.g4')}</li>
                </ul>
                <div className="bc-downloads">
                  <a className="bc-download" href="/logo-green.png" download="myclover-logo.png">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
                    {t('mediaKit.downloadLogo')}
                  </a>
                  {/* an admin-uploaded bundle of logos / banners / clips — absent until one is uploaded */}
                  {kit?.asset && (
                    <a className="bc-download strong" href={kit.asset.url} download={kit.asset.name}>
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
                      {t('mediaKit.downloadKit')}
                      <span className="bc-download-size">{fmtBytes(kit.asset.size)}</span>
                    </a>
                  )}
                </div>
              </div>
            </div>

            {/* submission form */}
            <div className="bc-card">
              <h3 className="bc-card-h">{t('form.title')}</h3>

              <div className="bc-field">
                <label>{t('form.platformLabel')}</label>
                <div className="bc-chips">
                  {PLATFORMS.map((p) => (
                    <button key={p} type="button" onClick={() => setPlatform(p)} className={`bc-chip ${platform === p ? 'on' : ''}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img className="bc-chip-ico" src={PLATFORM_ICONS[p]} alt="" width={17} height={17} />
                      {t(`form.platforms.${p}`)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bc-grid2">
                <div className="bc-field">
                  <label>{t('form.handleLabel')}</label>
                  <input className="bc-input" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder={t('form.handlePlaceholder')} />
                </div>
                <div className="bc-field">
                  <label>{t('form.followersLabel')}</label>
                  <input className="bc-input" value={followers} inputMode="numeric"
                    onChange={(e) => setFollowers(e.target.value.replace(/\D/g, ''))} placeholder={t('form.followersPlaceholder')} />
                </div>
              </div>

              <div className="bc-field">
                <label>{t('form.urlLabel')}</label>
                <input className="bc-input" value={socialUrl} onChange={(e) => setSocialUrl(e.target.value)} placeholder={t('form.urlPlaceholder')} />
              </div>

              <div className="bc-field">
                <label>{t('form.postUrlLabel')}</label>
                <input className="bc-input" value={postUrl} onChange={(e) => setPostUrl(e.target.value)} placeholder={t('form.postUrlPlaceholder')} />
              </div>

              {/* screenshot */}
              <div className="bc-field">
                <label>{t('form.screenshotLabel')}</label>
                <p className="bc-hint">{t('form.screenshotHint')}</p>
                <label htmlFor="bc-shot" className="bc-drop-label">
                  <div className="bc-drop" style={{ borderColor: shotPreview ? 'var(--accent)' : 'var(--border)' }}>
                    {shotPreview ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={shotPreview} alt="" style={{ width: '100%', maxHeight: 260, objectFit: 'contain', display: 'block' }} />
                    ) : (
                      <div className="bc-drop-empty">
                        <LottieIcon src="/lottie/upload_image.json" style={{ width: 76, height: 76 }} />
                        <span>{t('form.screenshotUploadClick')}</span>
                      </div>
                    )}
                  </div>
                </label>
                <input id="bc-shot" type="file" accept="image/png,image/jpeg,image/jpg,image/webp"
                  style={{ display: 'none' }} onChange={(e) => onPickShot(e.target.files?.[0] ?? null)} />
                {shotPreview && (
                  <button className="bc-link-btn" onClick={() => onPickShot(null)}>{t('form.screenshotChange')}</button>
                )}
              </div>

              <div className="bc-field">
                <label>{t('form.avgLabel')}</label>
                <input className="bc-input" value={avgPart} onChange={(e) => setAvgPart(e.target.value)} placeholder={t('form.avgPlaceholder')} />
              </div>

              <div className="bc-field">
                <label>{t('form.descLabel')}</label>
                <textarea className="bc-input" value={description} onChange={(e) => setDescription(e.target.value)}
                  rows={3} placeholder={t('form.descPlaceholder')} style={{ resize: 'none' }} />
              </div>

              <p className="bc-min-note">{t('form.minFollowersNote', { count: minFollowers.toLocaleString() })}</p>

              <button onClick={submit} disabled={busy} className="bc-btn-primary">
                {busy ? t('form.submitting') : t('form.submit')}
              </button>
              <button onClick={startOver} disabled={busy} className="bc-link-btn center">{t('form.startOver')}</button>
            </div>
          </>
        )}

        {/* ══ SUBMITTED — under review ══ */}
        {app?.status === 'submitted' && !processing && (
          <div className="bc-card bc-review">
            {/* hero: the applicant, not a padlock — nothing here is locked */}
            <div className="bc-review-hero">
              <div className="bc-review-glow" aria-hidden />
              <LottieIcon src="/lottie/personal.json" style={{ width: 116, height: 116 }} />
              <span className="bc-review-pill"><i className="bc-dot" />{t('status.trackReview')}</span>
            </div>

            <div className="bc-review-head">
              <h3>{t('status.submittedTitle')}</h3>
              <p>{t('status.submittedBody')}</p>
              {app.submitted_at && (
                <span className="bc-review-when">
                  {t('status.submittedOn', { date: new Date(app.submitted_at).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }) })}
                </span>
              )}
            </div>

            {/* where the application actually is — step 2 of 3 */}
            <ol className="bc-track">
              <li className="done"><span className="bc-track-node" /><em>{t('status.trackSubmitted')}</em></li>
              <li className="now"><span className="bc-track-node" /><em>{t('status.trackReview')}</em></li>
              <li><span className="bc-track-node" /><em>{t('status.trackDecision')}</em></li>
            </ol>

            <div className="bc-review-rows">
              <div className="bc-rrow">
                <span>{t('detail.platform')}</span>
                <b>
                  {app.social_platform && PLATFORM_ICONS[app.social_platform as Platform] && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="bc-rrow-ico" src={PLATFORM_ICONS[app.social_platform as Platform]} alt="" width={16} height={16} />
                  )}
                  {app.social_platform ? t(`form.platforms.${app.social_platform}`) : '—'}
                  {app.social_handle ? <span className="bc-rrow-sub">@{app.social_handle}</span> : null}
                </b>
              </div>
              <div className="bc-rrow">
                <span>{t('detail.followers')}</span>
                <b>{(app.follower_count ?? 0).toLocaleString(locale)}</b>
              </div>
              {app.post_url && (
                <div className="bc-rrow">
                  <span>{t('detail.post')}</span>
                  <a href={app.post_url} target="_blank" rel="noopener noreferrer">{t('detail.viewPost')}</a>
                </div>
              )}
              {app.screenshot_url && (
                <div className="bc-rrow">
                  <span>{t('detail.screenshot')}</span>
                  <a href={app.screenshot_url} target="_blank" rel="noopener noreferrer">{t('detail.viewScreenshot')}</a>
                </div>
              )}
            </div>

            <div className="bc-note">{t('status.reviewNote')}</div>
            <button onClick={withdraw} disabled={busy} className="bc-link-btn center danger">
              {busy ? t('status.withdrawing') : t('status.withdraw')}
            </button>
          </div>
        )}

        {/* ══ APPROVED (brief window before the is_creator redirect) ══ */}
        {app?.status === 'approved' && (
          <div className="bc-card bc-status ok">
            <div className="bc-status-ico"><LottieIcon src="/lottie/approve.json" style={{ width: 96, height: 96 }} /></div>
            <h3>{t('status.approvedTitle')}</h3>
            <p>{t('status.approvedBody')}</p>
            <button onClick={() => router.push('/create')} className="bc-btn-primary">{t('status.goCreate')}</button>
          </div>
        )}
      </div>

      <style>{`
        .bc-root { min-height: 100vh; background: var(--bg-primary); padding-bottom: 40px; }
        .bc-header {
          position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px;
          padding: 12px 16px; background: rgba(246,244,237,.82); backdrop-filter: blur(14px); border-bottom: 1px solid var(--border);
        }
        .bc-back { font-size: 13px; padding: 6px 12px; border-radius: 9px; cursor: pointer; background: rgba(0,0,0,.03); border: 1px solid var(--border); color: var(--text-secondary); transition: background .15s, color .15s; }
        .bc-back:hover { background: var(--accent-glow); color: var(--accent); }
        .bc-title { font-family: var(--font-cormorant), 'Cormorant Garamond', serif; font-size: 1.5rem; font-weight: 600; color: var(--accent); letter-spacing: .01em; }
        .bc-wrap { max-width: 620px; margin: 0 auto; padding: 22px 16px 8px; display: flex; flex-direction: column; gap: 18px; }

        .bc-banner { border-radius: 14px; padding: 12px 16px; animation: bcIn .25s ease-out; }
        .bc-banner.err { background: rgba(192,73,47,.08); border: 1px solid rgba(192,73,47,.28); }
        .bc-banner.err p { color: var(--error); font-size: 13.5px; }

        .bc-hero { text-align: center; padding: 8px 12px 4px; display: flex; flex-direction: column; align-items: center; gap: 6px; }
        .bc-hero h2 { font-family: var(--font-cormorant), serif; font-size: 1.7rem; font-weight: 600; color: var(--text-primary); }
        .bc-hero p { font-size: 14px; line-height: 1.6; color: var(--text-secondary); max-width: 460px; }

        .bc-paths { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
        .bc-path { position: relative; border-radius: 18px; border: 1.5px solid var(--border); background: var(--bg-card); padding: 18px 16px; display: flex; flex-direction: column; gap: 6px; }
        .bc-path.on { border-color: transparent; box-shadow: 0 0 0 2px var(--accent-hover), 0 10px 26px rgba(28,63,42,.12); background: linear-gradient(180deg, rgba(46,107,80,.06), var(--bg-card)); }
        .bc-path.soon { opacity: .82; }
        .bc-path-badge { width: 30px; height: 30px; border-radius: 50%; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-weight: 800; display: flex; align-items: center; justify-content: center; font-size: 14px; }
        .bc-path h4 { font-size: 15px; font-weight: 700; color: var(--text-primary); }
        .bc-path p { font-size: 12.5px; line-height: 1.55; color: var(--text-secondary); }
        .bc-soon { position: absolute; top: 14px; right: 14px; font-size: 10px; font-weight: 800; letter-spacing: .06em; color: var(--accent); background: var(--accent-glow); padding: 3px 8px; border-radius: 20px; }

        .bc-card { background: var(--bg-card); border: 1px solid var(--border); border-radius: 20px; padding: 22px; display: flex; flex-direction: column; gap: 16px; box-shadow: 0 6px 30px rgba(28,63,42,.05); animation: bcIn .3s cubic-bezier(.2,.7,.2,1); }
        @keyframes bcIn { from { opacity: 0; transform: translateY(10px) } to { opacity: 1; transform: none } }
        .bc-card-head { display: flex; flex-direction: column; gap: 3px; }
        .bc-card-h { font-size: 16px; font-weight: 700; color: var(--text-primary); }
        .bc-card-sub { font-size: 12.5px; color: var(--text-secondary); line-height: 1.5; }

        .bc-steps { display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 0; list-style: none; }
        .bc-steps li { display: flex; align-items: flex-start; gap: 12px; font-size: 13.5px; line-height: 1.55; color: var(--text-secondary); }
        .bc-steps li span { flex-shrink: 0; width: 24px; height: 24px; border-radius: 50%; background: var(--accent-glow); color: var(--accent); font-weight: 800; font-size: 12px; display: flex; align-items: center; justify-content: center; }

        /* media kit */
        .bc-code-box { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 16px; border-radius: 16px; background: linear-gradient(135deg, rgba(28,63,42,.05), rgba(46,107,80,.03)); border: 1px dashed var(--accent-hover); }
        .bc-code-label { font-size: 11px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--text-secondary); }
        .bc-code { font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 22px; font-weight: 800; letter-spacing: .06em; color: var(--accent); flex: 1; min-width: 140px; }
        .bc-copy { padding: 8px 16px; border-radius: 10px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 12.5px; font-weight: 700; cursor: pointer; transition: transform .12s, opacity .15s; }
        .bc-copy.sm { padding: 5px 12px; font-size: 11.5px; }
        .bc-copy:hover { transform: translateY(-1px); }
        .bc-code-hint { font-size: 12px; line-height: 1.5; color: var(--text-secondary); margin-top: -4px; }

        .bc-caption-box { border-radius: 14px; border: 1px solid var(--border); background: rgba(0,0,0,.015); overflow: hidden; }
        .bc-caption-top { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; border-bottom: 1px solid var(--border); font-size: 12px; font-weight: 600; color: var(--text-secondary); }
        .bc-caption-text { padding: 12px; font-size: 13px; line-height: 1.6; color: var(--text-primary); white-space: pre-wrap; word-break: break-word; }

        .bc-guide { border-radius: 14px; padding: 14px 16px; background: rgba(46,107,80,.045); border: 1px solid rgba(46,107,80,.12); }
        .bc-guide-h { font-size: 12.5px; font-weight: 700; color: var(--text-primary); margin-bottom: 8px; }
        .bc-guide ul { margin: 0 0 12px; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; }
        .bc-guide li { font-size: 12.5px; line-height: 1.5; color: var(--text-secondary); }
        .bc-downloads { display: flex; flex-wrap: wrap; gap: 8px; }
        .bc-download { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; color: var(--accent); text-decoration: none; padding: 7px 12px; border-radius: 10px; border: 1px solid var(--accent-hover); background: var(--bg-card); transition: background .15s, transform .12s; }
        .bc-download:hover { background: var(--accent-glow); }
        .bc-download.strong { border-color: transparent; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; box-shadow: 0 4px 14px rgba(28,63,42,.2); }
        .bc-download.strong:hover { transform: translateY(-1px); }
        .bc-download-size { font-size: 11px; font-weight: 600; opacity: .72; }

        /* form */
        .bc-field { display: flex; flex-direction: column; gap: 7px; }
        .bc-field > label { font-size: 12.5px; font-weight: 600; color: var(--text-secondary); }
        .bc-input { background: var(--bg-input); border: 1px solid var(--border); color: var(--text-primary); border-radius: 12px; padding: 11px 14px; width: 100%; outline: none; font-size: 14px; transition: border-color .18s, box-shadow .18s; }
        .bc-input:focus { border-color: var(--border-focus); box-shadow: 0 0 0 3px var(--accent-glow); }
        .bc-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
        .bc-hint { font-size: 11.5px; line-height: 1.5; color: var(--text-secondary); margin-top: -2px; }
        .bc-min-note { font-size: 11.5px; color: var(--text-secondary); text-align: center; }

        .bc-chips { display: flex; flex-wrap: wrap; gap: 8px; }
        .bc-chip { display: inline-flex; align-items: center; gap: 8px; padding: 8px 14px; border-radius: 11px; border: 1.5px solid var(--border); background: var(--bg-input); color: var(--text-secondary); font-size: 13px; font-weight: 600; cursor: pointer; transition: border-color .15s, background .15s, color .15s; }
        .bc-chip:hover { border-color: var(--accent-hover); }
        .bc-chip.on { border-color: transparent; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; box-shadow: 0 4px 14px rgba(28,63,42,.2); }
        /* The icons are black glyphs whose two tones come from ALPHA (102 / 255), not grey pixels — so
           inverting to white on the selected chip keeps the shading instead of flattening the shape. */
        .bc-chip-ico { display: block; flex-shrink: 0; opacity: .85; transition: filter .15s, opacity .15s; }
        .bc-chip:hover .bc-chip-ico { opacity: 1; }
        .bc-chip.on .bc-chip-ico { filter: brightness(0) invert(1); opacity: 1; }

        .bc-drop-label { display: block; cursor: pointer; }
        .bc-drop { border-radius: 16px; overflow: hidden; display: flex; align-items: center; justify-content: center; text-align: center; border: 2px dashed var(--border); background: rgba(0,0,0,.02); min-height: 150px; transition: border-color .2s, background .2s; }
        .bc-drop:hover { background: var(--accent-glow); border-color: var(--accent-hover); }
        .bc-drop-empty { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 24px; }
        .bc-drop-empty span { font-size: 13px; font-weight: 500; color: var(--text-primary); }

        .bc-link-btn { background: none; border: none; color: var(--accent); font-size: 12.5px; font-weight: 600; cursor: pointer; padding: 4px; align-self: flex-start; }
        .bc-link-btn.center { align-self: center; }
        .bc-link-btn.danger { color: var(--error); }
        .bc-link-btn:hover { text-decoration: underline; }

        /* status cards */
        .bc-status { text-align: center; align-items: center; }
        .bc-status h3 { font-family: var(--font-cormorant), serif; font-size: 1.5rem; font-weight: 600; color: var(--text-primary); }
        .bc-status p { font-size: 13.5px; line-height: 1.6; color: var(--text-secondary); max-width: 440px; }
        .bc-status.bad h3 { color: var(--error); }
        .bc-status-ico { display: flex; justify-content: center; }
        .bc-reason { font-size: 13px; font-style: italic; color: var(--text-primary); background: rgba(192,73,47,.06); border: 1px solid rgba(192,73,47,.2); border-radius: 12px; padding: 10px 14px; }
        .bc-note { font-size: 12.5px; line-height: 1.5; color: var(--text-secondary); background: rgba(46,107,80,.05); border: 1px solid rgba(46,107,80,.12); border-radius: 12px; padding: 10px 14px; }

        /* ── submitted / under-review card ── */
        .bc-review { gap: 18px; padding: 26px 22px 22px; }
        .bc-review-hero { position: relative; display: flex; flex-direction: column; align-items: center; gap: 10px; }
        .bc-review-glow {
          position: absolute; top: -6px; width: 150px; height: 150px; border-radius: 50%;
          background: radial-gradient(circle, rgba(46,107,80,.12), transparent 66%);
        }
        .bc-review-pill {
          display: inline-flex; align-items: center; gap: 7px; padding: 6px 13px; border-radius: 20px;
          font-size: 12px; font-weight: 700; letter-spacing: .02em; color: var(--accent);
          background: var(--accent-glow); border: 1px solid rgba(46,107,80,.18);
        }
        .bc-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent-hover); animation: bcPulse 1.7s ease-in-out infinite; }
        @keyframes bcPulse { 0%,100% { opacity: 1; transform: scale(1) } 50% { opacity: .35; transform: scale(.72) } }
        @media (prefers-reduced-motion: reduce) { .bc-dot { animation: none } }

        .bc-review-head { display: flex; flex-direction: column; align-items: center; gap: 7px; text-align: center; }
        .bc-review-head h3 { font-family: var(--font-cormorant), serif; font-size: 1.55rem; font-weight: 600; color: var(--text-primary); }
        .bc-review-head p { font-size: 13.5px; line-height: 1.6; color: var(--text-secondary); max-width: 420px; }
        .bc-review-when { font-size: 11.5px; font-weight: 600; color: var(--text-secondary); opacity: .78; }

        /* 3-step tracker: submitted → in review → decision. The connector is drawn on the ::before of
           every step but the first, so the line length always follows the flex distribution. */
        .bc-track { display: flex; list-style: none; margin: 2px 0; padding: 0; width: 100%; }
        .bc-track li { position: relative; flex: 1; display: flex; flex-direction: column; align-items: center; gap: 8px; }
        .bc-track li::before {
          content: ''; position: absolute; top: 6px; right: 50%; left: -50%; height: 2px; background: var(--border);
        }
        .bc-track li:first-child::before { display: none; }
        .bc-track li.done::before, .bc-track li.now::before { background: var(--accent-hover); }
        .bc-track-node {
          position: relative; z-index: 1; width: 14px; height: 14px; border-radius: 50%;
          background: var(--bg-card); border: 2px solid var(--border);
        }
        .bc-track li.done .bc-track-node { background: var(--accent-hover); border-color: var(--accent-hover); }
        .bc-track li.now .bc-track-node { background: var(--bg-card); border-color: var(--accent-hover); box-shadow: 0 0 0 4px var(--accent-glow); }
        .bc-track em { font-style: normal; font-size: 11.5px; font-weight: 600; color: var(--text-secondary); text-align: center; }
        .bc-track li.done em, .bc-track li.now em { color: var(--accent); }

        .bc-review-rows { width: 100%; display: flex; flex-direction: column; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); }
        .bc-rrow { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; font-size: 13px; }
        .bc-rrow + .bc-rrow { border-top: 1px solid var(--border); }
        .bc-rrow > span { color: var(--text-secondary); flex-shrink: 0; }
        .bc-rrow > b { display: inline-flex; align-items: center; gap: 7px; color: var(--text-primary); font-weight: 700; min-width: 0; }
        .bc-rrow-ico { display: block; flex-shrink: 0; opacity: .85; }
        .bc-rrow-sub { color: var(--text-secondary); font-weight: 500; }
        .bc-rrow > a { color: var(--accent); font-weight: 600; text-decoration: none; }
        .bc-rrow > a:hover { text-decoration: underline; }

        .bc-summary { width: 100%; display: flex; flex-direction: column; gap: 1px; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); }
        .bc-summary > div { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px; background: var(--bg-card); font-size: 13px; }
        .bc-summary > div span { color: var(--text-secondary); }
        .bc-summary > div b { color: var(--text-primary); font-weight: 700; }
        .bc-summary > div a { color: var(--accent); font-weight: 600; text-decoration: none; }
        .bc-summary > div a:hover { text-decoration: underline; }

        /* primary button (shared with create page look) */
        .bc-btn-primary { position: relative; overflow: hidden; width: 100%; padding: 13px; border-radius: 14px; border: none; background: linear-gradient(135deg,#1C3F2A,#2E6B50); color: #fff; font-size: 14px; font-weight: 700; cursor: pointer; box-shadow: 0 6px 18px rgba(28,63,42,.24); transition: transform .14s, box-shadow .18s, opacity .18s; }
        .bc-btn-primary:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 10px 26px rgba(28,63,42,.3); }
        .bc-btn-primary:disabled { opacity: .55; cursor: not-allowed; }
        .bc-btn-primary.sm { width: auto; padding: 9px 20px; font-size: 13px; }

        /* invitee: pending paid invite card */
        .bc-invited { border-color: transparent; box-shadow: 0 0 0 2px var(--accent-hover), 0 10px 26px rgba(28,63,42,.1); }
        .bc-invited-head { display: flex; align-items: center; gap: 12px; }
        .bc-invited-head h3 { font-size: 16px; font-weight: 700; color: var(--text-primary); }
        .bc-invited-head p { font-size: 12.5px; color: var(--text-secondary); line-height: 1.5; }
        .bc-invite { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 14px; border-radius: 14px; background: rgba(46,107,80,.05); border: 1px solid rgba(46,107,80,.12); }
        .bc-invite-txt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .bc-invite-from { font-size: 13.5px; color: var(--text-secondary); }
        .bc-invite-price { font-size: 20px; font-weight: 800; color: var(--accent); }
        .bc-invite-actions { display: flex; align-items: center; gap: 12px; }

        @media (max-width: 480px) {
          .bc-paths, .bc-grid2 { grid-template-columns: 1fr; }
        }
      `}</style>
    </div>
  )
}
