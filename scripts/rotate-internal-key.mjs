#!/usr/bin/env node
/**
 * Rotate the wallet service's internal API key across all four holders, at once.
 *
 * WHY THIS EXISTS
 * This one shared secret is the entire authorization for "move funds from any wallet to any address".
 * Four processes must agree on it or every transfer 401s, and they store it under three different names
 * in two different formats — which makes a hand-rotation a genuinely easy thing to get half-right, at
 * the exact moment being half-right is most expensive. So: one command, all four, or nothing.
 *
 *   crypto-wallet-service/.env                        INTERNAL_API_KEY           (the only reader; not config.yaml)
 *   webapp/.env.local                                 WALLET_INTERNAL_KEY
 *   backend-dotnet/src/Clover.Api/appsettings.*.json  Clover:WalletInternalKey
 *   backend-dotnet/src/Clover.Worker/appsettings.*.json  Clover:WalletInternalKey
 *
 * SAFETY
 *   • All-or-nothing: every file is staged and validated in memory first; nothing is written until all
 *     of them are ready. Any failure mid-write restores from the backups it took.
 *   • Never prints the secret — old and new are shown as sha256 prefixes only, which is enough to prove
 *     they changed and enough to prove all four now agree.
 *   • Backs up each file next to itself as <file>.bak-<timestamp> before touching it.
 *   • --check makes no changes: it just reports whether the four currently agree.
 *
 * USAGE (run it on the box, from the repo root)
 *   node scripts/rotate-internal-key.mjs --check      # report agreement, change nothing
 *   node scripts/rotate-internal-key.mjs              # rotate all four
 *   node scripts/rotate-internal-key.mjs --env Production   # pick the .NET appsettings environment
 *
 * AFTER ROTATING, restart all four together — a partial restart is a partial rotation:
 *   pm2 restart clover-wallet clover-api clover-worker clover-web
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const CHECK_ONLY = args.includes('--check')
const ENV_NAME = (() => {
  const i = args.indexOf('--env')
  return i !== -1 && args[i + 1] ? args[i + 1] : null
})()

const fp = (v) => (v ? createHash('sha256').update(v).digest('hex').slice(0, 16) : '(unset)')
const die = (msg) => {
  console.error(`\n  ✖ ${msg}\n`)
  process.exit(1)
}

/** Pick the .NET settings file that is actually in play: an explicit --env, else Production, else Development. */
function dotnetSettings(project) {
  const base = `${REPO}/backend-dotnet/src/${project}`
  const candidates = ENV_NAME
    ? [`${base}/appsettings.${ENV_NAME}.json`]
    : [`${base}/appsettings.Production.json`, `${base}/appsettings.Development.json`]
  const found = candidates.find(existsSync)
  if (!found) {
    die(`no appsettings for ${project}. Looked for:\n      ${candidates.join('\n      ')}`)
  }
  return found
}

// ── the four holders, each knowing how to read and rewrite itself ──────────────
const holders = [
  {
    label: 'wallet service (Go)',
    path: `${REPO}/crypto-wallet-service/.env`,
    read: (s) => s.match(/^INTERNAL_API_KEY=(.*)$/m)?.[1]?.trim() ?? null,
    write: (s, v) =>
      /^INTERNAL_API_KEY=.*$/m.test(s)
        ? s.replace(/^INTERNAL_API_KEY=.*$/m, `INTERNAL_API_KEY=${v}`)
        : `${s.replace(/\n*$/, '')}\nINTERNAL_API_KEY=${v}\n`,
  },
  {
    label: 'webapp (Next.js)',
    path: `${REPO}/webapp/.env.local`,
    read: (s) => s.match(/^WALLET_INTERNAL_KEY=(.*)$/m)?.[1]?.trim() ?? null,
    write: (s, v) =>
      /^WALLET_INTERNAL_KEY=.*$/m.test(s)
        ? s.replace(/^WALLET_INTERNAL_KEY=.*$/m, `WALLET_INTERNAL_KEY=${v}`)
        : `${s.replace(/\n*$/, '')}\nWALLET_INTERNAL_KEY=${v}\n`,
  },
  ...['Clover.Api', 'Clover.Worker'].map((project) => ({
    label: `${project} (.NET)`,
    get path() {
      return dotnetSettings(project)
    },
    read: (s) => JSON.parse(s)?.Clover?.WalletInternalKey ?? null,
    write: (s, v) => {
      const j = JSON.parse(s)
      j.Clover ??= {}
      j.Clover.WalletInternalKey = v
      // 2-space JSON with a trailing newline — matches the files already in the repo.
      return JSON.stringify(j, null, 2) + '\n'
    },
  })),
]

// ── 1. read what is there now ─────────────────────────────────────────────────
console.log(`\n  Internal API key — the credential that authorizes every fund transfer.\n`)

const state = holders.map((h) => {
  const path = h.path
  if (!existsSync(path)) die(`missing: ${path.replace(REPO, '.')}\n    Every holder must exist before rotating — a missing one means a half-rotation.`)
  const source = readFileSync(path, 'utf8')
  let current
  try {
    current = h.read(source)
  } catch (e) {
    die(`could not parse ${path.replace(REPO, '.')}: ${e.message}`)
  }
  return { ...h, path, source, current }
})

const pad = Math.max(...state.map((s) => s.label.length))
for (const s of state) {
  console.log(`    ${s.label.padEnd(pad)}  sha256 ${fp(s.current)}  ${s.path.replace(REPO, '.')}`)
}

const distinct = new Set(state.map((s) => s.current ?? '(unset)'))
const agree = distinct.size === 1 && !distinct.has('(unset)')
console.log(
  `\n  ${agree ? '✔ all four agree' : '✖ they do NOT all agree — transfers are 401ing, or will after the next restart'}`
)

// A courtesy check, not a security control: the value published in the repo's first commit.
const LEAKED = 'lottery-internal-secret-2026'
if (state.some((s) => s.current === LEAKED)) {
  console.log(`  ⚠ the current value is the one published in git history (commit e08999e) — rotate it.`)
}

if (CHECK_ONLY) {
  console.log(`\n  --check: nothing written.\n`)
  process.exit(agree ? 0 : 1)
}

// ── 2. stage every rewrite in memory before touching disk ─────────────────────
const next = randomBytes(32).toString('hex')
const staged = state.map((s) => {
  const updated = s.write(s.source, next)
  // Prove the rewrite round-trips before it is allowed anywhere near the file.
  let back
  try {
    back = s.read(updated)
  } catch (e) {
    die(`rewriting ${s.path.replace(REPO, '.')} produced something unreadable: ${e.message}`)
  }
  if (back !== next) die(`rewrite of ${s.path.replace(REPO, '.')} did not round-trip — refusing to write anything`)
  return { ...s, updated }
})

// ── 3. back up, then write; restore everything if any write fails ─────────────
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const backups = []
try {
  for (const s of staged) {
    const bak = `${s.path}.bak-${stamp}`
    copyFileSync(s.path, bak)
    backups.push({ path: s.path, bak })
  }
  for (const s of staged) writeFileSync(s.path, s.updated)
} catch (e) {
  console.error(`\n  ✖ write failed: ${e.message}\n  restoring backups…`)
  for (const b of backups) {
    try {
      copyFileSync(b.bak, b.path)
    } catch {
      console.error(`    ! could not restore ${b.path} — its backup is ${b.bak}`)
    }
  }
  die('rotation aborted, files restored')
}

// ── 4. re-read from disk and prove the four now agree ─────────────────────────
const after = staged.map((s) => s.read(readFileSync(s.path, 'utf8')))
if (new Set(after).size !== 1 || after[0] !== next) {
  die('post-write verification failed — the files do NOT agree. Restore from the .bak- files above.')
}

console.log(`\n  ✔ rotated. all four now hold sha256 ${fp(next)}`)
console.log(`    backups: <file>.bak-${stamp}`)
console.log(`\n  Restart all four together — a partial restart is a partial rotation:`)
console.log(`    pm2 restart clover-wallet clover-api clover-worker clover-web`)
console.log(`\n  Then confirm:  node scripts/rotate-internal-key.mjs --check\n`)
