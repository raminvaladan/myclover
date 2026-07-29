/**
 * Games Phase 7 — run the ADMIN DATA LAYER for real, against a live database.
 *
 * Not a unit test and not a mock: it imports `lib/admin/games.ts` itself and calls every reader the
 * panel calls, so the select lists, the PostgREST embed, the RPC and all the mapping code are executed
 * exactly as a page would execute them. A query the schema refuses shows up here as a thrown error
 * rather than as a blank admin screen after a deploy.
 *
 * Point it at production by exporting NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY first; the
 * default `.env.local` on a dev machine may point at a different project entirely, which is exactly the
 * trap this script exists to catch. Read-only — it calls no writer.
 *
 *   node --experimental-strip-types scripts/games-admin-probe.mjs
 */
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

// Minimal resolver so the real module graph loads outside Next's bundler: `@/…` maps to the webapp
// root, and TypeScript's extensionless imports get their `.ts` back (Node insists on the extension,
// the bundler does not).
const ROOT = pathToFileURL(path.resolve(import.meta.dirname, '..')).href + '/'
register(
  'data:text/javascript,' +
  encodeURIComponent(`
    const ROOT = ${JSON.stringify(ROOT)}
    export async function resolve(specifier, context, next) {
      const s = specifier.startsWith('@/') ? ROOT + specifier.slice(2) : specifier
      const bare = !s.startsWith('.') && !s.startsWith('file:') && !s.startsWith('/')
      if (bare || /\\.[a-z]+$/i.test(s)) return next(s, context)
      try { return await next(s, context) } catch { return next(s + '.ts', context) }
    }
  `),
  import.meta.url,
)

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
if (!url || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first.')
  process.exit(2)
}

const games = await import('../lib/admin/games.ts')

let failures = 0
async function step(label, fn) {
  try {
    const out = await fn()
    console.log(`  ok   ${label} — ${out}`)
  } catch (e) {
    failures++
    console.log(`  FAIL ${label} — ${e?.message || e}`)
  }
}

console.log(`\nGames admin data layer, against ${url}\n`)

let firstMatchId = null

await step('getGamesOverview', async () => {
  const o = await games.getGamesOverview()
  const g = o.games.map((x) => `${x.slug}=${x.status}`).join(', ') || 'no games'
  // Match play Phase 10: the lengths and the cube go through `matchLengthsOf`, which is a THIRD
  // implementation of an allow-list that also exists in C# and in SQL. Printing what it made of the
  // live blob is how a drift between the three shows up here rather than in the lobby.
  const m = `match to ${o.settings.matchLengths.join('/')} · cube ${o.settings.cubeEnabled ? 'ON' : 'off'}`
  return `section ${o.settings.enabled ? 'ON' : 'OFF'} · clock ${o.settings.clock.perMoveSeconds}s+${o.settings.clock.reserveSeconds}s · ${m} · ${g} · escrow ${o.readiness.escrowWallet ? 'ready' : 'MISSING'} · ${o.readiness.disputes} disputed · ${o.readiness.ledgerProblems} unbalanced`
})

for (const filter of ['live', 'disputed', 'open', 'recent', 'all']) {
  await step(`listGameMatches(${filter})`, async () => {
    const p = await games.listGameMatches({ filter })
    if (!firstMatchId && p.rows.length) firstMatchId = p.rows[0].id
    return `${p.rows.length} rows of ${p.total} · counts live=${p.counts.live} disputed=${p.counts.disputed} open=${p.counts.open}`
  })
}

// A non-uuid must not reach Postgres as one — it would be a 400 and a blanked page.
await step('listGameMatches(search="not-a-uuid")', async () => {
  const p = await games.listGameMatches({ filter: 'all', search: 'not-a-uuid' })
  return `${p.rows.length} rows (no crash)`
})

await step('getGameMatch(unknown id)', async () => {
  const d = await games.getGameMatch('00000000-0000-0000-0000-000000000000')
  if (d !== null) throw new Error('an unknown id should resolve to null')
  return 'null, as it should be'
})

if (firstMatchId) {
  await step(`getGameMatch(${firstMatchId.slice(0, 8)})`, async () => {
    const d = await games.getGameMatch(firstMatchId)
    return `${d.moves.length} plies · ${d.ledger.length} ledger rows · ${d.money.balanced ? 'balanced' : 'OUT OF BALANCE'} · board ${d.canonical ? 'drawable' : 'none'}`
  })
} else {
  console.log('  --   getGameMatch(real match) — skipped: no matches exist yet')
}

await step('getGamesFinance', async () => {
  const f = await games.getGamesFinance()
  return `held ${games.sunToTrx(f.outstandingHoldsSun)} TRX · rake ${games.sunToTrx(f.rakeAllTimeSun)} TRX · ${f.problems.length} problems · ${f.rakeSeries.length}-day series · escrow ${f.escrow ? 'ready' : 'MISSING'}`
})

await step('getGamesMetrics', async () => {
  const m = await games.getGamesMetrics()
  return `${m.totals.matches} matches · ${m.totals.players} players · ${m.matchesSeries.length}-day series · ${m.abusers.length} on the abuse list`
})

// The probe must be able to fail. Without this, "everything passed" could mean "nothing was measured".
await step('MUTATION — a bogus table must throw', async () => {
  const { createAdminClient } = await import('../lib/supabase/admin.ts')
  const { error } = await createAdminClient().from('game_matches_typo').select('id').limit(1)
  if (!error) throw new Error('a nonexistent table was accepted — this probe proves nothing')
  return `rejected as expected (${error.code})`
})

console.log(failures === 0 ? '\n✓ every admin read works against this database\n' : `\n✗ ${failures} failed\n`)
process.exit(failures === 0 ? 0 : 1)
