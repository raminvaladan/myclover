'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { explorerBlockUrl, networkFromDbValue } from '@/lib/network'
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
 *
 * 🌐 Translated in Phase 7. It ships `robots: noindex`, so it has no SEO argument for a locale at
 * all — it is translated because it is the page a player is sent to when they doubt the draw, and a
 * fairness proof somebody cannot read proves nothing to them.
 */
export default function TournamentVerifyClient({ id }: { id: string }) {
  const t = useTranslations('tournaments.verifyPage')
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
    return <Shell><p className="vg-muted">{t('recomputing')}</p></Shell>
  }

  if (phase === 'missing') {
    return (
      <Shell>
        <h1 className="vg-title">{t('missingTitle')}</h1>
        <p className="vg-muted">{t('missingBody')}</p>
      </Shell>
    )
  }

  if (phase === 'error' || !proof || !verdict) {
    return (
      <Shell>
        <h1 className="vg-title">{t('errorTitle')}</h1>
        <p className="vg-muted">{t('errorBody')}</p>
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
            {verdict.ok ? t('okTitle') : drawn ? t('badTitle') : t('pendingTitle')}
          </h1>
          <p className="vg-muted">
            {verdict.ok ? t('okBody') : drawn ? t('badBody') : t('pendingBody')}
          </p>
        </div>
      </div>

      <section className="vg-players">
        <span><strong>{proof.title}</strong></span>
        <span className="vg-chip">{proof.status}</span>
        {proof.bracket_size
          ? <span className="vg-chip">{t('bracketChip', { size: proof.bracket_size })}</span>
          : null}
        <span className="vg-chip">{t('entrantsChip', { count: proof.entrants.length })}</span>
        {drawn && byes > 0
          ? <span className="vg-chip">{t(byes === 1 ? 'byeChipOne' : 'byeChip', { count: byes })}</span>
          : null}
      </section>

      <section className="vg-panel">
        <h2 className="vg-h2">{t('promiseHeading')}</h2>
        <ol className="vg-muted" style={{ paddingLeft: '1.2em', margin: '6px 0 0' }}>
          <li>{t.rich('promise1', { b: (c) => <b>{c}</b> })}</li>
          <li>{t.rich('promise2', { b: (c) => <b>{c}</b> })}</li>
          <li>{t.rich('promise3', { b: (c) => <b>{c}</b> })}</li>
          <li>{t('promise4')}</li>
        </ol>
      </section>

      <section className="vg-panel">
        <h2 className="vg-h2">{t('checksHeading')}</h2>
        <div className="vg-checks">
          {verdict.checks.map((c) => (
            <div className={`vg-check ${c.ok ? 'pass' : 'fail'}`} key={c.key}>
              <span className="vg-check-mark" aria-hidden="true">{c.ok ? '✓' : '✕'}</span>
              <div>
                <p className="vg-check-label">{labelOf(c.key, t)}</p>
                <p className="vg-muted vg-tight">{c.detail}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="vg-panel">
        <h2 className="vg-h2">{t('inputsHeading')}</h2>
        <Field label={t('inputCommitment')} value={proof.draw_commitment} />
        <Field label={t('inputSeed')} value={proof.server_seed ?? t('stillSealed')} />
        <Field label={t('inputFieldHash')} value={proof.entries_hash} />
        <Field
          label={t('inputAnchor')}
          value={proof.beacon_block_height
            ? `${proof.beacon_network} #${proof.beacon_block_height}`
            : t('unanchored')}
        />
        <Field label={t('inputAnchorHash')} value={proof.beacon_block_hash} />
        <Field label={t('inputMasterSeed')} value={proof.master_seed} />

      </section>

      {/*
        ── The chain, as a destination rather than a footnote ──────────────────────────────────────
        This link existed before, as a bare <a> inside a sentence at the bottom of the inputs panel,
        and it was missed — which is a fair verdict on it, because it is the ONE step of this page
        the reader cannot take on our word. Everything above is arithmetic their own browser just
        did; this is the one input that comes from somewhere neither they nor we control, and it is
        the whole reason the draw is unriggable. It gets a card, the block height, the hash they are
        checking against, and a button.
      */}
      {proof.beacon_network?.includes('tron') && proof.beacon_block_height ? (
        <section className="vg-panel vg-chain">
          <h2 className="vg-h2">{t('chainHeading')}</h2>
          <p className="vg-muted vg-tight">{t('chainBody')}</p>

          <div className="vg-chain-grid">
            <div className="vg-chain-cell">
              <span className="vg-chain-k">{t('chainBlock')}</span>
              <span className="vg-chain-v">#{proof.beacon_block_height}</span>
            </div>
            <div className="vg-chain-cell">
              <span className="vg-chain-k">{t('chainNetwork')}</span>
              <span className="vg-chain-v">
                {proof.beacon_network.includes('nile') ? 'TRON Nile' : 'TRON Mainnet'}
              </span>
            </div>
          </div>

          <div className="vg-field">
            <div className="vg-field-head"><span className="vg-field-label">{t('inputAnchorHash')}</span></div>
            <div className="vg-field-value">{proof.beacon_block_hash || '—'}</div>
          </div>

          {/*
            🎯 The explorer URL comes from `lib/network.ts`, not from a hand-rolled
            `includes('nile') ? 'nile.' : ''`, which is what this line used to be. That registry is
            the single place mapping a network to its node, contract and explorer, and a second
            copy of the rule is a second thing to update the day a network is added.

            And it resolves from `beacon_network` — the network stored on THIS tournament — never
            from whatever the platform is switched to now. A tournament drawn on Nile keeps pointing
            at nile.tronscan.org after the platform moves to mainnet, because its anchor block only
            ever existed on Nile. That is the same rule every historical transaction link follows.
          */}
          <a
            className="vg-chain-cta"
            href={explorerBlockUrl(proof.beacon_block_height, networkFromDbValue(proof.beacon_network))}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="vg-chain-cta-ico" aria-hidden="true" />
            {t('chainCta', { height: proof.beacon_block_height })}
            <span className="vg-chain-cta-out" aria-hidden="true">↗</span>
          </a>
          <p className="vg-muted vg-tight">{t('shouldMatch')}</p>
        </section>
      ) : null}

      {verdict.recomputed ? (
        <section className="vg-panel">
          <h2 className="vg-h2">{t('recomputedHeading')}</h2>
          <p className="vg-muted">{t('recomputedBody')}</p>
          <div className="vg-games">
            {verdict.recomputed.map((p) => (
              <div className="vg-game" key={p.slot}>
                <span className="vg-game-n">#{p.slot + 1}</span>
                <span className="vg-game-p">
                  {nameOf(proof, p.playerA, t)} <span className="vg-muted">{t('seed', { n: p.seedA })}</span>
                  {p.isBye
                    ? <span className="vg-muted"> — {t('byeNoOpponent')}</span>
                    : <> {t('versus')} {nameOf(proof, p.playerB, t)}{' '}
                        <span className="vg-muted">{t('seed', { n: p.seedB })}</span></>}
                </span>
              </div>
            ))}
          </div>
          <p className="vg-muted">
            {t('seedingNote', { order: seedingOrder(proof.bracket_size ?? 8).join(', ') })}
          </p>
        </section>
      ) : null}

      <p className="vg-foot">{t('foot')}</p>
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

/**
 * A username when the field carries one, otherwise a shortened id. Never an empty cell.
 *
 * Both helpers take the translator rather than reaching for one: they are plain functions, not
 * components, and a hook in one of those is a hook outside a render — the class of mistake eslint
 * catches and `next build` walks straight past.
 */
function nameOf(
  proof: TournamentDrawProof,
  userId: string | null,
  t: (key: string) => string,
): string {
  if (!userId) return t('nobody')
  const e = proof.entrants.find((x) => x.user_id.toLowerCase() === userId.toLowerCase())
  return e?.username || `${userId.slice(0, 8)}…`
}

/**
 * The check keys come from `lib/games/tournament-verify.ts`, which is the CONTRACT mirror of the C#
 * draw. An unknown key falls through to the key itself rather than to a translated guess — if the
 * verifier grows a check this page has no copy for, showing its raw name is honest and showing
 * somebody else's label would not be.
 */
function labelOf(key: string, t: (key: string) => string): string {
  switch (key) {
    case 'commitment': return t('checkCommitment')
    case 'entries': return t('checkEntries')
    case 'beacon': return t('checkBeacon')
    case 'master': return t('checkMaster')
    case 'seeding': return t('checkSeeding')
    case 'bracket': return t('checkBracket')
    default: return key
  }
}
