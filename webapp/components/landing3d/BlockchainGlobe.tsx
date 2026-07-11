'use client'

/**
 * BlockchainGlobe — the hero centerpiece of the 3D landing page.
 *
 * A point-cloud globe (thousands of glowing emerald dots) rendered with real WebGL
 * via @react-three/fiber. Layered on top of the raw point-sphere:
 *   · a luminous "blockchain" — a chain of block-nodes winding around the sphere that
 *     continuously extends (a new block lights up and links in every few seconds)
 *   · gold transaction arcs leaping between nodes with a light packet riding along
 *   · beacon pulses — expanding rings at nodes ("a lottery just paid out on-chain")
 *   · a fresnel atmosphere glow (emerald → gold) and a drifting starfield behind
 *
 * Scroll choreography: the globe is ONE continuous object that travels between
 * page sections. Sections mark themselves with `data-globe="<keyframe>"`; the rig
 * measures their offsets and spring-damps position/scale between keyframes.
 *
 * Perf: the whole network is built once as raw three.js objects (no per-frame React
 * work); only small attribute buffers are rewritten each frame. DPR capped at 2,
 * quality auto-degrades (drei PerformanceMonitor), rendering pauses on hidden tabs,
 * and prefers-reduced-motion renders a single calm static frame (frameloop=demand).
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { PerformanceMonitor } from '@react-three/drei'
import { EffectComposer, Bloom } from '@react-three/postprocessing'

// ─── palette (locked to the brand tokens) ────────────────────────────────────
const C_EMERALD = new THREE.Color('#74BA95')
const C_EMERALD_DEEP = new THREE.Color('#2E6B50')
const C_EMERALD_PALE = new THREE.Color('#C9E0D3')
const C_GOLD = new THREE.Color('#E8C578')
const C_GOLD_DEEP = new THREE.Color('#C79226')
const C_PACKET = new THREE.Color('#FFF3D6')

type Quality = 'high' | 'low'

// ─── point distribution ──────────────────────────────────────────────────────
function fibonacciSphere(n: number, radius: number): Float32Array {
  const pts = new Float32Array(n * 3)
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const th = golden * i
    pts[i * 3] = Math.cos(th) * r * radius
    pts[i * 3 + 1] = y * radius
    pts[i * 3 + 2] = Math.sin(th) * r * radius
  }
  return pts
}

// ─── shared soft-dot shader (points) ─────────────────────────────────────────
function makeDotMaterial(depthFade: number) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uDepthFade: { value: depthFade }, // 1 = fade the back hemisphere, 0 = uniform (stars)
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute vec3 aColor;
      attribute float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uDepthFade;
      varying vec3 vColor;
      varying float vMul;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 vn = normalize(normalMatrix * position);
        float depth = mix(1.0, smoothstep(-0.55, 0.75, vn.z), uDepthFade);
        float tw = 0.72 + 0.28 * sin(uTime * 1.25 + aPhase * 6.28318);
        vColor = aColor;
        vMul = depth * tw;
        gl_PointSize = aSize * uPixelRatio * mix(0.55, 1.0, depth) * tw * (640.0 / max(0.001, -mv.z));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vMul;
      void main() {
        vec2 uv = gl_PointCoord - 0.5;
        float d = length(uv) * 2.0;
        float a = smoothstep(1.0, 0.15, d);
        float core = smoothstep(0.35, 0.0, d);
        vec3 col = vColor * (0.55 + 1.5 * core) * vMul;
        gl_FragColor = vec4(col * a, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
}

// ─── the network world (raw three.js, driven by one update() per frame) ─────
interface World {
  group: THREE.Group
  materials: THREE.ShaderMaterial[]
  update: (dt: number, elapsed: number) => void
  setStatic: () => void
  dispose: () => void
}

function slerpLift(a: THREE.Vector3, b: THREE.Vector3, t: number, lift: number, out: THREE.Vector3) {
  // spherical interpolation + a sine "lift" off the surface
  out.copy(a).lerp(b, t).normalize()
  out.multiplyScalar(1 + Math.sin(Math.PI * t) * lift)
  return out
}

function buildWorld(quality: Quality): World {
  const group = new THREE.Group()
  const spin = new THREE.Group()
  group.add(spin)
  const materials: THREE.ShaderMaterial[] = []
  const disposables: Array<{ dispose: () => void }> = []
  const tmpA = new THREE.Vector3()
  const tmpB = new THREE.Vector3()
  const tmpC = new THREE.Vector3()

  // Facing factor of a spin-local point toward the camera (view-space z of its
  // rotated direction). The dot shader fades the back hemisphere on the GPU;
  // chain/arc/ring geometry is painted on the CPU, so without this their back-side
  // segments shine straight through the transparent point-sphere and read as
  // random criss-crossing lines over the globe's face.
  let spinCos = 1
  let spinSin = 0
  const facingOf = (x: number, y: number, z: number) => {
    const len = Math.sqrt(x * x + y * y + z * z) || 1
    return (-x * spinSin + z * spinCos) / len
  }
  const refreshSpinTrig = () => {
    spinCos = Math.cos(spin.rotation.y)
    spinSin = Math.sin(spin.rotation.y)
  }

  // ── ambient point-sphere ──
  const N_AMB = quality === 'high' ? 4200 : 2200
  const ambPos = fibonacciSphere(N_AMB, 1)
  const ambColor = new Float32Array(N_AMB * 3)
  const ambSize = new Float32Array(N_AMB)
  const ambPhase = new Float32Array(N_AMB)
  const cTmp = new THREE.Color()
  for (let i = 0; i < N_AMB; i++) {
    const roll = Math.random()
    // most dots are dim deep-emerald; a sprinkle of pale ones adds sparkle
    cTmp.copy(C_EMERALD_DEEP).lerp(C_EMERALD, Math.random() * 0.75)
    if (roll > 0.94) cTmp.copy(C_EMERALD_PALE)
    ambColor[i * 3] = cTmp.r
    ambColor[i * 3 + 1] = cTmp.g
    ambColor[i * 3 + 2] = cTmp.b
    ambSize[i] = 0.022 + Math.random() * 0.024
    ambPhase[i] = Math.random()
  }
  const ambGeo = new THREE.BufferGeometry()
  ambGeo.setAttribute('position', new THREE.BufferAttribute(ambPos, 3))
  ambGeo.setAttribute('aColor', new THREE.BufferAttribute(ambColor, 3))
  ambGeo.setAttribute('aSize', new THREE.BufferAttribute(ambSize, 1))
  ambGeo.setAttribute('aPhase', new THREE.BufferAttribute(ambPhase, 1))
  const ambMat = makeDotMaterial(1)
  materials.push(ambMat)
  const ambient = new THREE.Points(ambGeo, ambMat)
  spin.add(ambient)
  disposables.push(ambGeo, ambMat)

  // ── block nodes: a spiral path winding ~3 times around the globe ──
  const N_BLOCK = 40
  const blockPos: THREE.Vector3[] = []
  for (let i = 0; i < N_BLOCK; i++) {
    const t = i / (N_BLOCK - 1)
    const y = 0.9 - t * 1.8 // pole-ish to pole-ish
    const r = Math.sqrt(Math.max(0.02, 1 - y * y))
    const phi = t * Math.PI * 2 * 2.6 // ~2.6 wraps
    blockPos.push(new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r).normalize())
  }

  // ── gold hub nodes (well spread) ──
  const N_HUB = 7
  const hubPos: THREE.Vector3[] = []
  for (let i = 0; i < N_HUB; i++) {
    const idx = Math.floor(((i + 0.5) / N_HUB) * N_AMB)
    hubPos.push(new THREE.Vector3(ambPos[idx * 3], ambPos[idx * 3 + 1], ambPos[idx * 3 + 2]).normalize())
  }

  // ── bright-node point layer (blocks + hubs), with per-node flare ──
  const N_BRIGHT = N_BLOCK + N_HUB
  const brPos = new Float32Array(N_BRIGHT * 3)
  const brColor = new Float32Array(N_BRIGHT * 3)
  const brSize = new Float32Array(N_BRIGHT)
  const brPhase = new Float32Array(N_BRIGHT)
  const baseColor: THREE.Color[] = []
  const baseSize = new Float32Array(N_BRIGHT)
  const flare = new Float32Array(N_BRIGHT)
  const setNode = (i: number, p: THREE.Vector3, col: THREE.Color, size: number) => {
    brPos[i * 3] = p.x
    brPos[i * 3 + 1] = p.y
    brPos[i * 3 + 2] = p.z
    baseColor.push(col.clone())
    baseSize[i] = size
    brColor[i * 3] = col.r
    brColor[i * 3 + 1] = col.g
    brColor[i * 3 + 2] = col.b
    brSize[i] = size
    brPhase[i] = Math.random()
  }
  blockPos.forEach((p, i) => setNode(i, p, C_EMERALD, 0.075))
  hubPos.forEach((p, i) => setNode(N_BLOCK + i, p, C_GOLD, 0.095))
  const brGeo = new THREE.BufferGeometry()
  brGeo.setAttribute('position', new THREE.BufferAttribute(brPos, 3))
  const brColorAttr = new THREE.BufferAttribute(brColor, 3)
  const brSizeAttr = new THREE.BufferAttribute(brSize, 1)
  brGeo.setAttribute('aColor', brColorAttr)
  brGeo.setAttribute('aSize', brSizeAttr)
  brGeo.setAttribute('aPhase', new THREE.BufferAttribute(brPhase, 1))
  const brMat = makeDotMaterial(1)
  materials.push(brMat)
  const bright = new THREE.Points(brGeo, brMat)
  spin.add(bright)
  disposables.push(brGeo, brMat)

  // ── the chain: line segments linking consecutive block nodes ──
  const SEG = 12 // samples per link
  const N_LINK = N_BLOCK - 1
  const vertsPerLink = (SEG - 1) * 2
  const chPos = new Float32Array(N_LINK * vertsPerLink * 3)
  const chCol = new Float32Array(N_LINK * vertsPerLink * 3)
  const chT = new Float32Array(N_LINK * vertsPerLink) // 0..1 along its link
  let w = 0
  for (let l = 0; l < N_LINK; l++) {
    for (let s = 0; s < SEG - 1; s++) {
      for (const st of [s / (SEG - 1), (s + 1) / (SEG - 1)]) {
        slerpLift(blockPos[l], blockPos[l + 1], st, 0.018, tmpA)
        chPos[w * 3] = tmpA.x
        chPos[w * 3 + 1] = tmpA.y
        chPos[w * 3 + 2] = tmpA.z
        chT[w] = st
        w++
      }
    }
  }
  const chGeo = new THREE.BufferGeometry()
  chGeo.setAttribute('position', new THREE.BufferAttribute(chPos, 3))
  const chColAttr = new THREE.BufferAttribute(chCol, 3)
  chGeo.setAttribute('color', chColAttr)
  const chMat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
  const chain = new THREE.LineSegments(chGeo, chMat)
  spin.add(chain)
  disposables.push(chGeo, chMat)

  let head = 2 // link index the chain has extended to (starts a little in)

  const paintChain = () => {
    for (let l = 0; l < N_LINK; l++) {
      const dm = (((head - l) % N_LINK) + N_LINK) % N_LINK // distance behind the head, wrapped
      const glow = Math.exp(-dm * 0.5)
      const reveal = dm < 1 ? dm : 1 // the newest link draws in progressively
      const base = 0.1
      for (let v = 0; v < vertsPerLink; v++) {
        const vi = l * vertsPerLink + v
        const on = chT[vi] <= reveal ? 1 : 0
        const facing = facingOf(chPos[vi * 3], chPos[vi * 3 + 1], chPos[vi * 3 + 2])
        const fade = 0.03 + 0.97 * THREE.MathUtils.smoothstep(facing, -0.15, 0.55)
        const inten = (base + 1.2 * glow) * on * fade
        cTmp.copy(C_EMERALD_DEEP).lerp(C_EMERALD_PALE, Math.min(1, glow * 1.3))
        chCol[vi * 3] = cTmp.r * inten
        chCol[vi * 3 + 1] = cTmp.g * inten
        chCol[vi * 3 + 2] = cTmp.b * inten
      }
    }
    chColAttr.needsUpdate = true
  }

  // ── beacon rings (expanding pulses at nodes) ──
  const N_RING = 5
  const ringGeo = new THREE.RingGeometry(0.93, 1, 48)
  disposables.push(ringGeo)
  interface Ring {
    mesh: THREE.Mesh
    mat: THREE.MeshBasicMaterial
    t: number
    active: boolean
  }
  const rings: Ring[] = []
  for (let i = 0; i < N_RING; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: C_EMERALD,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    const mesh = new THREE.Mesh(ringGeo, mat)
    mesh.visible = false
    spin.add(mesh)
    rings.push({ mesh, mat, t: 0, active: false })
    disposables.push(mat)
  }
  const zAxis = new THREE.Vector3(0, 0, 1)
  const spawnRing = (p: THREE.Vector3, gold: boolean) => {
    if (facingOf(p.x, p.y, p.z) < 0.3) return // only pulse on the visible face
    const r = rings.find(x => !x.active)
    if (!r) return
    r.active = true
    r.t = 0
    r.mesh.visible = true
    r.mesh.position.copy(p).multiplyScalar(1.002)
    r.mesh.quaternion.setFromUnitVectors(zAxis, tmpA.copy(p).normalize())
    r.mat.color.copy(gold ? C_GOLD : C_EMERALD)
  }
  let ringTimer = 1.6

  // ── transaction arcs (gold light leaping between nodes, packet riding) ──
  const N_ARC = quality === 'high' ? 4 : 3
  const ARC_PTS = 42
  interface Arc {
    line: THREE.Line
    geo: THREE.BufferGeometry
    pos: Float32Array
    col: Float32Array
    colAttr: THREE.BufferAttribute
    posAttr: THREE.BufferAttribute
    packet: THREE.Mesh
    state: 'idle' | 'run' | 'fade'
    t: number
    speed: number
    fade: number
    cooldown: number
  }
  const arcs: Arc[] = []
  const packetGeo = new THREE.SphereGeometry(0.016, 10, 10)
  disposables.push(packetGeo)
  for (let i = 0; i < N_ARC; i++) {
    const pos = new Float32Array(ARC_PTS * 3)
    const col = new Float32Array(ARC_PTS * 3)
    const geo = new THREE.BufferGeometry()
    const posAttr = new THREE.BufferAttribute(pos, 3)
    const colAttr = new THREE.BufferAttribute(col, 3)
    geo.setAttribute('position', posAttr)
    geo.setAttribute('color', colAttr)
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    const line = new THREE.Line(geo, mat)
    line.visible = false
    line.frustumCulled = false
    spin.add(line)
    const pMat = new THREE.MeshBasicMaterial({
      color: C_PACKET,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    const packet = new THREE.Mesh(packetGeo, pMat)
    packet.visible = false
    spin.add(packet)
    arcs.push({
      line, geo, pos, col, colAttr, posAttr, packet,
      state: 'idle', t: 0, speed: 0.5, fade: 0,
      cooldown: 0.6 + i * 1.1, // stagger the first departures
    })
    disposables.push(geo, mat, pMat)
  }

  const pickNodePos = (out: THREE.Vector3) => {
    const r = Math.random()
    if (r < 0.35 && hubPos.length) out.copy(hubPos[Math.floor(Math.random() * hubPos.length)])
    else if (r < 0.75) out.copy(blockPos[Math.floor(Math.random() * blockPos.length)])
    else {
      const i = Math.floor(Math.random() * N_AMB)
      out.set(ambPos[i * 3], ambPos[i * 3 + 1], ambPos[i * 3 + 2]).normalize()
    }
    return out
  }

  const launchArc = (a: Arc) => {
    pickNodePos(tmpA)
    // insist on a meaningful hop (≥ ~40°)
    for (let tries = 0; tries < 8; tries++) {
      pickNodePos(tmpB)
      if (tmpA.angleTo(tmpB) > 0.7) break
    }
    const ang = tmpA.angleTo(tmpB)
    const lift = 0.1 + 0.28 * (ang / Math.PI)
    for (let j = 0; j < ARC_PTS; j++) {
      slerpLift(tmpA, tmpB, j / (ARC_PTS - 1), lift, tmpC)
      a.pos[j * 3] = tmpC.x
      a.pos[j * 3 + 1] = tmpC.y
      a.pos[j * 3 + 2] = tmpC.z
    }
    a.posAttr.needsUpdate = true
    a.state = 'run'
    a.t = 0
    a.speed = 1 / (1.5 + Math.random() * 1.1)
    a.line.visible = true
    a.packet.visible = true
  }

  const paintArc = (a: Arc) => {
    const dim = a.state === 'fade' ? 1 - a.fade : 1
    for (let j = 0; j < ARC_PTS; j++) {
      const tj = j / (ARC_PTS - 1)
      let inten = 0
      if (tj <= a.t) {
        const trail = THREE.MathUtils.smoothstep(tj, Math.max(0, a.t - 0.3), a.t)
        const facing = facingOf(a.pos[j * 3], a.pos[j * 3 + 1], a.pos[j * 3 + 2])
        const fade = 0.03 + 0.97 * THREE.MathUtils.smoothstep(facing, -0.15, 0.5)
        inten = (0.05 + 0.85 * trail * trail) * dim * fade
      }
      cTmp.copy(C_GOLD_DEEP).lerp(C_PACKET, Math.min(1, inten * 1.2))
      a.col[j * 3] = cTmp.r * inten
      a.col[j * 3 + 1] = cTmp.g * inten
      a.col[j * 3 + 2] = cTmp.b * inten
    }
    a.colAttr.needsUpdate = true
    // packet rides the sampled curve
    const f = Math.min(a.t, 1) * (ARC_PTS - 1)
    const j0 = Math.floor(f)
    const j1 = Math.min(ARC_PTS - 1, j0 + 1)
    const ft = f - j0
    a.packet.position.set(
      THREE.MathUtils.lerp(a.pos[j0 * 3], a.pos[j1 * 3], ft),
      THREE.MathUtils.lerp(a.pos[j0 * 3 + 1], a.pos[j1 * 3 + 1], ft),
      THREE.MathUtils.lerp(a.pos[j0 * 3 + 2], a.pos[j1 * 3 + 2], ft),
    )
    const pFacing = facingOf(a.packet.position.x, a.packet.position.y, a.packet.position.z)
    const pFade = 0.05 + 0.95 * THREE.MathUtils.smoothstep(pFacing, -0.15, 0.5)
    ;(a.packet.material as THREE.MeshBasicMaterial).opacity =
      (a.state === 'run' ? 1 : Math.max(0, 1 - a.fade * 2)) * pFade
  }

  // ── atmosphere: fresnel rim glow, emerald below → a whisper of gold above ──
  // The rim uses the TRUE per-fragment view vector (not a fixed +Z): with a fixed
  // axis the halo thickens on whichever side of the sphere sits away from the
  // screen center once the scroll choreography parks the globe off-axis. Kept
  // deliberately thin & dim so the dotted sphere itself reads as the silhouette.
  const atmGeo = new THREE.SphereGeometry(1.05, 48, 48)
  const atmMat = new THREE.ShaderMaterial({
    uniforms: {},
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vY;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        vY = position.y;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vY;
      void main() {
        // tight bright edge: high exponent = thin band, gain pushes the very rim past
        // the bloom threshold so the silhouette reads as a luminous line
        float rim = pow(clamp(0.78 + dot(normalize(vNormal), normalize(vView)), 0.0, 1.0), 5.5);
        vec3 emerald = vec3(0.455, 0.729, 0.584);
        vec3 gold = vec3(0.910, 0.773, 0.471);
        vec3 col = mix(emerald, gold, clamp(vY * 0.6 + 0.25, 0.0, 1.0) * 0.5);
        gl_FragColor = vec4(col * rim * 1.6, 1.0);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
  const atmosphere = new THREE.Mesh(atmGeo, atmMat)
  spin.add(atmosphere)
  disposables.push(atmGeo, atmMat)

  // ── per-frame driver ──
  let elapsedRef = 0
  const update = (dt: number, elapsed: number) => {
    elapsedRef = elapsed
    for (const m of materials) m.uniforms.uTime.value = elapsed
    refreshSpinTrig()

    // chain extends: a new block links in every ~3.5s
    const prevHead = head
    head += dt * 0.29
    if (Math.floor(head) !== Math.floor(prevHead)) {
      const minted = ((Math.floor(head) % N_LINK) + N_LINK) % N_LINK
      const nodeIdx = Math.min(minted + 1, N_BLOCK - 1)
      flare[nodeIdx] = 1 // "block mined / draw sealed" flare
      if (Math.random() < 0.5) spawnRing(blockPos[nodeIdx], false)
    }
    paintChain()

    // node flares decay; rewrite the (small) bright-node attribute buffers
    for (let i = 0; i < N_BRIGHT; i++) {
      flare[i] *= Math.exp(-2.3 * dt)
      const f = flare[i]
      brSize[i] = baseSize[i] * (1 + 1.7 * f)
      cTmp.copy(baseColor[i]).lerp(C_PACKET, Math.min(1, f) * 0.85)
      brColor[i * 3] = cTmp.r
      brColor[i * 3 + 1] = cTmp.g
      brColor[i * 3 + 2] = cTmp.b
    }
    brSizeAttr.needsUpdate = true
    brColorAttr.needsUpdate = true

    // payout beacons: a gold pulse at a hub every few seconds
    ringTimer -= dt
    if (ringTimer <= 0) {
      ringTimer = 2.4 + Math.random() * 1.8
      spawnRing(hubPos[Math.floor(Math.random() * hubPos.length)], true)
    }
    for (const r of rings) {
      if (!r.active) continue
      r.t += dt / 1.5
      if (r.t >= 1) {
        r.active = false
        r.mesh.visible = false
        continue
      }
      const s = 0.05 + r.t * 0.24
      r.mesh.scale.setScalar(s)
      r.mat.opacity = Math.pow(1 - r.t, 1.9) * 0.55
    }

    // transaction arcs
    for (const a of arcs) {
      if (a.state === 'idle') {
        a.cooldown -= dt
        if (a.cooldown <= 0) launchArc(a)
        continue
      }
      if (a.state === 'run') {
        a.t += dt * a.speed
        if (a.t >= 1) {
          a.t = 1
          a.state = 'fade'
          a.fade = 0
        }
      } else {
        a.fade += dt / 0.7
        if (a.fade >= 1) {
          a.state = 'idle'
          a.cooldown = 0.5 + Math.random() * 1.6
          a.line.visible = false
          a.packet.visible = false
          continue
        }
      }
      paintArc(a)
    }

    // the globe's own slow spin
    spin.rotation.y += dt * 0.05
  }

  // calm single-frame state for prefers-reduced-motion
  const setStatic = () => {
    for (const m of materials) m.uniforms.uTime.value = 0
    head = N_LINK * 0.75
    spin.rotation.y = 0.65
    refreshSpinTrig()
    paintChain()
    for (const a of arcs) {
      a.line.visible = false
      a.packet.visible = false
    }
  }

  const dispose = () => {
    for (const d of disposables) d.dispose()
  }

  return {
    group,
    materials,
    update,
    setStatic,
    dispose,
  }
}

// ─── starfield (world-fixed, behind the globe) ───────────────────────────────
function Stars({ quality }: { quality: Quality }) {
  const { geo, mat } = useMemo(() => {
    const n = quality === 'high' ? 850 : 420
    const pos = new Float32Array(n * 3)
    const col = new Float32Array(n * 3)
    const size = new Float32Array(n)
    const phase = new Float32Array(n)
    const c = new THREE.Color()
    const v = new THREE.Vector3()
    for (let i = 0; i < n; i++) {
      // shell starts beyond the pulled-back camera (z≈6.9) so no star sits right on
      // the lens and blows up into a giant bloomed dot
      v.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1)
        .normalize()
        .multiplyScalar(9 + Math.random() * 7)
      pos[i * 3] = v.x
      pos[i * 3 + 1] = v.y
      pos[i * 3 + 2] = v.z
      c.copy(C_EMERALD_PALE).lerp(new THREE.Color('#F6F4ED'), Math.random())
      c.multiplyScalar(0.16 + Math.random() * 0.2) // very faint
      col[i * 3] = c.r
      col[i * 3 + 1] = c.g
      col[i * 3 + 2] = c.b
      size[i] = 0.015 + Math.random() * 0.03
      phase[i] = Math.random()
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3))
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1))
    const mat = makeDotMaterial(0)
    return { geo, mat }
  }, [quality])
  const ref = useRef<THREE.Points>(null)
  const { gl } = useThree()
  useEffect(() => {
    mat.uniforms.uPixelRatio.value = gl.getPixelRatio()
    return () => {
      geo.dispose()
      mat.dispose()
    }
  }, [geo, mat, gl])
  useFrame((_, dt) => {
    mat.uniforms.uTime.value += dt
    if (ref.current) ref.current.rotation.y -= dt * 0.004
  })
  return <points ref={ref} geometry={geo} material={mat} frustumCulled={false} />
}

// ─── scroll choreography keyframes ───────────────────────────────────────────
type KfKey = 'hero' | 'side' | 'dock' | 'app' | 'cta'
interface Kf { x: number; y: number; s: number }

function keyframes(vw: number, vh: number, mobile: boolean): Record<KfKey, Kf> {
  const xm = mobile ? 0.22 : 1 // on small screens the globe stays near center
  const sm = mobile ? 0.82 : 1
  return {
    hero: { x: 0, y: -0.34 * vh, s: 1.52 * sm },
    side: { x: 0.3 * vw * xm, y: 0.08 * vh, s: 1.08 * sm },
    dock: { x: 0.29 * vw * xm, y: 0.01 * vh, s: 0.92 * sm },
    app: { x: -0.26 * vw * xm, y: 0, s: 0.97 * sm },
    cta: { x: 0, y: 0.03 * vh, s: 0.68 * sm },
  }
}

const KF_ORDER: KfKey[] = ['hero', 'side', 'dock', 'app', 'cta']

function GlobeRig({ reduced, quality }: { reduced: boolean; quality: Quality }) {
  const world = useMemo(() => buildWorld(quality), [quality])
  const rig = useRef<THREE.Group>(null)
  const { viewport, size, gl, invalidate } = useThree()
  const anchors = useRef<{ key: KfKey; top: number }[]>([])
  const pointer = useRef({ x: 0, y: 0 })
  const cur = useRef<Kf | null>(null)

  useEffect(() => {
    for (const m of world.materials) m.uniforms.uPixelRatio.value = gl.getPixelRatio()
    return () => world.dispose()
  }, [world, gl])

  // measure the sections that steer the globe (re-measure on resize/content shifts)
  useEffect(() => {
    const measure = () => {
      const els = Array.from(document.querySelectorAll<HTMLElement>('[data-globe]'))
      anchors.current = els
        .map(el => ({
          key: (el.dataset.globe || 'hero') as KfKey,
          top: el.getBoundingClientRect().top + window.scrollY,
        }))
        .filter(a => KF_ORDER.includes(a.key))
        .sort((a, b) => a.top - b.top)
      invalidate()
    }
    measure()
    const t = setTimeout(measure, 700) // after fonts/images settle
    window.addEventListener('resize', measure)
    let debounce: ReturnType<typeof setTimeout> | undefined
    const ro = new ResizeObserver(() => {
      clearTimeout(debounce)
      debounce = setTimeout(measure, 250)
    })
    ro.observe(document.body)
    return () => {
      clearTimeout(t)
      clearTimeout(debounce)
      window.removeEventListener('resize', measure)
      ro.disconnect()
    }
  }, [invalidate])

  // cursor parallax (skipped for reduced motion / touch)
  useEffect(() => {
    if (reduced) return
    const onMove = (e: MouseEvent) => {
      pointer.current.x = e.clientX / window.innerWidth - 0.5
      pointer.current.y = e.clientY / window.innerHeight - 0.5
    }
    window.addEventListener('mousemove', onMove, { passive: true })
    return () => window.removeEventListener('mousemove', onMove)
  }, [reduced])

  // reduced motion: pose a calm static frame once
  useEffect(() => {
    if (!reduced || !rig.current) return
    world.setStatic()
    const kf = keyframes(viewport.width, viewport.height, size.width < 760)
    rig.current.position.set(0, kf.hero.y * 0.4, 0)
    rig.current.scale.setScalar(1.15)
    invalidate()
  }, [reduced, world, viewport.width, viewport.height, size.width, invalidate])

  useFrame((state, delta) => {
    if (reduced || !rig.current) return
    const dt = Math.min(delta, 0.05)
    world.update(dt, state.clock.elapsedTime)

    const mobile = size.width < 760
    const KF = keyframes(viewport.width, viewport.height, mobile)
    const list = anchors.current
    let target = KF.hero
    if (list.length > 1) {
      const vh = window.innerHeight
      const s = window.scrollY
      const at = (i: number) => Math.max(0, list[i].top - vh * 0.55)
      let i = 0
      while (i < list.length - 1 && s >= at(i + 1)) i++
      const a = list[i]
      const b = list[Math.min(i + 1, list.length - 1)]
      const span = Math.max(1, at(Math.min(i + 1, list.length - 1)) - at(i))
      const t = THREE.MathUtils.smoothstep(THREE.MathUtils.clamp((s - at(i)) / span, 0, 1), 0, 1)
      const ka = KF[a.key]
      const kb = KF[b.key]
      target = {
        x: THREE.MathUtils.lerp(ka.x, kb.x, t),
        y: THREE.MathUtils.lerp(ka.y, kb.y, t),
        s: THREE.MathUtils.lerp(ka.s, kb.s, t),
      }
    }
    if (!cur.current) cur.current = { ...target }
    const c = cur.current
    c.x = THREE.MathUtils.damp(c.x, target.x, 2.4, dt)
    c.y = THREE.MathUtils.damp(c.y, target.y, 2.4, dt)
    c.s = THREE.MathUtils.damp(c.s, target.s, 2.4, dt)
    rig.current.position.set(c.x, c.y, 0)
    rig.current.scale.setScalar(c.s)
    // gentle cursor parallax
    rig.current.rotation.x = THREE.MathUtils.damp(rig.current.rotation.x, pointer.current.y * 0.14, 2.2, dt)
    rig.current.rotation.y = THREE.MathUtils.damp(rig.current.rotation.y, pointer.current.x * 0.2, 2.2, dt)
  })

  return (
    <group ref={rig}>
      <primitive object={world.group} />
    </group>
  )
}

// ─── canvas wrapper ──────────────────────────────────────────────────────────
export interface BlockchainGlobeProps {
  reduced: boolean
  onFail?: () => void
}

export default function BlockchainGlobe({ reduced, onFail }: BlockchainGlobeProps) {
  const [quality, setQuality] = useState<Quality>(() => {
    if (typeof window === 'undefined') return 'high'
    const nav = navigator as Navigator & { deviceMemory?: number }
    const weak =
      window.innerWidth < 820 ||
      (navigator.hardwareConcurrency || 8) <= 4 ||
      (nav.deviceMemory || 8) <= 4
    return weak ? 'low' : 'high'
  })
  const [hidden, setHidden] = useState(false)

  // pause the render loop entirely while the tab is hidden
  useEffect(() => {
    const fn = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', fn)
    return () => document.removeEventListener('visibilitychange', fn)
  }, [])

  return (
    <Canvas
      frameloop={reduced ? 'demand' : hidden ? 'never' : 'always'}
      dpr={quality === 'high' ? [1, 2] : [1, 1.5]}
      // Narrow fov + pulled-back camera (same framed size as fov:50 @ z:3.4): a wide
      // fov stretches a sphere into an ellipse once the scroll choreography parks it
      // off the view axis. At 26° the off-axis distortion is imperceptible (<5%).
      camera={{ fov: 26, near: 0.1, far: 60, position: [0, 0, 6.9] }}
      gl={{ antialias: false, alpha: true, powerPreference: 'high-performance' }}
      onCreated={({ gl }) => {
        gl.domElement.addEventListener('webglcontextlost', e => {
          e.preventDefault()
          onFail?.()
        })
      }}
      style={{ position: 'absolute', inset: 0 }}
      aria-hidden
    >
      <PerformanceMonitor onDecline={() => setQuality('low')}>
        <Stars quality={quality} />
        <GlobeRig reduced={reduced} quality={quality} />
        {quality === 'high' && !reduced && (
          <EffectComposer>
            <Bloom mipmapBlur intensity={1.05} luminanceThreshold={0.22} luminanceSmoothing={0.35} radius={0.75} />
          </EffectComposer>
        )}
      </PerformanceMonitor>
    </Canvas>
  )
}
