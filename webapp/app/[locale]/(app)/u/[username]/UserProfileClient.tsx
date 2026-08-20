'use client'

import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations, useLocale } from 'next-intl'
import { localePrefix } from '@/i18n/config'
import { createClient } from '@/lib/supabase/client'
import { followApi } from '@/lib/api'
import Avatar from '@/components/ui/Avatar'
import ProBadge from '@/components/ui/ProBadge'
import CreatorBadge from '@/components/ui/CreatorBadge'
import PageLoader from '@/components/PageLoader'
import LotteryCard from '@/components/ui/LotteryCard'
import { proIdSet } from '@/lib/pro'
import { coinLabel, listPublicAuctions, type AuctionCard } from '@/lib/marketplace/auctions'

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
  hosted_lotteries: HostedLottery[]
  /**
   * Marketplace A5 — what makes this page the SELLER page.
   *
   * ⚠️ Two records side by side, and the pairing is the point. `delivered` / `failed` /
   * `disputed_lost` / `strikes` / `in_flight` are the OBJECTIVE one (`seller_fulfilment_stats`,
   * live since M4); the stars are the SUBJECTIVE one (`seller_review_stats`, A5). Stars never
   * replace the record: a brand-new seller and a seller who failed everything both read 0, so an
   * empty five-star row is an accusation the data does not make. `review_average` is null when
   * nobody has rated them, and it stays null all the way to the pixel.
   */
  seller_record: SellerRecord | null
}

interface SellerRecord {
  delivered: number
  failed: number
  disputed_lost: number
  strikes: number
  in_flight: number
  review_count: number
  review_average: number | null
}

interface HostedLottery {
  id: string
  title: string
  description: string | null
  status: string
  type: string
  ticket_price: number
  tickets_sold: number
  total_collected: number
  target_amount: number | null
  winner_count: number
  cover_image: string | null
  ends_at: string
  native_symbol: string | null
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

export default function UserProfileClient({ username }: { username: string }) {
  const router = useRouter()
  const t = useTranslations('profile')
  const tc = useTranslations('common')
  const locale = useLocale()
  // Locale prefix for public navigations (SEO Phase 5a-2). /login and /dashboard stay unprefixed.
  const lp = localePrefix(locale)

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
  const [lotteryTab, setLotteryTab] = useState<'active' | 'closed' | null>(null)
  /**
   * Marketplace A5 — this seller's live auctions.
   *
   * 🩸 Read through `listPublicAuctions({ seller })`, i.e. the SAME endpoint the public list uses,
   * and not through a new "seller's listings" reader. The `auctions_enabled` switch lives inside
   * that query; a second reader would have had to restate it, and a restated switch is a switch that
   * can be forgotten — this profile would then publish auctions from a section the operator had
   * switched off. While the surface is dark it answers an empty page, so this block simply does not
   * render, which is exactly what a dark section should look like from a profile.
   */
  const [listings, setListings] = useState<AuctionCard[]>([])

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

  // Hide the server-rendered SEO hero (page.tsx) once this interactive tree mounts.
  useEffect(() => {
    document.documentElement.classList.add('ssr-hydrated')
  }, [])

  // A5. Its own effect, and its own failure mode: losing the listings must never take the profile
  // down with them — `listPublicAuctions` already returns an empty page rather than throwing, and
  // this is the second half of that posture.
  useEffect(() => {
    let live = true
    void (async () => {
      const page = await listPublicAuctions({ seller: username, pageSize: 12 })
      if (live) setListings(page.items)
    })()
    return () => { live = false }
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

  if (loading) return <Shell><PageLoader minHeight="50vh" /></Shell>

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

  // hosted lotteries split into Active (live / drawing) and Closed (everything else).
  // Default to whichever tab has entries; a user click (lotteryTab) then wins.
  const activeLots = profile.hosted_lotteries.filter(l => l.status === 'active' || l.status === 'drawing')
  const closedLots = profile.hosted_lotteries.filter(l => l.status !== 'active' && l.status !== 'drawing')
  const tab: 'active' | 'closed' = lotteryTab ?? (activeLots.length > 0 ? 'active' : closedLots.length > 0 ? 'closed' : 'active')
  const shownLots = tab === 'active' ? activeLots : closedLots
  const isClosedStatus = (s: string) => s !== 'active' && s !== 'drawing'

  // A5. 🩸 The `hasTrackRecord()` rule from P2, restated where it is used: a record is worth showing
  // only when it says something. `delivered + failed > 0` means deliveries have actually settled;
  // strikes and reviews each count on their own. Everything else renders nothing, because "0
  // delivered" on somebody's first listing is an accusation the data does not support.
  const sr = profile.seller_record
  const sellerRecord = sr && (sr.delivered + sr.failed > 0 || sr.strikes > 0 || sr.review_count > 0) ? sr : null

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
                  {profile.role === 'creator' ? (
                    <CreatorBadge size={22} title={t('roles.creator')} />
                  ) : (
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full"
                      style={{ background: `${badge.color}26`, color: badge.color === GOLD ? GOLD_LITE : '#fff', border: `1px solid ${badge.color}55` }}>
                      {t(badge.labelKey)}
                    </span>
                  )}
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

        {/* ── A5: the seller record ───────────────────────────────────────────────────────────────
            Rendered only when there is something to say. 🩸 `hasRecord` is the P2 `hasTrackRecord()`
            rule, kept: a brand-new seller and a seller who failed everything both have
            `delivered = 0`, so "0 delivered" on a first-timer is an accusation the data does not
            support. Silence is the honest state, and it is also what a profile looked like before
            this phase. */}
        {sellerRecord && (
          <div className="rounded-2xl px-4 py-3.5" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <p className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>
              {t('seller.heading')}
            </p>

            {/* The stars, above — what a stranger looks for first. Only when somebody has actually
                rated them; `review_average` is null otherwise, and it is never coalesced to 0. */}
            {sellerRecord.review_count > 0 && sellerRecord.review_average !== null && (
              <p className="flex items-center gap-2 mb-1.5">
                <span aria-hidden style={{ color: GOLD, fontSize: 17, letterSpacing: 1 }}>
                  {'★'.repeat(Math.round(sellerRecord.review_average))}
                  {'☆'.repeat(5 - Math.round(sellerRecord.review_average))}
                </span>
                <span className="font-bold tabular-nums" style={{ color: 'var(--text-primary)', fontSize: 15 }}>
                  {sellerRecord.review_average.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
                </span>
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {t('seller.reviews', { count: sellerRecord.review_count })}
                </span>
              </p>
            )}

            {/* And the objective record beneath it, always — the stars are ON TOP of this, never
                instead of it. `in_flight` is BUSY, not suspect, and the wording keeps saying so. */}
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              {t('seller.delivered', {
                delivered: sellerRecord.delivered,
                settled: sellerRecord.delivered + sellerRecord.failed,
              })}
              {sellerRecord.in_flight > 0 && <> {' · '}{t('seller.inFlight', { count: sellerRecord.in_flight })}</>}
              {sellerRecord.strikes > 0 && (
                <> {' · '}<span style={{ color: 'var(--err, #d94b4b)' }}>{t('seller.strikes', { count: sellerRecord.strikes })}</span></>
              )}
            </p>
          </div>
        )}

        {/* ── A5: this seller's live auctions ─────────────────────────────────────────────────────
            The other half of "a seller page is the profile plus their listings". Empty while the
            auction surface is dark, which renders nothing at all rather than an empty heading. */}
        {listings.length > 0 && (
          <div>
            <p className="text-xs font-semibold mb-2.5 px-1" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>
              {t('seller.listings')}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {listings.map(a => (
                <a key={a.id} href={`${lp}/auction/${a.id}`}
                  className="flex items-center gap-3 rounded-2xl p-2.5"
                  style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}>
                  {a.image
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={a.image} alt="" width={52} height={52} className="rounded-xl" style={{ objectFit: 'cover' }} />
                    : <span className="rounded-xl" style={{ width: 52, height: 52, background: 'var(--bg-input)' }} />}
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold truncate">{a.title}</span>
                    {/* ONE price expression, the same one every other auction surface uses. */}
                    <span className="block text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {coinLabel(a.current_bid_sun ?? a.start_price_sun, locale)} TRX
                      {a.buy_now_available && a.buy_now_price_sun !== null && (
                        <> {' · '}{t('seller.buyNow', { price: coinLabel(a.buy_now_price_sun, locale) })}</>
                      )}
                    </span>
                  </span>
                </a>
              ))}
            </div>
          </div>
        )}

        {/* ── Lotteries (Active / Closed tabs) ── */}
        {profile.hosted_lotteries.length > 0 ? (
          <div>
            <p className="text-xs font-semibold mb-2.5 px-1" style={{ color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{t('lotteriesHeading')}</p>

            {/* tab switch */}
            <div className="flex gap-2 mb-3.5">
              {(['active', 'closed'] as const).map(k => {
                const count = k === 'active' ? activeLots.length : closedLots.length
                const on = tab === k
                return (
                  <button key={k} onClick={() => setLotteryTab(k)}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold transition-colors"
                    style={on
                      ? { background: `linear-gradient(135deg,${GREEN},${GREEN_MID})`, color: '#fff', boxShadow: '0 6px 18px -8px rgba(28,63,42,0.5)' }
                      : { background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    {t(`tabs.${k}`)}
                    <span className="tabular-nums px-1.5 py-0.5 rounded-full text-[11px]"
                      style={{ background: on ? 'rgba(255,255,255,0.18)' : 'var(--bg-input)', color: on ? '#fff' : 'var(--text-secondary)' }}>{count}</span>
                  </button>
                )
              })}
            </div>

            {/* grid */}
            {shownLots.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {shownLots.map(l => (
                  <LotteryCard key={l.id} id={l.id} title={l.title} description={l.description} status={l.status} type={l.type}
                    ticketPrice={l.ticket_price} ticketsSold={l.tickets_sold} totalCollected={l.total_collected} targetAmount={l.target_amount}
                    nativeSymbol={l.native_symbol || 'TRX'} winnerCount={isClosedStatus(l.status) ? l.winner_count : undefined}
                    endsAt={l.ends_at} coverImage={l.cover_image} onClick={() => router.push(`${lp}/lottery/${l.id}`)} />
                ))}
              </div>
            ) : (
              <div className="text-center rounded-2xl py-8" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 32, marginBottom: 6 }}>{tab === 'active' ? '🎟️' : '🏁'}</div>
                <div className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t(tab === 'active' ? 'noActiveLotteries' : 'noClosedLotteries')}</div>
              </div>
            )}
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
                    <button key={u.id} onClick={() => { setModal(null); router.push(`${lp}/u/${u.username}`) }}
                      className="w-full flex items-center gap-3 text-left" style={{ padding: '10px 20px', cursor: 'pointer' }}>
                      <Avatar src={u.avatar_url} name={u.display_name || u.username} size={40} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-sm truncate" style={{ color: 'var(--text-primary)' }}>{u.display_name || `@${u.username}`}</span>
                          {proIds.has(u.id) && <ProBadge size={13} />}
                        </div>
                        <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('followersCount', { count: u.followers_count })}</div>
                      </div>
                      {u.role === 'creator' && <CreatorBadge size={16} title={t('roles.creator')} />}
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
