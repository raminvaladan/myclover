'use client'

import { useRef, useState } from 'react'
import { QRCodeCanvas } from 'qrcode.react'
import LottieIcon from '@/components/LottieIcon'
import { explorerTxUrl, type NetworkCode } from '@/lib/network'

export interface ReceiptData {
  status: 'success' | 'failed' | 'pending'
  reason?: string | null         // shown when failed ('Reason') or pending ('Note')
  title: string                  // 'Withdrawal', 'Deposit', 'Prize Won', …
  asset: string                  // the settlement coin symbol — native-coin-only, e.g. 'TRX'
  amount: number                 // human units
  direction: 'in' | 'out'
  feeTrx?: number | null
  from?: string | null
  to?: string | null
  txHash?: string | null
  network?: string               // display label override, e.g. 'TRON (Nile)'
  networkCode?: NetworkCode      // drives the explorer link / QR + default label — the ROW's own network, not the active flag
  date?: string                  // ISO
}

// Explorer link follows the transaction's OWN network so historical testnet receipts keep
// working after the platform switches to mainnet. Falls back to Nile when unspecified.
const explorerUrl = (hash: string, code: NetworkCode) => explorerTxUrl(hash.replace(/_fee$/, ''), code)
const netCodeOf = (r: ReceiptData): NetworkCode => r.networkCode ?? 'nile'
const netLabel = (r: ReceiptData) => r.network || (r.networkCode === 'mainnet' ? 'TRON (Mainnet)' : 'TRON (Nile)')
const fmtAmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const fmtDate = (iso?: string) => iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const shortMid = (s?: string | null) => s ? (s.length > 20 ? `${s.slice(0, 10)}…${s.slice(-8)}` : s) : '—'
// download/share filename — kept at module scope so the Date.now() fallback isn't an impure call in render
const receiptFileName = (cleanHash: string | null) => `MYCLOVER-receipt-${cleanHash ? cleanHash.slice(0, 8) : Date.now()}.png`

// coin icons shown next to the asset / network-fee. usdt.png was removed with the USDT
// retirement — historical (pre-pivot) USDT receipt rows simply render without a coin glyph.
const ASSET_ICON: Record<string, string> = { TRX: '/icons/tron.png', TRON: '/icons/tron.png' }
const assetIconSrc = (a?: string | null) => a ? (ASSET_ICON[a.toUpperCase()] ?? null) : null

// ─────────────────────────────────────────────────────────────────────────────
// Bespoke receipt rendering — a single SVG is the source of truth for both the
// shared image (rasterised to PNG) and the printable PDF (vector, crisp).
// ─────────────────────────────────────────────────────────────────────────────

const _dataUrlCache: Record<string, string | null> = {}
async function toDataUrl(src: string): Promise<string | null> {
  if (src in _dataUrlCache) return _dataUrlCache[src]
  try {
    const res = await fetch(src)
    const blob = await res.blob()
    const out = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader()
      fr.onload = () => resolve(fr.result as string)
      fr.onerror = reject
      fr.readAsDataURL(blob)
    })
    _dataUrlCache[src] = out
    return out
  } catch {
    _dataUrlCache[src] = null
    return null
  }
}

const C = {
  ink: '#15241b', sub: '#6b7280', line: '#ECE8DD', green: '#1C3F2A',
  mid: '#2E6B50', gold: '#C79226', goldl: '#E8C578', ivory: '#F7F4EC', red: '#C0492F',
}
const FT = "font-family='Segoe UI, Roboto, Helvetica, Arial, sans-serif'"
const MONO = "font-family='ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'"
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

type TextOpts = { size?: number; fill?: string; weight?: number; anchor?: 'start' | 'middle' | 'end'; mono?: boolean; ls?: number; opacity?: number }
const svgText = (x: number, y: number, s: unknown, o: TextOpts = {}) =>
  `<text x='${x}' y='${y}' ${o.mono ? MONO : FT} font-size='${o.size ?? 13}' font-weight='${o.weight ?? 400}' fill='${o.fill ?? C.ink}' text-anchor='${o.anchor ?? 'start'}'${o.ls ? ` letter-spacing='${o.ls}'` : ''}${o.opacity != null && o.opacity !== 1 ? ` opacity='${o.opacity}'` : ''}>${esc(s)}</text>`
const svgImg = (href: string, x: number, y: number, w: number, h: number, extra = '') =>
  `<image href='${href}' xlink:href='${href}' x='${x}' y='${y}' width='${w}' height='${h}' ${extra}/>`
const svgRR = (x: number, y: number, w: number, h: number, rx: number, o: { fill?: string; stroke?: string; sw?: number; opacity?: number } = {}) =>
  `<rect x='${x}' y='${y}' width='${w}' height='${h}' rx='${rx}' fill='${o.fill ?? 'none'}' stroke='${o.stroke ?? 'none'}' stroke-width='${o.sw ?? 1}'${o.opacity != null && o.opacity !== 1 ? ` opacity='${o.opacity}'` : ''}/>`
const svgHLine = (x1: number, x2: number, y: number, o: { stroke?: string; sw?: number; dash?: string } = {}) =>
  `<line x1='${x1}' y1='${y}' x2='${x2}' y2='${y}' stroke='${o.stroke ?? C.line}' stroke-width='${o.sw ?? 1}'${o.dash ? ` stroke-dasharray='${o.dash}'` : ''}/>`

interface ReceiptAssets { logo: string | null; watermark: string | null; assetIcon: string | null; feeIcon: string | null; qr: string | null }

function buildReceiptSVG(r: ReceiptData, a: ReceiptAssets): { svg: string; width: number; height: number } {
  const W = 760, ML = 56, MR = 56, RX = W - MR, CW = W - ML - MR
  const cleanHash = r.txHash ? r.txHash.replace(/_fee$/, '') : null
  const ok = r.status === 'success', failed = r.status === 'failed'
  const sign = r.direction === 'in' ? '+' : '−'
  const statusTxt = ok ? 'Successful' : failed ? 'Failed' : 'Pending'
  const completedTxt = ok ? 'Completed' : failed ? 'Failed' : 'Pending'
  const amtColor = failed ? C.red : r.direction === 'in' ? C.mid : C.green
  const refId = cleanHash ? `MC-${cleanHash.slice(0, 8).toUpperCase()}`
    : `MC-${(r.date ? new Date(r.date).getTime() : Date.now()).toString(36).toUpperCase()}`

  const rows: Array<[string, string, { mono?: boolean; color?: string; icon?: string | null; small?: boolean }]> = [
    ['Type', r.title, {}],
    ['Status', completedTxt, { color: ok ? C.mid : failed ? C.red : C.gold }],
    ['Asset', r.asset, { icon: a.assetIcon }],
    ['Network', netLabel(r), {}],
    ['Date', fmtDate(r.date), {}],
    ...(r.from ? [['From', r.from, { mono: true }]] as typeof rows : []),
    ...(r.to ? [['To', r.to, { mono: true }]] as typeof rows : []),
    ...(r.feeTrx != null ? [['Network fee', `${fmtAmt(r.feeTrx)} TRX`, { icon: a.feeIcon }]] as typeof rows : []),
    ...(cleanHash ? [['Transaction', cleanHash, { mono: true, small: true }]] as typeof rows : []),
    // A pending receipt carries an explanation too ("may or may not have been sent") — it is the one
    // status the user can do nothing about, so withholding the why would be the worst place to.
    ...(!ok && r.reason ? [[failed ? 'Reason' : 'Note', r.reason, { color: failed ? C.red : C.gold }]] as typeof rows : []),
  ]

  const body: string[] = []

  // header
  if (a.logo) body.push(svgImg(a.logo, ML, 34, 50, 50, "preserveAspectRatio='xMidYMid meet'"))
  body.push(svgText(ML + 64, 60, 'MY CLOVER', { size: 25, weight: 800, fill: C.green, ls: 0.3 }))
  body.push(svgText(ML + 64, 82, 'OFFICIAL TRANSACTION RECEIPT', { size: 10.5, weight: 700, fill: C.gold, ls: 2.2 }))

  // status pill
  const pillTxt = statusTxt.toUpperCase()
  const pillW = pillTxt.length * 8.2 + 34
  const pillX = RX - pillW
  const pillBg = ok ? '#E7F1EA' : failed ? '#FAE9E4' : '#F6EFDA'
  const pillFg = ok ? C.mid : failed ? C.red : C.gold
  body.push(svgRR(pillX, 40, pillW, 30, 15, { fill: pillBg }))
  body.push(svgText(pillX + pillW / 2, 60, pillTxt, { size: 12, weight: 700, fill: pillFg, anchor: 'middle', ls: 1 }))

  // gold rule
  body.push(`<rect x='${ML}' y='112' width='${CW}' height='2.5' rx='1.25' fill='url(#mcGold)'/>`)

  // amount block
  body.push(svgText(ML, 150, 'AMOUNT', { size: 11, weight: 700, fill: C.sub, ls: 2 }))
  const amountStr = `${sign} ${fmtAmt(r.amount)}`
  body.push(svgText(ML, 198, amountStr, { size: 42, weight: 800, fill: amtColor }))
  let ax = ML + amountStr.length * 22 + 18
  if (a.assetIcon) { body.push(svgImg(a.assetIcon, ax, 174, 27, 27, "preserveAspectRatio='xMidYMid meet'")); ax += 34 }
  body.push(svgText(ax, 197, r.asset, { size: 19, weight: 700, fill: C.ink }))

  body.push(svgHLine(ML, RX, 228))

  // detail table
  let y = 228
  const rowH = 50, vx0 = ML + 168
  for (const [label, value, o] of rows) {
    const cy = y + rowH / 2
    body.push(svgText(ML, cy + 4, label, { size: 11.5, weight: 600, fill: C.sub, ls: 0.4 }))
    let vx = vx0
    if (o.icon) { body.push(svgImg(o.icon, vx, cy - 9, 18, 18, "preserveAspectRatio='xMidYMid meet'")); vx += 24 }
    body.push(svgText(vx, cy + 4, value, { size: o.small ? 11.5 : 13, weight: 600, fill: o.color || C.ink, mono: !!o.mono }))
    y += rowH
    body.push(svgHLine(ML, RX, y))
  }

  // QR verification panel
  let footY: number
  if (cleanHash && a.qr) {
    const py = y + 28, pH = 188
    body.push(svgRR(ML, py, CW, pH, 18, { fill: C.ivory, stroke: C.line }))
    const qz = 150
    body.push(svgRR(ML + 22, py + 19, qz, qz, 12, { fill: '#ffffff', stroke: C.line }))
    body.push(svgImg(a.qr, ML + 30, py + 27, qz - 16, qz - 16))
    const tx = ML + 22 + qz + 30
    body.push(svgText(tx, py + 46, 'VERIFY ON-CHAIN', { size: 11, weight: 800, fill: C.gold, ls: 2 }))
    body.push(svgText(tx, py + 72, 'Scan to confirm authenticity', { size: 16, weight: 800, fill: C.ink }))
    const lines = [
      'Scanning this code opens the transaction on the',
      'TRON blockchain (TronScan). Anyone can verify',
      'this receipt is genuine — tamper-proof by design.',
    ]
    lines.forEach((ln, i) => body.push(svgText(tx, py + 96 + i * 18, ln, { size: 11.5, fill: C.sub })))
    body.push(svgText(tx, py + 164, 'Receipt ID:', { size: 11, weight: 600, fill: C.sub }))
    body.push(svgText(tx + 74, py + 164, refId, { size: 12, weight: 700, fill: C.ink, mono: true }))
    footY = py + pH + 36
  } else {
    body.push(svgText(ML, y + 56, `Receipt ID:  ${refId}`, { size: 12, weight: 600, fill: C.sub, mono: true }))
    footY = y + 88
  }

  // footer
  body.push(svgHLine(ML, RX, footY - 20))
  body.push(svgText(W / 2, footY, `MY CLOVER  ·  Host Lotteries. Build Fortune.  ·  Generated ${fmtDate(new Date().toISOString())}`, { size: 10, fill: C.sub, anchor: 'middle', ls: 0.3 }))
  body.push(svgText(W / 2, footY + 17, 'myclover.win', { size: 10, weight: 700, fill: C.gold, anchor: 'middle', ls: 0.5 }))

  const H = footY + 40

  // background layer (needs final H) — prepended so it sits behind everything
  const bg: string[] = [
    `<rect x='0' y='0' width='${W}' height='${H}' fill='#ffffff'/>`,
    `<rect x='0' y='0' width='${W}' height='7' fill='url(#mcGold)'/>`,
    svgRR(0.5, 0.5, W - 1, H - 1, 0, { stroke: C.line, sw: 1 }),
  ]
  if (a.watermark) bg.push(svgImg(a.watermark, W / 2 - 195, H / 2 - 150, 390, 390, "opacity='0.045' preserveAspectRatio='xMidYMid meet'"))

  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' xmlns:xlink='http://www.w3.org/1999/xlink' width='${W}' height='${H}' viewBox='0 0 ${W} ${H}'>` +
    `<defs><linearGradient id='mcGold' x1='0' y1='0' x2='1' y2='0'>` +
    `<stop offset='0' stop-color='#C79226'/><stop offset='0.5' stop-color='#E8C578'/><stop offset='1' stop-color='#C79226'/>` +
    `</linearGradient></defs>` +
    bg.join('') + body.join('') + `</svg>`

  return { svg, width: W, height: H }
}

async function composeReceipt(r: ReceiptData, qr: string | null) {
  const [logo, watermark, assetIcon, feeIcon] = await Promise.all([
    toDataUrl('/logo-black.png'),
    toDataUrl('/logo-green.png'),
    assetIconSrc(r.asset) ? toDataUrl(assetIconSrc(r.asset)!) : Promise.resolve(null),
    r.feeTrx != null ? toDataUrl('/icons/tron.png') : Promise.resolve(null),
  ])
  return buildReceiptSVG(r, { logo, watermark, assetIcon, feeIcon, qr })
}

async function svgToPngBlob(svg: string, width: number, height: number, scale = 2.5): Promise<Blob> {
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  const img = new Image()
  await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = reject; img.src = url })
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.drawImage(img, 0, 0)
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('toBlob failed')), 'image/png', 0.96))
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click()
  a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000)
}

function printReceipt(svg: string, width: number, height: number) {
  const win = window.open('', '_blank', 'width=820,height=1040')
  if (!win) return false
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>MY CLOVER — Receipt ${Date.now()}</title>
  <style>
    @page { size: A4 portrait; margin: 0 }
    html,body{margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .wrap{display:flex;align-items:flex-start;justify-content:center;padding:32px}
    svg{width:${width}px;height:${height}px;max-width:100%}
    @media print { .wrap{padding:0;min-height:100vh;align-items:center} svg{width:180mm;height:auto} }
  </style></head><body><div class="wrap">${svg}</div>
  <script>window.onload=function(){setTimeout(function(){window.focus();window.print()},350)}</script>
  </body></html>`)
  win.document.close()
  return true
}

function Row({ k, v, mono, accent }: { k: string; v: React.ReactNode; mono?: boolean; accent?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5" style={{ borderBottom: '1px solid var(--border)' }}>
      <span className="text-xs flex-shrink-0" style={{ color: 'var(--text-secondary)' }}>{k}</span>
      <span className={`text-xs font-medium text-right ${mono ? 'font-mono' : ''}`} style={{ color: accent || 'var(--text-primary)', wordBreak: 'break-all' }}>{v}</span>
    </div>
  )
}

function AssetTag({ asset, size = 15 }: { asset: string; size?: number }) {
  const src = assetIconSrc(asset)
  return (
    <span className="inline-flex items-center gap-1.5" style={{ verticalAlign: 'middle' }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src && <img src={src} alt="" width={size} height={size} style={{ display: 'block', borderRadius: '50%' }} />}
      <span>{asset}</span>
    </span>
  )
}

export default function ReceiptModal({ receipt, onClose }: { receipt: ReceiptData | null; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState<null | 'share' | 'pdf'>(null)
  const qrWrapRef = useRef<HTMLDivElement>(null)

  if (!receipt) return null
  const r = receipt
  const ok = r.status === 'success'
  const failed = r.status === 'failed'
  const sign = r.direction === 'in' ? '+' : '−'
  const accent = failed ? 'var(--error)' : r.direction === 'in' ? 'var(--success)' : 'var(--gold)'
  const cleanHash = r.txHash ? r.txHash.replace(/_fee$/, '') : null
  const headerIcon = assetIconSrc(r.asset)

  const copy = (label: string, val?: string | null) => {
    if (!val) return
    navigator.clipboard.writeText(val); setCopied(label); setTimeout(() => setCopied(null), 1500)
  }

  const getQrDataUrl = (): string | null => {
    const c = qrWrapRef.current?.querySelector('canvas') as HTMLCanvasElement | null
    try { return c ? c.toDataURL('image/png') : null } catch { return null }
  }

  const flash = (m: string) => { setDone(m); setTimeout(() => setDone(null), 1600) }

  const share = async () => {
    if (busy) return
    setBusy('share')
    try {
      const { svg, width, height } = await composeReceipt(r, getQrDataUrl())
      const blob = await svgToPngBlob(svg, width, height, 2.5)
      const fileName = receiptFileName(cleanHash)
      const file = new File([blob], fileName, { type: 'image/png' })
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean; share?: (d: ShareData) => Promise<void> }
      if (nav.canShare && nav.canShare({ files: [file] }) && nav.share) {
        try { await nav.share({ files: [file], title: 'MY CLOVER receipt' }) } catch { /* cancelled */ }
      } else {
        downloadBlob(blob, fileName)
        flash('✓ Image saved')
      }
    } catch (e) {
      console.error('share failed', e)
      flash('Could not generate image')
    } finally {
      setBusy(null)
    }
  }

  const pdf = async () => {
    if (busy) return
    setBusy('pdf')
    try {
      const { svg, width, height } = await composeReceipt(r, getQrDataUrl())
      const printed = printReceipt(svg, width, height)
      if (!printed) {
        // popup blocked → fall back to saving the high-res image
        const blob = await svgToPngBlob(svg, width, height, 2.5)
        downloadBlob(blob, receiptFileName(cleanHash))
        flash('✓ Saved (allow pop-ups for PDF)')
      }
    } catch (e) {
      console.error('pdf failed', e)
      flash('Could not generate PDF')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      style={{ background: 'rgba(16,30,22,0.55)', backdropFilter: 'blur(4px)' }} onClick={onClose}>
      <div className="w-full max-w-md rounded-3xl overflow-hidden relative" onClick={e => e.stopPropagation()}
        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', boxShadow: '0 30px 80px -30px rgba(0,0,0,0.6)', maxHeight: '92vh', overflowY: 'auto' }}>

        {/* header band */}
        <div className="relative px-6 pt-7 pb-6 text-center"
          style={{ background: failed ? 'linear-gradient(135deg,#3a1f1a,#5c2f27)' : 'linear-gradient(135deg,#1C3F2A,#2E6B50)' }}>
          <div className="absolute pointer-events-none" aria-hidden style={{ top: 0, right: 0, width: 220, height: 220, background: 'radial-gradient(circle, rgba(232,197,120,0.16) 0%, transparent 68%)', transform: 'translate(28%,-32%)' }} />
          <button onClick={onClose} aria-label="Close" className="absolute top-3 right-3 w-8 h-8 rounded-full flex items-center justify-center"
            style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', cursor: 'pointer' }}>×</button>
          <div className="relative">
            <div className="mx-auto mb-3 flex items-center justify-center rounded-full" style={{ width: 64, height: 64, background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.18)' }}>
              <LottieIcon src={failed ? '/lottie/error.json' : '/lottie/Success.json'} style={{ width: 46, height: 46 }} />
            </div>
            <p className="text-sm font-semibold" style={{ color: '#fff' }}>
              {ok ? `${r.title} Successful` : failed ? `${r.title} Failed` : `${r.title} Pending`}
            </p>
            <div className="flex items-center justify-center gap-1.5 mt-2">
              <span className="text-3xl font-bold tabular-nums" style={{ color: '#fff' }}>{sign} {fmtAmt(r.amount)}</span>
              <span className="inline-flex items-center gap-1 text-sm" style={{ color: 'rgba(255,255,255,0.72)' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {headerIcon && <img src={headerIcon} alt="" width={17} height={17} style={{ display: 'block', borderRadius: '50%' }} />}
                {r.asset}
              </span>
            </div>
            {!ok && r.reason && (
              <p className="text-xs mt-2 mx-auto max-w-xs" style={{ color: failed ? '#ffc2b8' : '#f5d98b' }}>{r.reason}</p>
            )}
          </div>
        </div>

        {/* perforation — opaque notches + dotted tear line read as a real ticket */}
        <div className="relative h-0">
          <div className="absolute" style={{ left: 16, right: 16, top: 0, borderTop: '2px dotted var(--border)' }} />
          <div className="absolute -left-3 -top-3 w-6 h-6 rounded-full" style={{ background: '#101e16' }} />
          <div className="absolute -right-3 -top-3 w-6 h-6 rounded-full" style={{ background: '#101e16' }} />
        </div>

        {/* details */}
        <div className="px-6 pt-5 pb-4">
          <Row k="Status" v={ok ? 'Completed' : failed ? 'Failed' : 'Pending'} accent={accent} />
          <Row k="Asset" v={<AssetTag asset={r.asset} />} />
          <Row k="Network" v={netLabel(r)} />
          <Row k="Date" v={fmtDate(r.date)} />
          {r.from && (
            <Row k="From" mono v={
              <button onClick={() => copy('from', r.from)} className="hover:underline" style={{ cursor: 'pointer', color: 'inherit' }} title="Copy">
                {copied === 'from' ? '✓ copied' : shortMid(r.from)}
              </button>
            } />
          )}
          {r.to && (
            <Row k="To" mono v={
              <button onClick={() => copy('to', r.to)} className="hover:underline" style={{ cursor: 'pointer', color: 'inherit' }} title="Copy">
                {copied === 'to' ? '✓ copied' : shortMid(r.to)}
              </button>
            } />
          )}
          {r.feeTrx != null && (
            <Row k="Network fee" v={
              <span className="inline-flex items-center gap-1.5" style={{ verticalAlign: 'middle' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/icons/tron.png" alt="" width={14} height={14} style={{ display: 'block' }} />
                {`${fmtAmt(r.feeTrx)} TRX`}
              </span>
            } />
          )}
          {cleanHash && (
            <Row k="Transaction" mono v={
              <button onClick={() => copy('hash', cleanHash)} className="hover:underline" style={{ cursor: 'pointer', color: 'inherit' }} title="Copy">
                {copied === 'hash' ? '✓ copied' : shortMid(cleanHash)}
              </button>
            } />
          )}
        </div>

        {/* actions */}
        <div className="px-6 pb-6 pt-1 space-y-2">
          {cleanHash && (
            <a href={explorerUrl(cleanHash, netCodeOf(r))} target="_blank" rel="noopener noreferrer"
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold"
              style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/icons/tron.png" alt="" width={16} height={16} style={{ display: 'block' }} />
              View on TronScan
            </a>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button onClick={share} disabled={!!busy} className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-semibold"
              style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: busy ? 'default' : 'pointer', opacity: busy && busy !== 'share' ? 0.6 : 1 }}>
              {busy === 'share' ? 'Preparing…' : '↗ Share'}
            </button>
            <button onClick={pdf} disabled={!!busy} className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-semibold"
              style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', cursor: busy ? 'default' : 'pointer', opacity: busy && busy !== 'pdf' ? 0.6 : 1 }}>
              {busy === 'pdf' ? 'Preparing…' : '⤓ PDF'}
            </button>
          </div>
          {done && <p className="text-center text-xs pt-1" style={{ color: 'var(--text-secondary)' }}>{done}</p>}
        </div>

        {/* hidden QR — rasterised into the shared image / printed PDF for on-chain verification */}
        {cleanHash && (
          <div ref={qrWrapRef} aria-hidden style={{ position: 'fixed', left: -99999, top: 0, opacity: 0, pointerEvents: 'none' }}>
            <QRCodeCanvas value={explorerUrl(cleanHash, netCodeOf(r))} size={320} level="Q" marginSize={3} fgColor="#10231a" bgColor="#ffffff" />
          </div>
        )}
      </div>
    </div>
  )
}
