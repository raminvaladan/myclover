'use client'

import { useEffect, useState } from 'react'
import {
  verifyTournamentDraw, seedingOrder,
  type TournamentDrawProof, type TournamentVerdict,
} from '@/lib/games/tournament-verify'
import '../../game/[id]/verify-game.css'

/**
 * The tournament draw verifier. Tournaments Phase 2.
 *
 * <b>Everything below is recomputed in the reader's own browser</b> by
 * `lib/games/tournament-verify.ts`. The server is asked for the published record — the commitment,
 * the field, the anchor block, the revealed seed — and for nothing else; every conclusion on this
 * page is arithmetic this page did itself. That is the difference between a verifier and a
 * dashboard, and it is the only reason the page is worth having.
 *
 * It reuses `verify-game.css` rather than bringing its own. The two pages are the same object —
 * "here is a claim, here is the arithmetic, here is whether it holds" — and a second stylesheet
 * would be a second place for that shared look to drift. Class names are therefore the ones that
 * file actually defines (`vg-shell`, `vg-panel`, `vg-check pass|fail`, `vg-field`), not invented ones.
 */
export default function TournamentVerifyClient({ id }: { id: string }) {
  const [proof, setProof] = useState<TournamentDrawProof | null>(null)
  const [verdict, setVerdict] = useState<TournamentVerdict | null>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading')

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
        const res = await fetch(`${api}/api/v1/games/tournaments/${id}/verify`, { cache: 'no-store' })
        if (!res.ok) { if (alive) setPhase('missing'); return }

        const doc = (await res.json()) as TournamentDrawProof
        const report = await verifyTournamentDraw(doc)
        if (!alive) return
        setProof(doc)
        setVerdict(report)
        setPhase('ready')
      } catch {
        if (alive) setPhase('error')
      }
    })()
    return () => { alive = false }
  }, [id])

  if (phase === 'loading') {
    return <Shell><p className="vg-muted">Recomputing this draw in your browser…</p></Shell>
  }

  if (phase === 'missing') {
    return (
      <Shell>
        <h1 className="vg-title">Nothing to verify</h1>
        <p className="vg-muted">
          There is no published draw at this address. A tournament becomes verifiable once it has been
          sealed — before that there is nothing to check, and while registration is still open there is
          deliberately nothing to reveal.
        </p>
      </Shell>
    )
  }

  if (phase === 'error' || !proof || !verdict) {
    return (
      <Shell>
        <h1 className="vg-title">Could not load the record</h1>
        <p className="vg-muted">The tournament record could not be fetched. Try again in a moment.</p>
      </Shell>
    )
  }

  const drawn = !!proof.drawn_at
  const byes = verdict.recomputed?.filter((p) => p.isBye).length ?? 0

  return (
    <Shell>
      <div className={`vg-verdict ${verdict.ok ? 'ok' : 'bad'}`}>
        <div className="vg-verdict-mark" aria-hidden="true">{verdict.ok ? '✓' : drawn ? '✕' : '⋯'}</div>
        <div>
          <h1 className="vg-title">
            {verdict.ok
              ? 'This draw checks out'
              : drawn ? 'This draw does NOT check out' : 'This draw has not run yet'}
          </h1>
          <p className="vg-muted">
            {verdict.ok
              ? 'Every pairing below was recomputed here, in your browser, from the published seed and the chain block the draw was anchored to.'
              : drawn
                ? 'Something in the published record does not reconcile. The failing check is listed below — read it before drawing a conclusion.'
                : 'The commitment has been published but the seed is still sealed. Come back once the bracket is drawn.'}
          </p>
        </div>
      </div>

      <section className="vg-players">
        <span><strong>{proof.title}</strong></span>
        <span className="vg-chip">{proof.status}</span>
        {proof.bracket_size ? <span className="vg-chip">{proof.bracket_size}-player bracket</span> : null}
        <span className="vg-chip">{proof.entrants.length} entrants</span>
        {drawn && byes > 0 ? <span className="vg-chip">{byes} bye{byes === 1 ? '' : 's'}</span> : null}
      </section>

      <section className="vg-panel">
        <h2 className="vg-h2">What was promised, and when</h2>
        <ol className="vg-muted" style={{ paddingLeft: '1.2em', margin: '6px 0 0' }}>
          <li>
            When registration closed, MY CLOVER published <b>the hash of a secret seed</b>. From that
            moment it was bound to one bracket it could not yet compute.
          </li>
          <li>
            It also published <b>a hash of the field</b>, so nobody could be added, removed or
            reordered afterwards.
          </li>
          <li>
            It committed to a <b>TRON block that had not been produced yet</b>. This is the part a
            promise alone cannot give: nobody can generate a thousand seeds, look at the bracket each
            one produces and keep the friendliest, when the answer depends on a block nobody has mined.
          </li>
          <li>
            Once that block existed, its hash was folded in and the pairings fell out. Everything
            needed to redo that is on this page.
          </li>
        </ol>
      </section>

      <section className="vg-panel">
        <h2 className="vg-h2">The checks</h2>
        <div className="vg-checks">
          {verdict.checks.map((c) => (
            <div className={`vg-check ${c.ok ? 'pass' : 'fail'}`} key={c.key}>
              <span className="vg-check-mark" aria-hidden="true">{c.ok ? '✓' : '✕'}</span>
              <div>
                <p className="vg-check-label">{labelOf(c.key)}</p>
                <p className="vg-muted vg-tight">{c.detail}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="vg-panel">
        <h2 className="vg-h2">The inputs</h2>
        <Field label="Commitment (published at seal)" value={proof.draw_commitment} />
        <Field label="Server seed (revealed at the draw)" value={proof.server_seed ?? 'still sealed'} />
        <Field label="Field hash" value={proof.entries_hash} />
        <Field
          label="Anchor block"
          value={proof.beacon_block_height
            ? `${proof.beacon_network} #${proof.beacon_block_height}`
            : 'none — this draw ran unanchored'}
        />
        <Field label="Anchor block hash" value={proof.beacon_block_hash} />
        <Field label="Master seed" value={proof.master_seed} />

        {proof.beacon_network?.includes('tron') && proof.beacon_block_height ? (
          <p className="vg-muted">
            That block hash is public. Look it up yourself on{' '}
            <a
              href={`https://${proof.beacon_network.includes('nile') ? 'nile.' : ''}tronscan.org/#/block/${proof.beacon_block_height}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              TronScan
            </a>{' '}
            — it should match the value above exactly.
          </p>
        ) : null}
      </section>

      {verdict.recomputed ? (
        <section className="vg-panel">
          <h2 className="vg-h2">The first round, recomputed here</h2>
          <p className="vg-muted">
            These pairings were derived in this browser. They are shown because they matched the ones
            on record — had they not, the bracket check above would be red.
          </p>
          <div className="vg-games">
            {verdict.recomputed.map((p) => (
              <div className="vg-game" key={p.slot}>
                <span className="vg-game-n">#{p.slot + 1}</span>
                <span className="vg-game-p">
                  {nameOf(proof, p.playerA)} <span className="vg-muted">(seed {p.seedA})</span>
                  {p.isBye
                    ? <span className="vg-muted"> — bye, no opponent</span>
                    : <> vs {nameOf(proof, p.playerB)} <span className="vg-muted">(seed {p.seedB})</span></>}
                </span>
              </div>
            ))}
          </div>
          <p className="vg-muted">
            Seeds are positions in the standard bracket
            ({seedingOrder(proof.bracket_size ?? 8).join(', ')}), which is what keeps the top two
            seeds apart until the final. A bye means the bracket was larger than the field — nobody
            who entered was turned away, and who sat out the first round was decided by the same draw
            as everything else on this page.
          </p>
        </section>
      ) : null}

      <p className="vg-foot">
        MY CLOVER · this page did the arithmetic itself, in your browser — it did not ask the server
        whether the draw was fair.
      </p>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return <main className="vg-shell">{children}</main>
}

function Field({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="vg-field">
      <div className="vg-field-head"><span className="vg-field-label">{label}</span></div>
      <div className="vg-field-value">{value || '—'}</div>
    </div>
  )
}

/** A username when the field carries one, otherwise a shortened id. Never an empty cell. */
function nameOf(proof: TournamentDrawProof, userId: string | null): string {
  if (!userId) return 'nobody'
  const e = proof.entrants.find((x) => x.user_id.toLowerCase() === userId.toLowerCase())
  return e?.username || `${userId.slice(0, 8)}…`
}

function labelOf(key: string): string {
  switch (key) {
    case 'commitment': return 'The seed matches the hash published before the draw'
    case 'entries': return 'The field is exactly the one that was committed'
    case 'beacon': return 'The draw is anchored to a chain block'
    case 'master': return 'The master seed is the published one'
    case 'seeding': return 'Every entrant holds the seed the draw gave them'
    case 'bracket': return 'The bracket on record is the one the arithmetic produces'
    default: return key
  }
}
