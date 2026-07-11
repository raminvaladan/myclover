'use client'

/**
 * HowFlow — "How it works" as an n8n-style on-chain flow graph.
 *
 * Serpentine two-row canvas (like a real n8n workflow): the top row runs
 * Create → Sell → Close◇ → Seal left-to-right, then the entropy edge drops
 * down the right side into the bottom row, which runs Draw → Pay → Verify
 * right-to-left. The Auto-refund branch hangs mid-canvas under Close, and
 * four dashed sub-circles (n8n's model/memory look) carry the crypto
 * formulas under Seal and Draw. Long gaps give every edge room to perform.
 *
 * Node shapes vary by content weight (wide cards / compact squares /
 * circles), every edge is a multi-color userSpaceOnUse gradient (recomputed
 * per layout — objectBoundingBox gradients vanish on straight lines), and
 * each mono chip gets its own accent text color.
 *
 * HTML cards carry the text (crisp, accessible, hoverable); a single SVG
 * layer behind them draws the bezier edges, re-anchored from transform-free
 * offset geometry on every resize. One shared rAF engine animates the edge
 * choreography (stream / lock / refund / entropy-jitter / gold win comet /
 * receipt+ripple); it only runs while the section is on screen and never
 * under prefers-reduced-motion.
 */

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { Landing3DCopy } from './copy'

type HowCopy = Landing3DCopy['how']
type NodeId = 'create' | 'sell' | 'close' | 'seal' | 'draw' | 'pay' | 'verify' | 'refund'

// ─── edges ───────────────────────────────────────────────────────────────────
// kind drives the CSS style of the path and the particles the engine runs.
interface EdgeDef { id: string; from: string; to: string; kind: 'init' | 'stream' | 'lock' | 'refund' | 'entropy' | 'win' | 'proof' | 'note' }
const EDGES: EdgeDef[] = [
  { id: 'e1', from: 'create', to: 'sell', kind: 'init' },
  { id: 'e2', from: 'sell', to: 'close', kind: 'stream' },
  { id: 'e3', from: 'close', to: 'seal', kind: 'lock' },
  { id: 'e4', from: 'close', to: 'refund', kind: 'refund' },
  { id: 'e5', from: 'seal', to: 'draw', kind: 'entropy' },
  { id: 'e6', from: 'draw', to: 'pay', kind: 'win' },
  { id: 'e7', from: 'pay', to: 'verify', kind: 'proof' },
  { id: 'n1', from: 'seal', to: 'note-commit', kind: 'note' },
  { id: 'n2', from: 'seal', to: 'note-beacon', kind: 'note' },
  { id: 'n3', from: 'draw', to: 'note-seed', kind: 'note' },
  { id: 'n4', from: 'draw', to: 'note-rule', kind: 'note' },
]
// draw-in stagger for the solid edges; dashed ones (entropy/refund/note) fade in instead
const SOLID_DELAYS: Record<string, number> = { e1: 0.15, e2: 0.3, e3: 0.45, e6: 0.6, e7: 0.75 }

// multi-color edge gradients (start → end along the path, set in layout())
const GRADS: Record<string, [string, string]> = {
  e1: ['#74BA95', '#7DD3FC'], // a wallet comes alive: emerald → sky
  e2: ['#2DD4BF', '#A3E635'], // money flowing in: teal → lime
  e3: ['#93C5FD', '#74BA95'], // finality: ice blue → emerald
  e4: ['#E8C578', '#FB7185'], // reversal: amber → rose (the somber path)
  e5: ['#A78BFA', '#22D3EE'], // cryptographic anticipation: violet → cyan
  e6: ['#74BA95', '#E3B959'], // the payoff: emerald → gold
  e7: ['#60A5FA', '#74BA95'], // proof: trust blue → emerald
}

// per-chip accent text colors (background/border stay uniform)
const CHIP_COLORS: Partial<Record<NodeId, string[]>> = {
  create: ['#7DD3FC', '#C4B5FD'],
  sell: ['#FBBF24', '#67E8F9'],
  close: ['#FDE68A', '#F9A8D4'],
  seal: ['#5EEAD4', '#FB7185', '#93C5FD'],
  draw: ['#A5B4FC', '#F0ABFC'],
  pay: ['#FCD34D', '#6EE7B7'],
  verify: ['#60A5FA', '#FDE047', '#F87171'],
  refund: ['#FBBF24', '#FDA4AF'],
}

// ─── line icons (24px, stroke 1.7, rounded — matches the landing icon set) ──
const sp = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
const icons: Record<NodeId, ReactNode> = {
  create: <svg viewBox="0 0 24 24" {...sp}><rect x="3" y="3" width="18" height="18" rx="4" /><path d="M12 8v8M8 12h8" /></svg>,
  sell: <svg viewBox="0 0 24 24" {...sp}><path d="M4 12v8a2 2 0 002 2h12a2 2 0 002-2v-8" /><polyline points="16 6 12 2 8 6" /><line x1="12" y1="2" x2="12" y2="15" /></svg>,
  close: <svg viewBox="0 0 24 24" {...sp}><path d="M12 3l7 9-7 9-7-9z" /><path d="M12 8.5v4M12 15.4v.1" /></svg>,
  seal: <svg viewBox="0 0 24 24" {...sp}><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V7.5a4 4 0 018 0v3" /><path d="M12 14.5v2.5" /></svg>,
  draw: <svg viewBox="0 0 24 24" {...sp}><path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z" /><path d="M19 17l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" /></svg>,
  pay: <svg viewBox="0 0 24 24" {...sp}><path d="M8 21h8M12 17v4M17 4H7v5a5 5 0 0010 0V4z" /><path d="M17 6h3a1 1 0 011 1c0 2.2-1.8 4-4 4M7 6H4a1 1 0 00-1 1c0 2.2 1.8 4 4 4" /></svg>,
  verify: <svg viewBox="0 0 24 24" {...sp}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="M9 12l2 2 4-4" /></svg>,
  refund: <svg viewBox="0 0 24 24" {...sp}><path d="M9 14l-4-4 4-4" /><path d="M5 10h9a5 5 0 015 5v0a5 5 0 01-5 5h-3" /></svg>,
}

// ─── geometry ────────────────────────────────────────────────────────────────
// signed control handles so edges can run right→left (bottom row) and up/down
function bezier(fx: number, fy: number, tx: number, ty: number, mode: 'h' | 'v' | 'branch'): string {
  if (mode === 'h') {
    const s = Math.sign(tx - fx) || 1
    const dx = s * Math.max(22, Math.min(90, Math.abs(tx - fx) * 0.42))
    return `M${fx},${fy} C${fx + dx},${fy} ${tx - dx},${ty} ${tx},${ty}`
  }
  if (mode === 'v') {
    const s = Math.sign(ty - fy) || 1
    const dy = s * Math.max(18, Math.min(80, Math.abs(ty - fy) * 0.45))
    return `M${fx},${fy} C${fx},${fy + dy} ${tx},${ty - dy} ${tx},${ty}`
  }
  return `M${fx},${fy} C${fx},${fy + 36} ${tx - 36},${ty} ${tx},${ty}`
}

// ─── particle engine ─────────────────────────────────────────────────────────
interface Traveler {
  edge: string
  el: SVGGraphicsElement
  mode: 'once' | 'loop' | 'burst'
  speed?: number // loop: px/s along the path
  dur?: number // burst/once: seconds per run — edges vary a lot in length, so
  //              bursts are duration-based to stay readable on short spans
  offset?: number // loop: starting progress 0..1
  interval?: number // burst: ms between runs
  delay?: number // once: ms after engine start
  jitter?: number // px of perpendicular wobble (the randomness block)
  minLen?: number // loop: hide this particle on edges shorter than this
  trail?: SVGGraphicsElement[]
  onArrive?: () => void
}
interface TravelerState { t: number; phase: 'wait' | 'run' | 'done'; nextAt: number; seed: number }

export default function HowFlow({ copy, reduced }: { copy: HowCopy; reduced: boolean }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [overflowing, setOverflowing] = useState(false)

  useEffect(() => {
    const viewport = viewportRef.current
    const canvas = canvasRef.current
    const svg = svgRef.current
    if (!viewport || !canvas || !svg) return

    const nodeEls = new Map<string, HTMLElement>()
    canvas.querySelectorAll<HTMLElement>('[data-fnode]').forEach(el => nodeEls.set(el.dataset.fnode!, el))
    const pathEls = new Map<string, SVGPathElement>()
    svg.querySelectorAll<SVGPathElement>('[data-edge]').forEach(el => pathEls.set(el.dataset.edge!, el))
    const labelEls = new Map<string, HTMLElement>()
    canvas.querySelectorAll<HTMLElement>('[data-elabel]').forEach(el => labelEls.set(el.dataset.elabel!, el))
    const ptEls = new Map<string, SVGGraphicsElement>()
    svg.querySelectorAll<SVGGraphicsElement>('[data-pt]').forEach(el => ptEls.set(el.dataset.pt!, el))
    const gradEls = new Map<string, SVGLinearGradientElement>()
    svg.querySelectorAll<SVGLinearGradientElement>('linearGradient[data-grad]').forEach(el => gradEls.set(el.dataset.grad!, el))

    const lens = new Map<string, number>()
    const mq = window.matchMedia('(max-width: 760px)')
    let rippleAt = { x: 0, y: 0 }

    const layout = () => {
      // offset chain, not getBoundingClientRect: rects must ignore transforms
      // (the .rv reveal translate, the hover lift) or edges anchor to the
      // cards' mid-animation positions and never get corrected
      const rects = new Map<string, { l: number; t: number; r: number; b: number; cy: number; cx: number }>()
      nodeEls.forEach((el, id) => {
        let x = 0, y = 0
        for (let n: HTMLElement | null = el; n && n !== canvas; n = n.offsetParent as HTMLElement | null) { x += n.offsetLeft; y += n.offsetTop }
        const w = el.offsetWidth, h = el.offsetHeight
        rects.set(id, { l: x, t: y, r: x + w, b: y + h, cx: x + w / 2, cy: y + h / 2 })
      })
      svg.setAttribute('width', String(canvas.offsetWidth))
      svg.setAttribute('height', String(canvas.offsetHeight))
      svg.setAttribute('viewBox', `0 0 ${canvas.offsetWidth} ${canvas.offsetHeight}`)

      const vertical = mq.matches
      const RAIL = 30 // mobile: the spine runs down a left rail; branches curve off it
      EDGES.forEach(e => {
        const from = rects.get(e.from)
        const to = rects.get(e.to)
        const path = pathEls.get(e.id)
        if (!from || !to || !path) return
        const spineEdge = e.kind !== 'refund' && e.kind !== 'note'
        let d: string
        if (!vertical) {
          if (spineEdge) {
            const dcx = to.cx - from.cx, dcy = to.cy - from.cy
            d = Math.abs(dcx) >= Math.abs(dcy)
              ? bezier(dcx >= 0 ? from.r : from.l, from.cy, dcx >= 0 ? to.l : to.r, to.cy, 'h')
              : bezier(from.cx, dcy >= 0 ? from.b : from.t, to.cx, dcy >= 0 ? to.t : to.b, 'v')
          } else if (e.kind === 'note') {
            // fan the dashed sub-edges out of the parent's bottom, n8n-style
            const sx = from.cx + (to.cx >= from.cx ? 26 : -26)
            d = bezier(sx, from.b, to.cx, to.t, 'v')
          } else {
            d = bezier(from.cx, from.b, to.cx, to.t, 'v')
          }
        } else {
          d = spineEdge
            ? bezier(from.l + RAIL, from.b, to.l + RAIL, to.t, 'v')
            : bezier(from.l + RAIL, from.b, to.l, to.cy, 'branch')
        }
        path.setAttribute('d', d)
        lens.set(e.id, path.getTotalLength())
      })

      // edge labels sit centered on their path's midpoint (n8n-style pills —
      // the opaque pill background visually interrupts the line)
      ;['e3', 'e4'].forEach(id => {
        const path = pathEls.get(id)
        const label = labelEls.get(id)
        const len = lens.get(id) || 0
        if (!path || !label || !len) return
        const p = path.getPointAtLength(len / 2)
        label.style.left = `${p.x}px`
        label.style.top = `${p.y}px`
      })

      // gradients live in user space — a straight path has a zero-height bbox
      // and an objectBoundingBox gradient vanishes on it
      gradEls.forEach((grad, id) => {
        const path = pathEls.get(id)
        const len = lens.get(id) || 0
        if (!path || !len) return
        const a = path.getPointAtLength(0)
        const b = path.getPointAtLength(len)
        grad.setAttribute('x1', String(a.x)); grad.setAttribute('y1', String(a.y))
        grad.setAttribute('x2', String(b.x)); grad.setAttribute('y2', String(b.y))
      })
      const ripplePath = pathEls.get('e7')
      if (ripplePath) rippleAt = ripplePath.getPointAtLength(lens.get('e7') || 0)

      setOverflowing(viewport.scrollWidth > viewport.clientWidth + 4)
    }

    layout()
    if (document.fonts?.ready) document.fonts.ready.then(layout).catch(() => {})
    let layoutRaf = 0
    const scheduleLayout = () => { cancelAnimationFrame(layoutRaf); layoutRaf = requestAnimationFrame(layout) }
    const ro = new ResizeObserver(scheduleLayout)
    ro.observe(canvas)
    window.addEventListener('resize', scheduleLayout)
    mq.addEventListener('change', scheduleLayout)

    // ── travelers ──
    const ripple = ptEls.get('ripple')
    const fireRipple = () => {
      if (!ripple) return
      ripple.style.transform = `translate(${rippleAt.x}px, ${rippleAt.y}px)`
      ripple.classList.remove('go')
      void (ripple as unknown as HTMLElement).getBoundingClientRect()
      ripple.classList.add('go')
    }
    const get = (id: string) => ptEls.get(id)!
    const travelers: Traveler[] = []
    const add = (t: Traveler | null) => { if (t && t.el) travelers.push(t) }
    add({ edge: 'e1', el: get('spark'), mode: 'once', dur: 0.7, delay: 500 })
    // one shared loop speed — evenly spaced dots drifting at the same pace
    ;[0, 1, 2, 3].forEach(i => add({ edge: 'e2', el: get(`coin${i}`), mode: 'loop', speed: 42, offset: i / 4, minLen: i >= 2 ? 80 : 0 }))
    add({ edge: 'e3', el: get('pulse'), mode: 'burst', dur: 0.55, interval: 4200 })
    ;[0, 1, 2].forEach(i => add({ edge: 'e4', el: get(`ref${i}`), mode: 'loop', speed: 42, offset: i / 3, minLen: i >= 2 ? 100 : 0 }))
    add({ edge: 'e5', el: get('block'), mode: 'burst', dur: 1.1, interval: 3600, jitter: 1.7 })
    add({ edge: 'e6', el: get('comet'), mode: 'burst', dur: 0.5, interval: 2900, trail: [get('trail0'), get('trail1'), get('trail2')] })
    add({ edge: 'e7', el: get('receipt'), mode: 'burst', dur: 0.95, interval: 3800, onArrive: fireRipple })

    const states: TravelerState[] = travelers.map((tr, i) => ({
      t: (tr.offset || 0) * 1, phase: tr.mode === 'loop' ? 'run' : 'wait', nextAt: 0, seed: i * 1.7,
    }))

    let raf = 0
    let last = 0
    let running = false

    const place = (tr: Traveler, dist: number, len: number, jshift: number) => {
      const path = pathEls.get(tr.edge)
      if (!path) return
      const p = path.getPointAtLength(dist)
      let x = p.x, y = p.y
      if (tr.jitter) {
        const p2 = path.getPointAtLength(Math.min(dist + 2, len))
        const dx = p2.x - p.x, dy = p2.y - p.y
        const n = Math.hypot(dx, dy) || 1
        x += (-dy / n) * jshift
        y += (dx / n) * jshift
      }
      // CSS transform (not the SVG attribute): with will-change each particle
      // moves on its own compositor layer instead of repainting the SVG
      tr.el.style.transform = `translate(${x}px, ${y}px)`
      // fade in/out near the ends so particles never pop at a card border
      const a = Math.min(1, dist / 14, (len - dist) / 14)
      tr.el.style.opacity = String(Math.max(0, a))
      tr.trail?.forEach((tl, k) => {
        const td = Math.max(0, dist - (k + 1) * 9)
        const tp = path.getPointAtLength(td)
        tl.style.transform = `translate(${tp.x}px, ${tp.y}px)`
        tl.style.opacity = String(Math.max(0, a * (0.7 - k * 0.2)))
      })
    }

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05)
      last = now
      travelers.forEach((tr, i) => {
        const st = states[i]
        const len = lens.get(tr.edge) || 0
        if (!len || st.phase === 'done') return
        if (tr.mode === 'loop') {
          if (len < (tr.minLen || 0)) { tr.el.style.opacity = '0'; return }
          st.t = (st.t + ((tr.speed || 40) * dt) / len) % 1
          place(tr, st.t * len, len, 0)
          return
        }
        if (st.phase === 'wait') {
          if (!st.nextAt) st.nextAt = now + (tr.mode === 'once' ? tr.delay || 0 : Math.random() * (tr.interval || 3000))
          if (now < st.nextAt) return
          st.phase = 'run'
          st.t = 0
        }
        st.t += dt / (tr.dur || 1) // t is progress 0..1 for bursts
        const dist = st.t * len
        const jshift = tr.jitter ? Math.sin(dist * 0.31 + st.seed) * tr.jitter + (Math.random() - 0.5) * 0.7 : 0
        if (st.t >= 1) {
          place(tr, len, len, 0)
          tr.el.style.opacity = '0'
          tr.trail?.forEach(tl => { tl.style.opacity = '0' })
          tr.onArrive?.()
          if (tr.mode === 'once') st.phase = 'done'
          else { st.phase = 'wait'; st.nextAt = now + (tr.interval || 3000) }
          return
        }
        place(tr, dist, len, jshift)
      })
      raf = requestAnimationFrame(tick)
    }

    const start = () => {
      if (running || reduced) return
      running = true
      last = performance.now()
      raf = requestAnimationFrame(tick)
    }
    const stop = () => {
      running = false
      cancelAnimationFrame(raf)
    }

    const io = new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (en.isIntersecting) {
          canvas.classList.add('on')
          start()
        } else stop()
      })
    }, { threshold: 0.15 })
    io.observe(viewport)

    const onVis = () => { if (document.hidden) stop(); else if (canvas.classList.contains('on')) start() }
    document.addEventListener('visibilitychange', onVis)

    // n8n-style grab-to-pan when the canvas is wider than the viewport (mouse
    // only; touch already pans natively). Text stays selectable — we only pan on move.
    let panX = 0, panning = false
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return
      if (viewport.scrollWidth <= viewport.clientWidth + 4) return
      panning = true
      panX = e.clientX
    }
    const onMove = (e: PointerEvent) => {
      if (!panning) return
      viewport.scrollLeft -= e.clientX - panX
      panX = e.clientX
    }
    const onUp = () => { panning = false }
    viewport.addEventListener('pointerdown', onDown)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)

    return () => {
      stop()
      io.disconnect()
      ro.disconnect()
      cancelAnimationFrame(layoutRaf)
      window.removeEventListener('resize', scheduleLayout)
      mq.removeEventListener('change', scheduleLayout)
      document.removeEventListener('visibilitychange', onVis)
      viewport.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [reduced])

  const nodeCard = (id: NodeId, n: number | null) => {
    const c = copy.nodes[id]
    const compact = id === 'close' || id === 'refund'
    const tipSide = id === 'refund' ? ' tip-up' : ''
    const tipAlign = id === 'create' || id === 'verify' ? ' tip-start' : id === 'draw' ? ' tip-end' : ''
    return (
      <li key={id} className={`l3-fnode l3-fn-${id}${compact ? ' l3-fnode-sq' : ''} rv`} data-fnode={id} tabIndex={0}
          style={{ transitionDelay: `${(n ? n - 1 : 3) * 70}ms` }}>
        <div className="l3-fnode-card">
          <div className="l3-fnode-top">
            <span className={`l3-fnode-ico${id === 'refund' ? ' amber' : ''}`}>{icons[id]}</span>
            {n && <span className="l3-fnode-n">{String(n).padStart(2, '0')}</span>}
          </div>
          <h3>{c.title}</h3>
          <p className="l3-fnode-sub">{c.sub}</p>
          <div className="l3-fnode-chips">
            {c.chips.map((chip, i) => {
              const color = CHIP_COLORS[id]?.[i]
              return id === 'verify' && i === 0
                ? <a key={i} href="/verify" className="l3-chip-link" style={{ color }}>{chip}</a>
                : <code key={i} style={color ? { color } : undefined}>{chip}</code>
            })}
          </div>
        </div>
        <div className={`l3-fnode-tip${tipSide}${tipAlign}`} role="note">{c.desc}</div>
      </li>
    )
  }

  // dashed sub-circles (n8n's hanging model/memory nodes) with mono captions
  const noteCircle = (anchor: string, glyph: string, text: string) => (
    <div className="l3-fcirc" data-fnode={anchor}>
      <span className="l3-fcirc-dot mono" aria-hidden="true">{glyph}</span>
      <code>{text}</code>
    </div>
  )

  return (
    <div className={`l3-flow-viewport${overflowing ? ' can-pan' : ''}`} ref={viewportRef}>
      <p className="sr-only">{copy.srFlow}</p>
      <div className="l3-flow-canvas" ref={canvasRef}>
        <svg ref={svgRef} className="l3-flow-svg" aria-hidden="true" focusable="false">
          <defs>
            {Object.entries(GRADS).map(([id, [a, b]]) => (
              <linearGradient key={id} id={`l3g-${id}`} data-grad={id} gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor={a} />
                <stop offset="100%" stopColor={b} />
              </linearGradient>
            ))}
          </defs>
          {EDGES.map(e => {
            const style: CSSProperties = {}
            if (GRADS[e.id]) style.stroke = `url(#l3g-${e.id})`
            if (e.id in SOLID_DELAYS) style.transitionDelay = `${SOLID_DELAYS[e.id]}s`
            return (
              <path key={e.id} data-edge={e.id} className={`l3-ep l3-ep-${e.kind}${e.id in SOLID_DELAYS ? ' l3-ep-draw' : ''}`}
                    {...(e.id in SOLID_DELAYS || e.kind === 'entropy' ? { pathLength: 1 } : {})} style={style} />
            )
          })}
          <g className="l3-flow-pts">
            <g data-pt="spark" className="l3-pt"><circle r="6" className="pt-halo" /><circle r="2.8" className="pt-spark" /></g>
            {[0, 1, 2, 3].map(i => <g key={i} data-pt={`coin${i}`} className="l3-pt"><circle r="2.5" className="pt-coin" /></g>)}
            <g data-pt="pulse" className="l3-pt"><circle r="2.8" className="pt-pulse" /></g>
            {[0, 1, 2].map(i => <g key={i} data-pt={`ref${i}`} className="l3-pt"><circle r="2.2" className="pt-refund" /></g>)}
            <g data-pt="block" className="l3-pt"><rect x="-3.5" y="-3.5" width="7" height="7" rx="1.6" className="pt-block" /></g>
            <g data-pt="trail2" className="l3-pt"><circle r="1.3" className="pt-trail" /></g>
            <g data-pt="trail1" className="l3-pt"><circle r="1.8" className="pt-trail" /></g>
            <g data-pt="trail0" className="l3-pt"><circle r="2.3" className="pt-trail" /></g>
            <g data-pt="comet" className="l3-pt"><circle r="7" className="pt-comet-halo" /><circle r="3.1" className="pt-comet" /></g>
            <g data-pt="receipt" className="l3-pt"><rect x="-3.5" y="-4.5" width="7" height="9" rx="1.4" className="pt-receipt" /><path d="M-1.6 -1.5h3.2M-1.6 1.5h3.2" className="pt-receipt-lines" /></g>
            <g data-pt="ripple" className="l3-pt-ripple"><circle r="11" /></g>
          </g>
        </svg>

        <ol className="l3-flow-nodes">
          {nodeCard('create', 1)}
          {nodeCard('sell', 2)}
          {nodeCard('close', 3)}
          {nodeCard('refund', null)}
          {nodeCard('seal', 4)}
          <li className="l3-fnote l3-fn-notes-seal rv" style={{ transitionDelay: '260ms' }}>
            {noteCircle('note-commit', '#', copy.sealNotes[0])}
            {noteCircle('note-beacon', '⬢', copy.sealNotes[1])}
          </li>
          {nodeCard('draw', 5)}
          <li className="l3-fnote l3-fn-notes-draw rv" style={{ transitionDelay: '330ms' }}>
            {noteCircle('note-seed', 'ƒ', copy.drawNotes[0])}
            {noteCircle('note-rule', '1×', copy.drawNotes[1])}
          </li>
          {nodeCard('pay', 6)}
          {nodeCard('verify', 7)}
        </ol>

        <span className="l3-elabel" data-elabel="e3" aria-hidden="true">{copy.edgeHit}</span>
        <span className="l3-elabel amber" data-elabel="e4" aria-hidden="true">{copy.edgeMissed}</span>
      </div>
      {overflowing && <div className="l3-flow-hint mono" aria-hidden="true">‹ {copy.hint} ›</div>}
    </div>
  )
}
