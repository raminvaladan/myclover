'use client'

import { createElement, useEffect, useState } from 'react'

interface LottieFile { name: string; size: number }

const fmtSize = (b: number) => b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`

export default function Gallery({ files }: { files: LottieFile[] }) {
  const [ready, setReady] = useState(false)
  const [q, setQ] = useState('')
  const [copied, setCopied] = useState('')

  // load the lottie-player web component from CDN once
  useEffect(() => {
    const w = window as unknown as { customElements?: CustomElementRegistry }
    if (w.customElements?.get('lottie-player')) { setReady(true); return }
    const s = document.createElement('script')
    s.src = 'https://unpkg.com/@lottiefiles/lottie-player@2.0.12/dist/lottie-player.js'
    s.onload = () => setReady(true)
    document.body.appendChild(s)
  }, [])

  const shown = files.filter(f => f.name.toLowerCase().includes(q.toLowerCase().trim()))

  const copyPath = (name: string) => {
    const p = `/lottie/${name}`
    navigator.clipboard?.writeText(p)
    setCopied(name)
    setTimeout(() => setCopied(c => c === name ? '' : c), 1500)
  }

  return (
    <div style={{ minHeight: '100vh', background: '#F6F4ED', color: '#1A1814', padding: '28px 24px 60px' }}>
      <div style={{ maxWidth: 1180, margin: '0 auto' }}>
        {/* header */}
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 6 }}>
          <h1 style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 30, fontWeight: 600, color: '#1C3F2A', margin: 0 }}>
            Lottie Library
          </h1>
          <span style={{ fontSize: 13, color: '#6A6558' }}>{shown.length} / {files.length} files · <code>/public/lottie</code></span>
        </div>
        <p style={{ fontSize: 13, color: '#6A6558', margin: '0 0 18px' }}>
          Temporary preview page. Click any card to copy its path. {!ready && '· loading player…'}
        </p>

        {/* search */}
        <input
          value={q} onChange={e => setQ(e.target.value)}
          placeholder="Filter by name…"
          style={{
            width: '100%', maxWidth: 360, marginBottom: 22,
            background: '#fff', border: '1px solid rgba(28,63,42,.15)', borderRadius: 12,
            padding: '10px 14px', fontSize: 14, color: '#1A1814', outline: 'none',
          }}
        />

        {/* grid */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 16 }}>
          {shown.map(f => (
            <div key={f.name}
              onClick={() => copyPath(f.name)}
              title="Click to copy path"
              style={{
                background: '#fff', border: '1px solid rgba(28,63,42,.12)', borderRadius: 16,
                overflow: 'hidden', cursor: 'pointer', display: 'flex', flexDirection: 'column',
                boxShadow: copied === f.name ? '0 0 0 2px #2E6B50' : '0 1px 3px rgba(28,63,42,.06)',
                transition: 'box-shadow .15s',
              }}>
              <div style={{ height: 160, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(28,63,42,.03)' }}>
                {ready
                  ? createElement('lottie-player', {
                      src: `/lottie/${encodeURIComponent(f.name)}`,
                      background: 'transparent', speed: '1', loop: true, autoplay: true,
                      style: { width: '100%', height: '100%' },
                    })
                  : <span style={{ fontSize: 24 }}>🎞️</span>}
              </div>
              <div style={{ padding: '10px 12px', borderTop: '1px solid rgba(28,63,42,.08)' }}>
                <p style={{ margin: 0, fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all', lineHeight: 1.35 }}>
                  {copied === f.name ? '✓ Path copied' : f.name}
                </p>
                <p style={{ margin: '2px 0 0', fontSize: 11, color: '#9A9286' }}>{fmtSize(f.size)}</p>
              </div>
            </div>
          ))}
        </div>

        {files.length === 0 && (
          <p style={{ color: '#6A6558' }}>No <code>.json</code> files found in <code>/public/lottie</code>.</p>
        )}
      </div>
    </div>
  )
}
