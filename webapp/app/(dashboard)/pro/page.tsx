'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'

interface SubStatus {
  plan: 'free' | 'pro'
  is_pro: boolean
  subscription: { expires_at: string; started_at: string } | null
  lottery_count_this_month: number
  lottery_limit: number | null
  can_create_lottery: boolean
  lotteries_remaining: number | null
}

export default function ProPage() {
  const router = useRouter()
  const [status, setStatus] = useState<SubStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [purchasing, setPurchasing] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/subscription')
      .then(r => r.json())
      .then(d => {
        if (d.error === 'Unauthorized') { router.push('/login'); return }
        setStatus(d)
      })
      .catch(() => router.push('/login'))
      .finally(() => setLoading(false))
  }, [router])

  const handlePurchase = async () => {
    setPurchasing(true)
    setError('')
    try {
      const res = await fetch('/api/subscription', { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'Purchase failed')
      setSuccess(true)
      setStatus(prev => prev ? {
        ...prev,
        is_pro: true,
        plan: 'pro',
        subscription: { expires_at: data.expires_at, started_at: new Date().toISOString() },
        can_create_lottery: true,
        lotteries_remaining: null,
        lottery_limit: null,
      } : prev)
    } catch (e: unknown) {
      setError((e as Error).message || 'Error purchasing subscription')
    } finally {
      setPurchasing(false)
    }
  }

  const formatDate = (d: string) =>
    new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })

  const daysLeft = (expires: string) => {
    const diff = new Date(expires).getTime() - Date.now()
    return Math.max(0, Math.ceil(diff / 86400000))
  }

  if (loading) return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ color: 'var(--text-secondary)', fontSize: 15 }}>Loading...</div>
    </div>
  )

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', paddingBottom: 60 }}>

      {/* Header */}
      <div style={{ background: 'var(--bg-secondary)', borderBottom: '1px solid var(--border)', padding: '12px 20px', display: 'flex', alignItems: 'center', gap: 12 }}>
        <button onClick={() => router.back()} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 20, padding: 4 }}>←</button>
        <span style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: 16 }}>⭐ Pro Subscription</span>
      </div>

      <div style={{ maxWidth: 520, margin: '0 auto', padding: '24px 16px' }}>

        {/* وضعیت فعلی */}
        {status?.is_pro ? (
          <div style={{ background: 'linear-gradient(135deg, #f59e0b22, #f59e0b08)', border: '1px solid #f59e0b44', borderRadius: 16, padding: '16px 20px', marginBottom: 24, display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ fontSize: 32 }}>⭐</div>
            <div>
              <div style={{ color: '#f59e0b', fontWeight: 700, fontSize: 16 }}>Pro Active</div>
              <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
                Expires {formatDate(status.subscription!.expires_at)} · {daysLeft(status.subscription!.expires_at)} days left
              </div>
            </div>
          </div>
        ) : (
          <div style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 16, padding: '16px 20px', marginBottom: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <div style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: 15 }}>Free Plan</div>
              <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{status?.lottery_count_this_month ?? 0} / 5 lotteries this month</div>
            </div>
            <div style={{ background: status?.can_create_lottery ? '#10b98122' : '#ef444422', color: status?.can_create_lottery ? '#10b981' : '#ef4444', border: `1px solid ${status?.can_create_lottery ? '#10b98144' : '#ef444444'}`, borderRadius: 20, padding: '4px 12px', fontSize: 12, fontWeight: 600 }}>
              {status?.lotteries_remaining ?? 0} remaining
            </div>
          </div>
        )}

        {/* Plans */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: 16, marginBottom: 14 }}>Plans</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>

            {/* Free */}
            <div style={{ background: 'var(--bg-secondary)', borderRadius: 16, border: '1px solid var(--border)', padding: '20px 16px' }}>
              <div style={{ color: 'var(--text-secondary)', fontWeight: 700, fontSize: 13, marginBottom: 4, textTransform: 'uppercase', letterSpacing: 1 }}>Free</div>
              <div style={{ color: 'var(--text-primary)', fontWeight: 800, fontSize: 28, marginBottom: 16 }}>$0</div>
              {[
                { text: '5 lotteries/month', ok: true },
                { text: 'All lottery features', ok: true },
                { text: 'Wallet & withdrawals', ok: true },
                { text: 'Unlimited lotteries', ok: false },
                { text: 'Priority support', ok: false },
              ].map(f => (
                <div key={f.text} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ color: f.ok ? '#10b981' : 'var(--text-secondary)', fontSize: 14 }}>{f.ok ? '✓' : '✗'}</span>
                  <span style={{ color: f.ok ? 'var(--text-primary)' : 'var(--text-secondary)', fontSize: 13 }}>{f.text}</span>
                </div>
              ))}
            </div>

            {/* Pro */}
            <div style={{ background: 'linear-gradient(145deg, #1c1228, #0f0a1a)', borderRadius: 16, border: '2px solid #f59e0b66', padding: '20px 16px', position: 'relative', overflow: 'hidden' }}>
              <div style={{ position: 'absolute', top: -30, right: -30, width: 100, height: 100, borderRadius: '50%', background: 'radial-gradient(circle, #f59e0b33 0%, transparent 70%)', pointerEvents: 'none' }} />
              <div style={{ color: '#f59e0b', fontWeight: 700, fontSize: 13, marginBottom: 4, textTransform: 'uppercase', letterSpacing: 1 }}>⭐ Pro</div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 4, marginBottom: 16 }}>
                <span style={{ color: '#fff', fontWeight: 800, fontSize: 28 }}>20</span>
                <span style={{ color: '#f59e0b', fontWeight: 600, fontSize: 14 }}>USDT</span>
                <span style={{ color: '#ffffff66', fontSize: 12 }}>/30d</span>
              </div>
              {[
                { text: 'Unlimited lotteries' },
                { text: 'All lottery features' },
                { text: 'Wallet & withdrawals' },
                { text: 'Extend anytime' },
                { text: 'Priority support' },
              ].map(f => (
                <div key={f.text} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ color: '#f59e0b', fontSize: 14 }}>✓</span>
                  <span style={{ color: '#ffffffcc', fontSize: 13 }}>{f.text}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Success */}
        {success && (
          <div style={{ background: '#10b98122', border: '1px solid #10b98144', borderRadius: 14, padding: '16px 20px', marginBottom: 20, display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>🎉</span>
            <div>
              <div style={{ color: '#10b981', fontWeight: 700, fontSize: 15 }}>Pro Activated!</div>
              <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
                Unlimited lotteries until {formatDate(status?.subscription?.expires_at ?? '')}
              </div>
            </div>
          </div>
        )}

        {/* Error */}
        {error && (
          <div style={{ background: '#ef444422', border: '1px solid #ef444444', borderRadius: 14, padding: '14px 18px', marginBottom: 20, color: '#ef4444', fontSize: 14 }}>
            ⚠️ {error}
          </div>
        )}

        {/* Purchase button */}
        {!success && (
          <button
            onClick={handlePurchase}
            disabled={purchasing}
            style={{
              width: '100%', padding: '15px', borderRadius: 14, border: 'none',
              background: purchasing ? '#6b7280' : 'linear-gradient(135deg, #f59e0b, #d97706)',
              color: '#000', fontWeight: 800, fontSize: 16,
              cursor: purchasing ? 'not-allowed' : 'pointer',
              boxShadow: purchasing ? 'none' : '0 4px 20px #f59e0b44',
              marginBottom: 12, transition: 'all 0.2s',
            }}
          >
            {purchasing ? '⏳ Processing...' : status?.is_pro ? '⭐ Extend Pro — 20 USDT' : '⭐ Get Pro — 20 USDT'}
          </button>
        )}

        {/* Info box */}
        <div style={{ background: 'var(--bg-secondary)', borderRadius: 14, border: '1px solid var(--border)', padding: '16px 18px' }}>
          <div style={{ color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.7 }}>
            <div style={{ marginBottom: 6, color: 'var(--text-primary)', fontWeight: 600, fontSize: 13 }}>ℹ️ How it works</div>
            <div>• 20 USDT is deducted from your wallet balance</div>
            <div>• Pro activates instantly for 30 days</div>
            <div>• Extending before expiry adds 30 more days</div>
            <div>• All existing lotteries remain unaffected</div>
          </div>
        </div>

        <button onClick={() => router.push('/dashboard')} style={{ width: '100%', marginTop: 12, padding: '12px', borderRadius: 12, background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-secondary)', fontSize: 14, cursor: 'pointer' }}>
          💳 Go to Wallet to deposit USDT
        </button>

      </div>
    </div>
  )
}
