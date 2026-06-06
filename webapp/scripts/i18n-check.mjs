#!/usr/bin/env node
// i18n key-parity & placeholder validator.
// Treats messages/en.json as the source of truth and verifies every other
// messages/*.json file: same keys, no extras, no empty values, and matching
// ICU placeholders {var} and rich-text <tags>. Exits non-zero on any problem
// so it can gate CI / pre-commit. See docs/i18n-plan.md.

import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const MESSAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'messages')
const SOURCE = 'en'

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out)
    else out[key] = v
  }
  return out
}

function tokens(s) {
  if (typeof s !== 'string') return { vars: '', tags: '' }
  const vars = [...s.matchAll(/\{\s*(\w+)/g)].map((m) => m[1]).sort()
  const tags = [...s.matchAll(/<(\w+)>/g)].map((m) => m[1]).sort()
  return { vars: vars.join(','), tags: tags.join(',') }
}

const files = readdirSync(MESSAGES_DIR).filter((f) => f.endsWith('.json'))
const source = flatten(JSON.parse(readFileSync(join(MESSAGES_DIR, `${SOURCE}.json`), 'utf8')))
const sourceKeys = Object.keys(source)

let problems = 0
for (const file of files) {
  const code = file.replace(/\.json$/, '')
  if (code === SOURCE) continue

  const data = flatten(JSON.parse(readFileSync(join(MESSAGES_DIR, file), 'utf8')))
  const keys = Object.keys(data)

  const missing = sourceKeys.filter((k) => !(k in data))
  const extra = keys.filter((k) => !(k in source))
  const empty = keys.filter((k) => data[k] === '')
  const ph = sourceKeys.filter((k) => {
    if (!(k in data)) return false
    const a = tokens(source[k])
    const b = tokens(data[k])
    return a.vars !== b.vars || a.tags !== b.tags
  })

  if (missing.length || extra.length || empty.length || ph.length) {
    problems++
    console.log(`\n✗ ${file}`)
    if (missing.length) console.log(`  missing (${missing.length}): ${missing.join(', ')}`)
    if (extra.length) console.log(`  extra (${extra.length}): ${extra.join(', ')}`)
    if (empty.length) console.log(`  empty (${empty.length}): ${empty.join(', ')}`)
    if (ph.length) console.log(`  placeholder/tag mismatch (${ph.length}): ${ph.join(', ')}`)
  } else {
    console.log(`✓ ${file} — ${keys.length} keys, in sync with ${SOURCE}.json`)
  }
}

if (problems) {
  console.error(`\n${problems} locale file(s) have issues. ✗`)
  process.exit(1)
}
console.log(`\nAll locale files in sync with ${SOURCE}.json ✓`)
