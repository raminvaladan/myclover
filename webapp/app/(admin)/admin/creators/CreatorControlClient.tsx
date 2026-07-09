'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminSaveCreatorPlan, adminSaveCreatorConfig,
  type ActionResult, type PlanFields,
} from '@/lib/admin/creator-config-actions'

/* Local prop shapes — do NOT import from the server-only data layer into a client component. */
interface Plan {
  code: string
  name: string
  monthlyLotteryCap: number | null
  priceUsdMonthly: number
  yearlyDiscountPercent: number
  sortOrder: number
  isActive: boolean
  isPurchasable: boolean
}
interface Config {
  intake: { mode: 'open' | 'paused'; weeklyApprovalCap: number; minFollowers: number }
  invites: { monthlyQuota: number; establishedMinDays: number; establishedMinLotteries: number; paidPlatformFeePercent: number; inviteExpiryDays: number }
  application: { codeTtlDays: number; mustStayPostedDays: number }
}
interface InviteRow { id: string; inviterName: string | null; inviteeName: string | null; inviteeEmail: string; mode: 'free' | 'paid'; status: string; priceSun: number | null; createdAt: string }
interface SubRow { id: string; userName: string | null; planCode: string; status: string; billingPeriod: string; priceSun: number; startedAt: string | null; expiresAt: string | null }
interface Monitor { counts: { creators: number; activeSubs: number; pendingInvites: number; submittedApps: number }; invites: InviteRow[]; subscriptions: SubRow[] }

const TRX_DECIMALS = 6 // platform native (TRON); the monitor shows native amounts approximately
const trx = (sun: number | null) => sun == null ? '—' : (sun / 10 ** TRX_DECIMALS).toLocaleString(undefined, { maximumFractionDigits: 6 }) + ' TRX'
const fmtDate = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'

type Msg = { kind: 'ok' | 'err'; text: string } | null

/** Shared save-runner: transition + busy + result banner + refresh on a non-pending success. */
function useSaver() {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const run = (fn: () => Promise<ActionResult>, okText: string) => {
    setMsg(null); setBusy(true)
    start(async () => {
      try {
        const r = await fn()
        setBusy(false)
        if (!r.ok) { setMsg({ kind: 'err', text: r.error }); return }
        if (r.pending) { setMsg({ kind: 'ok', text: 'Submitted for approval — a senior admin will review it.' }); return }
        setMsg({ kind: 'ok', text: okText })
        router.refresh()
      } catch (e) {
        setBusy(false); setMsg({ kind: 'err', text: (e as Error)?.message || 'Action failed — please try again.' })
      }
    })
  }
  return { pending, busy, msg, run }
}

function Toggle({ on, onClick, disabled }: { on: boolean; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="adm-switch" data-on={on} disabled={disabled} onClick={onClick} aria-pressed={on} />
}

/* ─────────────────────────── plan editor (one per plan) ─────────────────────────── */

function PlanEditor({ plan, canEdit }: { plan: Plan; canEdit: boolean }) {
  const { pending, busy, msg, run } = useSaver()
  const isStarter = plan.code === 'starter'

  const [name, setName] = useState(plan.name)
  const [unlimited, setUnlimited] = useState(plan.monthlyLotteryCap == null)
  const [cap, setCap] = useState(plan.monthlyLotteryCap == null ? '' : String(plan.monthlyLotteryCap))
  const [price, setPrice] = useState(String(plan.priceUsdMonthly))
  const [disc, setDisc] = useState(String(plan.yearlyDiscountPercent))
  const [sort, setSort] = useState(String(plan.sortOrder))
  const [active, setActive] = useState(plan.isActive)
  const [purchasable, setPurchasable] = useState(plan.isPurchasable)

  const priceNum = Number(price) || 0
  const discNum = Number(disc) || 0
  const yearly = Math.round(priceNum * 12 * (1 - discNum / 100) * 100) / 100

  const save = () => {
    const fields: PlanFields = {
      name,
      monthlyCap: unlimited ? null : Number(cap),
      sortOrder: Number(sort),
      isActive: active,
    }
    if (!isStarter) {
      fields.priceUsdMonthly = Number(price)
      fields.yearlyDiscountPercent = Number(disc)
      fields.isPurchasable = purchasable
    }
    run(() => adminSaveCreatorPlan(plan.code, fields), `Saved the “${plan.name}” plan.`)
  }

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>{plan.name} <span style={{ color: 'var(--muted)', fontWeight: 500 }}>· {plan.code}</span></h3>
        <div style={{ display: 'flex', gap: '.4rem' }}>
          {isStarter && <span className="adm-pill draft">FREE BASE</span>}
          <span className={`adm-pill ${active ? 'active' : 'cancelled'}`}>{active ? 'ACTIVE' : 'HIDDEN'}</span>
        </div>
      </div>

      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '.6rem' }}>{msg.text}</div>}

      <div className="adm-balgrid">
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Display name</span>
          <input className="adm-input" value={name} maxLength={40} disabled={!canEdit} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Sort order</span>
          <input className="adm-input" type="number" min={0} max={999} value={sort} disabled={!canEdit} onChange={(e) => setSort(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Monthly lottery cap {unlimited && '(unlimited)'}</span>
          <input className="adm-input" type="number" min={1} value={cap} disabled={!canEdit || unlimited}
            placeholder={unlimited ? '∞' : ''} onChange={(e) => setCap(e.target.value)} />
        </label>
        <div className="adm-toggle-row" style={{ padding: '.35rem 0 0', borderBottom: 'none', alignItems: 'flex-end' }}>
          <div className="adm-toggle-txt"><b>Unlimited cap</b><span>No monthly limit</span></div>
          <Toggle on={unlimited} disabled={!canEdit} onClick={() => setUnlimited((v) => !v)} />
        </div>

        {!isStarter && (
          <>
            <label className="adm-field" style={{ margin: 0 }}>
              <span>Monthly price (USD)</span>
              <input className="adm-input" type="number" min={0} step="0.01" value={price} disabled={!canEdit} onChange={(e) => setPrice(e.target.value)} />
            </label>
            <label className="adm-field" style={{ margin: 0 }}>
              <span>Yearly discount (%) · yearly ≈ ${yearly.toLocaleString()}</span>
              <input className="adm-input" type="number" min={0} max={100} step="1" value={disc} disabled={!canEdit} onChange={(e) => setDisc(e.target.value)} />
            </label>
          </>
        )}
      </div>

      <div style={{ display: 'flex', gap: '1.4rem', flexWrap: 'wrap', margin: '.2rem 0 .9rem' }}>
        <div className="adm-toggle-row" style={{ padding: 0, borderBottom: 'none', gap: '.6rem' }}>
          <div className="adm-toggle-txt"><b>Active</b><span>Visible on the plans page</span></div>
          <Toggle on={active} disabled={!canEdit} onClick={() => setActive((v) => !v)} />
        </div>
        {!isStarter && (
          <div className="adm-toggle-row" style={{ padding: 0, borderBottom: 'none', gap: '.6rem' }}>
            <div className="adm-toggle-txt"><b>Purchasable</b><span>Creators can buy it</span></div>
            <Toggle on={purchasable} disabled={!canEdit} onClick={() => setPurchasable((v) => !v)} />
          </div>
        )}
      </div>

      {canEdit && (
        <button type="button" className="adm-btn primary" disabled={pending || busy} onClick={save}>
          {busy ? 'Saving…' : `Save ${plan.name}`}
        </button>
      )}
    </div>
  )
}

/* ─────────────────────────── policy forms ─────────────────────────── */

function num(v: string) { return Number(v) }

function IntakeForm({ intake, canEdit }: { intake: Config['intake']; canEdit: boolean }) {
  const { pending, busy, msg, run } = useSaver()
  const [mode, setMode] = useState(intake.mode)
  const [cap, setCap] = useState(String(intake.weeklyApprovalCap))
  const [followers, setFollowers] = useState(String(intake.minFollowers))
  const save = () => run(() => adminSaveCreatorConfig('creator_intake', {
    mode, weekly_approval_cap: num(cap), min_followers: num(followers),
  } as Record<string, unknown>), 'Saved intake settings.')

  return (
    <Panel title="Creator intake (Path 1 — applications)" msg={msg}>
      <div className="adm-toggle-row">
        <div className="adm-toggle-txt"><b>Accepting applications</b><span>Off pauses the “apply to become a creator” flow ({mode})</span></div>
        <Toggle on={mode === 'open'} disabled={!canEdit} onClick={() => setMode((m) => (m === 'open' ? 'paused' : 'open'))} />
      </div>
      <div className="adm-balgrid">
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Weekly approval cap</span>
          <input className="adm-input" type="number" min={0} value={cap} disabled={!canEdit} onChange={(e) => setCap(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Minimum followers to apply</span>
          <input className="adm-input" type="number" min={0} value={followers} disabled={!canEdit} onChange={(e) => setFollowers(e.target.value)} />
        </label>
      </div>
      <SaveBtn canEdit={canEdit} pending={pending} busy={busy} onClick={save} />
    </Panel>
  )
}

function InvitesForm({ invites, canEdit }: { invites: Config['invites']; canEdit: boolean }) {
  const { pending, busy, msg, run } = useSaver()
  const [quota, setQuota] = useState(String(invites.monthlyQuota))
  const [days, setDays] = useState(String(invites.establishedMinDays))
  const [lotteries, setLotteries] = useState(String(invites.establishedMinLotteries))
  const [fee, setFee] = useState(String(invites.paidPlatformFeePercent))
  const [expiry, setExpiry] = useState(String(invites.inviteExpiryDays))
  const save = () => run(() => adminSaveCreatorConfig('creator_invites', {
    monthly_quota: num(quota), established_min_days: num(days), established_min_lotteries: num(lotteries),
    paid_platform_fee_percent: num(fee), invite_expiry_days: num(expiry),
  } as Record<string, unknown>), 'Saved invite settings.')

  return (
    <Panel title="Creator invites (Path 2 — invitations)" msg={msg}>
      <div className="adm-balgrid">
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Invites per creator / month</span>
          <input className="adm-input" type="number" min={0} value={quota} disabled={!canEdit} onChange={(e) => setQuota(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Invite expiry (days)</span>
          <input className="adm-input" type="number" min={1} value={expiry} disabled={!canEdit} onChange={(e) => setExpiry(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Established — min account age (days)</span>
          <input className="adm-input" type="number" min={0} value={days} disabled={!canEdit} onChange={(e) => setDays(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Established — OR min lotteries hosted</span>
          <input className="adm-input" type="number" min={0} value={lotteries} disabled={!canEdit} onChange={(e) => setLotteries(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Paid-invite platform fee (%)</span>
          <input className="adm-input" type="number" min={0} max={100} value={fee} disabled={!canEdit} onChange={(e) => setFee(e.target.value)} />
        </label>
      </div>
      {Number(fee) > 0 && (
        <p className="adm-statusline" style={{ marginTop: 0 }}>
          ⚠️ A non-zero fee <b>disables paid invites</b> in this version — the invite service only supports 100%-to-creator today. Leave it at 0 to keep paid invites working.
        </p>
      )}
      <SaveBtn canEdit={canEdit} pending={pending} busy={busy} onClick={save} />
    </Panel>
  )
}

function ApplicationForm({ application, canEdit }: { application: Config['application']; canEdit: boolean }) {
  const { pending, busy, msg, run } = useSaver()
  const [ttl, setTtl] = useState(String(application.codeTtlDays))
  const [stay, setStay] = useState(String(application.mustStayPostedDays))
  const save = () => run(() => adminSaveCreatorConfig('creator_application', {
    code_ttl_days: num(ttl), must_stay_posted_days: num(stay),
  } as Record<string, unknown>), 'Saved application settings.')

  return (
    <Panel title="Application media kit" msg={msg}>
      <div className="adm-balgrid">
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Unique-code lifetime (days)</span>
          <input className="adm-input" type="number" min={1} value={ttl} disabled={!canEdit} onChange={(e) => setTtl(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Promo must stay posted (days)</span>
          <input className="adm-input" type="number" min={0} value={stay} disabled={!canEdit} onChange={(e) => setStay(e.target.value)} />
        </label>
      </div>
      <SaveBtn canEdit={canEdit} pending={pending} busy={busy} onClick={save} />
    </Panel>
  )
}

function Panel({ title, msg, children }: { title: string; msg: Msg; children: React.ReactNode }) {
  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h"><h3>{title}</h3></div>
      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '.6rem' }}>{msg.text}</div>}
      {children}
    </div>
  )
}

function SaveBtn({ canEdit, pending, busy, onClick }: { canEdit: boolean; pending: boolean; busy: boolean; onClick: () => void }) {
  if (!canEdit) return null
  return (
    <button type="button" className="adm-btn primary" disabled={pending || busy} onClick={onClick}>
      {busy ? 'Saving…' : 'Save'}
    </button>
  )
}

/* ─────────────────────────── main ─────────────────────────── */

export default function CreatorControlClient({ plans, config, monitor, canEdit }: { plans: Plan[]; config: Config; monitor: Monitor; canEdit: boolean }) {
  const c = monitor.counts
  const stats = [
    { label: 'Creators', value: c.creators },
    { label: 'Active plans', value: c.activeSubs },
    { label: 'Pending invites', value: c.pendingInvites },
    { label: 'Apps to review', value: c.submittedApps },
  ]

  return (
    <>
      {!canEdit && (
        <div className="adm-statusline" style={{ marginBottom: '1rem' }}>
          You have <b>view-only</b> access to creator settings — the forms below are read-only.
        </div>
      )}

      {/* headline counts */}
      <div className="adm-grid" style={{ gridTemplateColumns: 'repeat(4,1fr)' }}>
        {stats.map((s) => (
          <div key={s.label} className="adm-panel" style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '1.7rem', fontWeight: 800, color: 'var(--gr)', fontVariantNumeric: 'tabular-nums' }}>{s.value}</div>
            <div style={{ fontSize: '.74rem', color: 'var(--muted)', fontWeight: 600, marginTop: '.15rem' }}>{s.label}</div>
          </div>
        ))}
      </div>

      {/* plan catalog */}
      <h2 style={{ fontSize: '1rem', fontWeight: 700, margin: '1.5rem 0 .8rem' }}>Plan catalog</h2>
      {plans.map((p) => <PlanEditor key={p.code} plan={p} canEdit={canEdit} />)}

      {/* policy */}
      <h2 style={{ fontSize: '1rem', fontWeight: 700, margin: '1.5rem 0 .8rem' }}>Policy</h2>
      <IntakeForm intake={config.intake} canEdit={canEdit} />
      <InvitesForm invites={config.invites} canEdit={canEdit} />
      <ApplicationForm application={config.application} canEdit={canEdit} />

      {/* monitor */}
      <h2 style={{ fontSize: '1rem', fontWeight: 700, margin: '1.5rem 0 .8rem' }}>Recent activity</h2>

      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Invitations</h3><span>{monitor.invites.length} most recent</span></div>
        {monitor.invites.length === 0 ? (
          <p className="adm-statusline" style={{ margin: 0 }}>No invitations yet.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="adm-table">
              <thead><tr><th>Inviter</th><th>Invitee</th><th>Type</th><th>Status</th><th className="num">Price</th><th>Sent</th></tr></thead>
              <tbody>
                {monitor.invites.map((i) => (
                  <tr key={i.id}>
                    <td>{i.inviterName ? '@' + i.inviterName : '—'}</td>
                    <td>{i.inviteeName ? '@' + i.inviteeName : <span className="muted">{i.inviteeEmail}</span>}</td>
                    <td><span className={`adm-pill ${i.mode === 'paid' ? 'prize' : 'confirmed'}`}>{i.mode}</span></td>
                    <td><span className={`adm-pill ${i.status}`}>{i.status}</span></td>
                    <td className="num">{i.mode === 'paid' ? trx(i.priceSun) : '—'}</td>
                    <td className="muted">{fmtDate(i.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Plan subscriptions</h3><span>{monitor.subscriptions.length} most recent</span></div>
        {monitor.subscriptions.length === 0 ? (
          <p className="adm-statusline" style={{ margin: 0 }}>No plan purchases yet.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="adm-table">
              <thead><tr><th>Creator</th><th>Plan</th><th>Billing</th><th>Status</th><th className="num">Paid</th><th>Expires</th></tr></thead>
              <tbody>
                {monitor.subscriptions.map((s) => (
                  <tr key={s.id}>
                    <td>{s.userName ? '@' + s.userName : '—'}</td>
                    <td>{s.planCode}</td>
                    <td className="muted">{s.billingPeriod}</td>
                    <td><span className={`adm-pill ${s.status}`}>{s.status}</span></td>
                    <td className="num">{trx(s.priceSun)}</td>
                    <td className="muted">{fmtDate(s.expiresAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}
