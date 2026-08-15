import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getUserDetail } from '@/lib/admin/users'
import { getUserCreatorQuota } from '@/lib/admin/creator-grants'
import { getCreatorPlans } from '@/lib/admin/creators-config'
import { getUserSessions } from '@/lib/admin/sessions'
import { num, usdt, fmtDate, fmtDateTime, ago } from '../../ui'
import UserActions from './UserActions'
import UserMessages from './UserMessages'
import UserSessions from './UserSessions'
import EditLottery from './EditLottery'
import CountryTag from '@/components/CountryTag'
import { requireCapability } from '@/lib/admin/guard'
import { getActiveNetworkCode } from '@/lib/admin/network'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'
import { explorerTxUrl } from '@/lib/network'

export const dynamic = 'force-dynamic'

function Stat({ label, value, unit, gold }: { label: string; value: string; unit?: string; gold?: boolean }) {
  return (
    <div className="adm-ministat">
      <span className="adm-ministat-l">{label}</span>
      <span className={`adm-ministat-v ${gold ? 'gold' : ''}`}>{value}{unit && <i>{unit}</i>}</span>
    </div>
  )
}

export default async function AdminUserDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability('users.view')
  const { id } = await params
  const [d, sessions, quota, plans] = await Promise.all([
    getUserDetail(id),
    getUserSessions(id).catch(() => []),
    getUserCreatorQuota(id),
    getCreatorPlans(),
  ])
  const net = await getActiveNetworkCode()
  if (!d) notFound()
  const { user: u, wallet, stats } = d
  const name = u.display_name || u.username || 'Unnamed'
  const initial = name.charAt(0).toUpperCase()
  const available = wallet.balance ? Math.max(0, wallet.balance.usdt - u.frozenUsdt) : 0
  const capText = quota.monthlyCap == null ? '∞' : String(quota.monthlyCap)
  const planOptions = plans
    .filter((p) => p.isActive)
    .map((p) => ({ code: p.code, name: p.name, monthlyCap: p.monthlyLotteryCap }))

  return (
    <>
      <Link href="/admin/users" className="adm-back">← Back to users</Link>

      {/* ── identity header ── */}
      <header className="adm-uhead">
        <div className="adm-uhead-id">
          {u.avatar_url
            // eslint-disable-next-line @next/next/no-img-element
            ? <img className="adm-uhead-av" src={u.avatar_url} alt="" />
            : <div className="adm-uhead-av fallback">{initial}</div>}
          <div>
            <div className="adm-uhead-name">
              {name}
              <span className={`adm-rolepill ${u.role}`}>{u.role}</span>
              <span className={`adm-pill ${u.status}`}>{u.status}</span>
              {u.frozenUsdt > 0 && <span className="adm-flag freeze" title={`Frozen ${usdt(u.frozenUsdt)} ${PLATFORM_NATIVE_SYMBOL}`}>❄ frozen</span>}
              {u.withdrawalDisabled && <span className="adm-flag block" title="Withdrawals disabled">⊘ no-withdraw</span>}
            </div>
            <div className="adm-uhead-sub">
              {u.username && <span>@{u.username}</span>}
              {u.email && <span>{u.email}</span>}
            </div>
            {u.bio && <p className="adm-uhead-bio">{u.bio}</p>}
          </div>
        </div>
        <dl className="adm-uhead-facts">
          <div><dt>User ID</dt><dd className="mono">{u.id}</dd></div>
          <div><dt>Country</dt><dd>{u.country ? <CountryTag code={u.country} /> : '—'}</dd></div>
          <div><dt>Joined</dt><dd>{fmtDate(u.createdAt)}</dd></div>
          <div><dt>Last login</dt><dd>{ago(u.lastLoginAt)} <span className="muted">({fmtDateTime(u.lastLoginAt)})</span></dd></div>
          <div><dt>Total logins</dt><dd>{num(u.loginCount)}</dd></div>
          <div><dt>Referral code</dt><dd className="mono">{u.referralCode || '—'}</dd></div>
        </dl>
      </header>

      <UserActions
        userId={u.id}
        displayName={u.display_name}
        username={u.username}
        email={u.email}
        bio={u.bio}
        role={u.role}
        points={u.points}
        status={u.status}
        withdrawalDisabled={u.withdrawalDisabled}
        frozenUsdt={u.frozenUsdt}
        balanceUsdt={wallet.balance ? wallet.balance.usdt : null}
        quota={quota}
        planOptions={planOptions}
      />

      {/* ── wallet + key stats ── */}
      <section className="adm-grid">
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Wallet</h3><span>{wallet.network || 'TRON'}</span></div>
          {!wallet.address ? (
            <div className="adm-empty">No wallet provisioned</div>
          ) : (
            <>
              <div className="adm-wallet-addr">
                <span className="muted">Deposit address</span>
                <code>{wallet.address}</code>
              </div>
              {wallet.walletOffline ? (
                <div className="adm-warn">Balance unavailable — wallet service offline</div>
              ) : (
                <div className="adm-balgrid">
                  <Stat label={PLATFORM_NATIVE_SYMBOL} value={usdt(wallet.balance!.usdt)} unit={PLATFORM_NATIVE_SYMBOL} gold />
                  <Stat label="Frozen" value={usdt(u.frozenUsdt)} unit={PLATFORM_NATIVE_SYMBOL} />
                  <Stat label="Available" value={usdt(available)} unit={PLATFORM_NATIVE_SYMBOL} />
                </div>
              )}
              <div className="adm-wallet-flags">
                <span className={`adm-pill ${u.withdrawalDisabled ? 'failed' : 'active'}`}>
                  {u.withdrawalDisabled ? 'Withdrawals OFF' : 'Withdrawals ON'}
                </span>
              </div>
            </>
          )}
        </div>

        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Activity</h3><span>lifetime</span></div>
          <div className="adm-ministats">
            <Stat label="Lotteries created" value={num(stats.lotteriesCreated)} />
            <Stat label="Total raised" value={usdt(stats.totalRaisedUsdt)} unit={PLATFORM_NATIVE_SYMBOL} gold />
            <Stat label="Participated in" value={num(stats.participations)} />
            {/* "held", not "bought": a gifted ticket is theirs and is a full entry in the draw, but they
                did not buy it. "Spent" excludes those, so the two figures no longer contradict. */}
            <Stat label="Tickets held" value={num(stats.ticketsBought)} />
            <Stat label="Spent on tickets" value={usdt(stats.spentUsdt)} unit={PLATFORM_NATIVE_SYMBOL} />
            <Stat label="Gifts sent" value={num(stats.giftsSent)} />
            <Stat label="Gifts received" value={num(stats.giftsReceived)} />
            <Stat label="Wins" value={num(stats.wins)} />
            <Stat label="Total won" value={usdt(stats.totalWonUsdt)} unit={PLATFORM_NATIVE_SYMBOL} gold />
            <Stat label="Points" value={num(u.points)} />
            <Stat label="Deposited" value={usdt(stats.depositsUsdt)} unit={PLATFORM_NATIVE_SYMBOL} />
            <Stat label="Withdrawn" value={usdt(stats.withdrawalsUsdt)} unit={PLATFORM_NATIVE_SYMBOL} />
            <Stat label="Followers" value={num(u.followers)} />
            <Stat label="Following" value={num(u.following)} />
          </div>
        </div>
      </section>

      {/* ── lottery hosting quota ── the real numbers the publish gate enforces (plan cap + live
           bonus gifts), replacing the old PRO pill that reflected the parked `subscriptions` table
           and granted nothing. Only creators have hosting quota at all. ── */}
      {quota.isCreator && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h">
            <h3>Lottery hosting</h3>
            <span>{quota.planName}{quota.activeSub ? ` · expires ${fmtDate(quota.activeSub.expiresAt)}` : ' · free base tier'}</span>
          </div>
          <div className="adm-ministats">
            <Stat label="Monthly cap" value={capText} />
            <Stat label="Used this month" value={num(quota.usedThisMonth)} />
            <Stat label="Bonus lotteries left" value={num(quota.bonusRemaining)} gold={quota.bonusRemaining > 0} />
            <Stat label="Can host now" value={quota.remainingTotal == null ? '∞' : num(quota.remainingTotal)} gold />
          </div>
          {quota.grants.length > 0 && (
            <table className="adm-table" style={{ marginTop: '.6rem' }}>
              <thead><tr><th>Gift</th><th>Source</th><th style={{ textAlign: 'right' }}>Used</th><th>Expires</th><th>Status</th></tr></thead>
              <tbody>
                {quota.grants.map((g) => (
                  <tr key={g.id}>
                    <td>{num(g.extra)} {g.extra === 1 ? 'lottery' : 'lotteries'}{g.note && <div className="muted" style={{ fontSize: '.72rem' }}>{g.note}</div>}</td>
                    <td className="muted">{g.source === 'welcome_bonus' ? 'welcome bonus' : g.grantedByName ? '@' + g.grantedByName : 'admin'}</td>
                    <td className="num">{g.used}/{g.extra}</td>
                    <td className="muted">{fmtDate(g.expiresAt)}</td>
                    <td><span className={`adm-pill ${g.status === 'live' ? 'active' : g.status === 'revoked' ? 'cancelled' : 'draft'}`}>{g.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ── sessions / devices ── */}
      <UserSessions userId={u.id} sessions={sessions} />

      {/* ── lotteries created ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Lotteries created</h3><span>{num(d.lotteries.length)}</span></div>
        {d.lotteries.length === 0 ? <div className="adm-empty">None</div> : (
          <table className="adm-table">
            <thead><tr><th>Title</th><th>Status</th><th style={{ textAlign: 'right' }}>Price</th><th style={{ textAlign: 'right' }}>Collected</th><th style={{ textAlign: 'right' }}>Tickets</th><th>Ends</th><th></th></tr></thead>
            <tbody>
              {d.lotteries.map((l) => (
                <tr key={l.id}>
                  <td><a className="adm-tlink" href={`/lottery/${l.id}`}>{l.title || 'Untitled'}</a></td>
                  <td><span className={`adm-pill ${l.status}`}>{l.status}</span></td>
                  <td className="num">{usdt(l.ticketPriceUsdt)} <span className="muted">USD</span></td>
                  <td className="num">{usdt(l.collectedUsdt)} <span className="muted">{PLATFORM_NATIVE_SYMBOL}</span></td>
                  <td className="num">{num(l.ticketsSold)}</td>
                  <td className="muted">{fmtDate(l.endsAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <EditLottery lotteryId={l.id} creatorId={u.id} title={l.title} ticketPriceUsdt={l.ticketPriceUsdt} endsAt={l.endsAt} timezone={l.timezone} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <section className="adm-grid">
        {/* ── participations ── */}
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Participated in</h3><span>{num(d.participations.length)}</span></div>
          {d.participations.length === 0 ? <div className="adm-empty">None</div> : (
            <table className="adm-table">
              <thead><tr><th>Lottery</th><th>Status</th><th style={{ textAlign: 'right' }}>Tickets</th><th style={{ textAlign: 'right' }}>Spent</th></tr></thead>
              <tbody>
                {d.participations.map((p) => (
                  <tr key={p.lotteryId}>
                    <td><a className="adm-tlink" href={`/lottery/${p.lotteryId}`}>{p.title}</a></td>
                    <td><span className={`adm-pill ${p.status}`}>{p.status}</span></td>
                    <td className="num">{num(p.tickets)}</td>
                    <td className="num">{usdt(p.spentUsdt)} <span className="muted">{PLATFORM_NATIVE_SYMBOL}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* ── wins ── */}
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Wins</h3><span>{num(d.wins.length)}</span></div>
          {d.wins.length === 0 ? <div className="adm-empty">None</div> : (
            <table className="adm-table">
              <thead><tr><th>Lottery</th><th style={{ textAlign: 'right' }}>Place</th><th style={{ textAlign: 'right' }}>Prize</th><th>Paid</th></tr></thead>
              <tbody>
                {d.wins.map((w) => (
                  <tr key={w.id}>
                    <td><a className="adm-tlink" href={`/lottery/${w.lotteryId}`}>{w.title}</a></td>
                    <td className="num">#{w.place}</td>
                    <td className="num">{usdt(w.prizeUsdt)} <span className="muted">{PLATFORM_NATIVE_SYMBOL}</span></td>
                    <td><span className={`adm-pill ${w.paid ? 'completed' : 'pending'}`}>{w.paid ? 'paid' : 'pending'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* ── transactions ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Transactions</h3><span>latest {num(d.transactions.length)}</span></div>
        {d.transactions.length === 0 ? <div className="adm-empty">None</div> : (
          <table className="adm-table">
            <thead><tr><th>Type</th><th>Status</th><th style={{ textAlign: 'right' }}>Amount</th><th>When</th><th>Tx</th></tr></thead>
            <tbody>
              {d.transactions.map((t) => (
                <tr key={t.id}>
                  <td style={{ textTransform: 'capitalize' }}>{t.type.replace(/_/g, ' ')}</td>
                  <td><span className={`adm-pill ${t.status}`}>{t.status}</span></td>
                  <td className="num">{usdt(t.amount)} <span className="muted">{t.currency}</span></td>
                  <td className="muted">{fmtDateTime(t.createdAt)}</td>
                  <td>
                    {t.txHash && !t.txHash.includes('_')
                      ? <a className="adm-tlink mono" href={explorerTxUrl(t.txHash, net)} target="_blank" rel="noreferrer">{t.txHash.slice(0, 8)}…</a>
                      : <span className="muted mono">{t.txHash ? t.txHash.slice(0, 8) + '…' : '—'}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <section className="adm-grid">
        {/* ── messages (composer + thread viewer) ── */}
        <UserMessages userId={u.id} conversations={d.conversations} />

        {/* ── audit trail ── */}
        <div className="adm-panel">
          <div className="adm-panel-h"><h3>Admin actions</h3><span>{num(d.audit.length)}</span></div>
          {d.audit.length === 0 ? <div className="adm-empty">No admin actions yet</div> : (
            <table className="adm-table">
              <thead><tr><th>Action</th><th>When</th></tr></thead>
              <tbody>
                {d.audit.map((a) => (
                  <tr key={a.id}>
                    <td style={{ textTransform: 'capitalize' }}>{a.action.replace(/[._]/g, ' ')}</td>
                    <td className="muted">{fmtDateTime(a.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </>
  )
}
