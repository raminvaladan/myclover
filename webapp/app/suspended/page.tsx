'use client'

import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

export default function SuspendedPage() {
  const router = useRouter()
  const logout = async () => {
    try { await createClient().auth.signOut() } catch {}
    router.push('/login')
  }

  return (
    <main style={{
      minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '1.5rem', background: 'linear-gradient(170deg,#1C3F2A,#102619)', color: '#EDEADE',
      fontFamily: "var(--font-dmsans,'DM Sans'),sans-serif", textAlign: 'center',
    }}>
      <div style={{ maxWidth: 460 }}>
        <img src="/logo-green.png" alt="MY CLOVER" style={{ width: 56, height: 56, objectFit: 'contain', marginBottom: '1.2rem' }} />
        <h1 style={{ fontFamily: "var(--font-cormorant,'Cormorant Garamond'),serif", fontSize: '2rem', fontWeight: 600, color: '#fff', marginBottom: '.6rem' }}>
          Account restricted
        </h1>
        <p style={{ fontSize: '.95rem', lineHeight: 1.6, color: 'rgba(237,234,222,.8)', marginBottom: '1.6rem' }}>
          Your account has been suspended by an administrator. If you believe this is a
          mistake, please contact support.
        </p>
        <button
          onClick={logout}
          style={{
            height: 44, padding: '0 1.6rem', borderRadius: 12, border: '1px solid rgba(255,255,255,.2)',
            background: 'rgba(255,255,255,.06)', color: '#fff', fontSize: '.9rem', fontWeight: 600, cursor: 'pointer',
          }}
        >
          Log out
        </button>
      </div>
    </main>
  )
}
