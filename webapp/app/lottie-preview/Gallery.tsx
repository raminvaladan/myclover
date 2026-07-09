'use client'

import { createElement, useEffect, useMemo, useState } from 'react'

export interface AssetItem {
  name: string
  path: string // public URL path, e.g. /icons/wallet.png
  size: number
}
export interface AssetGroup {
  key: string
  label: string
  dir: string // public URL base, e.g. /icons
  kind: 'lottie' | 'image'
  items: AssetItem[]
}

const fmtSize = (b: number) =>
  b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`

// brand palette (matches the Clover cream/green look)
const C = {
  bg: '#F6F4ED', ink: '#1A1814', green: '#1C3F2A', accent: '#2E6B50',
  muted: '#6A6558', faint: '#9A9286', card: '#fff', border: 'rgba(28,63,42,.12)',
}

export default function Gallery({ groups }: { groups: AssetGroup[] }) {
  const [ready, setReady] = useState(false)
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<string>('all')
  const [copied, setCopied] = useState('')

  // load the lottie-player web component from CDN once
  useEffect(() => {
    const w = window as unknown as { customElements?: CustomElementRegistry }
    if (w.customElements?.get('lottie-player')) {
      const raf = requestAnimationFrame(() => setReady(true)) // defer: avoid sync setState in effect
      return () => cancelAnimationFrame(raf)
    }
    const s = document.createElement('script')
    s.src = 'https://unpkg.com/@lottiefiles/lottie-player@2.0.12/dist/lottie-player.js'
    s.onload = () => setReady(true)
    s.onerror = () => setReady(true) // still let icons render even if the player fails
    document.body.appendChild(s)
  }, [])

  const total = groups.reduce((n, g) => n + g.items.length, 0)
  const needle = q.toLowerCase().trim()

  const visibleGroups = useMemo(() =>
    groups
      .filter(g => tab === 'all' || g.key === tab)
      .map(g => ({
        ...g,
        items: needle
          ? g.items.filter(it => it.name.toLowerCase().includes(needle) || it.path.toLowerCase().includes(needle))
          : g.items,
      })),
  [groups, tab, needle])

  const shownCount = visibleGroups.reduce((n, g) => n + g.items.length, 0)

  const copyPath = (p: string) => {
    navigator.clipboard?.writeText(p)
    setCopied(p)
    setTimeout(() => setCopied(c => (c === p ? '' : c)), 1500)
  }

  const tabs = [{ key: 'all', label: 'All', count: total }, ...groups.map(g => ({ key: g.key, label: g.label, count: g.items.length }))]

  return (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.ink, padding: '28px 24px 64px' }}>
      <div style={{ maxWidth: 1180, margin: '0 auto' }}>
        {/* header */}
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 6 }}>
          <h1 style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 600, color: C.green, margin: 0 }}>
            Asset Library
          </h1>
          <span style={{ fontSize: 13, color: C.muted }}>{shownCount} / {total} assets</span>
        </div>
        <p style={{ fontSize: 13, color: C.muted, margin: '0 0 18px' }}>
          Every Lottie animation and icon in the app, auto-listed from <code>/public</code>. Drop a new file in and it shows up here.
          Click any card to copy its path.{!ready && ' · loading player…'}
        </p>

        {/* controls */}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 24 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {tabs.map(t => {
              const active = tab === t.key
              return (
                <button key={t.key} onClick={() => setTab(t.key)}
                  style={{
                    border: `1px solid ${active ? C.green : C.border}`,
                    background: active ? C.green : C.card,
                    color: active ? '#fff' : C.ink,
                    borderRadius: 999, padding: '7px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                  }}>
                  {t.label} <span style={{ opacity: 0.6, fontWeight: 500 }}>{t.count}</span>
                </button>
              )
            })}
          </div>
          <input
            value={q} onChange={e => setQ(e.target.value)}
            placeholder="Filter by name or path…"
            style={{
              flex: '1 1 220px', maxWidth: 360, marginLeft: 'auto',
              background: C.card, border: `1px solid ${C.border}`, borderRadius: 12,
              padding: '9px 14px', fontSize: 14, color: C.ink, outline: 'none',
            }}
          />
        </div>

        {/* groups */}
        {visibleGroups.map(g => (
          <section key={g.key} style={{ marginBottom: 34 }}>
            {tab === 'all' && (
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '0 0 12px' }}>
                <h2 style={{ fontSize: 15, fontWeight: 700, color: C.green, margin: 0 }}>{g.label}</h2>
                <code style={{ fontSize: 12, color: C.faint }}>{g.dir}</code>
                <span style={{ fontSize: 12, color: C.faint }}>· {g.items.length}</span>
              </div>
            )}
            {g.items.length === 0
              ? <p style={{ fontSize: 13, color: C.muted }}>No matches.</p>
              : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 16 }}>
                  {g.items.map(it => {
                    const isCopied = copied === it.path
                    const src = `${g.dir}/${encodeURIComponent(it.name)}`
                    return (
                      <div key={it.path} onClick={() => copyPath(it.path)} title="Click to copy path"
                        style={{
                          background: C.card, border: `1px solid ${C.border}`, borderRadius: 16, overflow: 'hidden',
                          cursor: 'pointer', display: 'flex', flexDirection: 'column',
                          boxShadow: isCopied ? `0 0 0 2px ${C.accent}` : '0 1px 3px rgba(28,63,42,.06)',
                          transition: 'box-shadow .15s',
                        }}>
                        <div style={{ height: 150, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(28,63,42,.03)', padding: 12 }}>
                          {g.kind === 'lottie'
                            ? (ready
                                ? createElement('lottie-player', { src, background: 'transparent', speed: '1', loop: true, autoplay: true, style: { width: '100%', height: '100%' } })
                                : <span style={{ fontSize: 24 }}>🎞️</span>)
                            : createElement('img', { src, alt: it.name, loading: 'lazy', style: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } })}
                        </div>
                        <div style={{ padding: '10px 12px', borderTop: '1px solid rgba(28,63,42,.08)' }}>
                          <p style={{ margin: 0, fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all', lineHeight: 1.35, color: isCopied ? C.accent : C.ink }}>
                            {isCopied ? '✓ Path copied' : it.name}
                          </p>
                          <p style={{ margin: '3px 0 0', fontSize: 11, fontFamily: 'monospace', color: C.faint, wordBreak: 'break-all' }}>{it.path}</p>
                          <p style={{ margin: '3px 0 0', fontSize: 11, color: C.faint }}>{fmtSize(it.size)}</p>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
          </section>
        ))}

        {total === 0 && (
          <p style={{ color: C.muted }}>No assets found under <code>/public</code>.</p>
        )}
      </div>
    </div>
  )
}
