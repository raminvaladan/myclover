/**
 * MY CLOVER — the TypeScript half of the Telegram markup contract.
 *
 *   npm run telegram:markup-check
 *
 * Holds the REAL composer library — `lib/admin/telegram-markup.ts`, imported directly, not a copy — to
 * `lib/admin/telegram-markup-fixtures.json`, the same file `TelegramMarkupFixtureTests` holds
 * `TelegramText.cs` to. Same arrangement, and the same reason, as `tournament-verify-check.mjs`.
 *
 * A failure here means the composer's highlighter and the server's sanitizer disagree about what counts
 * as markup. That is worth catching mechanically because of how it would surface otherwise: an admin
 * selects a word, presses Bold, sees it turn green in the editor, publishes — and 5,432 subscribers
 * receive a post with a literal `<b>` in it. The editor would have been lying, confidently, on the one
 * surface where nothing can be unsent.
 *
 * It also checks two things the C# side cannot see:
 *   • `highlight()` never rewrites the draft — every character in, every character out, in order.
 *   • The eight tag colours clear WCAG AA on the ivory field they are painted on, tint included.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = JSON.parse(
  readFileSync(join(here, '..', 'lib', 'admin', 'telegram-markup-fixtures.json'), 'utf8'))

const m = await import(pathToFileURL(join(here, '..', 'lib', 'admin', 'telegram-markup.ts')).href)

let failures = 0
let checks = 0

function ok(condition, what, detail = '') {
  checks++
  if (condition) return
  failures++
  console.error(`  ✗ ${what}${detail ? ` — ${detail}` : ''}`)
}

const show = (s) => JSON.stringify(s.length > 60 ? `${s.slice(0, 57)}…` : s)

/* ── 1. the shared corpus ────────────────────────────────────────────────────────────────────── */

console.log(`\nTelegram markup — ${fixtures.cases.length} shared cases`)
ok(fixtures.cases.length >= 40, 'the corpus loaded', `${fixtures.cases.length} cases`)

for (const c of fixtures.cases) {
  ok(m.toHtml(c.input) === c.html, `html · ${c.why}`, `${show(c.input)} gave ${show(m.toHtml(c.input))}`)
  ok(m.visibleLength(c.input) === c.visible, `length · ${c.why}`,
    `${show(c.input)} gave ${m.visibleLength(c.input)}, corpus says ${c.visible}`)
}

/* ── 2. the editor never rewrites the draft ──────────────────────────────────────────────────── */

// The one promise the highlighter makes to an author: what you see painted is exactly what you typed.
// A tree that dropped or reordered a character would be showing a draft that is not the one being sent.
const flatten = (nodes) => nodes.map((n) =>
  n.kind === 'mark' ? n.open + flatten(n.children) + n.close : n.text).join('')

for (const c of fixtures.cases) {
  ok(flatten(m.highlight(c.input)) === c.input, `highlight is lossless · ${c.why}`, show(c.input))
}

// And every mark it paints must be one the sanitizer honoured — colouring a tag the server will post as
// plain text is the exact lie this whole file exists to prevent.
const marks = (nodes) => nodes.flatMap((n) => n.kind === 'mark' ? [n, ...marks(n.children)] : [])
for (const c of fixtures.cases) {
  const painted = marks(m.highlight(c.input))
  const honoured = m.scan(c.input).filter((t) => t.honoured && !t.isClose).length
  ok(painted.length === honoured, `paints exactly the honoured pairs · ${c.why}`,
    `${painted.length} marks vs ${honoured} honoured opens`)
}

// A control: a draft whose markup is deliberately broken must paint NO marks at all.
ok(marks(m.highlight('<b>crossed<i>over</b></i>')).length === 1,
  'control — a crossed pair paints only the one tag that survives')
ok(marks(m.highlight('<b>never closed')).length === 0,
  'control — an unclosed tag paints nothing')
ok(marks(m.highlight('<b>ok</b>')).length === 1,
  'control — a complete pair does paint')

/* ── 3. the toolbar ──────────────────────────────────────────────────────────────────────────── */

for (const tool of m.TOOLS) {
  const href = tool.needsUrl ? 'https://myclover.win' : undefined
  const wrapped = m.applyTag('one two three', 4, 7, tool.tag, href)
  ok(wrapped.text.slice(wrapped.selStart, wrapped.selEnd) === 'two',
    `${tool.label} keeps the selection on the wrapped words`, wrapped.text)
  ok(m.scan(wrapped.text).filter((t) => t.honoured).length === 2,
    `${tool.label} writes a pair the sanitizer honours`, wrapped.text)

  // Pressing the same button again is an unwrap, not a second wrapper. Both shapes a real selection
  // takes have to work: the delimiters sitting OUTSIDE the selection (what you get straight after
  // wrapping) and sitting INSIDE it (what you get by dragging across the whole thing).
  const outside = m.applyTag(wrapped.text, wrapped.selStart, wrapped.selEnd, tool.tag, href)
  ok(outside.text === 'one two three', `${tool.label} toggles off with the tags outside the selection`, outside.text)
  ok(outside.text.slice(outside.selStart, outside.selEnd) === 'two',
    `${tool.label} keeps the words selected after unwrapping`, JSON.stringify(outside))

  const openLen = wrapped.selStart - 4              // 'one ' is 4 characters
  const closeLen = tool.tag.length + 3              // </tag>
  const inside = m.applyTag(wrapped.text, wrapped.selStart - openLen, wrapped.selEnd + closeLen, tool.tag, href)
  ok(inside.text === 'one two three', `${tool.label} toggles off with the tags inside the selection`, inside.text)

  // And a control: a DIFFERENT tag must wrap rather than unwrap, or the toggle is just eating markup.
  const other = tool.tag === 'b' ? 'i' : 'b'
  const nested = m.applyTag(wrapped.text, wrapped.selStart, wrapped.selEnd, other)
  ok(m.scan(nested.text).filter((t) => t.honoured).length === 4,
    `control — ${tool.label} then ${other} nests instead of toggling`, nested.text)

  // With nothing selected the caret must land between the delimiters, ready to type.
  const empty = m.applyTag('', 0, 0, tool.tag, href)
  ok(empty.selStart === empty.selEnd, `${tool.label} leaves a caret, not a selection`)
  ok(empty.text.slice(0, empty.selStart).endsWith('>') && empty.text.slice(empty.selEnd).startsWith('</'),
    `${tool.label} parks the caret inside the pair`, `${empty.text} @${empty.selStart}`)
}

// Clear strips real markup and leaves literal text alone.
const cleared = m.clearFormatting('a <b>bold</b> b', 0, 15)
ok(cleared.text === 'a bold b', 'clear removes an honoured pair', cleared.text)
const kept = m.clearFormatting('a <b>orphan b', 0, 13)
ok(kept.text === 'a <b>orphan b', 'clear leaves unpaired tag-shaped TEXT alone', kept.text)
const caret = m.clearFormatting('a <b>bold</b> b', 7, 7)
ok(caret.text === 'a bold b', 'clear works from a caret inside the pair', caret.text)

/* ── 4. the colours, on the surface they are actually painted on ─────────────────────────────── */

// Per the app's theming rule, an accent chosen for a dark surface is invisible on the admin panel's
// ivory. These are measured against the field's own background WITH each mark's tint composited over
// it, because the tint is what the delimiters actually sit on.
const CSS = readFileSync(join(here, '..', 'app', '(admin)', 'admin', 'admin.css'), 'utf8')
const FIELD = '#F6F4ED'   // --iv, the resting field; --card (#fff) is lighter and therefore easier
const TINT = 0.12         // must match --tge-tint in admin.css

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const lum = (rgb) => { const [r, g, b] = rgb.map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const over = (fg, alpha, bg) => fg.map((c, i) => c * alpha + bg[i] * (1 - alpha))

const declared = [...CSS.matchAll(/--tge-(b|i|u|s|code|quote|spoiler|link)\s*:\s*(#[0-9A-Fa-f]{6})/g)]
ok(declared.length === 8, 'all eight tag colours are declared in admin.css', `found ${declared.length}`)

for (const [, name, colour] of declared) {
  const tinted = over(hex(colour), TINT, hex(FIELD))
  const r = ratio(hex(colour), tinted)
  ok(r >= 4.5, `--tge-${name} ${colour} is legible on its own tint`, `${r.toFixed(2)}:1`)
}

// Controls, because a contrast probe without them has been confidently wrong here before: the body ink
// must pass and the dark theme's gold — the accent this app has already been bitten by on ivory — must
// visibly fail. If the gold passes, the maths is broken, not the palette.
ok(ratio(hex('#1A1814'), hex(FIELD)) >= 4.5, 'control — the body ink passes')
ok(ratio(hex('#E8C578'), hex(FIELD)) < 4.5, 'control — the dark theme gold fails on ivory, as it must')

/* ── verdict ─────────────────────────────────────────────────────────────────────────────────── */

console.log(`\n${failures === 0 ? '✓' : '✗'} ${checks - failures}/${checks} checks passed`)
if (failures > 0) {
  console.error(
    '\nThe composer and the server disagree about Telegram markup.\n' +
    'The C# side is the authority — fix lib/admin/telegram-markup.ts, do NOT regenerate the fixtures\n' +
    'unless TelegramText.cs deliberately changed (and then run the C# tests too).')
  process.exit(1)
}
