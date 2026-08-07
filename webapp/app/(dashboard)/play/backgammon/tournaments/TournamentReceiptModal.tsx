'use client'

import { useRef, useState } from 'react'
import { QRCodeCanvas } from 'qrcode.react'
import { createPortal } from 'react-dom'
import { explorerTxUrl, networkFromDbValue, NETWORKS, type NetworkCode } from '@/lib/network'
import type { Tournament, TournamentEntryDetail, TournamentPayout } from '@/lib/games/tournaments'
// 🩸 Imported HERE, by the component itself, and that is load-bearing: the wallet history opens this
// same receipt and does not import `tournaments.css`. Styles left in that file rendered the document
// completely unstyled on every page outside the tournaments section.
import './receipt.css'
import { useModalChrome } from '@/lib/ui/use-modal-chrome'

/**
 * The document a paid tournament entry leaves behind — entry-receipt Phase 3.
 *
 * One SVG is the source of truth for both the shareable PNG and the printable (vector) PDF, exactly
 * as the lottery ticket's receipt works. Same paper, same gold rule, same MY CLOVER header: a player
 * who has bought a ticket and then entered a tournament should recognise what they are holding.
 *
 * ── 🎯 EVERY FIGURE HERE IS A FACT THAT WAS RECORDED ────────────────────────────────────────────
 * Never one this component worked out. That is the whole difference between a receipt and a screen.
 * The prize projection deliberately does NOT appear: it lives on the tournament page where it is
 * visibly a projection, and a saved document saying "you are playing for 72.8 TRX" becomes a false
 * statement the moment the field comes in smaller. For the same reason the field is printed as the
 * tournament's CAPACITY — a term frozen at publication — and never as the current entry count, which
 * keeps moving after the paper is saved.
 *
 * ── ⚠️ The amount comes from the TRANSACTION ────────────────────────────────────────────────────
 * Not from `buy_in_sun`. What a tournament advertises and what this player was charged are two facts
 * that agree today; a document built on the advertised figure stays right only until they diverge.
 *
 * ── 🩸 A refund is the same document, restamped ─────────────────────────────────────────────────
 * And its kind comes from `game_ledger`, never from `tx_type` — a prize, a host fee and a refund all
 * leave as `tournament_prize`, so the transaction row genuinely cannot tell them apart. The refund
 * prints TWO numbers because two things are true: what was BOOKED back (the full entry fee) and what
 * ARRIVED (that, less the network fee the game wallet burned to send it). Printing the first as the
 * second would be wrong by a fee, every time.
 *
 * ── English-only, on purpose ────────────────────────────────────────────────────────────────────
 * The same decision the ticket receipt and the wallet receipt already took: it is a formal document,
 * and a document that changes language depending on who opened it is a different document each time.
 * The app's 22 locales stay on the app; the paper is one artefact.
 *
 * ── Why the SVG helpers are a copy ──────────────────────────────────────────────────────────────
 * `TicketReceiptModal` says it, and the reason still holds: these receipts must be free to evolve
 * apart. Extracting a shared builder now would couple three money documents together so that a
 * change to one has to be proved safe for the others.
 */

export type ReceiptKind = 'entry' | 'refund'

export interface TournamentReceiptData {
  kind: ReceiptKind
  /** `pending` while the chain has not called it final. Never claim a finality that has not happened. */
  status: 'confirmed' | 'pending'
  entryId: string
  tournamentTitle: string
  hostUsername: string | null
  playerUsername: string | null
  format: 'live' | 'scheduled'
  /** The ADVERTISED field size, frozen at publication. Never the live entry count. */
  capacity: number
  minPlayers: number
  speed: string
  finalTo: number
  /** The draw's published position. Null before the bracket is drawn, and printed as such. */
  seed: number | null
  /** What was charged (entry) or what was booked back (refund), in sun. From the ledger/transaction. */
  amountSun: number | null
  /** Refund only: what actually LEFT, the booked amount less the network fee reserve. */
  sentSun?: number | null
  symbol: string
  txHash: string | null
  networkCode: NetworkCode
  joinedAt: string | null
  /** When the chain confirmed it. Null while pending. */
  settledAt: string | null
}

/* ═══════════════════════ building one from what the API served ═══════════════════════ */

/**
 * The ONE place a tournament and an entry become a receipt.
 *
 * Both the purchase window and the tournament page open receipts, and two mappings of "what did this
 * player pay, and for what" is how the printed document and the page come to disagree about somebody's
 * money. Everything here is copied straight off a recorded row — nothing is derived.
 *
 * Returns null when there is nothing to receipt: a FREE entry moved no coin, so it has nothing to
 * prove and gets a plain confirmation instead.
 */
export function entryReceipt(
  t: Tournament, e: TournamentEntryDetail, playerUsername: string | null,
): TournamentReceiptData | null {
  if (e.amount_sun == null || e.transaction_id == null) return null
  return {
    kind: 'entry',
    // Only the chain calling it final makes it confirmed. `confirming` is money that has left and is
    // not yet proven, and the document says so rather than claiming a finality that has not happened.
    status: e.status === 'confirmed' || e.status === 'refunded' ? 'confirmed' : 'pending',
    entryId: e.id,
    tournamentTitle: t.title,
    hostUsername: t.creator?.username ?? null,
    playerUsername,
    format: t.type,
    capacity: t.capacity,
    minPlayers: t.min_players,
    speed: t.speed,
    finalTo: t.match_lengths?.final ?? 1,
    seed: e.seed,
    amountSun: e.amount_sun,
    symbol: 'TRX',
    txHash: e.tx_hash,
    networkCode: networkFromDbValue(e.network ?? t.network),
    joinedAt: e.joined_at,
    settledAt: e.paid_at,
  }
}

/**
 * The same document, restamped REFUNDED, carrying the REFUND's own transaction.
 *
 * 🩸 `payout` must come from `entry.payouts`, whose `kind` is read from `game_ledger` — never from a
 * transaction's `tx_type`, which says `tournament_prize` for prizes, host fees and refunds alike.
 */
export function refundReceipt(
  t: Tournament, e: TournamentEntryDetail, payout: TournamentPayout, playerUsername: string | null,
): TournamentReceiptData {
  return {
    kind: 'refund',
    status: payout.tx_status === 'completed' ? 'confirmed' : 'pending',
    entryId: e.id,
    tournamentTitle: t.title,
    hostUsername: t.creator?.username ?? null,
    playerUsername,
    format: t.type,
    capacity: t.capacity,
    minPlayers: t.min_players,
    speed: t.speed,
    finalTo: t.match_lengths?.final ?? 1,
    seed: e.seed,
    amountSun: payout.amount_sun,   // what the ledger booked back
    sentSun: payout.sent_sun,       // what actually left, less the network fee
    symbol: 'TRX',
    txHash: payout.tx_hash,
    networkCode: networkFromDbValue(payout.network),
    joinedAt: e.joined_at,
    settledAt: payout.paid_at,
  }
}

/** The refund among this entry's payouts, if one has been booked. */
export const refundOf = (e: TournamentEntryDetail | null | undefined): TournamentPayout | null =>
  e?.payouts?.find((p) => p.kind === 'tournament_refund') ?? null

/* ═══════════════════════ formatting ═══════════════════════ */

const trxOf = (sun: number | null | undefined) => (sun == null ? null : sun / 1_000_000)
const fmtAmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const fmtDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const shortMid = (s?: string | null) => (s ? (s.length > 20 ? `${s.slice(0, 10)}…${s.slice(-8)}` : s) : '—')
/** The registry's own words. A document that says "Nile — testnet" cannot be mistaken for a mainnet
 *  one, which is exactly the confusion a receipt must not create. */
const netLabel = (c: NetworkCode) => NETWORKS[c]?.label ?? c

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

const C = { ink: '#15241b', sub: '#6b7280', line: '#ECE8DD', green: '#1C3F2A', mid: '#2E6B50', gold: '#C79226', ivory: '#F7F4EC', rose: '#A8543F' }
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
const svgHLine = (x1: number, x2: number, y: number, o: { stroke?: string; sw?: number } = {}) =>
  `<line x1='${x1}' y1='${y}' x2='${x2}' y2='${y}' stroke='${o.stroke ?? C.line}' stroke-width='${o.sw ?? 1}'/>`

interface Assets { logo: string | null; watermark: string | null; coin: string | null; qr: string | null }

/** `MC-T-XXXXXXXX` — from the hash when there is one, else from the entry's own id. Printed so a
 *  player can quote one short string to support instead of a 64-character hash. */
const refIdOf = (r: TournamentReceiptData) =>
  `MC-T-${(r.txHash ? r.txHash.slice(0, 8) : r.entryId.replace(/-/g, '').slice(0, 8)).toUpperCase()}`

/**
 * Exported so the document can be RENDERED AND LOOKED AT outside the browser — the page it normally
 * opens from is behind auth, and a printed receipt whose only proof is "it compiled" is a document
 * nobody has read. It is pure: given the same data and assets it always produces the same bytes.
 */
export function buildReceiptSVG(r: TournamentReceiptData, a: Assets): { svg: string; width: number; height: number } {
  const W = 760, ML = 56, MR = 56, RX = W - MR, CW = W - ML - MR
  const isRefund = r.kind === 'refund'
  const pending = r.status === 'pending'
  const arrived = trxOf(isRefund ? (r.sentSun ?? r.amountSun) : r.amountSun)
  const booked = trxOf(r.amountSun)
  const fee = isRefund && r.amountSun != null && r.sentSun != null ? trxOf(r.amountSun - r.sentSun) : null

  const body: string[] = []

  // header
  if (a.logo) body.push(svgImg(a.logo, ML, 34, 50, 50, "preserveAspectRatio='xMidYMid meet'"))
  body.push(svgText(ML + 64, 60, 'MY CLOVER', { size: 25, weight: 800, fill: C.green, ls: 0.3 }))
  body.push(svgText(ML + 64, 82, isRefund ? 'TOURNAMENT ENTRY REFUND' : 'OFFICIAL TOURNAMENT ENTRY',
    { size: 10.5, weight: 700, fill: C.gold, ls: 2.2 }))

  // status stamp. REFUNDED is its own word, never CONFIRMED — the two are opposite outcomes and a
  // document that called a returned entry "confirmed" would be reassuring about the wrong thing.
  const pillTxt = pending ? 'PENDING' : isRefund ? 'REFUNDED' : 'CONFIRMED'
  const pillFill = pending ? '#F6EFDA' : isRefund ? '#F7EAE5' : '#E7F1EA'
  const pillInk = pending ? C.gold : isRefund ? C.rose : C.mid
  const pillW = pillTxt.length * 8.2 + 34
  body.push(svgRR(RX - pillW, 40, pillW, 30, 15, { fill: pillFill }))
  body.push(svgText(RX - pillW / 2, 60, pillTxt, { size: 12, weight: 700, fill: pillInk, anchor: 'middle', ls: 1 }))

  body.push(`<rect x='${ML}' y='112' width='${CW}' height='2.5' rx='1.25' fill='url(#mcGold)'/>`)

  // the tournament
  body.push(svgText(ML, 148, 'TOURNAMENT', { size: 11, weight: 700, fill: C.sub, ls: 2 }))
  const title = r.tournamentTitle.length > 46 ? `${r.tournamentTitle.slice(0, 45)}…` : r.tournamentTitle
  body.push(svgText(ML, 176, title, { size: 22, weight: 800, fill: C.ink }))
  if (r.hostUsername) body.push(svgText(ML, 198, `Hosted by @${r.hostUsername}`, { size: 12, fill: C.sub }))

  // the money — the one number the document exists to record
  let y = r.hostUsername ? 218 : 200
  body.push(svgRR(ML, y, CW, 78, 14, { fill: C.ivory, stroke: C.line }))
  body.push(svgText(ML + 20, y + 28, isRefund ? 'RETURNED TO YOUR WALLET' : 'ENTRY FEE PAID',
    { size: 10.5, weight: 700, fill: C.sub, ls: 2 }))
  if (a.coin) body.push(svgImg(a.coin, ML + 20, y + 40, 22, 22, "preserveAspectRatio='xMidYMid meet'"))
  body.push(svgText(ML + (a.coin ? 50 : 20), y + 59, arrived == null ? '—' : `${fmtAmt(arrived)} ${r.symbol}`,
    { size: 24, weight: 800, fill: C.green }))
  // The seat, printed beside the money because it is what the money bought.
  body.push(svgText(RX - 20, y + 28, `${r.capacity}-PLAYER FIELD`, { size: 10.5, weight: 700, fill: C.sub, ls: 2, anchor: 'end' }))
  body.push(svgText(RX - 20, y + 59, r.seed != null ? `Seed #${r.seed}` : 'Seed drawn at seal',
    { size: 13, weight: 700, fill: r.seed != null ? C.ink : C.sub, anchor: 'end' }))
  y += 78 + 22

  // the recorded facts, one per row
  const rows: Array<[string, string, { mono?: boolean; small?: boolean }]> = [
    ...(r.playerUsername ? [['Player', `@${r.playerUsername}`, {}]] as typeof rows : []),
    ['Format', r.format === 'scheduled' ? 'Scheduled rounds' : 'One sitting', {}],
    ['Clock', r.speed, {}],
    ['Final', `First to ${r.finalTo}`, {}],
    ['Minimum to run', `${r.minPlayers} players`, {}],
    ...(isRefund && booked != null && fee != null
      ? ([['Entry fee returned', `${fmtAmt(booked)} ${r.symbol}`, {}],
          ['Network fee', `${fmtAmt(fee)} ${r.symbol}`, {}]] as typeof rows)
      : []),
    ['Entered', fmtDate(r.joinedAt), {}],
    [isRefund ? 'Refunded' : 'Settled', fmtDate(r.settledAt), {}],
    ['Network', netLabel(r.networkCode), {}],
    ...(r.txHash ? ([['Transaction', r.txHash, { mono: true, small: true }]] as typeof rows) : []),
  ]
  body.push(svgHLine(ML, RX, y))
  const rowH = 42, vx = ML + 168
  for (const [label, value, o] of rows) {
    const cy = y + rowH / 2
    body.push(svgText(ML, cy + 4, label, { size: 11.5, weight: 600, fill: C.sub, ls: 0.4 }))
    body.push(svgText(vx, cy + 4, value, { size: o.small ? 11.5 : 13, weight: 600, fill: C.ink, mono: !!o.mono }))
    y += rowH
    body.push(svgHLine(ML, RX, y))
  }

  // the chain anchor
  let footY: number
  if (r.txHash && a.qr) {
    const py = y + 26, pH = 176
    body.push(svgRR(ML, py, CW, pH, 18, { fill: C.ivory, stroke: C.line }))
    const qz = 140
    body.push(svgRR(ML + 22, py + 18, qz, qz, 12, { fill: '#ffffff', stroke: C.line }))
    body.push(svgImg(a.qr, ML + 30, py + 26, qz - 16, qz - 16))
    const tx = ML + 22 + qz + 28
    body.push(svgText(tx, py + 44, 'VERIFY ON-CHAIN', { size: 11, weight: 800, fill: C.gold, ls: 2 }))
    body.push(svgText(tx, py + 69, isRefund ? 'Scan to confirm this refund' : 'Scan to confirm this entry',
      { size: 15, weight: 800, fill: C.ink }))
    const lines = isRefund
      ? ['This refund settled on the blockchain.', 'Scan to open the transfer on TronScan —', 'proof the coin came back, tamper-proof.']
      : ['This entry settled on the blockchain.', 'Scan to open the payment on TronScan —', 'proof of entry, tamper-proof by design.']
    lines.forEach((ln, i) => body.push(svgText(tx, py + 92 + i * 18, ln, { size: 11.5, fill: C.sub })))
    body.push(svgText(tx, py + 158, 'Receipt ID:', { size: 11, weight: 600, fill: C.sub }))
    body.push(svgText(tx + 70, py + 158, refIdOf(r), { size: 12, weight: 700, fill: C.ink, mono: true }))
    footY = py + pH + 34
  } else {
    body.push(svgText(ML, y + 52, `Receipt ID:  ${refIdOf(r)}`, { size: 12, weight: 600, fill: C.sub, mono: true }))
    footY = y + 84
  }

  // The refund promise, printed only on an ENTRY — on a refund it has already been kept.
  //
  // 🩸 It ADVANCES footY rather than being drawn at a fixed offset back from it. Written as
  // `footY - 44` this line rendered 10px above the QR panel's bottom edge — i.e. inside the panel,
  // across the verification text — because `footY` is already `panelBottom + 34`. Anything drawn
  // between the panel and the footer has to make room for itself.
  if (!isRefund) {
    body.push(svgText(ML, footY,
      `If fewer than ${r.minPlayers} players are confirmed, this tournament is called off and this entry fee is returned in full.`,
      { size: 10.5, fill: C.sub }))
    footY += 30
  }

  body.push(svgHLine(ML, RX, footY - 20))
  body.push(svgText(W / 2, footY, `MY CLOVER  ·  Host Lotteries. Build Fortune.  ·  Generated ${fmtDate(new Date().toISOString())}`,
    { size: 10, fill: C.sub, anchor: 'middle', ls: 0.3 }))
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
    `</linearGradient></defs>${bg.join('')}${body.join('')}</svg>`
  return { svg, width: W, height: H }
}

async function compose(r: TournamentReceiptData, qr: string | null) {
  const [logo, watermark, coin] = await Promise.all([
    toDataUrl('/logo-black.png'),
    toDataUrl('/logo-green.png'),
    toDataUrl('/icons/tron.png'),
  ])
  return buildReceiptSVG(r, { logo, watermark, coin, qr })
}

async function svgToPngBlob(svg: string, width: number, height: number, scale = 2.5): Promise<Blob> {
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  const img = new Image()
  await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = reject; img.src = url })
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.drawImage(img, 0, 0)
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png', 0.96))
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
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>MY CLOVER — Tournament ${Date.now()}</title>
  <style>@page{size:A4 portrait;margin:0}html,body{margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .wrap{display:flex;align-items:flex-start;justify-content:center;padding:32px}svg{width:${width}px;height:${height}px;max-width:100%}
  @media print{.wrap{padding:0;min-height:100vh;align-items:center}svg{width:180mm;height:auto}}</style></head>
  <body><div class="wrap">${svg}</div><script>window.onload=function(){setTimeout(function(){window.focus();window.print()},350)}<\/script></body></html>`)
  win.document.close()
  return true
}

/* ═══════════════════════ the modal ═══════════════════════ */

export default function TournamentReceiptModal({ receipt, onClose }: {
  receipt: TournamentReceiptData | null
  onClose: () => void
}) {
  const [copied, setCopied] = useState<string | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [busy, setBusy] = useState<null | 'png' | 'pdf'>(null)
  const qrWrapRef = useRef<HTMLDivElement>(null)
  useModalChrome(!!receipt)

  if (!receipt || typeof document === 'undefined') return null
  const r = receipt
  const isRefund = r.kind === 'refund'
  const pending = r.status === 'pending'
  const arrived = trxOf(isRefund ? (r.sentSun ?? r.amountSun) : r.amountSun)
  const booked = trxOf(r.amountSun)
  const fee = isRefund && r.amountSun != null && r.sentSun != null ? trxOf(r.amountSun - r.sentSun) : null

  const say = (m: string) => { setFlash(m); setTimeout(() => setFlash(null), 1600) }
  const copy = (label: string, val?: string | null) => {
    if (!val) return
    void navigator.clipboard.writeText(val); setCopied(label); setTimeout(() => setCopied(null), 1500)
  }
  const qrDataUrl = (): string | null => {
    const c = qrWrapRef.current?.querySelector('canvas') as HTMLCanvasElement | null
    try { return c ? c.toDataURL('image/png') : null } catch { return null }
  }
  const fileName = `MYCLOVER-tournament-${isRefund ? 'refund' : 'entry'}-${refIdOf(r).replace('MC-T-', '')}.png`

  const savePng = async () => {
    if (busy) return
    setBusy('png')
    try {
      const { svg, width, height } = await compose(r, qrDataUrl())
      const blob = await svgToPngBlob(svg, width, height, 2.5)
      const file = new File([blob], fileName, { type: 'image/png' })
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean; share?: (d: ShareData) => Promise<void> }
      if (nav.canShare?.({ files: [file] }) && nav.share) {
        try { await nav.share({ files: [file], title: 'MY CLOVER tournament receipt' }) } catch { /* cancelled */ }
      } else { downloadBlob(blob, fileName); say('✓ Image saved') }
    } catch { say('Could not generate the image') } finally { setBusy(null) }
  }

  const savePdf = async () => {
    if (busy) return
    setBusy('pdf')
    try {
      const { svg, width, height } = await compose(r, qrDataUrl())
      if (!printReceipt(svg, width, height)) {
        const blob = await svgToPngBlob(svg, width, height, 2.5)
        downloadBlob(blob, fileName)
        say('✓ Saved (allow pop-ups for PDF)')
      }
    } catch { say('Could not generate the PDF') } finally { setBusy(null) }
  }

  return createPortal(
    <div className="trc-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`trc trc-${r.kind}`} role="dialog" aria-modal="true" aria-labelledby="trc-t">

        <header className="trc-head">
          <button type="button" className="trc-x" onClick={onClose} aria-label="Close">×</button>
          <div className={`trc-stamp${pending ? ' is-pending' : isRefund ? ' is-refund' : ''}`} aria-hidden="true">
            {pending ? '⏳' : isRefund ? '↩' : '✓'}
          </div>
          <p className="trc-kind" id="trc-t">
            {pending ? (isRefund ? 'Refund pending' : 'Entry pending')
              : isRefund ? 'Entry refunded' : 'Entry confirmed'}
          </p>
          <p className="trc-title">{r.tournamentTitle}</p>
          <p className="trc-amount">
            {arrived == null ? '—' : `${fmtAmt(arrived)} ${r.symbol}`}
          </p>
        </header>

        <div className="trc-body">
          <Row k={isRefund ? 'Returned to you' : 'Entry fee paid'}
               v={arrived == null ? '—' : `${fmtAmt(arrived)} ${r.symbol}`} accent />
          {isRefund && booked != null && fee != null && (
            <>
              <Row k="Entry fee returned" v={`${fmtAmt(booked)} ${r.symbol}`} />
              {/* Said out loud rather than hidden in a difference nobody can account for. */}
              <Row k="Network fee" v={`${fmtAmt(fee)} ${r.symbol}`} />
            </>
          )}
          {r.playerUsername && <Row k="Player" v={`@${r.playerUsername}`} />}
          {r.hostUsername && <Row k="Host" v={`@${r.hostUsername}`} />}
          <Row k="Field" v={`${r.capacity}-player · minimum ${r.minPlayers}`} />
          <Row k="Seed" v={r.seed != null ? `#${r.seed}` : 'Drawn when registration closes'} />
          <Row k="Format" v={r.format === 'scheduled' ? 'Scheduled rounds' : 'One sitting'} />
          <Row k="Clock" v={r.speed} />
          <Row k="Final" v={`First to ${r.finalTo}`} />
          <Row k="Entered" v={fmtDate(r.joinedAt)} />
          <Row k={isRefund ? 'Refunded' : 'Settled'} v={fmtDate(r.settledAt)} />
          <Row k="Network" v={netLabel(r.networkCode)} />
          {r.txHash && (
            <Row k="Transaction" mono v={
              <button type="button" className="trc-copy" onClick={() => copy('hash', r.txHash)} title="Copy">
                {copied === 'hash' ? '✓ copied' : shortMid(r.txHash)}
              </button>
            } />
          )}
          <Row k="Receipt ID" mono v={refIdOf(r)} />
        </div>

        <div className="trc-actions">
          {r.txHash && (
            <a className="trc-btn trc-btn-primary trc-wide"
               href={explorerTxUrl(r.txHash, r.networkCode)} target="_blank" rel="noopener noreferrer">
              View on TronScan
            </a>
          )}
          <div className="trc-pair">
            <button type="button" className="trc-btn" onClick={() => void savePng()} disabled={!!busy}>
              {busy === 'png' ? 'Preparing…' : '↗ Share'}
            </button>
            <button type="button" className="trc-btn" onClick={() => void savePdf()} disabled={!!busy}>
              {busy === 'pdf' ? 'Preparing…' : '⤓ PDF'}
            </button>
          </div>
          <button type="button" className="trc-btn trc-btn-quiet trc-wide" onClick={onClose}>Close</button>
          {flash && <p className="trc-flash">{flash}</p>}
        </div>

        {/* The QR is rasterised into the shared PNG and the printed PDF, so it is rendered off-screen
            rather than shown twice. */}
        {r.txHash && (
          <div ref={qrWrapRef} aria-hidden style={{ position: 'fixed', left: -99999, top: 0, opacity: 0, pointerEvents: 'none' }}>
            <QRCodeCanvas value={explorerTxUrl(r.txHash, r.networkCode)} size={320} level="Q" marginSize={3}
                          fgColor="#10231a" bgColor="#ffffff" />
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

function Row({ k, v, mono, accent }: { k: string; v: React.ReactNode; mono?: boolean; accent?: boolean }) {
  return (
    <div className="trc-row">
      <span className="trc-k">{k}</span>
      <span className={`trc-v${mono ? ' is-mono' : ''}${accent ? ' is-accent' : ''}`}>{v}</span>
    </div>
  )
}
