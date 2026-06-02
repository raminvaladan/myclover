'use client'

import { useEffect, useState, useCallback } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { followApi } from '@/lib/api'

interface PublicProfile {
  id: string
  username: string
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
  role: string
  followers_count: number
  following_count: number
}

type ModalType = 'followers' | 'following' | null

const ROLE_BADGE: Record<string, { label: string; color: string }> = {
  creator: { label: '🎰 Creator', color: '#f59e0b' },
  admin:   { label: '⚙️ Admin',   color: '#6366f1' },
  user:    { label: '👤 User',    color: '#6b7280' },
}

export default function UserProfilePage() {
  const { username } = useParams<{ username: string }>()
  const router = useRouter()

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
      if (page === 1) setModalList(res.data.data)
      else setModalList(prev => [...prev, ...res.data.data])
      setModalTotal(res.data.total)
    } finally {
      setModalLoading(false)
    }
  }

  const formatDate = (d: string) =>
    new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long' })

  const formatPrice = (sun: number) => (sun / 1_000_000).toFixed(2)

  const timeLeft = (ends: string) => {
    const diff = new Date(ends).getTime() - Date.now()
    if (diff <= 0) return 'Ended'
    const h = Math.floor(diff / 3600000)
    const d = Math.floor(h / 24)
    return d > 0 ? `${d}d left` : `${h}h left`
  }

  if (loading) return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ color: 'var(--text-secondary)', fontSize: 16 }}>Loading...</div>
    </div>
  )

  if (notFound || !profile) return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16 }}>
      <div style={{ fontSize: 64 }}>🔍</div>
      <div style={{ color: 'var(--text-primary)', fontSize: 22, fontWeight: 700 }}>User not found</div>
      <div style={{ color: 'var(--text-secondary)', fontSize: 14 }}>@{username} doesn&apos;t exist</div>
      <button onClick={() => router.back()} style={{ marginTop: 8, padding: '10px 24px', borderRadius: 10, background: 'var(--accent)', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>
        Go Back
      </button>
    </div>
  )

  const badge = ROLE_BADGE[profile.role] ?? ROLE_BADGE.user

  // ── Follow button style — computed once to avoid duplicate keys ──
  const followBtnStyle: React.CSSProperties = profile.is_following
    ? {
        width: '100%', padding: '12px', borderRadius: 12,
        fontWeight: 700, fontSize: 15, cursor: 'pointer',
        transition: 'all 0.2s', marginBottom: 24,
        background: 'var(--bg-secondary)',
        color: 'var(--text-secondary)',
        border: '1px solid var(--border)',
        opacity: followLoading ? 0.7 : 1,
      }
    : {
        width: '100%', padding: '12px', borderRadius: 12,
        fontWeight: 700, fontSize: 15, cursor: 'pointer',
        transition: 'all 0.2s', marginBottom: 24,
        background: 'linear-gradient(135deg, var(--accent), #7c3aed)',
        color: '#fff',
        border: 'none',
        opacity: followLoading ? 0.7 : 1,
      }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', paddingBottom: 60 }}>

      {/* ── Header ── */}
      <div style={{ background: 'var(--bg-secondary)', borderBottom: '1px solid var(--border)', padding: '12px 20px', display: 'flex', alignItems: 'center', gap: 12 }}>
        <button onClick={() => router.back()} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 20, lineHeight: 1, padding: 4 }}>←</button>
        <span style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: 16 }}>@{profile.username}</span>
      </div>

      <div style={{ maxWidth: 600, margin: '0 auto', padding: '24px 16px' }}>

        {/* ── Avatar + Info ── */}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20, marginBottom: 24 }}>
          <div style={{
            width: 80, height: 80, borderRadius: '50%', flexShrink: 0,
            background: 'linear-gradient(135deg, var(--accent), #7c3aed)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 32, fontWeight: 700, color: '#fff',
            boxShadow: '0 4px 20px rgba(139,92,246,0.35)',
          }}>
            {profile.username[0].toUpperCase()}
          </div>

          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
              <span style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: 20 }}>
                @{profile.username}
              </span>
              <span style={{
                fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 20,
                background: badge.color + '22', color: badge.color, border: `1px solid ${badge.color}44`,
              }}>
                {badge.label}
              </span>
            </div>

            {profile.social_handle && (
              <div style={{ color: 'var(--text-secondary)', fontSize: 13, marginBottom: 4 }}>
                {profile.social_platform && (
                  <span style={{ marginRight: 4 }}>
                    {profile.social_platform === 'instagram' ? '📷'
                      : profile.social_platform === 'twitter' ? '🐦'
                      : profile.social_platform === 'telegram' ? '✈️' : '🌐'}
                  </span>
                )}
                @{profile.social_handle}
                {profile.social_followers > 0 && (
                  <span style={{ marginLeft: 6, color: 'var(--text-secondary)', fontSize: 12 }}>
                    · {profile.social_followers.toLocaleString()} followers
                  </span>
                )}
              </div>
            )}

            <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
              Joined {formatDate(profile.created_at)}
            </div>
          </div>
        </div>

        {/* ── Stats row ── */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 20 }}>
          {[
            { label: 'Followers', value: profile.followers_count, onClick: () => openModal('followers') },
            { label: 'Following', value: profile.following_count, onClick: () => openModal('following') },
            { label: 'Lotteries', value: profile.lotteries_hosted, onClick: undefined },
            { label: 'Tickets',   value: profile.tickets_bought,  onClick: undefined },
          ].map(stat => (
            <div
              key={stat.label}
              onClick={stat.onClick}
              style={{
                background: 'var(--bg-secondary)', borderRadius: 12, padding: '12px 8px',
                textAlign: 'center', border: '1px solid var(--border)',
                cursor: stat.onClick ? 'pointer' : 'default',
                transition: 'border-color 0.15s',
              }}
              onMouseEnter={e => stat.onClick && ((e.currentTarget as HTMLElement).style.borderColor = 'var(--accent)')}
              onMouseLeave={e => stat.onClick && ((e.currentTarget as HTMLElement).style.borderColor = 'var(--border)')}
            >
              <div style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: 18 }}>
                {stat.value.toLocaleString()}
              </div>
              <div style={{ color: 'var(--text-secondary)', fontSize: 11, marginTop: 2 }}>
                {stat.label}
              </div>
            </div>
          ))}
        </div>

        {/* ── Follow / Edit button ── */}
        {!profile.is_self && (
          <button onClick={handleFollow} disabled={followLoading} style={followBtnStyle}>
            {followLoading ? '...' : profile.is_following ? '✓ Following · Unfollow' : '+ Follow'}
          </button>
        )}

        {!profile.is_self && myId && (
          <button
            onClick={() => router.push(`/messages?userId=${profile.id}`)}
            style={{
              width: '100%', padding: '12px', borderRadius: 12,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border)',
              color: 'var(--text-primary)', fontWeight: 600, fontSize: 15,
              cursor: 'pointer', marginBottom: 16,
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
            }}
          >
            💬 Message
          </button>
        )}

        {profile.is_self && (
          <button
            onClick={() => router.push('/dashboard')}
            style={{
              width: '100%', padding: '12px', borderRadius: 12,
              background: 'var(--bg-secondary)', border: '1px solid var(--border)',
              color: 'var(--text-primary)', fontWeight: 600, fontSize: 15,
              cursor: 'pointer', marginBottom: 24,
            }}
          >
            ✏️ Edit Profile
          </button>
        )}

        {/* ── Active Lotteries ── */}
        {profile.active_lotteries.length > 0 && (
          <div>
            <div style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: 16, marginBottom: 12 }}>
              🎰 Lotteries
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {profile.active_lotteries.map(l => (
                <div
                  key={l.id}
                  onClick={() => router.push(`/lottery/${l.id}`)}
                  style={{
                    background: 'var(--bg-secondary)', borderRadius: 14,
                    border: '1px solid var(--border)', padding: '14px 16px',
                    cursor: 'pointer', transition: 'border-color 0.15s',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  }}
                  onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--accent)')}
                  onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--border)')}
                >
                  <div style={{ flex: 1 }}>
                    <div style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: 14, marginBottom: 4 }}>
                      {l.title}
                    </div>
                    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                      <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>🎫 {l.tickets_sold} tickets</span>
                      <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>💰 {formatPrice(l.ticket_price)} USDT/ticket</span>
                      <span style={{ color: l.status === 'active' ? '#10b981' : 'var(--text-secondary)', fontSize: 12, fontWeight: 600 }}>
                        {l.status === 'active' ? `⏱ ${timeLeft(l.ends_at)}` : '✅ Completed'}
                      </span>
                    </div>
                  </div>
                  <span style={{ color: 'var(--text-secondary)', fontSize: 18, marginLeft: 8 }}>›</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {profile.active_lotteries.length === 0 && profile.role === 'creator' && (
          <div style={{
            textAlign: 'center', padding: '32px 16px',
            background: 'var(--bg-secondary)', borderRadius: 16, border: '1px solid var(--border)',
          }}>
            <div style={{ fontSize: 40, marginBottom: 8 }}>🎰</div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 14 }}>No lotteries yet</div>
          </div>
        )}
      </div>

      {/* ── Followers/Following Modal ── */}
      {modal && (
        <div
          onClick={() => setModal(null)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)',
            display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
            zIndex: 1000, backdropFilter: 'blur(4px)',
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'var(--bg-primary)', borderRadius: '20px 20px 0 0',
              width: '100%', maxWidth: 600, maxHeight: '70vh',
              overflow: 'hidden', display: 'flex', flexDirection: 'column',
              border: '1px solid var(--border)',
            }}
          >
            <div style={{
              padding: '16px 20px', borderBottom: '1px solid var(--border)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <span style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: 16 }}>
                {modal === 'followers' ? '👥 Followers' : '➡️ Following'}
                <span style={{ color: 'var(--text-secondary)', fontWeight: 400, fontSize: 14, marginLeft: 8 }}>
                  ({modalTotal})
                </span>
              </span>
              <button onClick={() => setModal(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 22, lineHeight: 1 }}>×</button>
            </div>

            <div style={{ overflowY: 'auto', flex: 1, padding: '8px 0' }}>
              {modalLoading && modalPage === 1 ? (
                <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-secondary)' }}>Loading...</div>
              ) : modalList.length === 0 ? (
                <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-secondary)' }}>
                  {modal === 'followers' ? 'No followers yet' : 'Not following anyone'}
                </div>
              ) : (
                <>
                  {modalList.map(u => (
                    <div
                      key={u.id}
                      onClick={() => { setModal(null); router.push(`/u/${u.username}`) }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 12,
                        padding: '10px 20px', cursor: 'pointer', transition: 'background 0.15s',
                      }}
                      onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-secondary)')}
                      onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                    >
                      <div style={{
                        width: 40, height: 40, borderRadius: '50%',
                        background: 'linear-gradient(135deg, var(--accent), #7c3aed)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        fontSize: 16, fontWeight: 700, color: '#fff', flexShrink: 0,
                      }}>
                        {u.username[0].toUpperCase()}
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: 14 }}>@{u.username}</div>
                        <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{u.followers_count} followers</div>
                      </div>
                      {u.role === 'creator' && (
                        <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 20, background: '#f59e0b22', color: '#f59e0b', border: '1px solid #f59e0b44' }}>
                          Creator
                        </span>
                      )}
                    </div>
                  ))}
                  {modalList.length < modalTotal && (
                    <div style={{ padding: '12px 20px', textAlign: 'center' }}>
                      <button
                        onClick={() => openModal(modal, modalPage + 1)}
                        disabled={modalLoading}
                        style={{
                          padding: '8px 24px', borderRadius: 8,
                          background: 'var(--bg-secondary)', border: '1px solid var(--border)',
                          color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 13,
                        }}
                      >
                        {modalLoading ? 'Loading...' : 'Load more'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
