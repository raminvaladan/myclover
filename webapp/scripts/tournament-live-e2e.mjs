/**
 * MY CLOVER — end-to-end check of the tournament verify endpoint against the REAL browser verifier.
 * Tournaments Phase 2.
 *
 *   npm run tournament:live-e2e            # 8-player field
 *   npm run tournament:live-e2e -- http://127.0.0.1:5080 5   # 5 players → 3 byes
 *
 * The cross-language check (`tournament:verify-check`) proves the two implementations derive the same
 * bracket. The contract tests prove the C# does. Neither proves the thing in between: that the JSON
 * the API actually serves has the KEYS the browser verifier reads. A renamed field there fails
 * silently — the page would render "does not check out" over an honest draw, which is the single
 * worst failure this feature has.
 *
 * So this script drives the real path: it writes a real drawn tournament into the database, asks the
 * deployed endpoint for its proof, runs `verifyTournamentDraw` on exactly that response, and deletes
 * everything afterwards.
 *
 * Reads the DB through `psql` on the box (the stack is self-hosted), so it is a deploy-time check
 * rather than part of the build. Nothing it writes survives it.
 */

import { execFileSync } from 'node:child_process'

const v = await import('../lib/games/tournament-verify.ts')

const API = process.argv[2] || 'http://127.0.0.1:5080'
const SSH = ['-i', `${process.env.HOME}/.ssh/clover_server`, 'root@54.37.99.20']
const TITLE = '__p2_e2e_probe__'
/** Field size, so the bye path can be exercised too: 5 users in an 8 bracket is 3 byes. */
const FIELD_SIZE = Number(process.argv[3] || 8)

/**
 * The SQL is flattened to ONE line before quoting. `JSON.stringify` turns a real newline into the
 * two characters `\` and `n`, which arrive at psql as a literal backslash and produce
 * `syntax error at or near "\"` — the statement never runs and the failure looks like a schema
 * problem rather than a quoting one.
 */
const psql = (sql) => {
  const out = execFileSync('ssh', [...SSH,
    `docker exec -i supabase-db psql -U postgres -d postgres -t -A -c ${JSON.stringify(sql.replace(/\s+/g, ' ').trim())}`],
    { encoding: 'utf8' }).trim()
  // 🩸 Take the FIRST line only. `psql -t -A` still prints the command tag after the rows, so an
  // `INSERT … RETURNING id` comes back as "<uuid>\nINSERT 0 1" — and the whole thing then gets cast
  // to uuid on the next statement and fails with an error that looks like a corrupt id.
  return out.split('\n')[0].trim()
}

/** The deployed API, reached from the box itself — it binds 127.0.0.1 and is not public. */
const curlOnBox = (url) =>
  execFileSync('ssh', [...SSH, `curl -s ${JSON.stringify(url)}`], { encoding: 'utf8' }).trim()

let failures = 0
let checks = 0
const ok = (cond, what, detail = '') => {
  checks++
  if (cond) { console.log(`  ✓ ${what}`); return }
  failures++
  console.error(`  ✗ ${what}${detail ? ` — ${detail}` : ''}`)
}

const cleanup = () => {
  psql(`delete from public.game_tournament_matches m using public.game_tournaments t
          where t.id = m.tournament_id and t.title = '${TITLE}';
        delete from public.game_tournament_entries e using public.game_tournaments t
          where t.id = e.tournament_id and t.title = '${TITLE}';
        delete from public.game_tournaments where title = '${TITLE}';`)
}

try {
  cleanup()   // in case a previous run died mid-way

  /* ── 1. a real tournament, with real users ── */
  const creator = psql(`select id::text from public.users order by created_at limit 1`)
  const field = psql(
    `select string_agg(id::text, ',') from (
       select id from public.users where id <> '${creator}'::uuid order by created_at limit ${FIELD_SIZE}) x`
  ).split(',').filter(Boolean)

  ok(field.length >= 4, `${field.length} real users available for the field`)
  if (field.length < 4) throw new Error('not enough users on this box')

  const tid = psql(`
    insert into public.game_tournaments
      (game_id, creator_id, title, tournament_type, status, buy_in_sun, prize_split,
       creator_fee_bps, rake_bps, capacity, min_players, match_lengths,
       registration_opens_at, registration_closes_at, starts_at)
    select g.id, '${creator}'::uuid, '${TITLE}', 'live', 'registration', 0,
           '[{"place":1,"bps":10000}]'::jsonb, 0, 0, 16, 4, '{"default":1}'::jsonb,
           now(), now() + interval '2 hours', now() + interval '2 hours'
      from public.games g where g.slug = 'backgammon'
    returning id::text`)

  for (const u of field) {
    psql(`insert into public.game_tournament_entries
            (tournament_id, user_id, status, buy_in_sun, confirmed_at)
          values ('${tid}'::uuid, '${u}'::uuid, 'confirmed', 0, now())`)
  }

  /* ── 2. seal + draw, using the SAME derivation the server uses ── */
  const serverSeed = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  const blockHash = '0000000002faf080a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718'
  const commitHex = await v.commit(serverSeed)
  const sorted = field.map((u) => u.toLowerCase()).sort()
  const eh = await v.entriesHash(tid, sorted)
  const master = await v.masterSeed(tid, serverSeed, blockHash, eh)
  const order = await v.seedField(master, sorted)
  const size = v.bracketSizeFor(order.length)
  const pairings = v.firstRound(order, size)

  psql(`update public.game_tournaments set
          status='running', fairness_version=${v.TOURNAMENT_DRAW_VERSION},
          draw_commitment='${commitHex}', server_seed='${serverSeed}', entries_hash='${eh}',
          master_seed='${master}', beacon_network='tron_nile', beacon_block_height=50000000,
          beacon_block_hash='${blockHash}', bracket_size=${size}, drawn_at=now()
        where id='${tid}'::uuid`)

  order.forEach((u, i) => {
    psql(`update public.game_tournament_entries set seed=${i + 1}
           where tournament_id='${tid}'::uuid and user_id='${u}'::uuid`)
  })

  for (const p of pairings) {
    psql(`insert into public.game_tournament_matches
            (tournament_id, round, slot, player_a, player_b, winner, match_to, status, finished_at)
          values ('${tid}'::uuid, 1, ${p.slot},
                  ${p.playerA ? `'${p.playerA}'::uuid` : 'null'},
                  ${p.playerB ? `'${p.playerB}'::uuid` : 'null'},
                  ${p.isBye ? `'${p.playerA}'::uuid` : 'null'},
                  1, '${p.isBye ? 'bye' : 'pending'}',
                  ${p.isBye ? 'now()' : 'null'})`)
  }

  ok(true, `drew ${order.length} entrants into a ${size} bracket (${pairings.filter((p) => p.isBye).length} byes)`)

  /* ── 3. 🎯 the real endpoint, read by the real verifier ── */
  // Fetched with curl ON THE BOX rather than through an SSH tunnel: the tunnel dropped the response
  // mid-body (ECONNRESET) from this connection, and a flaky transport would read as a flaky API.
  const raw = curlOnBox(`${API}/api/v1/games/tournaments/${tid}/verify`)
  ok(raw.startsWith('{'), 'GET /games/tournaments/{id}/verify returned JSON', raw.slice(0, 120))
  const proof = JSON.parse(raw)

  // The key names are the whole point of this script. Check them explicitly before the verdict, so a
  // rename reports as "the payload is missing X" rather than as "the draw does not check out".
  for (const key of ['tournament_id', 'draw_commitment', 'server_seed', 'master_seed', 'entries_hash',
    'beacon_block_hash', 'bracket_size', 'entrants', 'first_round', 'drawn_at']) {
    ok(proof[key] !== undefined, `the payload carries \`${key}\``)
  }
  ok(Array.isArray(proof.entrants) && proof.entrants.length === field.length,
    `entrants[] has ${field.length} rows`, `got ${proof.entrants?.length}`)
  ok(proof.entrants?.every((e) => typeof e.user_id === 'string' && typeof e.seed === 'number'),
    'every entrant has a user_id and a numeric seed')
  ok(proof.first_round?.every((m) => 'player_a' in m && 'player_b' in m),
    'every first_round row has player_a / player_b')

  const verdict = await v.verifyTournamentDraw(proof)
  ok(verdict.ok, '🎯 the REAL payload verifies GREEN in the browser verifier',
    verdict.checks.filter((c) => !c.ok).map((c) => `${c.key}: ${c.detail}`).join(' | '))

  /* ── 4. the seed reveal gate, on the live endpoint ── */
  psql(`update public.game_tournaments set status='drawing', drawn_at=null where id='${tid}'::uuid`)
  const sealed = JSON.parse(curlOnBox(`${API}/api/v1/games/tournaments/${tid}/verify`))
  ok(sealed.server_seed === null || sealed.server_seed === undefined,
    '🚨 a SEALED tournament does not publish its seed', `got ${JSON.stringify(sealed.server_seed)}`)
  ok(!!sealed.draw_commitment, '...but the commitment is public before the draw')
} finally {
  cleanup()
  const left = psql(`select count(*) from public.game_tournaments where title = '${TITLE}'`)
  ok(left === '0', 'the probe left nothing behind', `${left} rows remain`)
}

console.log(`\n${failures === 0 ? '✓' : '✗'} ${checks - failures}/${checks} checks passed`)
process.exit(failures === 0 ? 0 : 1)
