#!/usr/bin/env node
/**
 * Deep-merge translation fragments into messages/<locale>.json.
 *
 * Written for the Games Phase 9 locale pass, but deliberately general: every phase that adds a
 * namespace has so far edited 22 files by hand, and hand-editing 22 JSON files is how a locale ends up
 * with a stray comma at 2am. Give it a directory of `<locale>.json` fragments and it merges each one
 * into the matching message file, leaving every key already there untouched.
 *
 *   node scripts/i18n-merge.mjs <fragments-dir>
 *
 * Existing values WIN by default — a fragment cannot silently overwrite a translation somebody has
 * already reviewed. Pass --overwrite when that is actually what you mean.
 *
 * It never writes `en.json`: English is the source of truth that `i18n-check.mjs` compares against, so
 * it is edited by hand, on purpose. Run `npm run i18n:check` after this; that is the gate, not this.
 */

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MESSAGES = join(ROOT, 'messages')

const args = process.argv.slice(2)
const overwrite = args.includes('--overwrite')
const dir = args.find((a) => !a.startsWith('--'))

if (!dir) {
  console.error('usage: node scripts/i18n-merge.mjs <fragments-dir> [--overwrite]')
  process.exit(1)
}
if (!existsSync(dir)) {
  console.error(`no such directory: ${dir}`)
  process.exit(1)
}

/** Recursive merge. Objects descend; anything else is a leaf and obeys the overwrite rule. */
function merge(target, source, path, report) {
  for (const [k, v] of Object.entries(source)) {
    const here = path ? `${path}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {}
      merge(target[k], v, here, report)
    } else if (!(k in target) || overwrite) {
      if (k in target) report.replaced.push(here)
      else report.added.push(here)
      target[k] = v
    } else {
      report.kept.push(here)
    }
  }
  return target
}

let files = 0
let added = 0
let kept = 0
let replaced = 0

for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const locale = file.replace(/\.json$/, '')
  if (locale === 'en') {
    console.log('· en.json skipped — the source of truth is edited by hand')
    continue
  }

  const targetPath = join(MESSAGES, file)
  if (!existsSync(targetPath)) {
    console.error(`✗ ${file}: no such locale in messages/`)
    process.exitCode = 1
    continue
  }

  const fragment = JSON.parse(readFileSync(join(dir, file), 'utf8'))
  const target = JSON.parse(readFileSync(targetPath, 'utf8'))
  const report = { added: [], kept: [], replaced: [] }

  merge(target, fragment, '', report)

  // Two-space indent + trailing newline: what every other messages file already uses, so the diff is
  // the keys that changed and not the whole file.
  writeFileSync(targetPath, `${JSON.stringify(target, null, 2)}\n`, 'utf8')

  files++
  added += report.added.length
  kept += report.kept.length
  replaced += report.replaced.length
  console.log(
    `✓ ${file}: +${report.added.length}` +
      (report.replaced.length ? ` ~${report.replaced.length}` : '') +
      (report.kept.length ? ` (kept ${report.kept.length})` : ''),
  )
}

console.log(`\n${files} files · ${added} added · ${replaced} replaced · ${kept} kept`)
