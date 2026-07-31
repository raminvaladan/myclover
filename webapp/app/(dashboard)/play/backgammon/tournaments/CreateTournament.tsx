'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { tournamentApi, type TournamentOptions } from '@/lib/games/tournaments'

/**
 * The host's form. Tournaments Phase 1.
 *
 * <b>Every control is populated from the server's allow-lists</b> (`GET /games/tournaments/options`),
 * never from a list written here. The section already learned that a lobby which offers a term the
 * server would refuse is a control that only ever produces a 400 — so the capacities, the clocks, the
 * match lengths and the prize splits all come down the wire, and the buy-in field is DISABLED while
 * `max_buy_in_sun` is 0 rather than letting a creator type a number that cannot be accepted.
 *
 * Note the prize split is a <b>name</b>. This form never sends basis points: the division of other
 * people's money is a term the platform owns, exactly as the clock is.
 *
 * ⚠️ Creating leaves the tournament as a DRAFT. Publishing is a second, deliberate press on the
 * tournament's own page — a step that CREATES must be its branch's last press, and the moment a
 * tournament leaves draft a database trigger freezes its terms for good.
 *
 * 🌐 Translated in Phase 7, into the shared `tournaments` namespace. Note what is NOT translated: the
 * speed preset names, the prize-split names and the capacities all come down the wire from the
 * server's allow-lists, and a label invented here for a term the server owns is how a lobby ends up
 * offering something the server refuses.
 */
export default function CreateTournament({
  options, onClose, onCreated,
}: {
  options: TournamentOptions
  onClose: () => void
  onCreated: () => void
}) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  /**
   * Phase 6. `live` runs in one sitting; `scheduled` gives each round a 12/24/48-hour window and
   * reaches 1024 players. It is the FIRST control because everything below narrows from it — the
   * capacities on offer come from the format, not the other way round.
   */
  const [type, setType] = useState<'live' | 'scheduled'>('live')
  const capacities = type === 'scheduled' ? options.scheduled_capacities : options.capacities
  const [capacity, setCapacity] = useState(options.capacities[0] ?? 8)
  const [roundWindowHours, setRoundWindowHours] = useState(options.round_window_hours[1] ?? 24)
  const [minPlayers, setMinPlayers] = useState<number | ''>('')
  const [prizeSplit, setPrizeSplit] = useState(Object.keys(options.prize_splits)[0] ?? 'winner_takes_all')
  const [speed, setSpeed] = useState('standard')
  const [closesAt, setClosesAt] = useState(defaultCloseTime())
  const [ladder, setLadder] = useState({ default: 3, quarter: 5, semi: 7, final: 7 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const t = useTranslations('tournaments.create')

  // A split may not pay more places than half the field: paying someone knocked out in round one
  // turns a tournament into a partial refund with extra steps. The server enforces it; the form
  // stops offering it, so the rule is visible before it is a rejection.
  const splits = useMemo(() => {
    const maxPlaces = options.max_paid_places[String(capacity)] ?? Math.max(1, capacity / 2)
    return Object.entries(options.prize_splits).filter(([, slices]) => slices.length <= maxPlaces)
  }, [options, capacity])

  /**
   * Switching format re-picks the field size when the current one is not on the new list — a live
   * tournament tops out well below a scheduled one, so leaving 512 selected after switching back
   * would submit a capacity the server refuses and blame the creator for it.
   */
  function chooseType(next: 'live' | 'scheduled') {
    setType(next)
    const allowed = next === 'scheduled' ? options.scheduled_capacities : options.capacities
    if (!allowed.includes(capacity)) setCapacity(allowed[0] ?? 8)
  }

  const lengths = options.match_lengths

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await tournamentApi.create({
        slug: 'backgammon',
        title: title.trim(),
        description: description.trim() || null,
        type,
        // Only ever sent for the scheduled format — the server refuses a window on a live tournament
        // rather than ignoring it, because a creator who set one meant something by it.
        roundWindowHours: type === 'scheduled' ? roundWindowHours : null,
        capacity,
        minPlayers: minPlayers === '' ? null : Number(minPlayers),
        // Free until Phase 4 can pay a prize out. The server refuses anything above its ceiling
        // regardless of what is sent — this is the form agreeing with it, not the gate itself.
        buyInSun: 0,
        creatorFeeBps: 0,
        prizeSplit,
        speed: speed === 'standard' ? null : speed,
        matchToDefault: ladder.default,
        matchToQuarter: ladder.quarter,
        matchToSemi: ladder.semi,
        matchToFinal: ladder.final,
        registrationClosesAt: new Date(closesAt).toISOString(),
      })
      onCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failed'))
      setBusy(false)
    }
  }

  return (
    <form className="tn-panel tn-form" onSubmit={submit}>
      <h2>{t('heading')}</h2>

      {error && <div className="tn-note tn-note-error">{error}</div>}

      <label>
        {t('titleLabel')}
        <input value={title} onChange={(e) => setTitle(e.target.value)}
               placeholder={t('titlePlaceholder')} maxLength={120} required minLength={3} />
      </label>

      <label>
        {t('descriptionLabel')} <span className="tn-form-hint">{t('optional')}</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)}
                  maxLength={2000} placeholder={t('descriptionPlaceholder')} />
      </label>

      {/* ── the format, and everything that narrows from it (Phase 6) ── */}
      <label>
        {t('formatLabel')}
        <select value={type} onChange={(e) => chooseType(e.target.value as 'live' | 'scheduled')}>
          <option value="live">{t('formatLive')}</option>
          <option value="scheduled">{t('formatScheduled')}</option>
        </select>
        <span className="tn-form-hint">
          {type === 'live'
            ? t('formatLiveHint')
            : t('formatScheduledHint', { minutes: options.reminder_lead_minutes })}
        </span>
      </label>

      <div className="tn-form-2">
        <label>
          {t('playersLabel')}
          <select value={capacity} onChange={(e) => setCapacity(Number(e.target.value))}>
            {capacities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>

        {type === 'scheduled' && (
          <label>
            {t('windowLabel')}
            <select value={roundWindowHours}
                    onChange={(e) => setRoundWindowHours(Number(e.target.value))}>
              {options.round_window_hours.map((h) => (
                <option key={h} value={h}>{t('hours', { n: h })}</option>
              ))}
            </select>
            <span className="tn-form-hint">
              {t('windowHint', {
                players: capacity,
                rounds: roundsFor(capacity),
                length: formatDays(roundsFor(capacity) * roundWindowHours, t),
              })}
            </span>
          </label>
        )}

        <label>
          {t('minimumLabel')}
          <input type="number" min={4} max={capacity} value={minPlayers}
                 placeholder={String(capacity)}
                 onChange={(e) => setMinPlayers(e.target.value === '' ? '' : Number(e.target.value))} />
          <span className="tn-form-hint">{t('minimumHint')}</span>
        </label>
      </div>

      <div className="tn-form-2">
        <label>
          {t('closesLabel')}
          <input type="datetime-local" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} required />
          <span className="tn-form-hint">
            {t('closesHint', {
              min: options.registration_min_minutes,
              max: options.registration_max_days,
            })}
          </span>
        </label>

        <label>
          {t('clockLabel')}
          <select value={speed} onChange={(e) => setSpeed(e.target.value)}>
            {options.speed_presets.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name} — {t('clockPreset', {
                  perMove: p.per_move_seconds,
                  reserve: p.reserve_seconds,
                })}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label>
        {t('prizesLabel')}
        <select value={prizeSplit} onChange={(e) => setPrizeSplit(e.target.value)}>
          {splits.map(([name, slices]) => (
            <option key={name} value={name}>
              {name.replace(/_/g, ' ')} — {slices.map((s) => `${s.bps / 100}%`).join(' / ')}
            </option>
          ))}
        </select>
      </label>

      {/* The ladder: short early, longer as you go deeper — the worldwide custom. Each rung is
          validated against the platform's match lengths separately, so an unoffered final is
          reported as "the final match length is not on offer" rather than as one vague error. */}
      <div>
        <div className="tn-form-hint" style={{ marginBottom: 8 }}>{t('ladderHeading')}</div>
        <div className="tn-form-2">
          {(['default', 'quarter', 'semi', 'final'] as const).map((rung) => (
            <label key={rung}>
              {t(`rung_${rung}`)}
              <select value={ladder[rung]}
                      onChange={(e) => setLadder({ ...ladder, [rung]: Number(e.target.value) })}>
                {lengths.map((n) => (
                  <option key={n} value={n}>{t(n === 1 ? 'pointOne' : 'points', { n })}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </div>

      {!options.paid_tournaments_open && (
        <div className="tn-note">{t.rich('freeOnly', { b: (c) => <b>{c}</b> })}</div>
      )}

      <div className="tn-btn-row">
        <button type="submit" className="tn-btn tn-btn-primary" disabled={busy || title.trim().length < 3}>
          {busy ? t('creating') : t('submit')}
        </button>
        <button type="button" className="tn-btn tn-btn-quiet" onClick={onClose} disabled={busy}>
          {t('cancel')}
        </button>
      </div>
      <p className="tn-form-hint">{t('draftNote')}</p>
    </form>
  )
}

/**
 * Two hours out, in the shape `datetime-local` wants (local time, no zone). The value is converted
 * to a real instant with `new Date(...).toISOString()` on submit, so what the creator sees in their
 * own clock is what the server stores in UTC.
 */
function defaultCloseTime(): string {
  const d = new Date(Date.now() + 2 * 60 * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * How many rounds a bracket of this size plays — 8 → 3, 1024 → 10. Phase 6 shows it so a creator
 * picking a scheduled format can see what they are committing their field to BEFORE they commit it:
 * 1024 players at 48 hours a round is three weeks, and that is worth knowing at the form rather than
 * at round four.
 */
function roundsFor(bracketSize: number): number {
  let rounds = 0
  for (let n = bracketSize; n > 1; n /= 2) rounds++
  return rounds
}

/**
 * Hours as something a human plans around. Purely a label — no arithmetic depends on it.
 *
 * It takes the translator rather than reaching for one of its own: this is a plain function, not a
 * component, so a hook here would be a hook outside a render — which eslint catches and
 * `next build` does not.
 */
function formatDays(
  hours: number,
  // Typed as next-intl types it — `string | number | Date`, not `unknown`. Widening it here would
  // compile and then hand the translator a value it cannot format.
  t: (key: string, values?: Record<string, string | number | Date>) => string,
): string {
  if (hours < 24) return t('hours', { n: hours })
  const days = Math.round(hours / 24)
  return days === 1 ? t('dayOne') : t('days', { n: days })
}
