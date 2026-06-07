'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { blockApi } from '@/lib/api'
import LottieIcon from '@/components/LottieIcon'
import ProBadge from '@/components/ui/ProBadge'
import { QRCodeSVG } from 'qrcode.react'

// ── brand ────────────────────────────────────────────────────────────────────
const GREEN = '#1C3F2A', GREEN_MID = '#2E6B50', GOLD = '#C79226', GOLD_LITE = '#E8C578'
const ALLOWED = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']
const MAX_AVATAR_BYTES = 2 * 1024 * 1024
const DAY_MS = 86_400_000
const USERNAME_COOLDOWN_DAYS = 30

export interface AccountProfile {
  username: string
  email: string
  referral_code: string
  role: string
  points: number
  total_referrals: number
  display_name: string | null
  bio: string | null
  avatar_url: string | null
  username_changed_at: string | null
  created_at: string
  followers_count: number
  following_count: number
  creator_verified_at: string | null
}

// ── loyalty tiers (by points) ─────────────────────────────────────────────────
// exported so the dashboard Overview shows the same tier/progress as this tab
export const TIERS = [
  { name: 'Seedling', min: 0, color: '#74BA95' },
  { name: 'Lucky Clover', min: 100, color: GREEN_MID },
  { name: 'Golden Clover', min: 500, color: GOLD },
  { name: 'Fortune', min: 2000, color: '#B07A1E' },
]
export function tierFor(points: number) {
  let i = 0
  for (let k = 0; k < TIERS.length; k++) if (points >= TIERS[k].min) i = k
  const cur = TIERS[i], next = TIERS[i + 1] ?? null
  const pct = next ? Math.min(100, Math.round(((points - cur.min) / (next.min - cur.min)) * 100)) : 100
  return { cur, next, pct, toNext: next ? next.min - points : 0 }
}

// ── tiny inline icon set (stroke, currentColor) ───────────────────────────────
const P: Record<string, string[]> = {
  camera: ['M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z', 'M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  check: ['M20 6 9 17l-5-5'],
  lock: ['M19 11H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2z', 'M7 11V7a5 5 0 0 1 10 0v4'],
  pencil: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z'],
  copy: ['M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  link: ['M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7', 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7'],
  external: ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6', 'M15 3h6v6', 'M10 14 21 3'],
  ticket: ['M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z', 'M13 6v12'],
  trophy: ['M6 9a6 6 0 0 0 12 0V4H6z', 'M6 5H4a2 2 0 0 0 0 4h2', 'M18 5h2a2 2 0 0 1 0 4h-2', 'M9 21h6', 'M12 15v6'],
  grid: ['M10 3H3v7h7zM21 3h-7v7h7zM21 14h-7v7h7zM10 14H3v7h7z'],
  users: ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M23 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  calendar: ['M19 4H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z', 'M16 2v4M8 2v4M3 10h18'],
  mail: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'm22 6-10 7L2 6'],
  user: ['M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
}
function Ico({ name, size = 16, stroke = 2, style }: { name: string; size?: number; stroke?: number; style?: React.CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" style={style} aria-hidden>
      {(P[name] ?? []).map((d, i) => <path key={i} d={d} />)}
    </svg>
  )
}

// ── social share glyphs (filled, currentColor) ────────────────────────────────
const SocialGlyph: Record<string, string> = {
  telegram: 'M21.94 4.66 2.7 12.08c-1.05.42-1.04 1.01-.19 1.27l4.94 1.54 1.91 5.86c.23.64.34.9 1.01.9.52 0 .75-.24 1.04-.52l2.4-2.33 4.99 3.69c.92.51 1.58.25 1.81-.85l3.28-15.46c.34-1.35-.51-1.96-1.96-1.36z',
  whatsapp: 'M12 2a10 10 0 0 0-8.6 15.07L2 22l5.07-1.33A10 10 0 1 0 12 2zm4.5 12.05c-.25.7-1.46 1.34-2 1.38-.53.04-1.04.23-3.5-.73-2.93-1.16-4.78-4.18-4.92-4.37-.14-.19-1.18-1.57-1.18-3s.75-2.13 1.02-2.42a1.07 1.07 0 0 1 .77-.36c.19 0 .39 0 .55.01.18.01.42-.07.65.5.25.6.84 2.08.91 2.23.07.14.12.31.02.5-.09.19-.14.31-.28.48-.14.16-.3.37-.42.49-.14.14-.29.29-.12.57.16.28.73 1.2 1.57 1.95 1.08.96 1.99 1.26 2.27 1.4.28.14.45.12.61-.07.16-.19.7-.82.89-1.1.18-.28.37-.23.61-.14.25.09 1.59.75 1.86.89.28.14.46.21.53.32.07.12.07.65-.18 1.35z',
  x: 'M17.53 3H20.5l-6.47 7.4L21.75 21h-5.96l-4.67-6.1L5.76 21H2.79l6.92-7.92L2.5 3h6.11l4.22 5.58zM15.7 19.2h1.65L7.6 4.7H5.83z',
}

const cap = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s
const labelCss: React.CSSProperties = { color: 'var(--text-secondary)', letterSpacing: '0.08em' }
const cardCss: React.CSSProperties = { background: 'var(--bg-card)', border: '1px solid var(--border)' }

export default function AccountTab({ profile, hasWallet, onUpdated, isPro = false }: {
  profile: AccountProfile
  hasWallet: boolean
  onUpdated: () => void
  isPro?: boolean
}) {
  const router = useRouter()
  const t = useTranslations('account')
  const tc = useTranslations('common')
  const tProfile = useTranslations('profile')
  const locale = useLocale()
  const roleLabel = ['user', 'creator', 'admin'].includes(profile.role) ? tProfile(`roles.${profile.role}`) : cap(profile.role)
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const refLink = `${origin}/register?ref=${profile.referral_code}`

  // toast
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const flash = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok }); window.setTimeout(() => setToast(null), 2600)
  }, [])

  // ── stats (own counts) ──────────────────────────────────────────────────────
  const [stats, setStats] = useState<{ tickets: number; wins: number; hosted: number } | null>(null)
  const [emailVerified, setEmailVerified] = useState<boolean | null>(null)
  useEffect(() => {
    const supabase = createClient()
    let alive = true
    ;(async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      if (alive) setEmailVerified(!!user.email_confirmed_at)
      const [t, w, h] = await Promise.all([
        supabase.from('lottery_tickets').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
        supabase.from('lottery_winners').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
        supabase.from('lotteries').select('id', { count: 'exact', head: true }).eq('creator_id', user.id),
      ])
      if (alive) setStats({ tickets: t.count ?? 0, wins: w.count ?? 0, hosted: h.count ?? 0 })
    })()
    return () => { alive = false }
  }, [])

  // ── blocked users (privacy & safety) ─────────────────────────────────────────
  type BlockedUser = { id: string; username: string; display_name: string | null; avatar_url: string | null; blocked_at: string; _blocked: boolean }
  const [blocked, setBlocked] = useState<BlockedUser[] | null>(null)
  const [blockBusy, setBlockBusy] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    blockApi.list()
      .then(r => { if (alive) setBlocked((r.data ?? []).map((u: any) => ({ ...u, _blocked: true }))) })
      .catch(() => { if (alive) setBlocked([]) })
    return () => { alive = false }
  }, [])
  async function toggleBlock(u: BlockedUser) {
    setBlockBusy(u.id)
    try {
      if (u._blocked) { await blockApi.unblock(u.id); flash(t('privacy.unblockedToast', { username: u.username })) }
      else { await blockApi.block(u.id); flash(t('privacy.blockedAgainToast', { username: u.username })) }
      setBlocked(prev => prev?.map(x => x.id === u.id ? { ...x, _blocked: !x._blocked } : x) ?? null)
    } catch { flash(t('privacy.errUpdate'), false) }
    finally { setBlockBusy(null) }
  }

  // ── avatar ──────────────────────────────────────────────────────────────────
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  async function onPickAvatar(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!ALLOWED.includes(file.type)) return flash(t('toasts.errAvatarType'), false)
    if (file.size > MAX_AVATAR_BYTES) return flash(t('toasts.errAvatarSize'), false)
    const local = URL.createObjectURL(file)
    setPreview(local); setUploading(true)
    try {
      const fd = new FormData(); fd.append('file', file)
      const res = await fetch('/api/avatar', { method: 'POST', body: fd })
      const data = await res.json()
      if (!res.ok) { setPreview(null); flash(data.error || t('toasts.errUpload'), false) }
      else { flash(t('toasts.photoUpdated')); onUpdated() }
    } catch { setPreview(null); flash(t('toasts.errUpload'), false) }
    finally { setUploading(false) }
  }
  const avatarSrc = preview ?? profile.avatar_url
  const initial = (profile.display_name || profile.username || '?').charAt(0).toUpperCase()

  // ── display name + bio ──────────────────────────────────────────────────────
  const [displayName, setDisplayName] = useState(profile.display_name ?? '')
  const [bio, setBio] = useState(profile.bio ?? '')
  const [savingInfo, setSavingInfo] = useState(false)
  useEffect(() => { setDisplayName(profile.display_name ?? ''); setBio(profile.bio ?? '') }, [profile.display_name, profile.bio])
  const infoDirty = displayName !== (profile.display_name ?? '') || bio !== (profile.bio ?? '')
  async function saveInfo() {
    setSavingInfo(true)
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: displayName, bio }),
      })
      const data = await res.json()
      if (!res.ok) flash(data.error || t('toasts.errSave'), false)
      else { flash(t('toasts.profileSaved')); onUpdated() }
    } finally { setSavingInfo(false) }
  }

  // ── username (rate-limited) ─────────────────────────────────────────────────
  const lockedUntil = profile.username_changed_at ? new Date(profile.username_changed_at).getTime() + USERNAME_COOLDOWN_DAYS * DAY_MS : 0
  const usernameLocked = Date.now() < lockedUntil
  const lockDaysLeft = usernameLocked ? Math.ceil((lockedUntil - Date.now()) / DAY_MS) : 0
  const [editingUsername, setEditingUsername] = useState(false)
  const [usernameDraft, setUsernameDraft] = useState(profile.username)
  const [usernameErr, setUsernameErr] = useState('')
  const [savingUsername, setSavingUsername] = useState(false)
  useEffect(() => { setUsernameDraft(profile.username) }, [profile.username])
  async function saveUsername() {
    setUsernameErr(''); setSavingUsername(true)
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: usernameDraft }),
      })
      const data = await res.json()
      if (!res.ok) setUsernameErr(data.error || t('toasts.errUsername'))
      else { flash(t('toasts.usernameUpdated')); setEditingUsername(false); onUpdated() }
    } finally { setSavingUsername(false) }
  }

  // ── password ────────────────────────────────────────────────────────────────
  const [pwOpen, setPwOpen] = useState(false)
  const [pw1, setPw1] = useState(''); const [pw2, setPw2] = useState('')
  const [pwErr, setPwErr] = useState(''); const [savingPw, setSavingPw] = useState(false)
  async function savePassword() {
    setPwErr('')
    if (pw1.length < 8) return setPwErr(t('toasts.errPwShort'))
    if (pw1 !== pw2) return setPwErr(t('toasts.errPwMatch'))
    setSavingPw(true)
    const { error } = await createClient().auth.updateUser({ password: pw1 })
    setSavingPw(false)
    if (error) setPwErr(error.message)
    else { flash(t('toasts.pwChanged')); setPwOpen(false); setPw1(''); setPw2('') }
  }

  async function signOutEverywhere() {
    await createClient().auth.signOut({ scope: 'global' })
    router.push('/login')
  }

  function copy(text: string, label: string) {
    navigator.clipboard.writeText(text).then(() => flash(t('invite.copiedToast', { label })))
  }
  function share(kind: 'telegram' | 'whatsapp' | 'x') {
    const text = t('invite.shareText')
    const u = encodeURIComponent(refLink), txt = encodeURIComponent(text)
    const urls = {
      telegram: `https://t.me/share/url?url=${u}&text=${txt}`,
      whatsapp: `https://wa.me/?text=${txt}%20${u}`,
      x: `https://twitter.com/intent/tweet?text=${txt}&url=${u}`,
    }
    window.open(urls[kind], '_blank', 'noopener,noreferrer')
  }

  // ── profile strength ────────────────────────────────────────────────────────
  const checklist = [
    { key: 'photo', label: t('checklist.photo'), done: !!profile.avatar_url, action: () => fileRef.current?.click() },
    { key: 'name', label: t('checklist.name'), done: !!profile.display_name, action: () => infoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }) },
    { key: 'bio', label: t('checklist.bio'), done: !!profile.bio, action: () => infoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }) },
    { key: 'wallet', label: t('checklist.wallet'), done: hasWallet, action: () => router.push('/dashboard?tab=wallet') },
    { key: 'ticket', label: t('checklist.ticket'), done: (stats?.tickets ?? 0) > 0, action: () => router.push('/dashboard?tab=lotteries') },
    { key: 'host', label: t('checklist.host'), done: (stats?.hosted ?? 0) > 0, action: () => router.push('/create') },
  ]
  const doneCount = checklist.filter(c => c.done).length
  const strength = Math.round((doneCount / checklist.length) * 100)
  const infoRef = useRef<HTMLDivElement>(null)

  const tier = tierFor(profile.points)
  const memberSince = new Date(profile.created_at).toLocaleDateString(locale === 'en' ? 'en-US' : locale, { month: 'short', year: 'numeric' })
  const isVerified = !!profile.creator_verified_at

  const statTiles = [
    { icon: 'ticket', label: t('stats.tickets'), value: stats?.tickets, gold: false },
    { icon: 'trophy', label: t('stats.wins'), value: stats?.wins, gold: true },
    { icon: 'grid', label: t('stats.hosted'), value: stats?.hosted, gold: false },
    { icon: 'users', label: t('stats.invited'), value: profile.total_referrals, gold: false },
  ]

  return (
    <div className="max-w-5xl mx-auto space-y-5">

      {/* ══════════ HERO ══════════ */}
      <div className="rounded-3xl p-6 relative overflow-hidden"
        style={{ background: `linear-gradient(135deg,${GREEN} 0%,#22513A 55%,${GREEN_MID} 100%)`, boxShadow: '0 20px 55px -24px rgba(0,0,0,0.55)' }}>
        <div className="absolute pointer-events-none" aria-hidden
          style={{ top: 0, right: 0, width: 320, height: 320, background: 'radial-gradient(circle, rgba(232,197,120,0.20) 0%, transparent 68%)', transform: 'translate(26%,-34%)' }} />
        <div className="relative flex flex-col md:flex-row md:items-center md:justify-between gap-6">

          {/* identity */}
          <div className="flex items-center gap-4 min-w-0">
            {/* avatar */}
            <div className="relative flex-shrink-0">
              <div className="rounded-full overflow-hidden grid place-items-center"
                style={{ width: 90, height: 90, background: `linear-gradient(135deg,${GOLD},${GOLD_LITE})`, border: '2px solid rgba(255,255,255,0.25)', boxShadow: '0 8px 24px -10px rgba(0,0,0,0.5)' }}>
                {avatarSrc
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={avatarSrc} alt="" width={90} height={90} style={{ width: 90, height: 90, objectFit: 'cover' }} />
                  : <span style={{ fontSize: 38, fontWeight: 700, color: GREEN }}>{initial}</span>}
                {uploading && <div className="absolute inset-0 grid place-items-center" style={{ background: 'rgba(0,0,0,0.45)' }}>
                  <LottieIcon src="/lottie/loading.json" style={{ width: 46, height: 46 }} />
                </div>}
              </div>
              <button onClick={() => fileRef.current?.click()} title={t('changePhoto')}
                className="absolute grid place-items-center rounded-full"
                style={{ width: 30, height: 30, right: -2, bottom: -2, background: `linear-gradient(135deg,${GOLD},${GOLD_LITE})`, border: '2px solid #1C3F2A', color: GREEN, cursor: 'pointer' }}>
                <Ico name="camera" size={15} />
              </button>
            </div>

            {/* name + meta */}
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-bold truncate" style={{ fontSize: 24, color: '#fff', lineHeight: 1.1 }}>
                  {profile.display_name || profile.username}
                </h2>
                {isPro && <ProBadge size={20} />}
                {isVerified && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold"
                    style={{ background: 'rgba(232,197,120,0.18)', border: '1px solid rgba(232,197,120,0.4)', color: GOLD_LITE }}>
                    <Ico name="check" size={11} stroke={3} /> {t('verified')}
                  </span>
                )}
              </div>
              <p className="text-sm mt-0.5" style={{ color: GOLD_LITE }}>@{profile.username}</p>
              <div className="flex items-center gap-2.5 mt-2 flex-wrap text-[12px]" style={{ color: 'rgba(255,255,255,0.72)' }}>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold"
                  style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.16)', color: '#fff' }}>
                  {roleLabel}
                </span>
                <span className="inline-flex items-center gap-1"><Ico name="calendar" size={12} /> {t('memberSince', { date: memberSince })}</span>
              </div>
              <div className="flex items-center gap-3 mt-2 text-[12px]" style={{ color: 'rgba(255,255,255,0.8)' }}>
                <span><b style={{ color: '#fff' }}>{profile.followers_count}</b> {t('followersWord')}</span>
                <span style={{ opacity: 0.4 }}>·</span>
                <span><b style={{ color: '#fff' }}>{profile.following_count}</b> {t('followingWord')}</span>
                <button onClick={() => router.push(`/u/${profile.username}`)}
                  className="inline-flex items-center gap-1 font-semibold"
                  style={{ color: GOLD_LITE, cursor: 'pointer' }}>
                  {t('viewPublicProfile')} <Ico name="external" size={12} />
                </button>
              </div>
              {profile.bio && <p className="text-[13px] mt-2 max-w-md" style={{ color: 'rgba(255,255,255,0.7)' }}>{profile.bio}</p>}
            </div>
          </div>

          {/* stat tiles */}
          <div className="grid grid-cols-2 gap-2.5 flex-shrink-0">
            {statTiles.map(s => (
              <div key={s.label} className="rounded-2xl px-4 py-3 text-center" style={{ minWidth: 92, background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.14)' }}>
                <div className="flex items-center justify-center gap-1.5 mb-1" style={{ color: s.gold ? GOLD_LITE : 'rgba(255,255,255,0.65)' }}>
                  <Ico name={s.icon} size={14} />
                  <span className="text-[10px] font-semibold uppercase" style={{ letterSpacing: '0.06em' }}>{s.label}</span>
                </div>
                <p className="text-2xl font-bold tabular-nums leading-none" style={{ color: s.gold ? GOLD_LITE : '#fff' }}>
                  {s.value ?? '—'}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ══════════ PROFILE STRENGTH (status bar) ══════════ */}
      <div className="rounded-2xl p-5" style={cardCss}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <LottieIcon src="/lottie/Star.json" style={{ width: 26, height: 26 }} />
            <span className="text-xs font-semibold" style={labelCss}>{t('strength.title')}</span>
          </div>
          <span className="text-sm font-bold tabular-nums" style={{ color: strength === 100 ? GOLD : 'var(--accent)' }}>{strength}%</span>
        </div>
        <div className="h-2.5 rounded-full overflow-hidden mb-4" style={{ background: 'var(--bg-input)' }}>
          <div className="h-full rounded-full" style={{ width: `${strength}%`, background: `linear-gradient(90deg,${GREEN_MID},${GOLD})`, transition: 'width .6s cubic-bezier(.4,0,.2,1)' }} />
        </div>
        <div className="flex gap-2 flex-wrap">
          {checklist.map(c => (
            <button key={c.key} onClick={c.done ? undefined : c.action} disabled={c.done}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium"
              style={c.done
                ? { background: 'rgba(46,107,80,0.10)', border: '1px solid rgba(46,107,80,0.22)', color: 'var(--success)', cursor: 'default' }
                : { background: 'var(--bg-card)', border: '1px dashed rgba(28,63,42,0.3)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <span className="grid place-items-center rounded-full flex-shrink-0" style={{ width: 16, height: 16, background: c.done ? 'var(--success)' : 'transparent', border: c.done ? 'none' : '1.5px solid rgba(28,63,42,0.3)', color: '#fff' }}>
                {c.done && <Ico name="check" size={11} stroke={3} />}
              </span>
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* ══════════ BODY GRID ══════════ */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">

        {/* ── LEFT ── */}
        <div className="lg:col-span-7 space-y-5">

          {/* EDIT PROFILE */}
          <div ref={infoRef} className="rounded-2xl p-5" style={cardCss}>
            <div className="flex items-center gap-2 mb-4">
              <LottieIcon src="/lottie/personal.json" style={{ width: 28, height: 28 }} />
              <span className="text-xs font-semibold" style={labelCss}>{t('edit.title')}</span>
            </div>

            {/* display name */}
            <label className="block mb-4">
              <span className="text-xs font-medium block mb-1.5" style={{ color: 'var(--text-secondary)' }}>{t('edit.displayName')}</span>
              <input value={displayName} onChange={e => setDisplayName(e.target.value)} maxLength={30} placeholder={t('edit.displayNamePlaceholder')}
                className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none"
                style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
            </label>

            {/* username */}
            <div className="mb-4">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('edit.username')}</span>
                {usernameLocked
                  ? <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}><Ico name="lock" size={11} /> {t('edit.availableIn', { days: lockDaysLeft })}</span>
                  : <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{t('edit.changeableHint')}</span>}
              </div>
              {!editingUsername ? (
                <div className="flex items-center gap-2 rounded-xl px-3.5 py-2.5" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                  <span className="text-sm flex-1" style={{ color: 'var(--text-primary)' }}>@{profile.username}</span>
                  <button onClick={() => { if (!usernameLocked) { setUsernameDraft(profile.username); setUsernameErr(''); setEditingUsername(true) } }}
                    disabled={usernameLocked}
                    className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg"
                    style={{ background: usernameLocked ? 'var(--bg-card)' : 'rgba(28,63,42,0.07)', border: '1px solid var(--border)', color: usernameLocked ? 'var(--text-secondary)' : 'var(--accent)', cursor: usernameLocked ? 'not-allowed' : 'pointer', opacity: usernameLocked ? 0.6 : 1 }}>
                    <Ico name="pencil" size={12} /> {tc('edit')}
                  </button>
                </div>
              ) : (
                <div>
                  <div className="flex items-center gap-2 rounded-xl px-3 py-1.5" style={{ background: 'var(--bg-input)', border: `1px solid ${usernameErr ? 'var(--error)' : 'var(--border-focus)'}` }}>
                    <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>@</span>
                    <input autoFocus value={usernameDraft} onChange={e => setUsernameDraft(e.target.value.replace(/\s/g, ''))}
                      maxLength={20} onKeyDown={e => { if (e.key === 'Enter' && !savingUsername) saveUsername() }}
                      className="flex-1 bg-transparent text-sm outline-none" style={{ color: 'var(--text-primary)' }} />
                    <button onClick={saveUsername} disabled={savingUsername || usernameDraft === profile.username}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg"
                      style={{ background: 'var(--accent)', color: '#fff', cursor: 'pointer', opacity: savingUsername || usernameDraft === profile.username ? 0.6 : 1 }}>
                      {savingUsername ? '…' : tc('save')}
                    </button>
                    <button onClick={() => { setEditingUsername(false); setUsernameErr('') }} className="text-xs px-2 py-1.5 rounded-lg" style={{ color: 'var(--text-secondary)', cursor: 'pointer' }}>{tc('cancel')}</button>
                  </div>
                  <p className="text-[11px] mt-1.5" style={{ color: usernameErr ? 'var(--error)' : 'var(--text-secondary)' }}>
                    {usernameErr || t('edit.usernameHelp')}
                  </p>
                </div>
              )}
            </div>

            {/* email (read-only) */}
            <div className="mb-4">
              <span className="text-xs font-medium block mb-1.5" style={{ color: 'var(--text-secondary)' }}>{t('edit.email')}</span>
              <div className="flex items-center gap-2 rounded-xl px-3.5 py-2.5" style={{ background: 'rgba(28,63,42,0.04)', border: '1px solid var(--border)' }}>
                <Ico name="mail" size={15} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                <span className="text-sm flex-1 truncate" style={{ color: 'var(--text-primary)' }}>{profile.email}</span>
                {emailVerified
                  ? <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full" style={{ background: 'rgba(46,107,80,0.12)', color: 'var(--success)' }}><Ico name="check" size={10} stroke={3} /> {t('edit.emailVerified')}</span>
                  : <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}><Ico name="lock" size={11} /> {t('edit.emailLocked')}</span>}
              </div>
            </div>

            {/* bio */}
            <label className="block mb-4">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{t('edit.bio')}</span>
                <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>{bio.length}/160</span>
              </div>
              <textarea value={bio} onChange={e => setBio(e.target.value)} maxLength={160} rows={3} placeholder={t('edit.bioPlaceholder')}
                className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none resize-none"
                style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
            </label>

            <button onClick={saveInfo} disabled={!infoDirty || savingInfo}
              className="w-full py-2.5 rounded-xl text-sm font-semibold"
              style={{ background: infoDirty ? `linear-gradient(135deg,${GREEN},${GREEN_MID})` : 'var(--bg-input)', color: infoDirty ? '#fff' : 'var(--text-secondary)', cursor: infoDirty && !savingInfo ? 'pointer' : 'not-allowed' }}>
              {savingInfo ? t('edit.saving') : t('edit.saveChanges')}
            </button>
          </div>

          {/* SECURITY */}
          <div className="rounded-2xl p-5" style={cardCss}>
            <div className="flex items-center gap-2 mb-4">
              <LottieIcon src="/lottie/security_feature.json" style={{ width: 28, height: 28 }} />
              <span className="text-xs font-semibold" style={labelCss}>{t('security.title')}</span>
            </div>

            {!pwOpen ? (
              <button onClick={() => { setPwOpen(true); setPwErr('') }}
                className="w-full flex items-center justify-between rounded-xl px-3.5 py-3 mb-2.5"
                style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                <span className="flex items-center gap-2.5 text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  <Ico name="lock" size={16} style={{ color: 'var(--accent)' }} /> {t('security.changePassword')}
                </span>
                <Ico name="pencil" size={14} style={{ color: 'var(--text-secondary)' }} />
              </button>
            ) : (
              <div className="rounded-xl p-3.5 mb-2.5" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <input type="password" value={pw1} onChange={e => setPw1(e.target.value)} placeholder={t('security.newPassword')}
                  className="w-full rounded-lg px-3 py-2 text-sm outline-none mb-2" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
                <input type="password" value={pw2} onChange={e => setPw2(e.target.value)} placeholder={t('security.confirmPassword')}
                  className="w-full rounded-lg px-3 py-2 text-sm outline-none" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }} />
                {pwErr && <p className="text-[11px] mt-1.5" style={{ color: 'var(--error)' }}>{pwErr}</p>}
                <div className="flex gap-2 mt-3">
                  <button onClick={savePassword} disabled={savingPw} className="flex-1 py-2 rounded-lg text-xs font-semibold" style={{ background: 'var(--accent)', color: '#fff', cursor: 'pointer', opacity: savingPw ? 0.6 : 1 }}>{savingPw ? t('security.updating') : t('security.updatePassword')}</button>
                  <button onClick={() => { setPwOpen(false); setPw1(''); setPw2(''); setPwErr('') }} className="px-4 py-2 rounded-lg text-xs" style={{ color: 'var(--text-secondary)', border: '1px solid var(--border)', cursor: 'pointer' }}>{tc('cancel')}</button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 mb-2.5">
              <div className="rounded-xl px-3.5 py-2.5" style={{ background: 'rgba(28,63,42,0.04)', border: '1px solid var(--border)' }}>
                <p className="text-[11px] mb-0.5" style={{ color: 'var(--text-secondary)' }}>{t('security.accountStatus')}</p>
                <p className="text-sm font-semibold inline-flex items-center gap-1.5" style={{ color: 'var(--success)' }}>
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--success)' }} /> {t('security.statusActive')}
                </p>
              </div>
              <div className="rounded-xl px-3.5 py-2.5" style={{ background: 'rgba(28,63,42,0.04)', border: '1px solid var(--border)' }}>
                <p className="text-[11px] mb-0.5" style={{ color: 'var(--text-secondary)' }}>{t('security.role')}</p>
                <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{roleLabel}</p>
              </div>
            </div>

            <button onClick={signOutEverywhere}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-semibold"
              style={{ background: 'rgba(192,73,47,0.06)', border: '1px solid rgba(192,73,47,0.22)', color: 'var(--error)', cursor: 'pointer' }}>
              <Ico name="logout" size={15} /> {t('security.signOutAll')}
            </button>
          </div>

          {/* PRIVACY & SAFETY — blocked users */}
          <div className="rounded-2xl p-5" style={cardCss}>
            <div className="flex items-center gap-2 mb-3">
              <Ico name="shield" size={19} style={{ color: 'var(--accent)' }} />
              <span className="text-xs font-semibold" style={labelCss}>{t('privacy.title')}</span>
            </div>
            <p className="text-[12px] mb-3.5" style={{ color: 'var(--text-secondary)' }}>
              {t('privacy.desc')}
            </p>

            {blocked === null ? (
              <div className="text-[13px] py-5 text-center" style={{ color: 'var(--text-secondary)' }}>{tc('loading')}</div>
            ) : blocked.length === 0 ? (
              <div className="rounded-xl px-4 py-6 text-center" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 26, marginBottom: 6 }}>🛡️</div>
                <p className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>{t('privacy.noBlockedTitle')}</p>
                <p className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('privacy.noBlockedSub')}</p>
              </div>
            ) : (
              <div className="space-y-2">
                {blocked.map(u => (
                  <div key={u.id} className="flex items-center gap-3 rounded-xl px-3 py-2.5"
                    style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', opacity: u._blocked ? 1 : 0.55, transition: 'opacity .2s' }}>
                    <div className="rounded-full overflow-hidden grid place-items-center flex-shrink-0"
                      style={{ width: 38, height: 38, background: `linear-gradient(135deg,${GOLD},${GOLD_LITE})` }}>
                      {u.avatar_url
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={u.avatar_url} alt="" width={38} height={38} style={{ width: 38, height: 38, objectFit: 'cover' }} />
                        : <span style={{ fontWeight: 700, color: GREEN }}>{(u.display_name || u.username || '?').charAt(0).toUpperCase()}</span>}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{u.display_name || `@${u.username}`}</p>
                      <p className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>@{u.username}</p>
                    </div>
                    <button onClick={() => toggleBlock(u)} disabled={blockBusy === u.id}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg flex-shrink-0"
                      style={u._blocked
                        ? { background: 'rgba(192,73,47,0.08)', border: '1px solid rgba(192,73,47,0.25)', color: 'var(--error)', cursor: 'pointer' }
                        : { background: 'var(--accent)', border: '1px solid var(--accent)', color: '#fff', cursor: 'pointer' }}>
                      {blockBusy === u.id ? '…' : (u._blocked ? t('privacy.unblock') : t('privacy.blockAgain'))}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ── RIGHT ── */}
        <div className="lg:col-span-5 space-y-5">

          {/* LOYALTY */}
          <div className="rounded-2xl p-5" style={cardCss}>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <LottieIcon src="/lottie/rewards.json" style={{ width: 30, height: 30 }} />
                <span className="text-xs font-semibold" style={labelCss}>{t('loyalty.title')}</span>
              </div>
              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold" style={{ background: `${tier.cur.color}1f`, color: tier.cur.color, border: `1px solid ${tier.cur.color}44` }}>
                {tier.cur.name}
              </span>
            </div>
            <div className="flex items-baseline gap-2 mb-3">
              <span className="text-4xl font-bold tabular-nums" style={{ color: 'var(--accent)' }}>{profile.points}</span>
              <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('loyalty.points')}</span>
            </div>
            <div className="h-2 rounded-full overflow-hidden mb-1.5" style={{ background: 'var(--bg-input)' }}>
              <div className="h-full rounded-full" style={{ width: `${tier.pct}%`, background: `linear-gradient(90deg,${tier.cur.color},${GOLD})`, transition: 'width .6s ease' }} />
            </div>
            <p className="text-[11px] mb-4" style={{ color: 'var(--text-secondary)' }}>
              {tier.next ? t.rich('loyalty.toNext', { count: tier.toNext, tier: tier.next.name, b: (c) => <b style={{ color: GOLD }}>{c}</b> }) : t('loyalty.topTier')}
            </p>
            <div className="rounded-xl p-3" style={{ background: 'rgba(199,146,38,0.07)', border: '1px solid rgba(199,146,38,0.18)' }}>
              <p className="text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>{t('loyalty.howToEarn')}</p>
              <div className="flex gap-1.5 flex-wrap text-[11px]">
                {[[t('loyalty.earnInvite'), '+50'], [t('loyalty.earnJoin'), '+20'], [t('loyalty.earnTicket'), '+10']].map(([k, v]) => (
                  <span key={k} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                    {k} <b style={{ color: GOLD }}>{v}</b>
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* INVITE & EARN */}
          <div className="rounded-2xl p-5" style={cardCss}>
            <div className="flex items-center gap-2 mb-4">
              <LottieIcon src="/lottie/network_share.json" style={{ width: 30, height: 30 }} />
              <span className="text-xs font-semibold" style={labelCss}>{t('invite.title')}</span>
            </div>

            {/* QR */}
            <div className="flex justify-center mb-4">
              <div style={{ background: '#fff', padding: 12, borderRadius: 16, border: '1px solid var(--border)', boxShadow: '0 10px 26px -16px rgba(0,0,0,0.3)' }}>
                <QRCodeSVG value={refLink} size={132} level="H" fgColor={GREEN} bgColor="#ffffff"
                  imageSettings={{ src: '/logo-black.png', height: 26, width: 26, excavate: true }} />
              </div>
            </div>

            {/* link */}
            <div className="flex items-center gap-2 rounded-xl px-3 py-2.5 mb-2" style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
              <Ico name="link" size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span className="text-xs font-mono flex-1 truncate" style={{ color: 'var(--text-secondary)' }}>{refLink.replace(/^https?:\/\//, '')}</span>
              <button onClick={() => copy(refLink, t('invite.linkLabel'))} className="text-xs px-2.5 py-1 rounded-lg flex-shrink-0 font-semibold" style={{ background: 'var(--accent)', color: '#fff', cursor: 'pointer' }}>{tc('copy')}</button>
            </div>

            {/* code */}
            <div className="flex items-center justify-between mb-3 px-1">
              <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('invite.yourCode')}</span>
              <button onClick={() => copy(profile.referral_code, t('invite.codeLabel'))} className="inline-flex items-center gap-1.5 text-sm font-mono font-bold" style={{ color: 'var(--accent)', cursor: 'pointer' }}>
                {profile.referral_code} <Ico name="copy" size={13} />
              </button>
            </div>

            {/* share */}
            <div className="grid grid-cols-3 gap-2">
              {([['telegram', 'Telegram'], ['whatsapp', 'WhatsApp'], ['x', 'X']] as const).map(([kind, name]) => (
                <button key={kind} onClick={() => share(kind)} title={t('invite.shareOn', { name })}
                  className="flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-semibold"
                  style={{ background: 'rgba(28,63,42,0.05)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer' }}>
                  <svg width={16} height={16} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={SocialGlyph[kind]} /></svg>
                  {name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* hidden avatar input */}
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={onPickAvatar} />

      {/* toast */}
      {toast && (
        <div className="fixed left-1/2 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium"
          style={{ bottom: 28, transform: 'translateX(-50%)', background: toast.ok ? GREEN : 'var(--error)', color: '#fff', boxShadow: '0 14px 36px -12px rgba(0,0,0,0.5)' }}>
          {toast.msg}
        </div>
      )}
    </div>
  )
}
