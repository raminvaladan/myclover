'use client'

import { useRef, useState } from 'react'
import { QRCodeCanvas } from 'qrcode.react'
import LottieIcon from '@/components/LottieIcon'
import { explorerTxUrl, type NetworkCode } from '@/lib/network'
import { useModalChrome } from '@/lib/ui/use-modal-chrome'

// A lottery TICKET receipt — the buyer's proof of entry. Rendered as a single branded SVG that is the
// source of truth for both the shareable PNG and the printable (vector) PDF, exactly like the wallet
// ReceiptModal, but ticket-flavoured: the 16-digit number(s), the lottery, the draw date, the coin paid.
// English-only on purpose — it is a formal document, matching the existing transaction receipt.

export interface TicketReceiptData {
  status?: 'success' | 'pending'
  lotteryTitle: string
  ticketCodes: string[]          // 16-digit codes (one per ticket in the purchase)
  coinAmount: number             // total native coin paid (human units)
  coinSymbol: string             // e.g. 'TRX'
  lotteryType?: string           // 'target_based' | 'time_based' — drives the optional target row
  targetNative?: number          // fund-raising target in native coin (human units), target_based only
  priceUsd: number               // per-ticket USD price
  totalUsd?: number              // per-ticket × quantity (defaults to priceUsd × count)
  drawAt?: string | null         // lottery end / draw time (ISO)
  purchasedAt?: string | null    // ISO
  txHash?: string | null
  network?: string               // display label override, e.g. 'TRON (Nile)'
  networkCode?: NetworkCode
  /** gift: the username the ticket was bought FOR (set on the payer's receipt) */
  giftedTo?: string | null
  /** gift: the username who paid for it (set on the recipient's receipt) */
  giftedBy?: string | null
}

const netCodeOf = (r: TicketReceiptData): NetworkCode => r.networkCode ?? 'nile'
const netLabel = (r: TicketReceiptData) => r.network || (r.networkCode === 'mainnet' ? 'TRON (Mainnet)' : 'TRON (Nile)')
const explorerUrl = (hash: string, code: NetworkCode) => explorerTxUrl(hash, code)
const groupCode = (c: string) => (c || '').replace(/(\d{4})(?=\d)/g, '$1 ')
const fmtAmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const fmtUsd = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtDate = (iso?: string | null) => iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const shortMid = (s?: string | null) => s ? (s.length > 20 ? `${s.slice(0, 10)}…${s.slice(-8)}` : s) : '—'

// usdt.png was removed with the USDT retirement — legacy USDT rows just render without a glyph
const ASSET_ICON: Record<string, string> = { TRX: '/icons/tron.png', TRON: '/icons/tron.png' }
const assetIconSrc = (a?: string | null) => a ? (ASSET_ICON[a.toUpperCase()] ?? null) : null

// ── SVG receipt pipeline (self-contained copy of the wallet-receipt helpers, kept isolated so the two
//    receipts can evolve independently) ──────────────────────────────────────────────────────────────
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
  } catch { _dataUrlCache[src] = null; return null }
}

const C = { ink: '#15241b', sub: '#6b7280', line: '#ECE8DD', green: '#1C3F2A', mid: '#2E6B50', gold: '#C79226', ivory: '#F7F4EC' }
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

interface Assets { logo: string | null; watermark: string | null; assetIcon: string | null; qr: string | null }

function buildTicketSVG(r: TicketReceiptData, a: Assets): { svg: string; width: number; height: number } {
  const W = 760, ML = 56, MR = 56, RX = W - MR, CW = W - ML - MR
  const cleanHash = r.txHash || null
  const ok = r.status !== 'pending'
  const count = r.ticketCodes.length
  const totalUsd = r.totalUsd ?? r.priceUsd * count
  const refId = cleanHash ? `MC-${cleanHash.slice(0, 8).toUpperCase()}` : `MC-${(r.purchasedAt ? new Date(r.purchasedAt).getTime() : 0).toString(36).toUpperCase()}`

  const body: string[] = []

  // header
  if (a.logo) body.push(svgImg(a.logo, ML, 34, 50, 50, "preserveAspectRatio='xMidYMid meet'"))
  body.push(svgText(ML + 64, 60, 'MY CLOVER', { size: 25, weight: 800, fill: C.green, ls: 0.3 }))
  body.push(svgText(ML + 64, 82, 'OFFICIAL LOTTERY TICKET', { size: 10.5, weight: 700, fill: C.gold, ls: 2.2 }))

  // status pill
  const pillTxt = ok ? 'CONFIRMED' : 'PENDING'
  const pillW = pillTxt.length * 8.2 + 34
  const pillX = RX - pillW
  body.push(svgRR(pillX, 40, pillW, 30, 15, { fill: ok ? '#E7F1EA' : '#F6EFDA' }))
  body.push(svgText(pillX + pillW / 2, 60, pillTxt, { size: 12, weight: 700, fill: ok ? C.mid : C.gold, anchor: 'middle', ls: 1 }))

  // gold rule
  body.push(`<rect x='${ML}' y='112' width='${CW}' height='2.5' rx='1.25' fill='url(#mcGold)'/>`)

  // lottery title
  body.push(svgText(ML, 148, 'LOTTERY', { size: 11, weight: 700, fill: C.sub, ls: 2 }))
  const title = r.lotteryTitle.length > 46 ? r.lotteryTitle.slice(0, 45) + '…' : r.lotteryTitle
  body.push(svgText(ML, 176, title, { size: 22, weight: 800, fill: C.ink }))

  // ticket-number hero card(s)
  let y = 200
  body.push(svgText(ML, y + 22, count > 1 ? `YOUR ${count} TICKET NUMBERS` : 'YOUR TICKET NUMBER', { size: 11, weight: 700, fill: C.sub, ls: 2 }))
  y += 34
  const shown = r.ticketCodes.slice(0, 12)
  for (const code of shown) {
    body.push(svgRR(ML, y, CW, 44, 12, { fill: C.ivory, stroke: C.line }))
    body.push(svgText(ML + 18, y + 29, groupCode(code), { size: 21, weight: 800, fill: C.green, mono: true, ls: 1.5 }))
    y += 52
  }
  if (r.ticketCodes.length > shown.length) {
    body.push(svgText(ML, y + 12, `+ ${r.ticketCodes.length - shown.length} more ticket(s)`, { size: 12, weight: 600, fill: C.sub }))
    y += 26
  }
  y += 8

  // detail rows
  const rows: Array<[string, string, { mono?: boolean; icon?: string | null; small?: boolean }]> = [
    // A gift's receipt has to name the other party, or it documents a payment with no visible reason.
    ...(r.giftedTo ? [['Bought for', `@${r.giftedTo}`, {}]] as typeof rows : []),
    ...(r.giftedBy ? [['Gift from', `@${r.giftedBy}`, {}]] as typeof rows : []),
    ['Coin paid', `${fmtAmt(r.coinAmount)} ${r.coinSymbol}`, { icon: a.assetIcon }],
    ['Ticket price', `$${fmtUsd(r.priceUsd)}${count > 1 ? ` × ${count} = $${fmtUsd(totalUsd)}` : ''}`, {}],
    ...(r.lotteryType === 'target_based' && r.targetNative ? [['Fundraising target', `${fmtAmt(r.targetNative)} ${r.coinSymbol}`, {}]] as typeof rows : []),
    ['Draw date', fmtDate(r.drawAt), {}],
    ['Purchased', fmtDate(r.purchasedAt), {}],
    ['Network', netLabel(r), {}],
    ...(cleanHash ? [['Transaction', cleanHash, { mono: true, small: true }]] as typeof rows : []),
  ]
  body.push(svgHLine(ML, RX, y)); y += 0
  const rowH = 46, vx0 = ML + 150
  for (const [label, value, o] of rows) {
    const cy = y + rowH / 2
    body.push(svgText(ML, cy + 4, label, { size: 11.5, weight: 600, fill: C.sub, ls: 0.4 }))
    let vx = vx0
    if (o.icon) { body.push(svgImg(o.icon, vx, cy - 9, 18, 18, "preserveAspectRatio='xMidYMid meet'")); vx += 24 }
    body.push(svgText(vx, cy + 4, value, { size: o.small ? 11.5 : 13, weight: 600, fill: C.ink, mono: !!o.mono }))
    y += rowH
    body.push(svgHLine(ML, RX, y))
  }

  // QR verify panel
  let footY: number
  if (cleanHash && a.qr) {
    const py = y + 26, pH = 176
    body.push(svgRR(ML, py, CW, pH, 18, { fill: C.ivory, stroke: C.line }))
    const qz = 140
    body.push(svgRR(ML + 22, py + 18, qz, qz, 12, { fill: '#ffffff', stroke: C.line }))
    body.push(svgImg(a.qr, ML + 30, py + 26, qz - 16, qz - 16))
    const tx = ML + 22 + qz + 28
    body.push(svgText(tx, py + 44, 'VERIFY ON-CHAIN', { size: 11, weight: 800, fill: C.gold, ls: 2 }))
    body.push(svgText(tx, py + 69, 'Scan to confirm this ticket', { size: 15, weight: 800, fill: C.ink }))
    const lines = ['This entry settled on the blockchain.', 'Scan to open the payment on TronScan —', 'proof of purchase, tamper-proof by design.']
    lines.forEach((ln, i) => body.push(svgText(tx, py + 92 + i * 18, ln, { size: 11.5, fill: C.sub })))
    body.push(svgText(tx, py + 158, 'Ticket ID:', { size: 11, weight: 600, fill: C.sub }))
    body.push(svgText(tx + 62, py + 158, refId, { size: 12, weight: 700, fill: C.ink, mono: true }))
    footY = py + pH + 34
  } else {
    body.push(svgText(ML, y + 52, `Ticket ID:  ${refId}`, { size: 12, weight: 600, fill: C.sub, mono: true }))
    footY = y + 84
  }

  // footer
  body.push(svgHLine(ML, RX, footY - 20))
  body.push(svgText(W / 2, footY, `MY CLOVER  ·  Host Lotteries. Build Fortune.  ·  Generated ${fmtDate(new Date().toISOString())}`, { size: 10, fill: C.sub, anchor: 'middle', ls: 0.3 }))
  body.push(svgText(W / 2, footY + 17, 'myclover.win', { size: 10, weight: 700, fill: C.gold, anchor: 'middle', ls: 0.5 }))

  const H = footY + 40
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
    `</linearGradient></defs>` + bg.join('') + body.join('') + `</svg>`
  return { svg, width: W, height: H }
}

async function compose(r: TicketReceiptData, qr: string | null) {
  const [logo, watermark, assetIcon] = await Promise.all([
    toDataUrl('/logo-black.png'),
    toDataUrl('/logo-green.png'),
    assetIconSrc(r.coinSymbol) ? toDataUrl(assetIconSrc(r.coinSymbol)!) : Promise.resolve(null),
  ])
  return buildTicketSVG(r, { logo, watermark, assetIcon, qr })
}

async function svgToPngBlob(svg: string, width: number, height: number, scale = 2.5): Promise<Blob> {
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  const img = new Image()
  await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = reject; img.src = url })
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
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
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>MY CLOVER — Ticket ${Date.now()}</title>
  <style>@page{size:A4 portrait;margin:0}html,body{margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .wrap{display:flex;align-items:flex-start;justify-content:center;padding:32px}svg{width:${width}px;height:${height}px;max-width:100%}
  @media print{.wrap{padding:0;min-height:100vh;align-items:center}svg{width:180mm;height:auto}}</style></head>
  <body><div class="wrap">${svg}</div><script>window.onload=function(){setTimeout(function(){window.focus();window.print()},350)}</script></body></html>`)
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

export default function TicketReceiptModal({ receipt, onClose }: { receipt: TicketReceiptData | null; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState<null | 'share' | 'pdf'>(null)
  const qrWrapRef = useRef<HTMLDivElement>(null)
  useModalChrome(!!receipt)

  if (!receipt) return null
  const r = receipt
  const ok = r.status !== 'pending'
  const count = r.ticketCodes.length
  const cleanHash = r.txHash || null
  const headerIcon = assetIconSrc(r.coinSymbol)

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
      const { svg, width, height } = await compose(r, getQrDataUrl())
      const blob = await svgToPngBlob(svg, width, height, 2.5)
      const fileName = `MYCLOVER-ticket-${cleanHash ? cleanHash.slice(0, 8) : r.ticketCodes[0]}.png`
      const file = new File([blob], fileName, { type: 'image/png' })
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean; share?: (d: ShareData) => Promise<void> }
      if (nav.canShare && nav.canShare({ files: [file] }) && nav.share) {
        try { await nav.share({ files: [file], title: 'MY CLOVER ticket' }) } catch { /* cancelled */ }
      } else { downloadBlob(blob, fileName); flash('✓ Image saved') }
    } catch (e) { console.error('share failed', e); flash('Could not generate image') } finally { setBusy(null) }
  }
  const pdf = async () => {
    if (busy) return
    setBusy('pdf')
    try {
      const { svg, width, height } = await compose(r, getQrDataUrl())
      if (!printReceipt(svg, width, height)) {
        const blob = await svgToPngBlob(svg, width, height, 2.5)
        downloadBlob(blob, `MYCLOVER-ticket-${cleanHash ? cleanHash.slice(0, 8) : r.ticketCodes[0]}.png`)
        flash('✓ Saved (allow pop-ups for PDF)')
      }
    } catch (e) { console.error('pdf failed', e); flash('Could not generate PDF') } finally { setBusy(null) }
  }

  return (
    <div className="app-modal" onClick={onClose}>
      <div className="app-modal-card" onClick={e => e.stopPropagation()}>

        {/* header band */}
        <div className="relative px-6 pt-7 pb-6 text-center" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)' }}>
          <div className="absolute pointer-events-none" aria-hidden style={{ top: 0, right: 0, width: 220, height: 220, background: 'radial-gradient(circle, rgba(232,197,120,0.16) 0%, transparent 68%)', transform: 'translate(28%,-32%)' }} />
          <button onClick={onClose} aria-label="Close" className="absolute top-3 right-3 w-8 h-8 rounded-full flex items-center justify-center" style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', cursor: 'pointer' }}>×</button>
          <div className="relative">
            <div className="mx-auto mb-3 flex items-center justify-center rounded-full" style={{ width: 60, height: 60, background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.18)' }}>
              {ok
                ? <LottieIcon src="/lottie/Success.json" style={{ width: 42, height: 42 }} />
                : <span style={{ fontSize: 30 }}>🎫</span>}
            </div>
            <p className="text-sm font-semibold" style={{ color: '#fff' }}>{ok ? (count > 1 ? `${count} Tickets Confirmed` : 'Ticket Confirmed') : 'Ticket Pending'}</p>
            <p className="text-xs mt-1 mx-auto max-w-[16rem] truncate" style={{ color: 'rgba(255,255,255,0.72)' }}>{r.lotteryTitle}</p>
            <div className="flex items-center justify-center gap-1.5 mt-2">
              <span className="text-2xl font-bold tabular-nums" style={{ color: '#fff' }}>{fmtAmt(r.coinAmount)}</span>
              <span className="inline-flex items-center gap-1 text-sm" style={{ color: 'rgba(255,255,255,0.72)' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {headerIcon && <img src={headerIcon} alt="" width={16} height={16} style={{ display: 'block', borderRadius: '50%' }} />}
                {r.coinSymbol}
              </span>
            </div>
          </div>
        </div>

        {/* perforation */}
        <div className="relative h-0">
          <div className="absolute" style={{ left: 16, right: 16, top: 0, borderTop: '2px dotted var(--border)' }} />
          <div className="absolute -left-3 -top-3 w-6 h-6 rounded-full" style={{ background: '#101e16' }} />
          <div className="absolute -right-3 -top-3 w-6 h-6 rounded-full" style={{ background: '#101e16' }} />
        </div>

        {/* ticket numbers */}
        <div className="px-6 pt-5">
          <p className="text-[11px] font-bold tracking-widest mb-2" style={{ color: 'var(--text-secondary)' }}>{count > 1 ? 'YOUR TICKET NUMBERS' : 'YOUR TICKET NUMBER'}</p>
          <div className="space-y-2 max-h-52 overflow-y-auto">
            {r.ticketCodes.map((code, i) => (
              <button key={i} onClick={() => copy(`code-${i}`, code)} title="Copy"
                className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl font-mono text-sm font-bold"
                style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer', letterSpacing: '0.5px' }}>
                <span>{copied === `code-${i}` ? '✓ copied' : groupCode(code)}</span>
                <span style={{ opacity: 0.5, fontSize: 12 }}>⧉</span>
              </button>
            ))}
          </div>
        </div>

        {/* details */}
        <div className="px-6 pt-4 pb-4">
          {r.giftedTo && <Row k="Bought for" v={`@${r.giftedTo}`} accent="var(--gold)" />}
          {r.giftedBy && <Row k="Gift from" v={`@${r.giftedBy}`} accent="var(--gold)" />}
          <Row k="Coin paid" v={
            <span className="inline-flex items-center gap-1.5" style={{ verticalAlign: 'middle' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {headerIcon && <img src={headerIcon} alt="" width={14} height={14} style={{ display: 'block', borderRadius: '50%' }} />}
              {`${fmtAmt(r.coinAmount)} ${r.coinSymbol}`}
            </span>
          } />
          <Row k="Ticket price" v={`$${fmtUsd(r.priceUsd)}${count > 1 ? ` × ${count}` : ''}`} />
          {r.lotteryType === 'target_based' && r.targetNative != null && (
            <Row k="Fundraising target" v={`${fmtAmt(r.targetNative)} ${r.coinSymbol}`} />
          )}
          <Row k="Draw date" v={fmtDate(r.drawAt)} />
          <Row k="Purchased" v={fmtDate(r.purchasedAt)} />
          <Row k="Network" v={netLabel(r)} />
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
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold" style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff' }}>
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

        {/* hidden QR — rasterised into the shared image / printed PDF */}
        {cleanHash && (
          <div ref={qrWrapRef} aria-hidden style={{ position: 'fixed', left: -99999, top: 0, opacity: 0, pointerEvents: 'none' }}>
            <QRCodeCanvas value={explorerUrl(cleanHash, netCodeOf(r))} size={320} level="Q" marginSize={3} fgColor="#10231a" bgColor="#ffffff" />
          </div>
        )}
      </div>
    </div>
  )
}
