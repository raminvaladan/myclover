'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { COUNTRY_CODES, countryName, flagClass } from '@/lib/countries'
import { FOUNDING_CAP_PER_COUNTRY, type SocialSnapshot } from '@/lib/admin/social-types'
import {
  adminSocialAddChannel, adminSocialUpdateChannel, adminSocialDeleteChannel,
  adminSocialSaveSchedule, adminSocialPostNow,
} from '@/lib/admin/social-actions'
import { fmtDateTime } from '../../ui'

/**
 * The directory panel.
 *
 * Flags are rendered with `flag-icons` SVG sprites rather than emoji: this panel is used on Windows,
 * where emoji country flags do not render at all. The Telegram post uses emoji flags instead — Telegram
 * draws its own, on every platform.
 */
export default function DirectoryClient({
  snapshot, canEdit, needsApproval,
}: {
  snapshot: SocialSnapshot
  canEdit: boolean
  needsApproval: boolean
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  // add form
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [country, setCountry] = useState('')
  const [note, setNote] = useState('')

  // schedule form
  const [enabled, setEnabled] = useState(snapshot.schedule.enabled)
  const [intervalDays, setIntervalDays] = useState(String(snapshot.schedule.intervalDays))

  const countriesSorted = useMemo(
    () => [...COUNTRY_CODES].sort((a, b) => countryName(a).localeCompare(countryName(b))),
    [],
  )

  // `?? {}` inside the dependency array would build a fresh object every render and re-run the memo
  // every time; memoising the fallback keeps the identity stable.
  const counts = useMemo(() => snapshot.countryCounts ?? {}, [snapshot.countryCounts])
  const usedCountries = useMemo(
    () => Object.entries(counts).sort((a, b) => b[1] - a[1] || countryName(a[0]).localeCompare(countryName(b[0]))),
    [counts],
  )

  const run = async (fn: () => Promise<{ ok: boolean; error?: string; link?: string; pending?: boolean }>, okMsg: string) => {
    setErr(null); setOk(null); setBusy(true)
    try {
      const r = await fn()
      if (!r.ok) { setErr(r.error || 'Failed'); return false }
      setOk(r.pending ? '📨 Submitted for approval — a senior admin will review it before it publishes.' : okMsg)
      router.refresh()
      return true
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed')
      return false
    } finally { setBusy(false) }
  }

  const add = async () => {
    const done = await run(() => adminSocialAddChannel({ url, title, countryCode: country, note }), 'Channel added.')
    if (done) { setUrl(''); setTitle(''); setCountry(''); setNote('') }
  }

  const post = async () => {
    const n = snapshot.channels.filter((c) => c.isActive).length
    const warning = needsApproval
      ? `Submit the roundup for approval?\n\nIt lists ${n} channel(s).`
      : `Publish the roundup to the channel now?\n\nIt lists ${n} channel(s) and cannot be unsent.`
    if (!confirm(warning)) return
    await run(() => adminSocialPostNow(), '📣 Published to the channel.')
  }

  return (
    <>
      <header className="adm-head">
        <div>
          <h1>Creator directory</h1>
          <p>Approved founding creators, the per-country cap, and the roundup the channel publishes.</p>
        </div>
      </header>

      {err && <div className="adm-err adm-mb">{err}</div>}
      {ok && <div className="adm-ok adm-mb">{ok}</div>}

      {/* ── the count that keeps the cap honest ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Countries</h3>
          <span>{FOUNDING_CAP_PER_COUNTRY} founding creators per country</span>
        </div>
        {usedCountries.length === 0 ? (
          <div className="adm-empty">No channels yet — add the first one below 🌍</div>
        ) : (
          <div className="adm-chips">
            {usedCountries.map(([code, n]) => (
              <span key={code} className={`adm-chip ${n >= FOUNDING_CAP_PER_COUNTRY ? 'active' : ''}`}>
                <span className={flagClass(code)} style={{ marginRight: 6 }} />
                {countryName(code)}
                <span className="adm-chip-n">{n}/{FOUNDING_CAP_PER_COUNTRY}</span>
              </span>
            ))}
          </div>
        )}
        <p className="adm-fieldhint">
          Counts <b>active</b> channels only. The cap is not enforced by the software — it is announced
          policy, and this is the number to check before approving the next application from a country.
        </p>
      </div>

      {/* ── the schedule ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h">
          <h3>Recurring post</h3>
          <span className={`adm-pill ${snapshot.schedule.enabled ? 'active' : 'draft'}`}>
            {snapshot.schedule.enabled ? 'on' : 'off'}
          </span>
        </div>

        {snapshot.blockedReason && <div className="adm-warn">{snapshot.blockedReason}</div>}

        <div className="adm-toggle-row">
          <div className="adm-toggle-txt">
            <b>Publish automatically</b>
            <span>The bot posts the directory to the channel on the interval below.</span>
          </div>
          <button type="button" className="adm-switch" data-on={enabled} aria-pressed={enabled}
            disabled={!canEdit || busy} onClick={() => setEnabled((v) => !v)} />
        </div>

        <div className="adm-grid" style={{ gridTemplateColumns: '160px 1fr', gap: '.8rem', alignItems: 'end' }}>
          <label className="adm-field"><span>Every … days</span>
            <input className="adm-input" type="text" inputMode="numeric" value={intervalDays}
              disabled={!canEdit || busy} onChange={(e) => setIntervalDays(e.target.value)} /></label>
          <div className="adm-field">
            <span>Status</span>
            <p className="adm-statusline" style={{ margin: 0 }}>
              {snapshot.schedule.lastPostedAt
                ? <>Last published {fmtDateTime(snapshot.schedule.lastPostedAt)}. </>
                : <>Never published. </>}
              {snapshot.schedule.enabled
                ? (snapshot.schedule.nextDueAt
                    ? <>Next due {fmtDateTime(snapshot.schedule.nextDueAt)}.</>
                    : <>Due on the next check.</>)
                : <>Automatic publishing is off.</>}
            </p>
          </div>
        </div>

        <div className="adm-modal-foot" style={{ gap: '.6rem' }}>
          <button className="adm-btn" disabled={!canEdit || busy}
            onClick={() => run(() => adminSocialSaveSchedule(enabled, Number(intervalDays)), 'Schedule saved.')}>
            {busy ? 'Saving…' : 'Save schedule'}
          </button>
          <button className="adm-btn primary" disabled={busy || !snapshot.canPublish} onClick={post}>
            {needsApproval ? 'Submit post for approval' : 'Post now'}
          </button>
        </div>
        <p className="adm-fieldhint">
          “Post now” publishes immediately and restarts the timer. The interval is checked hourly, so a
          change takes effect within the hour.
        </p>
      </div>

      {/* ── add ── */}
      {canEdit && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h"><h3>Add a channel</h3><span>appears in the next roundup</span></div>
          <div className="adm-grid" style={{ gridTemplateColumns: '2fr 2fr 1.4fr', gap: '.8rem' }}>
            <label className="adm-field"><span>Channel or group link</span>
              <input className="adm-input" value={url} placeholder="https://t.me/theirchannel"
                disabled={busy} onChange={(e) => setUrl(e.target.value)} /></label>
            <label className="adm-field"><span>Name shown in the post</span>
              <input className="adm-input" value={title} maxLength={80} placeholder="Crypto Türkiye"
                disabled={busy} onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="adm-field"><span>Country</span>
              <select className="adm-select" value={country} disabled={busy}
                onChange={(e) => setCountry(e.target.value)}>
                <option value="">Select…</option>
                {countriesSorted.map((c) => (
                  <option key={c} value={c}>
                    {countryName(c)}{counts[c] ? ` — ${counts[c]}/${FOUNDING_CAP_PER_COUNTRY}` : ''}
                  </option>
                ))}
              </select></label>
          </div>
          <label className="adm-field"><span>Internal note <em className="muted">— never published</em></span>
            <input className="adm-input" value={note} maxLength={500}
              placeholder="12k members, ERR 22%, verified on tgstat"
              disabled={busy} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="adm-modal-foot">
            <button className="adm-btn primary" disabled={busy} onClick={add}>
              {busy ? 'Adding…' : 'Add channel'}
            </button>
          </div>
        </div>
      )}

      {/* ── the list ── */}
      <div className="adm-panel adm-mb">
        <div className="adm-panel-h"><h3>Channels</h3><span>{snapshot.channels.length}</span></div>
        {snapshot.channels.length === 0 ? (
          <div className="adm-empty">Nothing in the directory yet 📇</div>
        ) : (
          <table className="adm-table">
            <thead>
              <tr><th>Channel</th><th>Country</th><th>Note</th><th>In the post</th><th></th></tr>
            </thead>
            <tbody>
              {snapshot.channels.map((c) => (
                <tr key={c.id} style={c.isActive ? undefined : { opacity: 0.55 }}>
                  <td>
                    <div className="adm-ucell-name">{c.title}</div>
                    <div className="adm-ucell-sub">
                      <a href={c.url} target="_blank" rel="noreferrer">{c.url.replace(/^https?:\/\//, '')}</a>
                    </div>
                  </td>
                  <td className="muted">
                    <span className={flagClass(c.countryCode)} style={{ marginRight: 6 }} />
                    {countryName(c.countryCode)}
                  </td>
                  <td className="muted" style={{ maxWidth: 240 }}>{c.note || '—'}</td>
                  <td>
                    <button type="button" className="adm-switch" data-on={c.isActive} aria-pressed={c.isActive}
                      disabled={!canEdit || busy}
                      onClick={() => run(() => adminSocialUpdateChannel(c.id, { isActive: !c.isActive }),
                        c.isActive ? 'Hidden from the post.' : 'Shown in the post.')} />
                  </td>
                  <td>
                    {canEdit && (
                      <button className="adm-rowbtn" disabled={busy}
                        onClick={() => {
                          if (!confirm(`Remove “${c.title}” from the directory?\n\nThis also frees its slot in the ${countryName(c.countryCode)} count.`)) return
                          run(() => adminSocialDeleteChannel(c.id), 'Channel removed.')
                        }}>Remove</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="adm-fieldhint">
          Turning a channel off keeps it in the country count but drops it from the post — for a founder
          who has gone quiet but has not lost their slot.
        </p>
      </div>

      {/* ── the exact post ── */}
      <div className="adm-panel">
        <div className="adm-panel-h"><h3>Preview</h3><span>exactly what publishes</span></div>
        <pre style={{
          whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: 0,
          fontFamily: 'inherit', fontSize: '.85rem', lineHeight: 1.7,
        }}>{snapshot.preview || '—'}</pre>
        <p className="adm-fieldhint">
          Composed by the same code that publishes it, so this is not an approximation. The
          <code>&lt;b&gt;</code> and <code>&lt;a&gt;</code> tags are Telegram formatting and render as bold
          text and links.
        </p>
      </div>
    </>
  )
}
