'use client'

import { useState } from 'react'
import { adminSaveFees } from '@/lib/admin/finance-actions'
import { useGatedAction } from '../../useGatedAction'

/**
 * The fee console's form (marketplace F1).
 *
 * ── 🩸 Every field here is `type="text"`, and that is deliberate ─────────────────────────────────
 * This platform has a standing rule that a numeric field must never rewrite what was typed. A
 * `type="number"` bound to a parsed number fights the person using it: clearing the box to retype
 * "15" yields `Number('') === NaN`, which renders as `0` or blank and eats the next keystroke, and
 * the browser's own spinner/locale handling differs per platform. So the raw STRING is the state,
 * validity is REPORTED rather than enforced by mutation, and parsing happens once on submit.
 *
 * ── The split is shown as a bar, because three numbers that must total 100 are a shape ───────────
 * The sum is the thing an operator gets wrong, and a running total that turns red the moment it
 * leaves 100 catches it before the round trip does.
 */

type Fees = {
  lottery: { platformPercent: number; creatorPercent: number; winnersPercent: number; referralBoostPercent: number }
  productLottery: { platformPercent: number; creatorPercent: number }
  auction: { commissionPercent: number }
  games: { matchRakeBps: number; tournamentRakeBps: number; tournamentCreatorFeeBps: number; tournamentMaxCreatorFeeBps: number }
  updatedAt: string | null
  gamesUpdatedAt: string | null
}

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null

/** Parse a typed percent. Returns null when the text is not a usable whole number — never a guess. */
const parsePct = (s: string): number | null => {
  const t = s.trim()
  if (!/^\d{1,3}$/.test(t)) return null
  const n = Number(t)
  return n >= 0 && n <= 100 ? n : null
}
const parseBps = (s: string): number | null => {
  const t = s.trim()
  if (!/^\d{1,5}$/.test(t)) return null
  const n = Number(t)
  return n >= 0 && n <= 2000 ? n : null
}

function Field({ label, value, onChange, hint, bad }: {
  label: string; value: string; onChange: (v: string) => void; hint?: string; bad?: boolean
}) {
  return (
    <label className="adm-field">
      <span>{label}</span>
      <input
        className="adm-input"
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={bad ? { borderColor: 'var(--err)' } : undefined}
        aria-invalid={bad || undefined}
      />
      {hint && <span style={{ display: 'block', fontSize: '.7rem', color: bad ? 'var(--err)' : 'var(--hint)', marginTop: '.25rem' }}>{hint}</span>}
    </label>
  )
}

export default function FeesClient({ fees, exposure }: {
  fees: Fees
  exposure: { lotteriesAtCurrentSplit: number; lotteriesTotal: number }
}) {
  const { run, busy, err, ok } = useGatedAction({
    successMessage: 'Saved. New lotteries, tournaments and auctions will carry the new split — everything that already exists keeps its own.',
  })

  const [lp, setLp] = useState(String(fees.lottery.platformPercent))
  const [lc, setLc] = useState(String(fees.lottery.creatorPercent))
  const [lw, setLw] = useState(String(fees.lottery.winnersPercent))
  const [lr, setLr] = useState(String(fees.lottery.referralBoostPercent))

  const [pp, setPp] = useState(String(fees.productLottery.platformPercent))
  const [pc, setPc] = useState(String(fees.productLottery.creatorPercent))

  const [ac, setAc] = useState(String(fees.auction.commissionPercent))

  const [mr, setMr] = useState(String(fees.games.matchRakeBps))
  const [tr, setTr] = useState(String(fees.games.tournamentRakeBps))
  const [tc, setTc] = useState(String(fees.games.tournamentCreatorFeeBps))

  const nLp = parsePct(lp), nLc = parsePct(lc), nLw = parsePct(lw), nLr = parsePct(lr)
  const lotterySum = (nLp ?? 0) + (nLc ?? 0) + (nLw ?? 0)
  const lotteryOk = nLp !== null && nLc !== null && nLw !== null && nLr !== null && lotterySum === 100

  const nPp = parsePct(pp), nPc = parsePct(pc)
  const productSum = (nPp ?? 0) + (nPc ?? 0)
  const productOk = nPp !== null && nPc !== null && productSum === 100

  const nAc = parsePct(ac)
  const nMr = parseBps(mr), nTr = parseBps(tr), nTc = parseBps(tc)
  const ceiling = fees.games.tournamentMaxCreatorFeeBps
  const tcOverCeiling = nTc !== null && nTc > ceiling
  const gamesOk = nMr !== null && nTr !== null && nTc !== null && !tcOverCeiling

  const allOk = lotteryOk && productOk && nAc !== null && gamesOk

  const save = () => {
    if (!allOk) return
    run('save', () => adminSaveFees({
      lottery: { platformPercent: nLp!, creatorPercent: nLc!, winnersPercent: nLw!, referralBoostPercent: nLr! },
      productLottery: { platformPercent: nPp!, creatorPercent: nPc! },
      auction: { commissionPercent: nAc! },
      games: { matchRakeBps: nMr!, tournamentRakeBps: nTr!, tournamentCreatorFeeBps: nTc! },
    }))
  }

  return (
    <>
      {err && <div className="adm-err" style={{ marginBottom: '1rem' }}>{err}</div>}
      {ok && <div className="adm-ok" style={{ marginBottom: '1rem' }}>{ok}</div>}

      {/* The promise that makes an editable fee acceptable on a transparency-first platform, stated
          where the editing happens rather than buried in a doc. */}
      <div className="adm-panel adm-mb" style={{ borderLeft: '3px solid var(--gr2)' }}>
        <p style={{ fontSize: '.82rem', color: 'var(--txt)', lineHeight: 1.6 }}>
          <b>A change here never touches anything that already exists.</b> Each lottery, tournament and
          auction stores its own split at the moment it is created, and settlement reads that stored
          value — not this page. Nobody who has already bought a ticket, entered a bracket or placed a
          bid can have their terms changed.
        </p>
        <p style={{ fontSize: '.75rem', color: 'var(--muted)', marginTop: '.5rem' }}>
          {exposure.lotteriesAtCurrentSplit} of {exposure.lotteriesTotal} existing lotteries carry the
          split shown below; the rest keep whatever was set when they were created.
        </p>
      </div>

      {/* ── classic lottery ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Lottery</h3>
          {fmtDate(fees.updatedAt) && <span>updated {fmtDate(fees.updatedAt)}</span>}
        </div>
        <div className="adm-balgrid">
          <Field label="Platform %" value={lp} onChange={setLp} bad={nLp === null} />
          <Field label="Creator %" value={lc} onChange={setLc} bad={nLc === null} />
          <Field label="Winners %" value={lw} onChange={setLw} bad={nLw === null} />
          <Field
            label="Referral boost %" value={lr} onChange={setLr} bad={nLr === null}
            hint="Extra weight a referred ticket carries in the draw — not a fee."
          />
        </div>
        <p style={{ fontSize: '.8rem', marginTop: '.6rem', fontWeight: 600, color: lotterySum === 100 ? 'var(--gr2)' : 'var(--err)' }}>
          {lotterySum === 100
            ? '✓ Adds up to 100%'
            : `Adds up to ${lotterySum}% — the three shares must total exactly 100%.`}
        </p>
      </div>

      {/* ── product lottery ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Product lottery</h3><span>not launched yet</span></div>
        <p style={{ fontSize: '.78rem', color: 'var(--muted)', marginBottom: '.8rem' }}>
          The prize is a physical product, so there is no cash pool: the creator&apos;s share <i>is</i> the
          sale revenue, and neither share is paid at the draw — both move when the delivery is confirmed.
        </p>
        <div className="adm-balgrid">
          <Field label="Platform %" value={pp} onChange={setPp} bad={nPp === null} />
          <Field label="Creator %" value={pc} onChange={setPc} bad={nPc === null} />
        </div>
        <p style={{ fontSize: '.8rem', marginTop: '.6rem', fontWeight: 600, color: productSum === 100 ? 'var(--gr2)' : 'var(--err)' }}>
          {productSum === 100 ? '✓ Adds up to 100%' : `Adds up to ${productSum}% — must total exactly 100%.`}
        </p>
      </div>

      {/* ── auction ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Auction</h3><span>not launched yet</span></div>
        <div className="adm-balgrid">
          <Field
            label="Commission %" value={ac} onChange={setAc} bad={nAc === null}
            hint="Taken from the hammer price at escrow release; the seller nets the rest. Listing is free."
          />
        </div>
      </div>

      {/* ── games (stored in games_settings — this is a window onto it, not a copy) ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Games &amp; tournaments</h3>
          {fmtDate(fees.gamesUpdatedAt) && <span>updated {fmtDate(fees.gamesUpdatedAt)}</span>}
        </div>
        <p style={{ fontSize: '.78rem', color: 'var(--muted)', marginBottom: '.8rem' }}>
          In <b>basis points</b> (100 bps = 1%), because that is how the games engine stores and
          snapshots them. These live in the games settings and are edited here so there is one console
          for every fee — not copied, so there is still only one source of truth.
        </p>
        <div className="adm-balgrid">
          <Field
            label="Match rake (bps)" value={mr} onChange={setMr} bad={nMr === null}
            hint={nMr !== null ? `= ${(nMr / 100).toFixed(2)}% of the pot` : 'Whole number, 0–2000.'}
          />
          <Field
            label="Tournament rake (bps)" value={tr} onChange={setTr} bad={nTr === null}
            hint={nTr !== null ? `= ${(nTr / 100).toFixed(2)}% of the prize pool` : 'Whole number, 0–2000.'}
          />
          <Field
            label="Tournament host fee (bps)" value={tc} onChange={setTc} bad={nTc === null || tcOverCeiling}
            hint={
              tcOverCeiling
                ? `Above the platform ceiling of ${(ceiling / 100).toFixed(2)}% — the engine would ignore it and keep using the default.`
                : nTc !== null ? `= ${(nTc / 100).toFixed(2)}% · ceiling ${(ceiling / 100).toFixed(2)}%` : 'Whole number, 0–2000.'
            }
          />
        </div>
      </div>

      <div className="adm-modal-foot" style={{ justifyContent: 'flex-start' }}>
        <button className="adm-btn primary" onClick={save} disabled={!allOk || busy === 'save'}>
          {busy === 'save' ? 'Saving…' : 'Save fee splits'}
        </button>
        {!allOk && <span style={{ fontSize: '.78rem', color: 'var(--muted)', alignSelf: 'center' }}>Fix the highlighted fields first.</span>}
      </div>
    </>
  )
}
