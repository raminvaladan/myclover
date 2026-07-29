'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  adminSetGamesSectionEnabled, adminSaveGamesSettings, adminSaveGameRegistry,
  adminGenerateGamesEscrow, type ActionResult,
} from '@/lib/admin/games-actions'

/* Local prop shapes — never import from the server-only data layer into a client component. */
type GameStatus = 'hidden' | 'coming_soon' | 'free_only' | 'live'
type VisibilityGroup = 'guest' | 'authenticated' | 'creator'

interface Settings {
  enabled: boolean
  clock: {
    perMoveSeconds: number; reserveSeconds: number; graceTriggerSeconds: number; graceFloorSeconds: number
    /** The two choosable alternatives; standard is the pair above. Lobby redesign Phase 4. */
    speedPerMoveSeconds: number; speedReserveSeconds: number
    casualPerMoveSeconds: number; casualReserveSeconds: number
  }
  dailyStakeCapSun: number
  abuseTimeoutLimit: number
  abuseWindowHours: number
  abandonMatchedSeconds: number
  challengeExpirySeconds: number
  /** The lengths the lobby offers, ascending — always containing 1. Match play Phase 10. */
  matchLengths: number[]
  cubeEnabled: boolean
  updatedAt: string | null
}
interface GameRow {
  id: string
  slug: string
  name: string
  icon: string | null
  status: GameStatus
  hiddenForGroups: VisibilityGroup[]
  minStakeSun: number
  maxStakeSun: number
  rakeBps: number
  sortOrder: number
  updatedAt: string | null
  liveMatches: number
  openChallenges: number
  disputes: number
}
interface Readiness {
  networkLabel: string
  isTestnet: boolean
  escrowWallet: { address: string; label: string | null } | null
}

const SUN = 1_000_000
const toTrx = (sun: number) => sun / SUN
const toSun = (trx: string) => Math.round((Number(trx) || 0) * SUN)

const STATUS_PILL: Record<GameStatus, string> = {
  hidden: 'gs-hidden', coming_soon: 'gs-coming_soon', free_only: 'gs-free_only', live: 'gs-live',
}
const STATUS_LABEL: Record<GameStatus, string> = {
  hidden: 'Hidden', coming_soon: 'Coming soon', free_only: 'Free play only', live: 'Live (staking on)',
}
/** What each status actually does, in the operator's terms rather than the schema's. */
const STATUS_BLURB: Record<GameStatus, string> = {
  hidden: 'Nobody but an admin can see it. The API answers 404 — not 403 — so a dark game does not leak the roadmap.',
  coming_soon: 'Visible as a teaser. Nobody can start a match, not even for free.',
  free_only: 'Anyone with an account can play for free. Staked matches are refused.',
  live: 'Free and staked play are both open, within the stake bounds below.',
}
const GROUP_LABEL: Record<VisibilityGroup, string> = {
  guest: 'Guests (logged out)', authenticated: 'Registered users', creator: 'Creators',
}

const GROUPS: VisibilityGroup[] = ['guest', 'authenticated', 'creator']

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
  return { pending, busy, msg, setMsg, run }
}

/* ═══════════════════════ the master switch ═══════════════════════ */

/**
 * Deliberately two-step. Every other toggle in the panel changes one feature; this one decides whether
 * a whole section of the product exists for every visitor, so it states what is about to happen and
 * waits to be told again.
 */
function SectionSwitch({ enabled, canManage }: { enabled: boolean; canManage: boolean }) {
  const { pending, busy, msg, run } = useSaver()
  const [armed, setArmed] = useState<boolean | null>(null)
  const target = armed ?? enabled
  const dirty = armed !== null && armed !== enabled

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>Section master switch</h3>
        <span className={enabled ? 'adm-pill active' : 'adm-pill cancelled'}>{enabled ? 'ON' : 'OFF'}</span>
      </div>

      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '.6rem' }}>{msg.text}</div>}

      <div className="adm-toggle-row">
        <div className="adm-toggle-txt">
          <b>Games section enabled</b>
          <span>Off hides the entire section from everyone but admins — no registry, no matches, no play.</span>
        </div>
        <button
          type="button" className="adm-switch" data-on={target} aria-pressed={target}
          disabled={!canManage || pending || busy}
          onClick={() => setArmed(target ? false : true)}
        />
      </div>

      {dirty && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '.7rem', flexWrap: 'wrap', marginTop: '.8rem' }}>
          <span className="adm-statusline" style={{ flex: 1, minWidth: 220 }}>
            {target
              ? 'This turns the Games section ON. Every game whose status is free-play or live becomes visible and playable immediately.'
              : 'This turns the Games section OFF. Matches already in progress keep running to a result; nobody can start a new one.'}
          </span>
          <button type="button" className="adm-btn ghost" disabled={busy} onClick={() => setArmed(null)}>Cancel</button>
          <button
            type="button" className={target ? 'adm-btn primary' : 'adm-btn danger'} disabled={pending || busy}
            onClick={() => run(() => adminSetGamesSectionEnabled(target), target ? 'The Games section is on.' : 'The Games section is off.')}
          >
            {busy ? 'Saving…' : target ? 'Turn the section ON' : 'Turn the section OFF'}
          </button>
        </div>
      )}

      <p className="adm-statusline" style={{ marginTop: '.8rem' }}>
        Visibility is <b>three independent switches</b>, and all three must be open for a player to reach a game:
        this master switch, the game’s <b>status</b>, and its <b>per-group visibility</b>. That is on purpose — it
        is what lets a game be prepared in the open without being reachable.
      </p>
    </div>
  )
}

/* ═══════════════════════ one game ═══════════════════════ */

function GameEditor({ game, canManage, readiness }: { game: GameRow; canManage: boolean; readiness: Readiness }) {
  const { pending, busy, msg, run } = useSaver()

  const [status, setStatus] = useState<GameStatus>(game.status)
  const [hidden, setHidden] = useState<VisibilityGroup[]>(game.hiddenForGroups)
  const [min, setMin] = useState(String(toTrx(game.minStakeSun)))
  const [max, setMax] = useState(String(toTrx(game.maxStakeSun)))
  const [rake, setRake] = useState(String(game.rakeBps / 100))
  const [sort, setSort] = useState(String(game.sortOrder))

  const toggleGroup = (g: VisibilityGroup) =>
    setHidden((cur) => (cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g]))

  const maxSun = toSun(max)
  const rakeBps = Math.round((Number(rake) || 0) * 100)
  const dirty =
    status !== game.status ||
    hidden.slice().sort().join() !== game.hiddenForGroups.slice().sort().join() ||
    toSun(min) !== game.minStakeSun ||
    maxSun !== game.maxStakeSun ||
    rakeBps !== game.rakeBps ||
    (Number(sort) || 0) !== game.sortOrder

  // A `live` game with no escrow wallet on the active network refuses every staked match at the door
  // and raises a crit alert. Better to say so before the switch is thrown than after.
  const stakingBlocked = status === 'live' && !readiness.escrowWallet

  const save = () => run(
    () => adminSaveGameRegistry(game.id, game.slug, {
      status,
      hiddenForGroups: hidden,
      minStakeSun: toSun(min),
      maxStakeSun: maxSun,
      rakeBps,
      sortOrder: Number(sort) || 0,
    }),
    `Saved the ${game.name} registry entry.`,
  )

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        {/* `games.icon` holds either an emoji or an image path — printing a path as text would put
            "/icons/dice2.png" in the heading. A leading slash is the tell, same as on the game card. */}
        <h3>
          {game.icon?.startsWith('/')
            /* eslint-disable-next-line @next/next/no-img-element */
            ? <img src={game.icon} alt="" width={18} height={18} style={{ verticalAlign: '-3px', marginRight: 6, objectFit: 'contain' }} />
            : game.icon ? `${game.icon} ` : ''}
          {game.name} <span style={{ color: 'var(--muted)', fontWeight: 500 }}>· {game.slug}</span>
        </h3>
        <div style={{ display: 'flex', gap: '.4rem', alignItems: 'center' }}>
          {game.disputes > 0 && <span className="adm-pill cancelled">{game.disputes} disputed</span>}
          {game.liveMatches > 0 && <span className="adm-pill drawing">{game.liveMatches} live</span>}
          {game.openChallenges > 0 && <span className="adm-pill sealed">{game.openChallenges} waiting</span>}
          <span className={`adm-pill ${STATUS_PILL[game.status]}`}>{STATUS_LABEL[game.status]}</span>
        </div>
      </div>

      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '.6rem' }}>{msg.text}</div>}

      <div className="adm-balgrid">
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Status</span>
          <select className="adm-select" value={status} disabled={!canManage} onChange={(e) => setStatus(e.target.value as GameStatus)}>
            {(Object.keys(STATUS_LABEL) as GameStatus[]).map((s) => (
              <option key={s} value={s}>{STATUS_LABEL[s]}</option>
            ))}
          </select>
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Sort order <i className="adm-fieldhint">lower shows first</i></span>
          <input className="adm-input" type="number" min={0} max={9999} value={sort} disabled={!canManage} onChange={(e) => setSort(e.target.value)} />
        </label>
      </div>

      <p className="adm-statusline" style={{ marginTop: 0, marginBottom: '.9rem' }}>{STATUS_BLURB[status]}</p>

      {stakingBlocked && (
        <div className="adm-warn" style={{ marginBottom: '.9rem' }}>
          <b>There is no active games-escrow wallet on {readiness.networkLabel}.</b> A staked match will refuse to
          start and raise a critical alert. Generate one in <b>Finance → Settings</b> (role <code>backgammon_wallet</code>)
          before setting this game live, or use <b>free play only</b>.
        </div>
      )}

      {/* ── per-group visibility ── */}
      <div className="adm-panel-h" style={{ marginTop: '.2rem' }}><h3 style={{ fontSize: '.86rem' }}>Hide this game from…</h3></div>
      <div style={{ display: 'flex', gap: '1.1rem', flexWrap: 'wrap', margin: '.2rem 0 .5rem' }}>
        {GROUPS.map((g) => (
          <label key={g} className="adm-check">
            <input type="checkbox" checked={hidden.includes(g)} disabled={!canManage} onChange={() => toggleGroup(g)} />
            {GROUP_LABEL[g]}
          </label>
        ))}
      </div>
      <p className="adm-statusline" style={{ marginTop: 0, marginBottom: '1rem' }}>
        A ticked box hides the game from that audience entirely. Admins always see every game.
        {hidden.includes('authenticated') && !hidden.includes('creator') && (
          <> <b>Note:</b> creators are a separate audience — hiding from registered users does not hide it from them.</>
        )}
      </p>

      {/* ── money terms ── */}
      <div className="adm-balgrid">
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Minimum stake (TRX)</span>
          <input className="adm-input" type="number" min={0} step="0.000001" value={min} disabled={!canManage} onChange={(e) => setMin(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Maximum stake (TRX) <i className="adm-fieldhint">{maxSun === 0 ? '0 = no ceiling' : 'per player'}</i></span>
          <input className="adm-input" type="number" min={0} step="0.000001" value={max} disabled={!canManage} onChange={(e) => setMax(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Rake (% of the pot) <i className="adm-fieldhint">max 20%</i></span>
          <input className="adm-input" type="number" min={0} max={20} step="0.01" value={rake} disabled={!canManage} onChange={(e) => setRake(e.target.value)} />
        </label>
        <div className="adm-ministat">
          <span className="adm-ministat-l">On a {toTrx(toSun(min)) || 0} TRX match the winner takes</span>
          <span className="adm-ministat-v gold">
            {(() => {
              const stake = toSun(min)
              const pot = stake * 2
              const rk = Math.floor((pot * rakeBps) / 10_000)
              return `${toTrx(pot - rk).toLocaleString(undefined, { maximumFractionDigits: 6 })} TRX`
            })()}
            <i>rake {toTrx(Math.floor((toSun(min) * 2 * rakeBps) / 10_000)).toLocaleString(undefined, { maximumFractionDigits: 6 })} TRX</i>
          </span>
        </div>
      </div>

      <p className="adm-statusline" style={{ marginTop: 0 }}>
        The rake and the clock are <b>snapshotted into each match when it is created</b>, so a change here
        applies to the <b>next</b> match — never to one already in flight.
      </p>

      <button type="button" className="adm-btn primary" style={{ marginTop: '.8rem' }} disabled={!canManage || !dirty || pending || busy} onClick={save}>
        {busy ? 'Saving…' : dirty ? `Save ${game.name}` : 'No changes'}
      </button>
    </div>
  )
}

/* ═══════════════════════ match play + the cube ═══════════════════════ */

/**
 * Ramin's ladder. The rail in the lobby offers whatever the server projects, so these are the boxes an
 * operator ticks rather than a free list — a length nobody can express in the UI is a length nobody can
 * mistype into production. Anything already configured outside the ladder is shown alongside so saving
 * cannot silently drop it, which is the same promise the settings executor makes about the blob.
 */
const LENGTH_LADDER = [1, 3, 5, 7, 9, 11, 13, 15]

/**
 * The two knobs that decide what a MATCH is, and until now both were `update platform_settings …`
 * typed against production by hand.
 *
 * <b>They are separated from the clock above deliberately.</b> The clock retunes a match; these two
 * change what a match IS — how many games it takes to win one, and whether the cube is in play at all.
 * An operator reading the panel should not have to find "the doubling cube" between two reserve-time
 * boxes.
 */
function MatchPlayEditor({
  settings, canManage, liveMatches,
}: {
  settings: Settings
  canManage: boolean
  liveMatches: number
}) {
  const { pending, busy, msg, run } = useSaver()

  const [lengths, setLengths] = useState<number[]>(settings.matchLengths)
  const [cube, setCube] = useState(settings.cubeEnabled)

  // Whatever is configured beyond the ladder stays offerable — see LENGTH_LADDER.
  const options = Array.from(new Set([...LENGTH_LADDER, ...settings.matchLengths])).sort((a, b) => a - b)
  const toggle = (n: number) =>
    setLengths((cur) => (cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n].sort((a, b) => a - b)))

  const same = (x: number[], y: number[]) => x.length === y.length && x.every((n, i) => n === y[i])
  const dirty = !same(lengths, settings.matchLengths) || cube !== settings.cubeEnabled

  const save = () => run(
    () => adminSaveGamesSettings({ matchLengths: lengths, cubeEnabled: cube }),
    'Match settings saved — they apply to the next match created.',
  )

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>Match play &amp; the doubling cube</h3>
        <span className={settings.cubeEnabled ? 'adm-pill active' : 'adm-pill cancelled'}>
          CUBE {settings.cubeEnabled ? 'ON' : 'OFF'}
        </span>
      </div>

      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '.6rem' }}>{msg.text}</div>}

      <p className="adm-statusline" style={{ marginTop: 0, marginBottom: '.6rem' }}>
        The <b>match lengths</b> a player may choose when they invite a friend by link or username. Quick match
        never offers a choice — two strangers paired by the queue cannot have agreed to a 15-point commitment,
        so it is always a single game.
      </p>

      <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', margin: '.2rem 0 .6rem' }}>
        {options.map((n) => {
          const on = n === 1 || lengths.includes(n)
          return (
            <button
              key={n}
              type="button"
              className={on ? 'adm-btn primary' : 'adm-btn ghost'}
              // 1 is always offered and cannot be turned off: it is the single game this platform played
              // before match play existed, and the one length that cannot be wrong. Both readers of the
              // blob add it back regardless, so a switch that appeared to remove it would be a lie.
              disabled={!canManage || n === 1}
              aria-pressed={on}
              style={{ minWidth: 52 }}
              onClick={() => toggle(n)}
            >
              {n}{n === 1 ? ' ·' : ''}
            </button>
          )
        })}
      </div>
      <p className="adm-statusline" style={{ marginTop: 0, marginBottom: '1rem' }}>
        <b>1 is always offered</b> and means today’s single game. A length not on this list is <b>refused</b> by
        the server rather than rounded, so the lobby only ever shows what a match can actually be created at.
      </p>

      <div className="adm-toggle-row">
        <div className="adm-toggle-txt">
          <b>Play with the doubling cube</b>
          <span>
            Either player may double the stakes of a <i>game</i>; the other takes or drops. The cube multiplies
            the <b>points</b> a game is worth inside the match — it never multiplies the TRX. The pot is still both
            stakes, the rake still comes off once, and a match at a cube of 64 moves exactly the coin a match at 1 does.
          </span>
        </div>
        <button
          type="button" className="adm-switch" data-on={cube} aria-pressed={cube}
          disabled={!canManage || pending || busy}
          onClick={() => setCube((c) => !c)}
        />
      </div>

      <div className="adm-warn" style={{ marginTop: '.9rem' }}>
        <b>Both settings are snapshotted into each match when it is created.</b> Turning the cube off therefore
        changes the <b>next</b> match and nothing already in flight — a match that started with a cube keeps it to
        the end. <b>It is not a rollback.</b>
        {liveMatches > 0 && <> Right now <b>{liveMatches} {liveMatches === 1 ? 'match is' : 'matches are'} running</b> and will finish under the settings they started with.</>}
      </div>

      <button type="button" className="adm-btn primary" style={{ marginTop: '.8rem' }} disabled={!canManage || !dirty || pending || busy} onClick={save}>
        {busy ? 'Saving…' : dirty ? 'Save match settings' : 'No changes'}
      </button>

      <div className="adm-panel-h" style={{ marginTop: '1.2rem' }}><h3 style={{ fontSize: '.86rem' }}>What the cube does</h3></div>
      <ul className="adm-statusline" style={{ margin: 0, paddingLeft: '1.1rem', lineHeight: 1.9 }}>
        <li><b>Double / take / drop</b> — doubling offers to play the game for twice the points. Taking doubles the
          value <i>and hands the cube to the taker</i>, who alone may turn it next. Dropping ends the game at the value
          <b> before</b> the double: a dropped 2 is worth 2, not 4.</li>
        <li><b>No cube in a one-game match</b> — doubling cannot change a match that a single game decides, so it is
          not offered there however this switch is set.</li>
        <li><b>Crawford</b> — the one game played after either side reaches match point has no doubling; doubling
          resumes after it. Without it the trailer, who has nothing to lose, doubles for free every game.</li>
        <li><b>Gammons and backgammons</b> multiply points too (×2 and ×3), and always have — the cube multiplies on
          top of them.</li>
      </ul>
    </div>
  )
}

/* ═══════════════════════ fair-play knobs ═══════════════════════ */

function FairPlayEditor({ settings, canManage }: { settings: Settings; canManage: boolean }) {
  const { pending, busy, msg, run } = useSaver()

  const [perMove, setPerMove] = useState(String(settings.clock.perMoveSeconds))
  const [reserve, setReserve] = useState(String(settings.clock.reserveSeconds))
  const [graceTrigger, setGraceTrigger] = useState(String(settings.clock.graceTriggerSeconds))
  const [graceFloor, setGraceFloor] = useState(String(settings.clock.graceFloorSeconds))
  const [speedPerMove, setSpeedPerMove] = useState(String(settings.clock.speedPerMoveSeconds))
  const [speedReserve, setSpeedReserve] = useState(String(settings.clock.speedReserveSeconds))
  const [casualPerMove, setCasualPerMove] = useState(String(settings.clock.casualPerMoveSeconds))
  const [casualReserve, setCasualReserve] = useState(String(settings.clock.casualReserveSeconds))
  const [cap, setCap] = useState(String(toTrx(settings.dailyStakeCapSun)))
  const [abuseLimit, setAbuseLimit] = useState(String(settings.abuseTimeoutLimit))
  const [abuseWindow, setAbuseWindow] = useState(String(settings.abuseWindowHours))
  const [abandon, setAbandon] = useState(String(settings.abandonMatchedSeconds))
  const [expiry, setExpiry] = useState(String(settings.challengeExpirySeconds))

  const save = () => run(() => adminSaveGamesSettings({
    perMoveSeconds: Number(perMove),
    reserveSeconds: Number(reserve),
    graceTriggerSeconds: Number(graceTrigger),
    graceFloorSeconds: Number(graceFloor),
    speedPerMoveSeconds: Number(speedPerMove),
    speedReserveSeconds: Number(speedReserve),
    casualPerMoveSeconds: Number(casualPerMove),
    casualReserveSeconds: Number(casualReserve),
    dailyStakeCapSun: toSun(cap),
    abuseTimeoutLimit: Number(abuseLimit),
    abuseWindowHours: Number(abuseWindow),
    abandonMatchedSeconds: Number(abandon),
    challengeExpirySeconds: Number(expiry),
  }), 'Fair-play settings saved — they apply to the next match created.')

  return (
    <div className="adm-panel adm-mb">
      <div className="adm-panel-h">
        <h3>Clock &amp; fair play</h3>
        {settings.updatedAt && <span>updated {new Date(settings.updatedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</span>}
      </div>

      {msg && <div className={msg.kind === 'ok' ? 'adm-ok' : 'adm-err'} style={{ marginBottom: '.6rem' }}>{msg.text}</div>}

      <div className="adm-balgrid">
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Per-move time (seconds)</span>
          <input className="adm-input" type="number" min={5} max={600} value={perMove} disabled={!canManage} onChange={(e) => setPerMove(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Reserve bank (seconds)</span>
          <input className="adm-input" type="number" min={10} max={7200} value={reserve} disabled={!canManage} onChange={(e) => setReserve(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Grace trigger (seconds of reserve)</span>
          <input className="adm-input" type="number" min={0} max={600} value={graceTrigger} disabled={!canManage} onChange={(e) => setGraceTrigger(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Grace floor (seconds, once per match)</span>
          <input className="adm-input" type="number" min={0} max={300} value={graceFloor} disabled={!canManage} onChange={(e) => setGraceFloor(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Open challenge expires after (seconds)</span>
          <input className="adm-input" type="number" min={30} max={86400} value={expiry} disabled={!canManage} onChange={(e) => setExpiry(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Matched-but-never-started timeout (seconds)</span>
          <input className="adm-input" type="number" min={30} max={86400} value={abandon} disabled={!canManage} onChange={(e) => setAbandon(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Daily staking cap per user (TRX) <i className="adm-fieldhint">0 = no cap</i></span>
          <input className="adm-input" type="number" min={0} step="0.000001" value={cap} disabled={!canManage} onChange={(e) => setCap(e.target.value)} />
        </label>
        <div />
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Timeout strikes before a pause</span>
          <input className="adm-input" type="number" min={1} max={100} value={abuseLimit} disabled={!canManage} onChange={(e) => setAbuseLimit(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>…counted over (hours)</span>
          <input className="adm-input" type="number" min={1} max={720} value={abuseWindow} disabled={!canManage} onChange={(e) => setAbuseWindow(e.target.value)} />
        </label>
      </div>

      {/* ── the two choosable clocks ──
          Standard is deliberately not editable here: standard IS the per-move/reserve pair above, so
          there is one number per knob rather than two that can drift apart. A player who chooses
          nothing plays exactly the clock this section plays. */}
      <div className="adm-panel-h" style={{ marginTop: '1.2rem' }}><h3 style={{ fontSize: '.86rem' }}>Speed presets</h3></div>
      <p className="adm-statusline" style={{ marginTop: 0, marginBottom: '.6rem' }}>
        The two alternatives a player may pick when they invite a friend by <b>link</b> or <b>username</b>.
        <b> Standard</b> is the clock above and is always offered. Quick match never offers a choice — two
        strangers paired by the queue cannot have agreed a clock, so it is always Standard.
      </p>
      <div className="adm-balgrid">
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Speed — per-move (seconds)</span>
          <input className="adm-input" type="number" min={5} max={600} value={speedPerMove} disabled={!canManage} onChange={(e) => setSpeedPerMove(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Speed — reserve (seconds)</span>
          <input className="adm-input" type="number" min={10} max={7200} value={speedReserve} disabled={!canManage} onChange={(e) => setSpeedReserve(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Casual — per-move (seconds)</span>
          <input className="adm-input" type="number" min={5} max={600} value={casualPerMove} disabled={!canManage} onChange={(e) => setCasualPerMove(e.target.value)} />
        </label>
        <label className="adm-field" style={{ margin: 0 }}>
          <span>Casual — reserve (seconds)</span>
          <input className="adm-input" type="number" min={10} max={7200} value={casualReserve} disabled={!canManage} onChange={(e) => setCasualReserve(e.target.value)} />
        </label>
      </div>

      <button type="button" className="adm-btn primary" style={{ marginTop: '.8rem' }} disabled={!canManage || pending || busy} onClick={save}>
        {busy ? 'Saving…' : 'Save fair-play settings'}
      </button>

      <div className="adm-panel-h" style={{ marginTop: '1.2rem' }}><h3 style={{ fontSize: '.86rem' }}>What these do</h3></div>
      <ul className="adm-statusline" style={{ margin: 0, paddingLeft: '1.1rem', lineHeight: 1.9 }}>
        <li><b>Per-move time</b> — free thinking time each turn. Overrunning it eats the reserve; an empty reserve loses on time.</li>
        <li><b>Grace trigger / floor</b> — if a player’s socket drops while it is <i>their</i> turn and their reserve is
          already below the trigger, the deadline is pushed out by the floor. <b>Once per match</b>, never per drop.
          Set the floor to 0 to disable it.</li>
        <li><b>Challenge expiry</b> — how long an unanswered open challenge survives before the recovery sweep cancels it.</li>
        <li><b>Matched-but-never-started</b> — a challenge someone claimed and then never opened. The sweep ends it and
          nothing is charged.</li>
        <li><b>Daily staking cap</b> — the most one user may put at stake in 24 hours, read live at match creation
          (not snapshotted), so lowering it takes effect on the next staked match anyone starts.</li>
        <li><b>Timeout strikes</b> — losing this many <i>staked</i> matches on the clock inside the window pauses staked
          play for that user. It is counted by query, never stored, so it decays on its own.</li>
        <li><b>Speed presets</b> — the player sends the preset’s <i>name</i> and the server resolves it here; a clock
          chosen in the browser would be a player setting a term of a staked bet, since the clock is what decides a
          timeout. Grace is not per-preset on purpose: a dropped player’s one rescue should not shrink because their
          opponent liked a faster game.</li>
      </ul>
      <p className="adm-statusline" style={{ marginTop: '.7rem' }}>
        The clock is <b>snapshotted into each match at creation</b>: retuning it never changes the terms of a game
        already being played.
      </p>
    </div>
  )
}

/* ═══════════════════════ page body ═══════════════════════ */

export default function GamesRegistryClient({
  settings, games, readiness, canManage,
}: {
  settings: Settings
  games: GameRow[]
  readiness: Readiness
  canManage: boolean
}) {
  const router = useRouter()
  const [escrowBusy, setEscrowBusy] = useState(false)
  const [escrowMsg, setEscrowMsg] = useState('')

  /**
   * `router.refresh()` rather than optimistically drawing the wallet in: the address comes from the
   * engine, and the readiness card should show what the database says rather than what we hoped the
   * call did. A queued approval returns `pending` and no wallet exists yet — saying otherwise would be
   * the panel lying about money.
   */
  const mintEscrow = async () => {
    setEscrowBusy(true)
    setEscrowMsg('')
    try {
      const r = await adminGenerateGamesEscrow()
      if (!r.ok) setEscrowMsg(r.error)
      else if (r.pending) setEscrowMsg('Queued for a senior admin to approve.')
      else { setEscrowMsg('Wallet generated and made active.'); router.refresh() }
    } catch (e) {
      setEscrowMsg(e instanceof Error ? e.message : 'Could not generate the wallet.')
    } finally {
      setEscrowBusy(false)
    }
  }

  return (
    <>
      {!canManage && (
        <div className="adm-warn" style={{ marginBottom: '1rem' }}>
          You can view the registry but not change it — that needs the <b>Registry &amp; visibility</b> capability.
        </div>
      )}

      <SectionSwitch enabled={settings.enabled} canManage={canManage} />

      {games.length === 0 ? (
        <div className="adm-panel adm-mb"><div className="adm-empty">No games in the registry yet 🍃</div></div>
      ) : (
        games.map((g) => <GameEditor key={g.id} game={g} canManage={canManage} readiness={readiness} />)
      )}

      <MatchPlayEditor
        settings={settings}
        canManage={canManage}
        liveMatches={games.reduce((s, g) => s + g.liveMatches, 0)}
      />

      <FairPlayEditor settings={settings} canManage={canManage} />

      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Staking readiness</h3><span>{readiness.networkLabel}</span></div>
        <div className="adm-toggle-row">
          <div className="adm-toggle-txt">
            <b>Games escrow wallet</b>
            <span>
              {readiness.escrowWallet
                ? <>Active on {readiness.networkLabel} — <code style={{ fontFamily: 'ui-monospace,Menlo,monospace' }}>{readiness.escrowWallet.address}</code></>
                : <>Missing — staked matches refuse to start without it. Generating one mints it on {readiness.networkLabel} and makes it active.</>}
            </span>
          </div>
          {/* The button is here rather than in Finance → Wallets because this is the card that already
              knows the wallet is missing. A screen that has diagnosed a problem and then sends you
              somewhere else to fix it is an instruction where a control belongs. */}
          {!readiness.escrowWallet && canManage && (
            <button
              type="button"
              className="adm-actbtn"
              disabled={escrowBusy}
              onClick={mintEscrow}
            >
              {escrowBusy ? 'Generating…' : 'Generate wallet'}
            </button>
          )}
          <span className={readiness.escrowWallet ? 'adm-pill active' : 'adm-pill cancelled'}>
            {readiness.escrowWallet ? 'READY' : 'MISSING'}
          </span>
        </div>
        {escrowMsg && <p className="adm-statusline" style={{ marginTop: '.6rem' }}>{escrowMsg}</p>}
        <p className="adm-statusline" style={{ marginTop: '.8rem' }}>
          The escrow wallet is deliberately <b>not swept</b> with the other platform wallets: it holds stakes in
          transit as well as earned rake, and only the ledger knows which is which.
        </p>
      </div>
    </>
  )
}
