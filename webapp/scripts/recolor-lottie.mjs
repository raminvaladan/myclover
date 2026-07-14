/**
 * Recolour Lottie assets in place, from their stock palette to the MY CLOVER
 * palette (ivory / forest green / gold). Idempotent: the maps are keyed on the
 * SOURCE hex, so a second run finds nothing to change.
 *
 * Two kinds of colour live inside a .json Lottie:
 *   1. shape colours — every `fl` (fill) and `st` (stroke) carries `c.k` as an
 *      [r,g,b] or [r,g,b,a] array of 0..1 floats. Remapped by exact hex match.
 *   2. embedded raster — an `assets[]` entry whose `p` is a `data:image/png`
 *      URI. wallet_glass.json paints its card that way, so a shape-only remap
 *      would leave a blue rectangle inside a green wallet. Those pixels get an
 *      HSL hue-set (hue → brand green, saturation damped, lightness + alpha
 *      untouched) so the gradient and soft edges survive.
 *
 * Run:  node scripts/recolor-lottie.mjs [--check]
 *       --check exits non-zero if any file WOULD change (CI guard).
 */
import fs from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LOTTIE_DIR = path.join(HERE, '..', 'public', 'lottie')
const CHECK = process.argv.includes('--check')

// ── the brand palette (mirrors app/globals.css) ────────────────────────────
const ACCENT = '#1C3F2A' // --accent        deep forest
const ACCENT_HOVER = '#2E6B50' // --accent-hover  mid forest
const GOLD_LITE = '#E8C578' // --gold-lite
const BRAND_GREEN_HUE = 152 // hue of #2E6B50, used for the raster remap
const RASTER_SAT_SCALE = 0.55 // damp the stock neon so it sits with the ivory UI
const RASTER_LIGHT_SCALE = 0.82 // pull the glow out of mint and into forest

/**
 * Each map preserves the source colour's ROLE and its light→dark ordering, so
 * the illustration's internal contrast survives the swap.
 */
const FILES = {
  // purple speech bubbles → forest bubbles. White dots stay white.
  'comments.json': {
    '#6212ca': ACCENT_HOVER, // main bubble
    '#4e03af': ACCENT, //     bubble tail / overlap (darkest)
    '#dcc7f7': '#CFE3D8', //  small bubble (lightest)
    '#d1b4f7': '#B4D3C2', //  small bubble shade
  },
  // blue wallet → forest wallet, with the clasp dot picked out in brand gold.
  'wallet_glass.json': {
    '#0077ff': ACCENT_HOVER, // wallet flap
    '#80bcff': '#8FC4A9', //   wallet body (lighter)
    '#ffffff': GOLD_LITE, //   clasp dot
  },
  // navy line-art receipt + cool greys → forest line-art + warm green-greys.
  'no_transactions.json': {
    '#282e42': ACCENT, //     line art
    '#dee6ec': '#DCE7E0',
    '#f0f0f0': '#F3F1EA',
    '#eef2f4': '#EDF2EE',
    '#d9d9d9': '#CDD8D1',
  },
  // near-white line chart (invisible on the white card) → readable forest green.
  // Muted rather than full --accent: this is a quiet empty state, not a data mark.
  'bar_chart_loader.json': {
    '#dedede': '#5E9179',
  },
  // stock purple customer-support illustration → brand green. The dominant
  // violet becomes mid-forest (matches the emerald empty-state halo), the black
  // line art becomes deep forest; white highlights stay white.
  'customer_support.json': {
    '#5e29fa': ACCENT_HOVER, // headset / chat accent (dominant) → mid forest
    '#000000': ACCENT, //      line art → deep forest
  },
}

// ── colour helpers ─────────────────────────────────────────────────────────
const toHex = (arr) =>
  '#' + arr.slice(0, 3).map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')
const fromHex = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)

/** Walk every fill/stroke colour node and apply `map` (keyed by lowercase hex). */
function remapShapes(node, map, stats) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) return node.forEach((n) => remapShapes(n, map, stats))
  if ((node.ty === 'fl' || node.ty === 'st') && node.c && Array.isArray(node.c.k)) {
    const k = node.c.k
    // guard: animated colours store keyframe objects, not a flat rgba array
    if (k.every((x) => typeof x === 'number') && k.length >= 3) {
      const target = map[toHex(k).toLowerCase()]
      if (target) {
        const [r, g, b] = fromHex(target)
        node.c.k = k.length === 4 ? [r, g, b, k[3]] : [r, g, b]
        stats.shapes++
      }
    }
  }
  for (const v of Object.values(node)) remapShapes(v, map, stats)
}

// rgb 0..255 → hsl, and back. Standard formulas; h in degrees.
function rgbToHsl(r, g, b) {
  ;(r /= 255), (g /= 255), (b /= 255)
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return [0, 0, l]
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60
  else if (max === g) h = ((b - r) / d + 2) * 60
  else h = ((r - g) / d + 4) * 60
  return [h, s, l]
}
function hslToRgb(h, s, l) {
  if (s === 0) return [l * 255, l * 255, l * 255]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t) => {
    // wrap into [0,360) FIRST, then normalise — a bare `(t % 360) + 360` leaves
    // every positive hue above 1.0, which silently collapses all three channels
    // onto `p` and turns the whole raster grey.
    t = ((((t % 360) + 360) % 360)) / 360
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [f(h + 120) * 255, f(h) * 255, f(h - 120) * 255]
}

/**
 * Hue-set every non-grey pixel of an embedded PNG to the brand hue. Grey and
 * fully transparent pixels are left alone, so soft edges and shadows survive.
 * Returns null when the raster already sits on the brand hue (idempotency).
 */
async function remapRaster(dataUri) {
  const [header, b64] = String(dataUri).split(',')
  if (!header?.startsWith('data:image/png')) return null
  const input = Buffer.from(b64, 'base64')
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })

  let touched = 0
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue // fully transparent — nothing to recolour
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2])
    if (s < 0.05) continue // grey/white — leave as is
    if (Math.abs(h - BRAND_GREEN_HUE) < 1) continue // already brand hue
    const [r, g, b] = hslToRgb(BRAND_GREEN_HUE, Math.min(1, s * RASTER_SAT_SCALE), l * RASTER_LIGHT_SCALE)
    data[i] = Math.round(r)
    data[i + 1] = Math.round(g)
    data[i + 2] = Math.round(b)
    touched++
  }
  if (touched === 0) return null

  const out = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer()
  return { uri: `data:image/png;base64,${out.toString('base64')}`, touched }
}

// ── self-test ──────────────────────────────────────────────────────────────
// The HSL round trip is the one place a silent bug can grey out an entire
// raster without throwing, so it gets asserted before any file is touched.
{
  const back = (r, g, b) => {
    const [h, s, l] = rgbToHsl(r, g, b)
    return hslToRgb(h, s, l).map(Math.round)
  }
  const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) <= 1)
  for (const rgb of [[1, 120, 255], [46, 107, 80], [255, 0, 0], [0, 255, 0], [0, 0, 255], [128, 128, 128]]) {
    if (!near(back(...rgb), rgb)) {
      console.error(`  HSL round trip broken for rgb(${rgb}) → rgb(${back(...rgb)})`)
      process.exit(1)
    }
  }
  // a hue-set must actually land on the requested hue (the grey-out regression)
  const [gh] = rgbToHsl(...hslToRgb(BRAND_GREEN_HUE, 0.55, 0.41).map(Math.round))
  if (Math.abs(gh - BRAND_GREEN_HUE) > 2) {
    console.error(`  hue-set landed on ${gh.toFixed(1)}°, expected ${BRAND_GREEN_HUE}°`)
    process.exit(1)
  }
}

// ── main ───────────────────────────────────────────────────────────────────
let changed = 0
for (const [file, map] of Object.entries(FILES)) {
  const abs = path.join(LOTTIE_DIR, file)
  if (!fs.existsSync(abs)) {
    console.error(`  MISSING ${file}`)
    process.exitCode = 1
    continue
  }
  const json = JSON.parse(fs.readFileSync(abs, 'utf8'))
  const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]))
  const stats = { shapes: 0, raster: 0 }

  remapShapes(json.layers, lower, stats)
  remapShapes(json.assets, lower, stats)

  for (const asset of json.assets ?? []) {
    if (typeof asset.p === 'string' && asset.p.startsWith('data:image/png')) {
      const res = await remapRaster(asset.p)
      if (res) {
        asset.p = res.uri
        stats.raster += res.touched
      }
    }
  }

  const dirty = stats.shapes > 0 || stats.raster > 0
  if (dirty) changed++
  const note = dirty ? `${stats.shapes} shape colour(s), ${stats.raster} raster px` : 'already brand — no change'
  console.log(`  ${dirty ? '~' : '='} ${file.padEnd(24)} ${note}`)

  if (dirty && !CHECK) fs.writeFileSync(abs, JSON.stringify(json))
}

if (CHECK && changed > 0) {
  console.error(`\n${changed} file(s) would change — run without --check to apply.`)
  process.exit(1)
}
console.log(changed ? `\nRecoloured ${changed} file(s).` : '\nNothing to do — all assets already on brand.')
