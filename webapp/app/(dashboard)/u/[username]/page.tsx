'use client'

import { useEffect, useState, useCallback } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { followApi } from '@/lib/api'
import Avatar from '@/components/ui/Avatar'
import ProBadge from '@/components/ui/ProBadge'
import { proIdSet } from '@/lib/pro'

const GREEN = '#1C3F2A', GREEN_MID = '#2E6B50', GOLD = '#C79226', GOLD_LITE = '#E8C578'

interface PublicProfile {
  id: string
  username: string
  display_name: string | null
  avatar_url: string | null
  bio: string | null
  role: string
  social_platform: string | null
  social_handle: string | null
  social_followers: number
  followers_count: number
  following_count: number
  lotteries_hosted: number
  tickets_bought: number
  created_at: string
  is_following: boolean
  is_self: boolean
  is_pro: boolean
  active_lotteries: ActiveLottery[]
}

interface ActiveLottery {
  id: string
  title: string
  status: string
  ticket_price: number
  tickets_sold: number
  ends_at: string
  winner_count: number
  cover_image: string | null
}

interface FollowUser {
  id: string
  username: string
  display_name?: string | null
  avatar_url?: string | null
  role: string
  followers_count: number
  following_count: number
}

type ModalType = 'followers' | 'following' | null

const ROLE_BADGE: Record<string, { labelKey: string; color: string }> = {
  creator: { labelKey: 'roles.creator', color: GOLD },
  admin:   { labelKey: 'roles.admin',   color: GREEN_MID },
  user:    { labelKey: 'roles.user',    color: '#6A6558' },
}

const SOCIAL_ICON: Record<string, string> = { instagram: '📷', twitter: '🐦', telegram: '✈️' }

export default function UserProfilePage() {
  const { username } = useParams<{ username: string }>()
  const router = useRouter()
  const t = useTranslations('profile')
  const tc = useTranslations('common')
  const locale = useLocale()

  const [profile, setProfile] = useState<PublicProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [followLoading, setFollowLoading] = useState(false)
  const [myId, setMyId] = useState<string | null>(null)

  const [modal, setModal] = useState<ModalType>(null)
  const [modalList, setModalList] = useState<FollowUser[]>([])
  const [modalLoading, setModalLoading] = useState(false)
  const [modalTotal, setModalTotal] = useState(0)
  const [modalPage, setModalPage] = useState(1)
  const [proIds, setProIds] = useState<Set<string>>(new Set())

  const loadProfile = useCallback(async () => {
    setLoading(true)
    setNotFound(false)
    try {
      const res = await followApi.getProfile(username)
      setProfile(res.data)
    } catch {
      setNotFound(true)
    } finally {
      setLoading(false)
    }
  }, [username])

  useEffect(() => {
    const init = async () => {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      setMyId(user?.id ?? null)
    }
    init()
    loadProfile()
  }, [loadProfile])

  const handleFollow = async () => {
    if (!profile || !myId) { router.push('/login'); return }
    setFollowLoading(true)
    try {
      if (profile.is_following) {
        await followApi.unfollow(profile.id)
        setProfile(p => p ? { ...p, is_following: false, followers_count: p.followers_count - 1 } : p)
      } else {
        await followApi.follow(profile.id)
        setProfile(p => p ? { ...p, is_following: true, followers_count: p.followers_count + 1 } : p)
      }
    } catch (e: unknown) {
      console.error(e)
    } finally {
      setFollowLoading(false)
    }
  }

  const openModal = async (type: ModalType, page = 1) => {
    if (!profile) return
    setModal(type)
    setModalPage(page)
    setModalLoading(true)
    try {
      const res = type === 'followers'
        ? await followApi.getFollowers(profile.id, page)
        : await followApi.getFollowing(profile.id, page)
      const incoming: FollowUser[] = res.data.data
      if (page === 1) setModalList(incoming)
      else setModalList(prev => [...prev, ...incoming])
      setModalTotal(res.data.total)
      // gold tick: which of these users currently hold an active Pro plan
      const pro = await proIdSet(incoming.map(u => u.id))
      setProIds(prev => page === 1 ? pro : new Set([...prev, ...pro]))
    } finally {
      setModalLoading(false)
    }
  }

  const formatDate = (d: string) =>
    new Date(d).toLocaleDateString(locale === 'en' ? 'en-US' : locale, { year: 'numeric', month: 'long' })

  const formatPrice = (sun: number) => (sun / 1_000_000).toFixed(2)

  const timeLeft = (ends: string) => {
    const diff = new Date(ends).getTime() - Date.now()
    if (diff <= 0) return t('ended')
    const h = Math.floor(diff / 3600000)
    const d = Math.floor(h / 24)
    return d > 0 ? t('daysLeft', { days: d }) : t('hoursLeft', { hours: h })
  }

  const Shell = ({ children }: { children: React.ReactNode }) => (
    <div className="min-h-screen pb-24" style={{ background: 'var(--bg-primary)' }}>
      <div className="sticky top-0 z-30 px-4 py-3 flex items-center gap-3"
        style={{ background: 'rgba(246,244,237,0.92)', backdropFilter: 'blur(12px)', borderBottom: '1px solid var(--border)' }}>
        <button onClick={() => router.back()} aria-label={t('back')}
          className="grid place-items-center rounded-lg"
          style={{ width: 32, height: 32, background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>←</button>
        <span className="font-bold" style={{ color: 'var(--text-primary)' }}>@{username}</span>
      </div>
      {children}
    </div>
  )

  if (loading) return (
    <Shell><div className="flex items-center justify-center" style={{ minHeight: '50vh', color: 'var(--text-secondary)' }}>{tc('loading')}</div></Shell>
  )

  if (notFound || !profile) return (
    <Shell>
      <div className="flex flex-col items-center justify-center gap-3" style={{ minHeight: '50vh' }}>
        <div style={{ fontSize: 56 }}>🔍</div>
        <div style={{ color: 'var(--text-primary)', fontSize: 20, fontWeight: 700 }}>{t('notFoundTitle')}</div>
        <div style={{ color: 'var(--text-secondary)', fontSize: 14 }}>{t('notFoundSub', { username })}</div>
        <button onClick={() => router.back()} className="mt-1 px-5 py-2.5 rounded-xl text-sm font-semibold"
          style={{ background: `linear-gradient(135deg,${GREEN},${GREEN_MID})`, color: '#fff', cursor: 'pointer' }}>{t('goBack')}</button>
      </div>
    </Shell>
  )

  const badge = ROLE_BADGE[profile.role] ?? ROLE_BADGE.user
  const name = profile.display_name || `@${profile.username}`

  const stats = [
    { label: t('stats.followers'), value: profile.followers_count, onClick: () => openModal('followers') },
    { label: t('stats.following'), value: profile.following_count, onClick: () => openModal('following') },
    { label: t('stats.lotteries'), value: profile.lotteries_hosted, onClick: undefined },
    { label: t('stats.tickets'), value: profile.tickets_bought, onClick: undefined },
  ]

  return (
    <Shell>
      <div className="px-4 pt-5 max-w-2xl mx-auto space-y-5">

        {/* ── Hero ── */}
        <div className="rounded-3xl p-6 relative overflow-hidden"
          style={{ background: `linear-gradient(135deg,${GREEN} 0%,#22513A 55%,${GREEN_MID} 100%)`, boxShadow: '0 20px 55px -24px rgba(0,0,0,0.55)' }}>
          <div className="absolute pointer-events-none" aria-hidden
            style={{ top: 0, right: 0, width: 300, height: 300, background: 'radial-gradient(circle, rgba(232,197,120,0.20) 0%, transparent 68%)', transform: 'translate(26%,-34%)' }} />
          <div className="relative">
            <div className="flex items-start gap-4">
              <Avatar src={profile.avatar_url} name={profile.display_name || profile.username} size={84} ring />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="font-bold truncate" style={{ fontSize: 22, color: '#fff', lineHeight: 1.15 }}>{name}</h1>
                  {profile.is_pro && <ProBadge size={19} />}
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full"
                    style={{ background: `${badge.color}26`, color: badge.color === GOLD ? GOLD_LITE : '#fff', border: `1px solid ${badge.color}55` }}>
                    {t(badge.labelKey)}
                  </span>
                </div>
                <p className="text-sm mt-0.5" style={{ color: GOLD_LITE }}>@{profile.username}</p>
                <div className="flex items-center gap-2.5 mt-2 flex-wrap text-[12px]" style={{ color: 'rgba(255,255,255,0.7)' }}>
                  <span>{t('joined', { date: formatDate(profile.created_at) })}</span>
                  {profile.social_handle && (
                    <span>· {SOCIAL_ICON[profile.social_platform ?? ''] ?? '🌐'} @{profile.social_handle}
                      {profile.social_followers > 0 && <> · {t('followersCount', { count: profile.social_followers })}</>}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* bio */}
            {profile.bio && (
              <p className="mt-4 text-sm whitespace-pre-wrap"
                style={{ color: 'rgba(255,255,255,0.82)', lineHeight: 1.55, wordBreak: 'break-word' }}>
                {profile.bio}
              </p>
            )}

            {/* actions */}
            <div className="flex gap-2.5 mt-5">
              {profile.is_self ? (
                <button onClick={() => router.push('/dashboard?tab=account')}
                  className="flex-1 py-2.5 rounded-xl text-sm font-bold"
                  style={{ background: `linear-gradient(135deg,${GOLD},${GOLD_LITE})`, color: GREEN, cursor: 'pointer' }}>
                  {t('editProfile')}
                </button>
              ) : (
                <>
                  <button onClick={handleFollow} disabled={followLoading}
                    className="flex-1 py-2.5 rounded-xl text-sm font-bold"
                    style={profile.is_following
                      ? { background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.22)', color: '#fff', cursor: 'pointer', opacity: followLoading ? 0.7 : 1 }
                      : { background: `linear-gradient(135deg,${GOLD},${GOLD_LITE})`, color: GREEN, cursor: 'pointer', opacity: followLoading ? 0.7 : 1 }}>
                    {followLoading ? '…' : profile.is_following ? t('following') : t('follow')}
                  </button>
                  {myId && (
                    <button onClick={() => window.dispatchEvent(new CustomEvent('myclover:open-chat', { detail: { id: profile.id, username: profile.username } }))}
                      className="px-5 py-2.5 rounded-xl text-sm font-semibold"
                      style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.22)', color: '#fff', cursor: 'pointer' }}>
                      {t('message')}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* ── Stats ── */}
        <div className="grid grid-cols-4 gap-2.5">
          {stats.map(s => (
            <button key={s.label} onClick={s.onClick} disabled={!s.onClick}
              className="rounded-2xl px-2 py-3 text-center"
              style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', cursor: s.onClick ? 'pointer' : 'default' }}>
              <div className="font-bold tabular-nums" style={{ color: 'var(--text-primary)', fontSize: 18 }}>{s.value.toLocaleString()}</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{s.label}</div>
            </button>
          ))}
        </div>

        {/* ── Lotteries ── */}
        {profile.active_lotteries.length > 0 ? (
          <div>
            <p className="text-xs font-semibold mb-2.5 px-1" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('lotteriesHeading')}</p>
            <div className="space-y-2.5">
              {profile.active_lotteries.map(l => (
                <button key={l.id} onClick={() => router.push(`/lottery/${l.id}`)}
                  className="w-full flex items-center justify-between rounded-2xl px-4 py-3.5 text-left"
                  style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-sm truncate" style={{ color: 'var(--text-primary)' }}>{l.title}</div>
                    <div className="flex gap-3 flex-wrap mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      <span>{t('ticketsCount', { count: l.tickets_sold })}</span>
                      <span>{formatPrice(l.ticket_price)} USDT</span>
                      <span style={{ color: l.status === 'active' ? GREEN_MID : 'var(--text-secondary)', fontWeight: 600 }}>
                        {l.status === 'active' ? `⏱ ${timeLeft(l.ends_at)}` : t('completed')}
                      </span>
                    </div>
                  </div>
                  <span style={{ color: 'var(--text-secondary)', fontSize: 18, marginLeft: 8 }}>›</span>
                </button>
              ))}
            </div>
          </div>
        ) : profile.role === 'creator' && (
          <div className="text-center rounded-2xl py-8" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div style={{ fontSize: 36, marginBottom: 6 }}>🎰</div>
            <div className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('noLotteries')}</div>
          </div>
        )}
      </div>

      {/* ── Followers / Following modal ── */}
      {modal && (
        <div onClick={() => setModal(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(20,30,24,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, backdropFilter: 'blur(4px)', padding: 16 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: 'var(--bg-primary)', borderRadius: 20, width: '100%', maxWidth: 600, maxHeight: '80vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', border: '1px solid var(--border)', boxShadow: '0 24px 60px -20px rgba(0,0,0,0.5)' }}>
            <div className="flex items-center justify-between" style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)' }}>
              <span className="font-bold" style={{ color: 'var(--text-primary)', fontSize: 16 }}>
                {modal === 'followers' ? t('stats.followers') : t('stats.following')}
                <span style={{ color: 'var(--text-secondary)', fontWeight: 400, fontSize: 14, marginLeft: 8 }}>({modalTotal})</span>
              </span>
              <button onClick={() => setModal(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 22, lineHeight: 1 }}>×</button>
            </div>
            <div style={{ overflowY: 'auto', flex: 1, padding: '8px 0' }}>
              {modalLoading && modalPage === 1 ? (
                <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-secondary)' }}>{tc('loading')}</div>
              ) : modalList.length === 0 ? (
                <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-secondary)' }}>
                  {modal === 'followers' ? t('noFollowers') : t('noFollowing')}
                </div>
              ) : (
                <>
                  {modalList.map(u => (
                    <button key={u.id} onClick={() => { setModal(null); router.push(`/u/${u.username}`) }}
                      className="w-full flex items-center gap-3 text-left" style={{ padding: '10px 20px', cursor: 'pointer' }}>
                      <Avatar src={u.avatar_url} name={u.display_name || u.username} size={40} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-sm truncate" style={{ color: 'var(--text-primary)' }}>{u.display_name || `@${u.username}`}</span>
                          {proIds.has(u.id) && <ProBadge size={13} />}
                        </div>
                        <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('followersCount', { count: u.followers_count })}</div>
                      </div>
                      {u.role === 'creator' && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: `${GOLD}1f`, color: GOLD, border: `1px solid ${GOLD}44` }}>{t('roles.creator')}</span>
                      )}
                    </button>
                  ))}
                  {modalList.length < modalTotal && (
                    <div style={{ padding: '12px 20px', textAlign: 'center' }}>
                      <button onClick={() => openModal(modal, modalPage + 1)} disabled={modalLoading}
                        className="px-5 py-2 rounded-lg text-sm"
                        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                        {modalLoading ? tc('loading') : t('loadMore')}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </Shell>
  )
}
