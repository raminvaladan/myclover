'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminUpdateProfile, adminUpdateUsername, adminUpdateEmail, adminSetPassword,
  adminSendPasswordReset, adminUploadAvatar, adminSetRole, adminAdjustPoints, adminSetPro,
  type ActionResult,
} from '@/lib/admin/actions'

type Role = 'user' | 'creator' | 'admin'
type ModalKey = null | 'profile' | 'username' | 'email' | 'password' | 'reset' | 'avatar' | 'role' | 'points' | 'pro'

interface Props {
  userId: string
  displayName: string | null
  username: string | null
  email: string | null
  bio: string | null
  role: Role
  points: number
  proActive: boolean
}

export default function UserActions(props: Props) {
  const router = useRouter()
  const [open, setOpen] = useState<ModalKey>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)

  const close = () => { if (!busy) { setOpen(null); setErr(null); setLink(null) } }

  // run an action, refresh on success, surface errors
  const run = async (fn: () => Promise<ActionResult>, opts: { keepOpen?: boolean } = {}) => {
    setBusy(true); setErr(null)
    try {
      const r = await fn()
      if (!r.ok) { setErr(r.error); return }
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
        <button className="adm-actbtn" onClick={() => setOpen('pro')}>Pro</button>
      </div>

      {open && (
        <div className="adm-modal-overlay" onMouseDown={close}>
          <div className="adm-modal" onMouseDown={(e) => e.stopPropagation()}>
            {open === 'profile' && <ProfileForm {...props} run={run} busy={busy} err={err} />}
            {open === 'username' && <UsernameForm {...props} run={run} busy={busy} err={err} />}
            {open === 'email' && <EmailForm {...props} run={run} busy={busy} err={err} />}
            {open === 'password' && <PasswordForm {...props} run={run} busy={busy} err={err} />}
            {open === 'reset' && <ResetForm {...props} run={run} busy={busy} err={err} link={link} />}
            {open === 'avatar' && <AvatarForm {...props} run={run} busy={busy} err={err} />}
            {open === 'role' && <RoleForm {...props} run={run} busy={busy} err={err} />}
            {open === 'points' && <PointsForm {...props} run={run} busy={busy} err={err} />}
            {open === 'pro' && <ProForm {...props} run={run} busy={busy} err={err} />}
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

function ProForm({ userId, proActive, run, busy, err }: FormBits) {
  const [days, setDays] = useState('30')
  if (proActive) {
    return (
      <>
        <Head title="Pro subscription" sub="This user currently has active Pro." />
        <Err err={err} />
        <Foot busy={busy} danger label="Revoke Pro" onSave={() => run(() => adminSetPro(userId, 'revoke'))} />
      </>
    )
  }
  return (
    <>
      <Head title="Grant Pro" sub="Activates Pro for the chosen number of days (free)." />
      <label className="adm-field"><span>Days</span>
        <input className="adm-input" type="number" value={days} onChange={(e) => setDays(e.target.value)} min={1} /></label>
      <Err err={err} />
      <Foot busy={busy} label="Grant Pro" onSave={() => run(() => adminSetPro(userId, 'grant', parseInt(days, 10) || 30))} />
    </>
  )
}
