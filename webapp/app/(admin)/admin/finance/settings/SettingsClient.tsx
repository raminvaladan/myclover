'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminGenerateWallet, adminSetActiveWallet, adminDeleteWallet, adminSweepNow, adminSweepGameNow,
  adminSaveSettings, type ActionResult,
} from '@/lib/admin/finance-actions'
import { PLATFORM_NATIVE_SYMBOL, PLATFORM_NATIVE_SWEEP_HEADROOM } from '@/lib/chains'

/**
 * MY CLOVER — admin ▸ Finance settings.
 *
 * The treasury has exactly one exit: sweep a wallet to the cold address registered for it. Nothing on
 * this page lets an admin type a payout destination and send funds there in the same request, so a
 * stolen admin session cannot drain the treasury in one move. Re-pointing a cold address is the move
 * that matters, and it is a two-step, confirmed, alert-raising change.
 *
 * Everything editable is a draft until "Save changes" — the switches included — so the screen never
 * shows a policy that isn't the one in force. Sweeping is blocked while its destination is unsaved.
 */

type Role = 'platform_fee' | 'pro'
const ROLES: Role[] = ['platform_fee', 'pro']
const TITLE: Record<Role, string> = { platform_fee: 'Platform fee', pro: 'Pro' }
const SUBTITLE: Record<Role, string> = {
  platform_fee: 'Collects the platform’s cut of every ticket sale',
  pro: 'Collects creator plan & invite income',
}

interface WalletLite { id: string; role: Role; address: string; isActive: boolean; native: number | null }
interface RoleSettings {
  coldWalletAddress: string | null
  sweepThreshold: number
  sweepReserve: number
  autoSweepEnabled: boolean
  coldUpdatedAt: string | null
}
interface Settings {
  roles: Record<Role, RoleSettings>
  trxUsdRate: number
  gasLowThresholdTrx: number
  autoAlertEnabled: boolean
}

/**
 * A per-game wallet, as this screen needs it.
 *
 * <b>The one thing that makes it different from a treasury wallet, and the reason it gets its own
 * section rather than a third entry in ROLES:</b> its balance is not all the platform's. Between a
 * match's two settlement legs it holds a loser's stake that is owed to a winner. So the numbers this
 * screen shows — and the sweep it offers — are built around `sweepable`, never around `balance`.
 */
interface GameWalletLite {
  gameSlug: string
  gameName: string
  role: string
  /** null ⇒ this game has NO wallet on the active network yet. See the not-minted branch below. */
  address: string | null
  balance: number | null
  owedToWinners: number
  matchesInFlight: number
  rakeEarned: number
  rakeSwept: number
  reserve: number
  threshold: number
  destination: string | null
  autoSweepEnabled: boolean
  sweepable: number | null
}

const TRON_ADDR = /^T[1-9A-HJ-NP-Za-km-z]{33}$/
const N = PLATFORM_NATIVE_SYMBOL

const short = (a: string) => (a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a)
const amt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const num = (s: string) => Number(s.trim())
const validNum = (s: string) => s.trim() !== '' && Number.isFinite(num(s)) && num(s) >= 0

/** What a sweep would actually send: balance − admin reserve − the native burn headroom. */
const sweepable = (native: number | null, reserve: number) =>
  native === null ? 0 : Math.max(0, native - reserve - PLATFORM_NATIVE_SWEEP_HEADROOM)

/* ───────────────────────────── small parts ───────────────────────────── */

function Icon({ name }: { name: 'fee' | 'pro' | 'snow' | 'shield' | 'copy' | 'check' | 'dice' }) {
  const p: Record<typeof name, string> = {
    fee: 'M3 10h18M7 15h4m-6 5h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
    pro: 'M12 3l2.6 5.6 6.1.8-4.5 4.2 1.2 6.1L12 16.8 6.6 19.7l1.2-6.1L3.3 9.4l6.1-.8L12 3z',
    snow: 'M12 2v20M4.5 6.5l15 11M19.5 6.5l-15 11',
    shield: 'M12 3l7 3v6c0 4.4-3 8.2-7 9-4-.8-7-4.6-7-9V6l7-3z',
    copy: 'M8 8V5a2 2 0 012-2h9a2 2 0 012 2v9a2 2 0 01-2 2h-3M5 8h9a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2v-9a2 2 0 012-2z',
    check: 'M20 6L9 17l-5-5',
    dice: 'M4 4h16v16H4zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01',
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={p[name]} />
    </svg>
  )
}

function CopyBtn({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button" className="fs-copy" title={`Copy ${label}`} aria-label={`Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setDone(true)
          setTimeout(() => setDone(false), 1400)
        } catch { /* clipboard blocked — the address is selectable on screen anyway */ }
      }}
    >
      <Icon name={done ? 'check' : 'copy'} />
    </button>
  )
}

/**
 * Money/security confirmations. `phrase` forces the operator to read the thing they are approving —
 * the destination's last six characters for a sweep, the word CHANGE for a re-point — instead of
 * dismissing a browser `confirm()` on muscle memory.
 */
function Dialog({ title, danger, phrase, phraseHint, confirmLabel, busy, onCancel, onConfirm, children }: {
  title: string; danger?: boolean; phrase?: string; phraseHint?: string
  confirmLabel: string; busy: boolean
  onCancel: () => void; onConfirm: () => void; children: React.ReactNode
}) {
  const [typed, setTyped] = useState('')
  const ok = !phrase || typed.trim().toUpperCase() === phrase.toUpperCase()
  return (
    <div className="fs-dlg-back" role="presentation" onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel() }}>
      <div
        className="fs-dlg" role="dialog" aria-modal="true" aria-label={title}
        onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onCancel() }}
      >
        <h3 className={danger ? 'danger' : undefined}>{title}</h3>
        <div className="fs-dlg-body">{children}</div>
        {phrase && (
          <label className="adm-field">
            <span>{phraseHint || `Type ${phrase} to confirm`}</span>
            <input
              className="adm-input mono" autoFocus value={typed} spellCheck={false} autoComplete="off"
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && ok && !busy) onConfirm() }}
            />
          </label>
        )}
        <div className="fs-dlg-actions">
          {/* focused when there's no phrase field, so Escape reaches the dialog's keydown handler */}
          <button type="button" className="adm-btn ghost" autoFocus={!phrase} disabled={busy} onClick={onCancel}>Cancel</button>
          <button
            type="button" className={`adm-btn ${danger ? 'danger' : 'primary'}`}
            disabled={!ok || busy} onClick={onConfirm}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ───────────────────────────── page ───────────────────────────── */

interface Draft { cold: string; threshold: string; reserve: string; auto: boolean }
type Drafts = Record<Role, Draft> & { rate: string; games: Record<string, Draft> }

/** Structural mirror of the server's SaveSettingsInput — only the changed fields are sent. */
interface RolePatch { coldWalletAddress?: string; sweepThreshold?: number; sweepReserve?: number; autoSweepEnabled?: boolean }
interface SavePayload {
  platform_fee?: RolePatch; pro?: RolePatch
  games?: Record<string, RolePatch>
  trxUsdRate?: number
}

const toDraft = (r: RoleSettings): Draft => ({
  cold: r.coldWalletAddress ?? '',
  threshold: String(r.sweepThreshold),
  reserve: String(r.sweepReserve),
  auto: r.autoSweepEnabled,
})

const gameToDraft = (g: GameWalletLite): Draft => ({
  cold: g.destination ?? '',
  threshold: String(g.threshold),
  reserve: String(g.reserve),
  auto: g.autoSweepEnabled,
})

type Confirm =
  | { kind: 'save'; changes: { role: string; from: string | null; to: string }[] }
  | { kind: 'sweep'; role: Role; amount: number; to: string }
  | { kind: 'sweepGame'; game: GameWalletLite; amount: number; to: string }
  | { kind: 'delete'; wallet: WalletLite }

export default function SettingsClient(
  { settings, wallets, games }: { settings: Settings; wallets: WalletLite[]; games: GameWalletLite[] },
) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [confirming, setConfirming] = useState<Confirm | null>(null)

  const baseline = useMemo<Drafts>(() => ({
    platform_fee: toDraft(settings.roles.platform_fee),
    pro: toDraft(settings.roles.pro),
    rate: String(settings.trxUsdRate),
    games: Object.fromEntries(games.map((g) => [g.gameSlug, gameToDraft(g)])),
  }), [settings, games])

  const [base, setBase] = useState<Drafts>(baseline)
  const [draft, setDraft] = useState<Drafts>(baseline)
  // Which cold-address inputs the admin has deliberately unlocked. A registered address is read-only
  // until then, so it can't be edited by a stray click or an autofill.
  const [unlocked, setUnlocked] = useState<Record<string, boolean>>({ platform_fee: false, pro: false })

  const active = (role: Role) => wallets.find((w) => w.role === role && w.isActive)
  const previous = (role: Role) => wallets.filter((w) => w.role === role && !w.isActive)

  const setRole = (role: Role, patch: Partial<Draft>) =>
    setDraft((d) => ({ ...d, [role]: { ...d[role], ...patch } } as Drafts))

  const setGame = (slug: string, patch: Partial<Draft>) =>
    setDraft((d) => ({ ...d, games: { ...d.games, [slug]: { ...d.games[slug], ...patch } } }))

  const coldDirty = (role: Role) => draft[role].cold.trim() !== base[role].cold.trim()
  const gameColdDirty = (slug: string) =>
    (draft.games[slug]?.cold ?? '').trim() !== (base.games[slug]?.cold ?? '').trim()
  const dirty = JSON.stringify(draft) !== JSON.stringify(base)
  const offline = wallets.some((w) => w.native === null)

  const PENDING_TEXT = 'Submitted for approval — a senior admin will review it.'

  // Every outcome closes the open dialog: the result banner lives on the page behind it, so leaving the
  // dialog up on failure would hide the very message explaining what went wrong.
  const run = (key: string, fn: () => Promise<ActionResult>, okText: string, after?: () => void) => {
    setMsg(null); setBusy(key)
    start(async () => {
      try {
        const r = await fn()
        setBusy(''); setConfirming(null)
        if (!r.ok) { setMsg({ kind: 'err', text: r.error }); return }
        // approval-level admin: queued, not applied — don't refresh (nothing changed yet)
        if (r.pending) { setMsg({ kind: 'ok', text: PENDING_TEXT }); return }
        setMsg({ kind: 'ok', text: okText })
        after?.()
        router.refresh()
      } catch (e) {
        // A thrown Server Action (e.g. a backend 500) must never blow up the whole page via the error
        // boundary — surface it inline so the admin sees the reason and can retry.
        setBusy(''); setConfirming(null)
        setMsg({ kind: 'err', text: (e as Error)?.message || 'Action failed — please try again.' })
      }
    })
  }

  /* ── validation + save ── */

  const invalid = (): string | null => {
    for (const role of ROLES) {
      const d = draft[role]
      const cold = d.cold.trim()
      if (cold && !TRON_ADDR.test(cold)) return `The ${TITLE[role]} cold address is not a valid TRON address.`
      if (active(role) && cold && cold === active(role)!.address) return `The ${TITLE[role]} cold address cannot be the wallet's own address.`
      if (!validNum(d.threshold)) return `${TITLE[role]}: sweep threshold must be a number ≥ 0.`
      if (!validNum(d.reserve)) return `${TITLE[role]}: sweep reserve must be a number ≥ 0.`
      if (d.auto && !cold) return `${TITLE[role]}: auto-sweep needs a cold address.`
    }
    for (const g of games) {
      const d = draft.games[g.gameSlug]
      if (!d) continue
      const cold = d.cold.trim()
      if (cold && !TRON_ADDR.test(cold)) return `The ${g.gameName} wallet destination is not a valid TRON address.`
      if (cold === g.address) return `The ${g.gameName} destination cannot be the wallet's own address.`
      if (!validNum(d.threshold)) return `${g.gameName}: sweep threshold must be a number ≥ 0.`
      if (!validNum(d.reserve)) return `${g.gameName}: reserve must be a number ≥ 0.`
      if (d.auto && !cold) return `${g.gameName}: auto-sweep needs a destination address.`
    }
    if (!validNum(draft.rate)) return 'Fallback price must be a number ≥ 0.'
    return null
  }

  const coldChanges = () => [
    ...ROLES.filter((r) => coldDirty(r)).map((r) => ({ role: TITLE[r], from: base[r].cold.trim() || null, to: draft[r].cold.trim() })),
    ...games.filter((g) => gameColdDirty(g.gameSlug)).map((g) => ({
      role: g.gameName, from: (base.games[g.gameSlug]?.cold ?? '').trim() || null, to: draft.games[g.gameSlug].cold.trim(),
    })),
  ]

  const diffDraft = (d: Draft, b: Draft): RolePatch => {
    const r: RolePatch = {}
    if (d.cold.trim() !== b.cold.trim()) r.coldWalletAddress = d.cold.trim()
    if (d.threshold !== b.threshold) r.sweepThreshold = num(d.threshold)
    if (d.reserve !== b.reserve) r.sweepReserve = num(d.reserve)
    if (d.auto !== b.auto) r.autoSweepEnabled = d.auto
    return r
  }

  const buildPayload = (): SavePayload => {
    const out: SavePayload = {}
    for (const role of ROLES) {
      const r = diffDraft(draft[role], base[role])
      if (Object.keys(r).length) out[role] = r
    }
    const gamePatch: Record<string, RolePatch> = {}
    for (const g of games) {
      const d = draft.games[g.gameSlug], b = base.games[g.gameSlug]
      if (!d || !b) continue
      const r = diffDraft(d, b)
      if (Object.keys(r).length) gamePatch[g.gameSlug] = r
    }
    if (Object.keys(gamePatch).length) out.games = gamePatch
    if (draft.rate !== base.rate) out.trxUsdRate = num(draft.rate)
    return out
  }

  const commit = () =>
    run('save', () => adminSaveSettings(buildPayload()), 'Settings saved.', () => {
      setBase(draft)
      setUnlocked({})
    })

  const onSave = () => {
    const bad = invalid()
    if (bad) { setMsg({ kind: 'err', text: bad }); return }
    const changes = coldChanges()
    if (changes.length) { setConfirming({ kind: 'save', changes }); return }
    commit()
  }

  const discard = () => {
    setDraft(base)
    setUnlocked({})
    setMsg(null)
  }

  /* ── why a sweep is unavailable, in the operator's words ── */
  const sweepBlocker = (role: Role): string | null => {
    const w = active(role)
    if (!w) return `Generate a ${TITLE[role].toLowerCase()} wallet first.`
    if (w.native === null) return 'The wallet service is unreachable — balances are unknown.'
    if (!base[role].cold) return 'Register a cold address below before you can sweep.'
    if (coldDirty(role)) return 'Save the new cold address before sweeping.'
    if (sweepable(w.native, num(base[role].reserve) || 0) <= 0) {
      return `Nothing to sweep — the balance doesn’t clear the reserve plus the ${PLATFORM_NATIVE_SWEEP_HEADROOM} ${N} network-fee headroom.`
    }
    return null
  }

  /* ───────────────────────────── render ───────────────────────────── */

  return (
    <>
      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '1rem' }}>{msg.text}</div>}

      <div className="fs-note">
        <span className="fs-note-ic"><Icon name="shield" /></span>
        <p>
          <b>Funds can only leave a treasury wallet by sweeping to its registered cold address.</b>{' '}
          There is no “withdraw to any address” control — on this page or in the API — so a stolen admin
          session can’t redirect money in one step. Re-pointing a cold address is confirmed separately and
          raises a critical security alert.
        </p>
      </div>

      {offline && (
        <div className="adm-warn adm-mb">
          The wallet service is unreachable, so live balances are unavailable and sweeps will fail. Settings can still be saved.
        </div>
      )}

      {/* ── treasury wallets ── */}
      <div className="fs-vaults">
        {ROLES.map((role) => {
          const w = active(role)
          const olds = previous(role)
          const cfg = settings.roles[role]
          const reserve = cfg.sweepReserve
          const canSend = w?.native != null ? sweepable(w.native, reserve) : 0
          const pct = w?.native != null && cfg.sweepThreshold > 0
            ? Math.min(100, (w.native / cfg.sweepThreshold) * 100)
            : 0
          const blocker = sweepBlocker(role)

          return (
            <section className="fs-vault" key={role} aria-label={`${TITLE[role]} wallet`}>
              <header className="fs-vault-h">
                <span className={`fs-vault-ic ${role}`}><Icon name={role === 'pro' ? 'pro' : 'fee'} /></span>
                <div className="fs-vault-t">
                  <h3>{TITLE[role]} wallet</h3>
                  <p>{SUBTITLE[role]}</p>
                </div>
                <button
                  type="button" className="adm-actbtn" disabled={pending}
                  onClick={() => run(`gen-${role}`, () => adminGenerateWallet(role),
                    'New wallet generated — it is now the active one.')}
                >
                  {busy === `gen-${role}` ? 'Generating…' : w ? 'Rotate' : '+ Generate'}
                </button>
              </header>

              {!w ? (
                <div className="adm-warn">No active {TITLE[role].toLowerCase()} wallet — generate one so income has a home.</div>
              ) : (
                <>
                  <div className="fs-bal">
                    <span className="fs-bal-v">{w.native === null ? '—' : amt(w.native)}</span>
                    <span className="fs-bal-u">{N}</span>
                    {w.native !== null && (
                      <span className="fs-bal-usd">≈ ${amt(w.native * settings.trxUsdRate)}</span>
                    )}
                  </div>

                  <div className="fs-addr">
                    <code>{w.address}</code>
                    <CopyBtn value={w.address} label="wallet address" />
                  </div>

                  <div className="fs-meter" title={`${pct.toFixed(0)}% of the ${amt(cfg.sweepThreshold)} ${N} sweep threshold`}>
                    <div className="fs-meter-track"><div className="fs-meter-fill" style={{ width: `${pct}%` }} /></div>
                    <div className="fs-meter-x">
                      <span>{pct >= 100 ? 'Ready to sweep' : `${pct.toFixed(0)}% of threshold`}</span>
                      <span>{amt(cfg.sweepThreshold)} {N}</span>
                    </div>
                  </div>

                  <dl className="fs-facts">
                    <div>
                      <dt>Destination</dt>
                      <dd className="mono">{cfg.coldWalletAddress ? short(cfg.coldWalletAddress) : <i>not set</i>}</dd>
                    </div>
                    <div>
                      <dt>Sweeps</dt>
                      <dd>{cfg.autoSweepEnabled ? <b className="on">Automatic</b> : 'Manual only'}</dd>
                    </div>
                    <div>
                      <dt>Sweepable now</dt>
                      <dd>{w.native === null ? '—' : `${amt(canSend)} ${N}`}</dd>
                    </div>
                  </dl>

                  <div className="fs-vault-act">
                    <button
                      type="button" className="adm-btn primary" disabled={pending || !!blocker}
                      onClick={() => setConfirming({ kind: 'sweep', role, amount: canSend, to: cfg.coldWalletAddress! })}
                    >
                      {busy === `sweep-${role}` ? 'Sweeping…' : `Sweep to cold storage`}
                    </button>
                    {blocker && <span className="fs-blocker">{blocker}</span>}
                  </div>
                </>
              )}

              {olds.length > 0 && (
                <details className="fs-old">
                  <summary>{olds.length} previous wallet{olds.length > 1 ? 's' : ''}</summary>
                  {olds.map((o) => (
                    <div className="adm-pnl-row" key={o.id}>
                      <span className="l mono" style={{ fontSize: '.76rem' }}>{short(o.address)}</span>
                      <span style={{ display: 'flex', gap: '.4rem' }}>
                        <button
                          type="button" className="adm-rowbtn" disabled={pending}
                          onClick={() => run(`act-${o.id}`, () => adminSetActiveWallet(o.id, role), 'Active wallet switched.')}
                        >
                          {busy === `act-${o.id}` ? '…' : 'Set active'}
                        </button>
                        <button
                          type="button" className="adm-rowbtn danger" disabled={pending}
                          onClick={() => setConfirming({ kind: 'delete', wallet: o })}
                        >
                          {busy === `del-${o.id}` ? '…' : 'Delete'}
                        </button>
                      </span>
                    </div>
                  ))}
                </details>
              )}
            </section>
          )
        })}
      </div>

      {/* ── cold storage & sweep policy ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3><span className="fs-h-ic"><Icon name="snow" /></span>Cold storage &amp; sweep policy</h3>
          <span>each wallet keeps its own destination</span>
        </div>

        <div className="fs-policies">
          {ROLES.map((role) => {
            const d = draft[role]
            const registered = !!base[role].cold
            const editable = !registered || unlocked[role]
            const badAddr = !!d.cold.trim() && !TRON_ADDR.test(d.cold.trim())
            const changedAt = settings.roles[role].coldUpdatedAt

            return (
              <fieldset className="fs-policy" key={role} disabled={pending}>
                <legend>
                  <span className={`fs-dot ${role}`} />{TITLE[role]}
                  {coldDirty(role) && <em className="fs-tag">destination changed</em>}
                </legend>

                <label className="adm-field">
                  <span>Cold wallet address — the only place funds can go</span>
                  <div className="fs-lockrow">
                    <input
                      className={`adm-input mono ${badAddr ? 'bad' : ''}`}
                      value={d.cold} readOnly={!editable} spellCheck={false} autoComplete="off"
                      placeholder="T… external cold address"
                      aria-invalid={badAddr}
                      onChange={(e) => setRole(role, { cold: e.target.value })}
                    />
                    {registered && !editable && (
                      <button type="button" className="adm-rowbtn" onClick={() => setUnlocked((u) => ({ ...u, [role]: true }))}>
                        Change
                      </button>
                    )}
                    {registered && editable && (
                      <button
                        type="button" className="adm-rowbtn"
                        onClick={() => { setRole(role, { cold: base[role].cold }); setUnlocked((u) => ({ ...u, [role]: false })) }}
                      >
                        Keep current
                      </button>
                    )}
                  </div>
                  {badAddr
                    ? <span className="fs-fielderr">Not a valid TRON address (T… , 34 characters).</span>
                    : changedAt && registered && !coldDirty(role)
                      ? <span className="fs-fieldhint">Registered {new Date(changedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} · private key held offline by you</span>
                      : <span className="fs-fieldhint">Every sweep of this wallet pays this address, and nothing else.</span>}
                </label>

                <div className="fs-two">
                  <label className="adm-field">
                    <span>Sweep threshold ({N})</span>
                    <input
                      className={`adm-input ${validNum(d.threshold) ? '' : 'bad'}`} type="number" min="0" inputMode="decimal"
                      value={d.threshold} onChange={(e) => setRole(role, { threshold: e.target.value })}
                    />
                    <span className="fs-fieldhint">Alerts you (and triggers auto-sweep) at or above this balance.</span>
                  </label>
                  <label className="adm-field">
                    <span>Reserve — leave behind ({N})</span>
                    <input
                      className={`adm-input ${validNum(d.reserve) ? '' : 'bad'}`} type="number" min="0" inputMode="decimal"
                      value={d.reserve} onChange={(e) => setRole(role, { reserve: e.target.value })}
                    />
                    <span className="fs-fieldhint">On top of a {PLATFORM_NATIVE_SWEEP_HEADROOM} {N} network-fee headroom kept automatically.</span>
                  </label>
                </div>

                <div className="adm-toggle-row">
                  <div className="adm-toggle-txt">
                    <b>Auto-sweep to cold storage</b>
                    <span>
                      {d.cold.trim()
                        ? `The backend sweeps this wallet every 5 minutes once it holds ≥ ${validNum(d.threshold) ? amt(num(d.threshold)) : '—'} ${N}.`
                        : 'Register a cold address to enable automatic sweeping.'}
                    </span>
                  </div>
                  <button
                    type="button" className="adm-switch" data-on={d.auto} aria-pressed={d.auto}
                    aria-label={`Auto-sweep the ${TITLE[role]} wallet`}
                    disabled={pending || !d.cold.trim()}
                    onClick={() => setRole(role, { auto: !d.auto })}
                  />
                </div>
              </fieldset>
            )
          })}
        </div>
      </div>

      {/* ── game wallets ── */}
      {games.length > 0 && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h">
            <h3><span className="fs-h-ic"><Icon name="dice" /></span>Game wallets</h3>
            <span>one per game · rake only, never a player’s stake</span>
          </div>

          <div className="fs-note" style={{ marginBottom: '1rem' }}>
            <span className="fs-note-ic"><Icon name="shield" /></span>
            <p>
              <b>A game wallet is the one treasury wallet whose balance isn’t all yours.</b> Between a
              match’s two settlement legs it holds the loser’s stake, which is owed to the winner. Sweeping
              here can only ever move the balance <b>above</b> what’s owed — the backend recomputes that
              from the match ledger and refuses anything larger, so a stake in transit can’t be swept even
              by mistake.
            </p>
          </div>

          <div className="fs-policies">
            {games.map((g) => {
              const d = draft.games[g.gameSlug]
              if (!d) return null
              const registered = !!(base.games[g.gameSlug]?.cold ?? '')
              const editable = !registered || unlocked[g.gameSlug]
              const badAddr = !!d.cold.trim() && !TRON_ADDR.test(d.cold.trim())
              const canSend = g.sweepable ?? 0
              // Deliberately mirrors sweepBlocker's shape: the reason a button is disabled belongs next
              // to the button, in the operator's words, not in a failed request.
              const blocker =
                g.balance === null ? 'The wallet service is unreachable — balances are unknown.'
                : !registered ? 'Register a destination below before you can sweep.'
                : gameColdDirty(g.gameSlug) ? 'Save the new destination before sweeping.'
                : canSend <= 0 ? `Nothing of the platform’s is free to move${g.owedToWinners > 0 ? ` — ${amt(g.owedToWinners)} ${N} is owed to settling winners` : ''}.`
                : null

              /*
               * 🚨 NO WALLET ON THIS NETWORK — the state that used to make this whole section vanish.
               *
               * Platform wallets are registered per (role, network), so a switch to mainnet does not
               * carry the testnet wallet across: staked play and tournaments for this game refuse to
               * start until one is minted here. That is precisely when an operator needs a button, so
               * this branch renders the game with the gap stated and a Generate that mints on the
               * ACTIVE network. Everything below it — balances, sweep, destination — is meaningless
               * without a wallet and is deliberately not drawn.
               */
              if (!g.address) {
                return (
                  <fieldset className="fs-policy" key={g.gameSlug} disabled={pending}>
                    <legend>
                      <span className="fs-dot missing" />{g.gameName}
                      <em className="fs-tag">no wallet on this network</em>
                    </legend>

                    <div className="adm-warn">
                      <b>{g.gameName} has no <code>{g.role}</code> wallet on the active network.</b>{' '}
                      Staked matches and tournaments for this game refuse to start until one exists —
                      generate it here, and it will be minted on whichever network the platform is
                      currently set to.
                    </div>

                    <div className="fs-genrow">
                      <button
                        type="button" className="adm-actbtn" disabled={pending}
                        onClick={() => run(`gen-${g.role}`, () => adminGenerateWallet(g.role),
                          `${g.gameName} wallet generated — staked play can start.`)}
                      >
                        {busy === `gen-${g.role}` ? 'Generating…' : '+ Generate wallet'}
                      </button>
                    </div>
                  </fieldset>
                )
              }

              return (
                <fieldset className="fs-policy" key={g.gameSlug} disabled={pending}>
                  <legend>
                    <span className="fs-dot pro" />{g.gameName}
                    {gameColdDirty(g.gameSlug) && <em className="fs-tag">destination changed</em>}
                  </legend>

                  <div className="fs-bal">
                    <span className="fs-bal-v">{g.balance === null ? '—' : amt(g.balance)}</span>
                    <span className="fs-bal-u">{N}</span>
                    <span className="fs-bal-usd">balance</span>
                  </div>

                  {/* The split, stated as three plain rows. This is the whole safety story on screen. */}
                  <dl className="fs-facts">
                    <div>
                      <dt>Platform’s — free to sweep</dt>
                      <dd><b className="on">{g.balance === null ? '—' : `${amt(canSend)} ${N}`}</b></dd>
                    </div>
                    <div>
                      <dt>Owed to winners</dt>
                      <dd>{amt(g.owedToWinners)} {N}{g.matchesInFlight > 0 && ` · ${g.matchesInFlight} settling`}</dd>
                    </div>
                    <div>
                      <dt>Rake earned / swept</dt>
                      <dd>{amt(g.rakeEarned)} / {amt(g.rakeSwept)} {N}</dd>
                    </div>
                  </dl>

                  <div className="fs-addr">
                    <code>{g.address}</code>
                    <CopyBtn value={g.address} label="wallet address" />
                  </div>

                  <label className="adm-field">
                    <span>Send the rake to — the only place funds can go</span>
                    <div className="fs-lockrow">
                      <input
                        className={`adm-input mono ${badAddr ? 'bad' : ''}`}
                        value={d.cold} readOnly={!editable} spellCheck={false} autoComplete="off"
                        placeholder="T… destination address"
                        aria-invalid={badAddr}
                        onChange={(e) => setGame(g.gameSlug, { cold: e.target.value })}
                      />
                      {registered && !editable && (
                        <button type="button" className="adm-rowbtn" onClick={() => setUnlocked((u) => ({ ...u, [g.gameSlug]: true }))}>
                          Change
                        </button>
                      )}
                      {registered && editable && (
                        <button
                          type="button" className="adm-rowbtn"
                          onClick={() => { setGame(g.gameSlug, { cold: base.games[g.gameSlug].cold }); setUnlocked((u) => ({ ...u, [g.gameSlug]: false })) }}
                        >
                          Keep current
                        </button>
                      )}
                    </div>
                    {badAddr
                      ? <span className="fs-fielderr">Not a valid TRON address (T… , 34 characters).</span>
                      : <span className="fs-fieldhint">Every sweep of this wallet pays this address, and nothing else.</span>}
                  </label>

                  <div className="fs-two">
                    <label className="adm-field">
                      <span>Sweep when the rake reaches ({N})</span>
                      <input
                        className={`adm-input ${validNum(d.threshold) ? '' : 'bad'}`} type="number" min="0" inputMode="decimal"
                        value={d.threshold} onChange={(e) => setGame(g.gameSlug, { threshold: e.target.value })}
                      />
                      <span className="fs-fieldhint">Measured against the platform’s share, not the balance.</span>
                    </label>
                    <label className="adm-field">
                      <span>Operating reserve ({N})</span>
                      <input
                        className={`adm-input ${validNum(d.reserve) ? '' : 'bad'}`} type="number" min="0" inputMode="decimal"
                        value={d.reserve} onChange={(e) => setGame(g.gameSlug, { reserve: e.target.value })}
                      />
                      <span className="fs-fieldhint">Left behind so a match settling mid-sweep can still pay its network fee.</span>
                    </label>
                  </div>

                  <div className="adm-toggle-row">
                    <div className="adm-toggle-txt">
                      <b>Auto-sweep the rake</b>
                      <span>
                        {d.cold.trim()
                          ? `The backend sweeps automatically once the platform’s share reaches ${validNum(d.threshold) ? amt(num(d.threshold)) : '—'} ${N}.`
                          : 'Register a destination to enable automatic sweeping.'}
                      </span>
                    </div>
                    <button
                      type="button" className="adm-switch" data-on={d.auto} aria-pressed={d.auto}
                      aria-label={`Auto-sweep the ${g.gameName} wallet`}
                      disabled={pending || !d.cold.trim()}
                      onClick={() => setGame(g.gameSlug, { auto: !d.auto })}
                    />
                  </div>

                  <div className="fs-vault-act">
                    <button
                      type="button" className="adm-btn primary" disabled={pending || !!blocker}
                      onClick={() => setConfirming({ kind: 'sweepGame', game: g, amount: canSend, to: base.games[g.gameSlug].cold })}
                    >
                      {busy === `sweep-game-${g.gameSlug}` ? 'Sweeping…' : 'Sweep the rake'}
                    </button>
                    {blocker && <span className="fs-blocker">{blocker}</span>}
                  </div>
                </fieldset>
              )
            })}
          </div>
        </div>
      )}

      {/* ── accounting ── */}
      <div className="adm-panel" style={{ marginBottom: dirty ? '5.5rem' : 0 }}>
        <div className="adm-panel-h">
          <h3>Fallback price</h3>
          <span>only used when the live oracle can’t be reached</span>
        </div>
        <div className="fs-two" style={{ maxWidth: 420 }}>
          <label className="adm-field" style={{ marginBottom: 0 }}>
            <span>{N} price (USD)</span>
            <input
              className={`adm-input ${validNum(draft.rate) ? '' : 'bad'}`} type="number" step="0.001" min="0" inputMode="decimal"
              value={draft.rate} disabled={pending} onChange={(e) => setDraft((d) => ({ ...d, rate: e.target.value }))}
            />
            <span className="fs-fieldhint">
              ≈$ figures across Finance now come from the <b>live</b> price oracle — the same one that prices
              tickets. This number is only the fallback for when it is unreachable, and the screens label it
              as such when they use it.
            </span>
          </label>
        </div>
      </div>

      {/* ── sticky save bar ── */}
      {dirty && (
        <div className="fs-savebar" role="status">
          <span className="fs-savebar-t"><b>Unsaved changes</b> — nothing takes effect until you save.</span>
          <div className="fs-savebar-a">
            <button type="button" className="adm-btn ghost" disabled={pending} onClick={discard}>Discard</button>
            <button type="button" className="adm-btn primary" disabled={pending} onClick={onSave}>
              {busy === 'save' ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </div>
      )}

      {/* ── confirmations ── */}
      {confirming?.kind === 'save' && (
        <Dialog
          title="Re-point a cold wallet address?" danger phrase="CHANGE" busy={pending}
          phraseHint="Type CHANGE to confirm"
          confirmLabel="Change destination"
          onCancel={() => setConfirming(null)} onConfirm={commit}
        >
          <p>
            Every future sweep — manual and automatic — will pay the new address. A <b>critical security
            alert</b> is recorded and shown in <span className="mono">/admin/alerts</span>.
          </p>
          {confirming.changes.map((c) => (
            <div className="fs-diff" key={c.role}>
              <span className="fs-diff-r">{c.role}</span>
              <div>
                <div className="fs-diff-old mono">{c.from ?? '(none registered)'}</div>
                <div className="fs-diff-new mono">{c.to || '(cleared — sweeping disabled)'}</div>
              </div>
            </div>
          ))}
          <p className="fs-dlg-fine">Make sure you hold this wallet’s private key offline. Funds sent to an address you don’t control are gone.</p>
        </Dialog>
      )}

      {confirming?.kind === 'sweep' && (
        <Dialog
          title="Sweep to cold storage" busy={pending}
          phrase={confirming.to.slice(-6)}
          phraseHint={`Type the destination’s last 6 characters (${confirming.to.slice(-6)}) to confirm`}
          confirmLabel={`Send ${amt(confirming.amount)} ${N}`}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const { role } = confirming
            run(`sweep-${role}`, () => adminSweepNow(role), 'Sweep submitted.')
          }}
        >
          <p>This moves real funds on-chain and cannot be undone.</p>
          <dl className="fs-dlg-facts">
            <div><dt>From</dt><dd>{TITLE[confirming.role]} wallet</dd></div>
            <div><dt>Amount</dt><dd><b>{amt(confirming.amount)} {N}</b></dd></div>
            <div><dt>To</dt><dd className="mono">{confirming.to}</dd></div>
          </dl>
          <p className="fs-dlg-fine">
            The wallet keeps its reserve plus a {PLATFORM_NATIVE_SWEEP_HEADROOM} {N} headroom to pay the transfer’s own network fee, so the final
            amount may differ slightly.
          </p>
        </Dialog>
      )}

      {confirming?.kind === 'sweepGame' && (
        <Dialog
          title="Sweep the rake" busy={pending}
          phrase={confirming.to.slice(-6)}
          phraseHint={`Type the destination’s last 6 characters (${confirming.to.slice(-6)}) to confirm`}
          confirmLabel={`Send ${amt(confirming.amount)} ${N}`}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const slug = confirming.game.gameSlug
            run(`sweep-game-${slug}`, () => adminSweepGameNow(slug), 'Sweep submitted.')
          }}
        >
          <p>This moves real funds on-chain and cannot be undone.</p>
          <dl className="fs-dlg-facts">
            <div><dt>From</dt><dd>{confirming.game.gameName} wallet</dd></div>
            <div><dt>Balance</dt><dd>{confirming.game.balance === null ? '—' : `${amt(confirming.game.balance)} ${N}`}</dd></div>
            <div><dt>Owed to winners</dt><dd><b>{amt(confirming.game.owedToWinners)} {N}</b> — stays</dd></div>
            <div><dt>Sending</dt><dd><b>{amt(confirming.amount)} {N}</b></dd></div>
            <div><dt>To</dt><dd className="mono">{confirming.to}</dd></div>
          </dl>
          <p className="fs-dlg-fine">
            The backend recomputes what’s owed at the moment it runs and refuses to send more than the
            platform’s own share — so if a match settles between now and then, it sends less rather than
            touching a winner’s stake.
          </p>
        </Dialog>
      )}

      {confirming?.kind === 'delete' && (
        <Dialog
          title="Delete this wallet from the registry?" danger busy={pending}
          confirmLabel="Delete wallet"
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const w = confirming.wallet
            run(`del-${w.id}`, () => adminDeleteWallet(w.id, w.role), 'Wallet deleted.')
          }}
        >
          <p className="mono fs-dlg-addr">{confirming.wallet.address}</p>
          <p>
            This only removes the row from the treasury registry — the encrypted key stays with the wallet
            service. The backend refuses to delete a wallet that still holds funds.
          </p>
        </Dialog>
      )}
    </>
  )
}
