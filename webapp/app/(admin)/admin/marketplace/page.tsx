import Link from 'next/link'
import { requireCapability } from '@/lib/admin/guard'
import { getMarketplaceOverview } from '@/lib/admin/marketplace-console'
import { Kpi, num, trx } from '../ui'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Marketplace · Admin · MY CLOVER',
  robots: { index: false, follow: false },
}

const svg = (children: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IC = {
  box: svg(<><path d="M21 8v13H3V8" /><rect x="1" y="3" width="22" height="5" rx="1" /><path d="M10 12h4" /></>),
  truck: svg(<><rect x="1" y="3" width="15" height="13" rx="1" /><path d="M16 8h4l3 3v5h-7z" /><circle cx="5.5" cy="18.5" r="2.5" /><circle cx="18.5" cy="18.5" r="2.5" /></>),
  gavel: svg(<><path d="M14 13l-7 7" /><path d="M9 8l7 7" /><rect x="10" y="2" width="9" height="5" rx="1" transform="rotate(45 14.5 4.5)" /></>),
  hammer: svg(<><path d="M3 21l7-7" /><path d="M12 6l6 6" /><path d="M14 4l6 6-3 3-6-6z" /></>),
}

/**
 * `/admin/marketplace` — the marketplace control room (AD2).
 *
 * ⚠️ **Its own `requireCapability`.** The admin layout proves you are an admin; it does not read your
 * grants, so a page that relied on the sidebar hiding its link would still be reachable by URL. That
 * was a live hole on three admin pages before AD1 closed it, and every new admin page closes it for
 * itself.
 *
 * ── What this screen is FOR ─────────────────────────────────────────────────────────────────────
 * By the end of A4 the marketplace could take a stranger's money, hold it, deliver a physical object
 * and pay a seller — and an operator's only window onto any of it was the dispute queue. This is the
 * rest: where the money is, whose it is, and what is stuck.
 *
 * The two numbers that did not exist anywhere before AD2 are on it: **whose money is in each escrow
 * wallet**, and **how many auction captures are parked waiting for a human**.
 */
export default async function MarketplacePage() {
  await requireCapability('marketplace.view')
  const o = await getMarketplaceOverview()
  const c = o.counts

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Marketplace</h1>
          <p>Escrowed money, deliveries in flight and auctions — {o.networkLabel}</p>
        </div>
      </header>

      {/* 🩸 The alarm goes ABOVE the numbers. A capture parked as UNKNOWN keeps its claim on purpose —
          re-sending a transfer that may have landed is how one auction charges two people — so the
          sweeper will not retry it, and NOTHING moves until a person acts. That fact deserves the top
          of the page rather than a cell in a table. */}
      {c.capturesStuck > 0 && (
        <div className="adm-warn adm-mb">
          <b>{num(c.capturesStuck)} auction {c.capturesStuck === 1 ? 'capture is' : 'captures are'} waiting on a human.</b>{' '}
          A payment was attempted and did not confirm. The sweeper deliberately does not retry an
          outcome it could not read — re-sending a transfer that may have landed would take the money
          twice — so it stays put until somebody resolves it against the chain.{' '}
          <Link className="adm-tlink" href="/admin/marketplace/auctions?status=stuck">Open them →</Link>
        </div>
      )}

      {o.problems.length > 0 && (
        <div className="adm-warn adm-mb">
          <b>{num(o.problems.length)} {o.problems.length === 1 ? 'escrow does' : 'escrows do'} not balance.</b>{' '}
          This is <code>escrow_settlement_audit()</code>, run live. Every invariant is asserted at write
          time, so anything here got into the tables <b>without</b> going through the machine.
        </div>
      )}

      <div className="adm-kpis adm-mb">
        <Kpi label="Open escrows" value={num(c.escrowsOpen)} icon={IC.box}
             sub={<>money held against a delivery</>} />
        <Kpi label="Deliveries running" value={num(c.fulfilmentsLive)} icon={IC.truck}
             sub={c.fulfilmentsOverdue > 0
               ? <span className="adm-bad">{num(c.fulfilmentsOverdue)} past a deadline</span>
               : <>all inside their deadlines</>} />
        <Kpi label="Open disputes" value={num(c.disputesOpen)} icon={IC.gavel}
             sub={<Link className="adm-tlink" href="/admin/marketplace/disputes">the arbitration queue →</Link>} />
        <Kpi label="Auctions live" value={num(c.auctionsLive)} icon={IC.hammer}
             sub={<>{num(c.auctionsSettling)} settling · {num(c.offersLive)} second-chance {c.offersLive === 1 ? 'offer' : 'offers'} open</>} />
      </div>

      {/* ═══════════ the wallets, and whose money is in them ═══════════ */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Escrow wallets</h3><span>{o.networkLabel}</span></div>

        <p className="adm-statusline">
          🩸 <b>A balance here is almost never the platform’s money.</b> These wallets hold sellers’
          proceeds and buyers’ refunds until a delivery resolves, so the figure that matters is the
          split, not the total. It is computed by <code>escrow_wallet_accounting()</code> at read time
          from <i>funded − provably paid out</i> — an escrow still waiting on a delivery counts at its
          <b> whole</b> amount, because nothing has been booked out of it yet.
        </p>

        {o.wallets.map((w) => (
          <div key={w.role} className="adm-mb" style={{ marginTop: '.9rem' }}>
            <div className="adm-wallet-addr">
              <span>{w.label} — {w.address ? 'active' : 'MISSING'}</span>
              {w.address ? <code>{w.address}</code> : <code>—</code>}
            </div>

            {!w.address ? (
              <div className="adm-warn">
                No active <code>{w.role}</code> on {o.networkLabel}. A {w.sourceKind === 'auction' ? 'won auction' : 'product lottery'} that
                resolves here cannot be settled until one exists — generate it in{' '}
                <Link className="adm-tlink" href="/admin/finance/settings">Finance → Settings</Link>.
              </div>
            ) : (
              <table className="adm-table">
                <tbody>
                  <tr>
                    <td>On chain</td>
                    <td className="num">
                      {/* "unknown" and "nothing" must not look alike on a money screen. */}
                      {w.balance === null ? <span className="muted">unreadable</span> : `${trx(w.balance)} TRX`}
                    </td>
                    <td className="muted">what the wallet actually holds right now</td>
                  </tr>
                  <tr>
                    <td><b>Owed to users</b></td>
                    <td className="num"><b>{trx(w.userOwed)} TRX</b></td>
                    <td className="muted">sellers awaiting payout, winners awaiting compensation, buyers awaiting refunds</td>
                  </tr>
                  <tr>
                    <td>Owed to the platform</td>
                    <td className="num">{trx(w.platformOwed)} TRX</td>
                    <td className="muted">commission booked and not yet paid out. Deliberately under-counted — see below</td>
                  </tr>
                  <tr>
                    <td className="muted">Open escrows</td>
                    <td className="num muted">{num(w.openEscrows)}</td>
                    <td className="muted">
                      {trx(w.fundedIn)} in · {trx(w.paidOut)} paid out
                      {w.inFlight > 0 && <> · {trx(w.inFlight)} in flight</>}
                      {w.failedEscrows > 0 && <> · <span className="adm-bad">{num(w.failedEscrows)} parked</span></>}
                    </td>
                  </tr>
                  <tr>
                    <td className="muted">Headroom</td>
                    <td className="num muted">{w.headroom === null ? '—' : `${trx(w.headroom)} TRX`}</td>
                    <td className="muted">balance minus everything owed. <b>Not</b> a sweepable figure</td>
                  </tr>
                </tbody>
              </table>
            )}
          </div>
        ))}

        {/* 🩸 The sentence that keeps §2.5's rule true. AD2 made the split COMPUTABLE, which was the
            precondition for a sweep — not the permission to run one. Moving coin out of a wallet
            holding customer money is its own money path and deserves its own phase and probe. */}
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          <b>Neither wallet is sweepable, and that is deliberate.</b> They are absent from
          <code> SWEEP_ROLES</code> and stay absent. The platform’s share is under-counted on purpose —
          a refunding escrow’s commission is never claimed, because that pot goes back to its buyers —
          so any error in these figures lands on the <i>users’</i> side, which is the only safe
          direction for a number a sweep might one day read.
        </p>
      </div>

      {/* ═══════════ the audit ═══════════ */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Settlement audit</h3><span>{num(o.problems.length)}</span></div>
        {o.problems.length === 0 ? (
          <div className="adm-empty">Every escrow balances 🍃</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Escrow</th><th>State</th><th style={{ textAlign: 'right' }}>Pot</th><th style={{ textAlign: 'right' }}>Paid</th><th>Problem</th></tr>
            </thead>
            <tbody>
              {o.problems.map((p) => (
                <tr key={p.escrowId}>
                  <td><Link className="adm-tlink mono" style={{ fontSize: '.78rem' }} href={`/admin/marketplace/escrows?q=${p.escrowId}`}>{p.escrowId.slice(0, 8)}</Link></td>
                  <td><span className="adm-pill">{p.status}</span></td>
                  <td className="num">{trx(p.amountSun / 1e6)}</td>
                  <td className="num">{trx(p.paidSun / 1e6)}</td>
                  <td className="muted">{p.problem}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
          <code>escrow_settlement_audit()</code>, run live rather than cached. An <b>empty</b> result is
          the healthy answer: every transition asserts its own invariant before it commits, so this can
          only find rows that never went through one.
        </p>
      </div>

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Go to</h3></div>
        <p className="adm-statusline">
          <Link className="adm-tlink" href="/admin/marketplace/escrows">Escrows &amp; deliveries</Link>{' · '}
          <Link className="adm-tlink" href="/admin/marketplace/auctions">Auctions</Link>{' · '}
          <Link className="adm-tlink" href="/admin/marketplace/disputes">Disputes</Link>{' · '}
          <Link className="adm-tlink" href="/admin/finance">Wallets &amp; fees</Link>
        </p>
        <p className="adm-statusline muted">
          This page is <code>force-dynamic</code>: every load asks the database and the chain again,
          so nothing here can be a cached figure an operator mistakes for a current one.
        </p>
      </div>
    </>
  )
}
