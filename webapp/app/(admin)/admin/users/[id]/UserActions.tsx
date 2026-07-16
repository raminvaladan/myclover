'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminUpdateProfile, adminUpdateUsername, adminUpdateEmail, adminSetPassword,
  adminSendPasswordReset, adminUploadAvatar, adminSetRole, adminAdjustPoints,
  adminGrantCreatorPlan, adminGrantCreatorBonus, adminRevokeCreatorBonus,
  adminSetStatus, adminSetWithdrawalDisabled, adminSetFrozen, adminForceLogout,
  type ActionResult,
} from '@/lib/admin/actions'
import { PLATFORM_NATIVE_SYMBOL } from '@/lib/chains'

type Role = 'user' | 'creator' | 'admin'
type Status = 'active' | 'suspended' | 'banned'
type ModalKey =
  | null | 'profile' | 'username' | 'email' | 'password' | 'reset' | 'avatar' | 'role' | 'points' | 'package'
  | 'status' | 'withdraw' | 'freeze' | 'logout'

/* Local prop shapes — the server-only read model (lib/admin/creator-grants.ts) must not be imported
   into a client component, so its rows are re-declared here structurally. */
export interface GrantRow {
  id: string
  extra: number
  used: number
  remaining: number
  source: 'admin_manual' | 'welcome_bonus'
  note: string | null
  grantedByName: string | null
  expiresAt: string
  createdAt: string
  status: 'live' | 'spent' | 'expired' | 'revoked'
}
export interface QuotaProps {
  isCreator: boolean
  planCode: string
  planName: string
  monthlyCap: number | null
  usedThisMonth: number
  bonusRemaining: number
  remainingTotal: number | null
  activeSub: { planCode: string; planName: string; billingPeriod: string; expiresAt: string } | null
  grants: GrantRow[]
}
export interface PlanOption { code: string; name: string; monthlyCap: number | null }

interface Props {
  userId: string
  displayName: string | null
  username: string | null
  email: string | null
  bio: string | null
  role: Role
  points: number
  status: Status
  withdrawalDisabled: boolean
  frozenUsdt: number
  balanceUsdt: number | null
  quota: QuotaProps
  planOptions: PlanOption[]
}

export default function UserActions(props: Props) {
  const router = useRouter()
  const [open, setOpen] = useState<ModalKey>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const close = () => { if (!busy) { setOpen(null); setErr(null); setLink(null); setPending(false) } }

  // run an action, refresh on success, surface errors. When the caller only has `approval` rights
  // the action returns { ok, pending } — nothing changed yet, so we swap the modal for a
  // "submitted for approval" panel instead of refreshing/closing.
  const run = async (fn: () => Promise<ActionResult>, opts: { keepOpen?: boolean } = {}) => {
    setBusy(true); setErr(null); setPending(false)
    try {
      const r = await fn()
      if (!r.ok) { setErr(r.error); return }
      if (r.pending) { setPending(true); return }
      if (r.link) setLink(r.link)
      router.refresh()
      if (!opts.keepOpen) setOpen(null)
    } catch (e: any) {
      setErr(e?.message || 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy])

  return (
    <>
      <div className="adm-actbar">
        <span className="adm-actbar-l">Profile & account</span>
        <button className="adm-actbtn" onClick={() => setOpen('profile')}>Edit name / bio</button>
        <button className="adm-actbtn" onClick={() => setOpen('avatar')}>Avatar</button>
        <button className="adm-actbtn" onClick={() => setOpen('username')}>Username</button>
        <button className="adm-actbtn" onClick={() => setOpen('email')}>Email</button>
        <button className="adm-actbtn" onClick={() => setOpen('password')}>Set password</button>
        <button className="adm-actbtn" onClick={() => { setLink(null); setOpen('reset') }}>Send reset link</button>
        <button className="adm-actbtn" onClick={() => setOpen('role')}>Role</button>
        <button className="adm-actbtn" onClick={() => setOpen('points')}>Points</button>
        {/* A lottery package raises hosting quota, which only a creator has. Kept visible-but-disabled
            for a regular user so the rule is discoverable rather than a mystery missing button. */}
        <button
          className="adm-actbtn"
          onClick={() => setOpen('package')}
          disabled={!props.quota.isCreator}
          title={props.quota.isCreator ? undefined : 'Only creators can hold a lottery package — change their role to Creator first.'}
        >
          Lottery package
        </button>
      </div>

      <div className="adm-actbar">
        <span className="adm-actbar-l danger">Moderation</span>
        <button className="adm-actbtn" onClick={() => setOpen('status')}>Status</button>
        <button className="adm-actbtn" onClick={() => setOpen('withdraw')}>Withdrawals</button>
        <button className="adm-actbtn" onClick={() => setOpen('freeze')}>Freeze balance</button>
        <button className="adm-actbtn" onClick={() => setOpen('logout')}>Force logout</button>
      </div>

      {open && (
        <div className="adm-modal-overlay" onMouseDown={close}>
          <div className="adm-modal" onMouseDown={(e) => e.stopPropagation()}>
            {pending ? <PendingPanel onClose={close} /> : <>
            {open === 'profile' && <ProfileForm {...props} run={run} busy={busy} err={err} />}
            {open === 'username' && <UsernameForm {...props} run={run} busy={busy} err={err} />}
            {open === 'email' && <EmailForm {...props} run={run} busy={busy} err={err} />}
            {open === 'password' && <PasswordForm {...props} run={run} busy={busy} err={err} />}
            {open === 'reset' && <ResetForm {...props} run={run} busy={busy} err={err} link={link} />}
            {open === 'avatar' && <AvatarForm {...props} run={run} busy={busy} err={err} />}
            {open === 'role' && <RoleForm {...props} run={run} busy={busy} err={err} />}
            {open === 'points' && <PointsForm {...props} run={run} busy={busy} err={err} />}
            {open === 'package' && <PackageForm {...props} run={run} busy={busy} err={err} />}
            {open === 'status' && <StatusForm {...props} run={run} busy={busy} err={err} />}
            {open === 'withdraw' && <WithdrawForm {...props} run={run} busy={busy} err={err} />}
            {open === 'freeze' && <FreezeForm {...props} run={run} busy={busy} err={err} />}
            {open === 'logout' && <LogoutForm {...props} run={run} busy={busy} err={err} />}
            </>}
            <button className="adm-modal-x" onClick={close} aria-label="Close">×</button>
          </div>
        </div>
      )}
    </>
  )
}

/* ── shared bits ── */
type FormBits = Props & {
  run: (fn: () => Promise<ActionResult>, opts?: { keepOpen?: boolean }) => Promise<void>
  busy: boolean
  err: string | null
}
const Head = ({ title, sub }: { title: string; sub?: string }) => (
  <div className="adm-modal-h"><h3>{title}</h3>{sub && <p>{sub}</p>}</div>
)
const Err = ({ err }: { err: string | null }) => err ? <div className="adm-err">{err}</div> : null
const Foot = ({ busy, label, onSave, danger }: { busy: boolean; label: string; onSave: () => void; danger?: boolean }) => (
  <div className="adm-modal-foot">
    <button className={`adm-btn ${danger ? 'danger' : 'primary'}`} onClick={onSave} disabled={busy}>
      {busy ? 'Working…' : label}
    </button>
  </div>
)

// Shown after an action that the admin can only REQUEST (capability = approval): it was queued,
// not applied, so a senior admin must review it first.
const PendingPanel = ({ onClose }: { onClose: () => void }) => (
  <>
    <Head title="Submitted for approval" sub="You don’t have direct permission for this, so it was sent to a senior admin to review." />
    <div className="adm-ok">Request queued — you’ll be notified once it’s approved or declined.</div>
    <div className="adm-modal-foot"><button className="adm-btn primary" onClick={onClose}>Done</button></div>
  </>
)

/* ── forms ── */
function ProfileForm({ userId, displayName, bio, run, busy, err }: FormBits) {
  const [name, setName] = useState(displayName || '')
  const [b, setB] = useState(bio || '')
  return (
    <>
      <Head title="Edit profile" />
      <label className="adm-field"><span>Display name</span>
        <input className="adm-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></label>
      <label className="adm-field"><span>Bio</span>
        <textarea className="adm-input adm-textarea" value={b} onChange={(e) => setB(e.target.value)} maxLength={300} rows={3} /></label>
      <Err err={err} />
      <Foot busy={busy} label="Save" onSave={() => run(() => adminUpdateProfile(userId, { display_name: name, bio: b }))} />
    </>
  )
}

function UsernameForm({ userId, username, run, busy, err }: FormBits) {
  const [v, setV] = useState(username || '')
  return (
    <>
      <Head title="Change username" sub="Bypasses the 30-day cooldown. Must be unique." />
      <label className="adm-field"><span>Username</span>
        <div className="adm-prefix"><i>@</i>
          <input className="adm-input" value={v} onChange={(e) => setV(e.target.value)} maxLength={30} spellCheck={false} /></div>
      </label>
      <Err err={err} />
      <Foot busy={busy} label="Save username" onSave={() => run(() => adminUpdateUsername(userId, v))} />
    </>
  )
}

function EmailForm({ userId, email, run, busy, err }: FormBits) {
  const [v, setV] = useState(email || '')
  return (
    <>
      <Head title="Change email" sub="Updates the login email and marks it confirmed." />
      <label className="adm-field"><span>Email</span>
        <input className="adm-input" type="email" value={v} onChange={(e) => setV(e.target.value)} spellCheck={false} /></label>
      <Err err={err} />
      <Foot busy={busy} label="Save email" onSave={() => run(() => adminUpdateEmail(userId, v))} />
    </>
  )
}

function PasswordForm({ userId, run, busy, err }: FormBits) {
  const [v, setV] = useState('')
  const [show, setShow] = useState(false)
  return (
    <>
      <Head title="Set new password" sub="The user can sign in with this immediately." />
      <label className="adm-field"><span>New password (min 8 chars)</span>
        <input className="adm-input" type={show ? 'text' : 'password'} value={v} onChange={(e) => setV(e.target.value)} /></label>
      <label className="adm-check"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password</label>
      <Err err={err} />
      <Foot busy={busy} label="Set password" onSave={() => run(() => adminSetPassword(userId, v))} />
    </>
  )
}

function ResetForm({ userId, email, run, busy, err, link }: FormBits & { link: string | null }) {
  const copy = () => { if (link) navigator.clipboard?.writeText(link) }
  return (
    <>
      <Head title="Password reset link" sub={email ? `Generate a recovery link for ${email}` : 'No email on file'} />
      {link ? (
        <>
          <div className="adm-ok">Link generated — copy and send it to the user.</div>
          <div className="adm-linkbox"><input className="adm-input mono" readOnly value={link} onFocus={(e) => e.target.select()} />
            <button className="adm-btn ghost" onClick={copy}>Copy</button></div>
        </>
      ) : (
        <>
          <Err err={err} />
          <Foot busy={busy} label="Generate link" onSave={() => run(() => adminSendPasswordReset(userId), { keepOpen: true })} />
        </>
      )}
    </>
  )
}

function AvatarForm({ userId, run, busy, err }: FormBits) {
  const ref = useRef<HTMLInputElement>(null)
  const save = () => {
    const f = ref.current?.files?.[0]
    if (!f) return
    const fd = new FormData(); fd.set('userId', userId); fd.set('file', f)
    run(() => adminUploadAvatar(fd))
  }
  return (
    <>
      <Head title="Upload avatar" sub="PNG, JPG, WEBP or GIF · up to 2 MB" />
      <input ref={ref} className="adm-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" />
      <Err err={err} />
      <Foot busy={busy} label="Upload" onSave={save} />
    </>
  )
}

function RoleForm({ userId, role, run, busy, err }: FormBits) {
  const [v, setV] = useState<Role>(role)
  return (
    <>
      <Head title="Change role" sub="Creator unlocks lottery hosting (auto-verified)." />
      <label className="adm-field"><span>Role</span>
        <select className="adm-input" value={v} onChange={(e) => setV(e.target.value as Role)}>
          <option value="user">User</option>
          <option value="creator">Creator</option>
          <option value="admin">Admin</option>
        </select></label>
      <Err err={err} />
      <Foot busy={busy} label="Save role" onSave={() => run(() => adminSetRole(userId, v))} />
    </>
  )
}

function PointsForm({ userId, points, run, busy, err }: FormBits) {
  const [delta, setDelta] = useState('')
  const [note, setNote] = useState('')
  const n = parseInt(delta, 10)
  return (
    <>
      <Head title="Adjust points" sub={`Current balance: ${points.toLocaleString()} pts`} />
      <label className="adm-field"><span>Change (e.g. 50 or -20)</span>
        <input className="adm-input" type="number" value={delta} onChange={(e) => setDelta(e.target.value)} /></label>
      <label className="adm-field"><span>Note (optional)</span>
        <input className="adm-input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={140} /></label>
      <Err err={err} />
      <Foot busy={busy} label="Apply" onSave={() => run(() => adminAdjustPoints(userId, n, note))} />
    </>
  )
}

/* ── lottery package (users.creator_grants) ──
   Replaces the old Pro tool. Two levers, because they behave differently:
     Plan  — raises the MONTHLY CAP for N days. Resets and re-grants every calendar month.
     Bonus — a one-off pile of extra lotteries spent only after the cap runs out. Never re-grants.
   The catalog + quota are read server-side and passed down, so this stays a pure form. */

const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000))

function PackageForm({ userId, quota, planOptions, run, busy, err }: FormBits) {
  const [tab, setTab] = useState<'bonus' | 'plan'>('bonus')

  const [extra, setExtra] = useState('10')
  const [bonusDays, setBonusDays] = useState('30')
  const [bonusNote, setBonusNote] = useState('')

  const giftable = planOptions.filter((p) => p.code !== 'starter')
  const [planCode, setPlanCode] = useState(giftable[0]?.code || '')
  const [planDays, setPlanDays] = useState('30')

  const capText = quota.monthlyCap == null ? 'unlimited' : String(quota.monthlyCap)
  const extraNum = parseInt(extra, 10)
  const bonusDaysNum = parseInt(bonusDays, 10)
  const planDaysNum = parseInt(planDays, 10)
  const bonusValid = Number.isInteger(extraNum) && extraNum >= 1 && Number.isInteger(bonusDaysNum) && bonusDaysNum >= 1
  const planValid = !!planCode && Number.isInteger(planDaysNum) && planDaysNum >= 1

  const liveGrants = quota.grants.filter((g) => g.status === 'live')

  return (
    <>
      <Head
        title="Lottery package"
        sub={`Current plan: ${quota.planName} · ${capText} per month · ${quota.usedThisMonth} used this month${quota.bonusRemaining > 0 ? ` · ${quota.bonusRemaining} bonus left` : ''}`}
      />

      {quota.activeSub && (
        <div className="adm-statusline">
          Active plan <b>{quota.activeSub.planName}</b> ({quota.activeSub.billingPeriod}) expires {fmtDay(quota.activeSub.expiresAt)} — in {daysLeft(quota.activeSub.expiresAt)} days.
        </div>
      )}

      <div className="adm-actbar" style={{ margin: '0 0 .8rem' }}>
        <button className="adm-actbtn" data-on={tab === 'bonus'} onClick={() => setTab('bonus')}
          style={tab === 'bonus' ? { borderColor: 'var(--gr)', color: 'var(--gr)', fontWeight: 700 } : undefined}>
          Extra lotteries
        </button>
        <button className="adm-actbtn" data-on={tab === 'plan'} onClick={() => setTab('plan')}
          style={tab === 'plan' ? { borderColor: 'var(--gr)', color: 'var(--gr)', fontWeight: 700 } : undefined}>
          Gift a plan
        </button>
      </div>

      {tab === 'bonus' ? (
        <>
          <p className="adm-statusline" style={{ marginTop: 0 }}>
            A one-off top-up on top of their plan. Spent only once their monthly {capText === 'unlimited' ? 'allowance' : `${capText}`} runs out,
            so it is never quietly absorbed by quota they already had. Does not renew.
          </p>
          <label className="adm-field"><span>Extra lotteries</span>
            <input className="adm-input" type="number" min={1} max={10000} value={extra} onChange={(e) => setExtra(e.target.value)} /></label>
          <label className="adm-field"><span>Usable within (days)</span>
            <input className="adm-input" type="number" min={1} max={3650} value={bonusDays} onChange={(e) => setBonusDays(e.target.value)} /></label>
          <label className="adm-field"><span>Note (optional — shown to the creator)</span>
            <input className="adm-input" value={bonusNote} maxLength={140} onChange={(e) => setBonusNote(e.target.value)} /></label>
          <Err err={err} />
          <Foot
            busy={busy || !bonusValid}
            label={bonusValid ? `Gift ${extraNum} ${extraNum === 1 ? 'lottery' : 'lotteries'}` : 'Gift lotteries'}
            onSave={() => run(() => adminGrantCreatorBonus(userId, extraNum, bonusDaysNum, bonusNote))}
          />
        </>
      ) : (
        <>
          <p className="adm-statusline" style={{ marginTop: 0 }}>
            Gives them a paid package free for a while — it raises their <b>monthly cap</b>, which re-grants every
            calendar month until it expires. Replaces any plan they already have.
          </p>
          {giftable.length === 0 ? (
            <div className="adm-err">No giftable plans in the catalog.</div>
          ) : (
            <>
              <label className="adm-field"><span>Plan</span>
                <select className="adm-input" value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
                  {giftable.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name} — {p.monthlyCap == null ? 'unlimited' : `${p.monthlyCap}/month`}
                    </option>
                  ))}
                </select></label>
              <label className="adm-field"><span>Free for (days)</span>
                <input className="adm-input" type="number" min={1} max={3650} value={planDays} onChange={(e) => setPlanDays(e.target.value)} /></label>
              <Err err={err} />
              <Foot
                busy={busy || !planValid}
                label="Gift plan"
                onSave={() => run(() => adminGrantCreatorPlan(userId, planCode, planDaysNum))}
              />
            </>
          )}
        </>
      )}

      {/* live gifts — revoke reclaims only what is still unspent */}
      {liveGrants.length > 0 && (
        <>
          <div className="adm-panel-h" style={{ marginTop: '1.2rem' }}><h3>Live gifts</h3></div>
          <table className="adm-table">
            <thead><tr><th>Gift</th><th>Used</th><th>Expires</th><th></th></tr></thead>
            <tbody>
              {liveGrants.map((g) => (
                <tr key={g.id}>
                  <td>
                    {g.extra} {g.extra === 1 ? 'lottery' : 'lotteries'}
                    <span className="muted"> · {g.source === 'welcome_bonus' ? 'welcome bonus' : g.grantedByName ? '@' + g.grantedByName : 'admin'}</span>
                    {g.note && <div className="muted" style={{ fontSize: '.72rem' }}>{g.note}</div>}
                  </td>
                  <td className="num">{g.used}/{g.extra}</td>
                  <td className="muted">{fmtDay(g.expiresAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="adm-btn ghost" disabled={busy}
                      onClick={() => run(() => adminRevokeCreatorBonus(userId, g.id), { keepOpen: true })}>
                      Revoke {g.remaining}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  )
}

function StatusForm({ userId, status, run, busy, err }: FormBits) {
  const [v, setV] = useState<Status>(status)
  return (
    <>
      <Head title="Account status" sub="Banned = blocked from the app + can't log in. Suspended = can browse but can't withdraw." />
      <label className="adm-field"><span>Status</span>
        <select className="adm-input" value={v} onChange={(e) => setV(e.target.value as Status)}>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="banned">Banned</option>
        </select></label>
      {v === 'banned' && <div className="adm-err">This signs the user out everywhere and blocks future logins.</div>}
      <Err err={err} />
      <Foot busy={busy} danger={v !== 'active'} label="Save status" onSave={() => run(() => adminSetStatus(userId, v))} />
    </>
  )
}

function WithdrawForm({ userId, withdrawalDisabled, run, busy, err }: FormBits) {
  return (
    <>
      <Head title="Withdrawal access" sub="Blocks all on-chain withdrawals from this account, without changing the balance." />
      <div className="adm-statusline">
        Currently: <b className={withdrawalDisabled ? 'off' : 'on'}>{withdrawalDisabled ? 'DISABLED' : 'ENABLED'}</b>
      </div>
      <Err err={err} />
      <Foot
        busy={busy}
        danger={!withdrawalDisabled}
        label={withdrawalDisabled ? 'Re-enable withdrawals' : 'Disable withdrawals'}
        onSave={() => run(() => adminSetWithdrawalDisabled(userId, !withdrawalDisabled))}
      />
    </>
  )
}

function FreezeForm({ userId, frozenUsdt, balanceUsdt, run, busy, err }: FormBits) {
  const [v, setV] = useState(frozenUsdt ? String(frozenUsdt) : '')
  const amt = parseFloat(v)
  return (
    <>
      <Head title="Freeze balance" sub={`A logical hold (${PLATFORM_NATIVE_SYMBOL}): funds stay in the wallet but can't be withdrawn.`} />
      <div className="adm-statusline">
        On-chain balance: <b>{balanceUsdt == null ? '—' : balanceUsdt.toFixed(2)} {PLATFORM_NATIVE_SYMBOL}</b> · Currently frozen: <b>{frozenUsdt.toFixed(2)} {PLATFORM_NATIVE_SYMBOL}</b>
      </div>
      <label className="adm-field"><span>Freeze amount ({PLATFORM_NATIVE_SYMBOL}) — set 0 to unfreeze</span>
        <input className="adm-input" type="number" min={0} step="0.01" value={v} onChange={(e) => setV(e.target.value)} placeholder="0.00" /></label>
      <Err err={err} />
      <div className="adm-modal-foot">
        {frozenUsdt > 0 && <button className="adm-btn ghost" disabled={busy} onClick={() => run(() => adminSetFrozen(userId, 0))}>Unfreeze all</button>}
        <button className="adm-btn primary" disabled={busy} onClick={() => run(() => adminSetFrozen(userId, isNaN(amt) ? 0 : amt))}>
          {busy ? 'Working…' : 'Save freeze'}
        </button>
      </div>
    </>
  )
}

function LogoutForm({ userId, run, busy, err }: FormBits) {
  return (
    <>
      <Head title="Force log out" sub="Revokes all active sessions. The user can sign back in (use Ban to block re-login)." />
      <Err err={err} />
      <Foot busy={busy} danger label="Force log out everywhere" onSave={() => run(() => adminForceLogout(userId))} />
    </>
  )
}
