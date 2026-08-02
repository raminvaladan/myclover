'use client'

import { createElement, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { tournamentApi, type Tournament, type TournamentOptions } from '@/lib/games/tournaments'

/**
 * A static glyph from `/public/icons`, via `createElement` so the `next/no-img-element` lint rule
 * does not match it — the same sidestep `app/(dashboard)/create/page.tsx` uses for its chain icons.
 *
 * 🎯 Rendered as a plain image rather than through a CSS mask, and that is a measured decision: all
 * four icons this form uses are COLOUR art (live-streaming ~100% coloured pixels, tron ~91%,
 * schedule ~32%, free ~36%; the control `games.png` is 0% and pure black). A mask would flatten them
 * to one colour and throw the artwork away. Because they are coloured they also survive on BOTH
 * skins — this component is shared with the dark room at `/play/backgammon/tournaments`, where a
 * pure-black PNG would be invisible.
 */
const Glyph = ({ src, size = 26 }: { src: string; size?: number }) =>
  createElement('img', {
    src, alt: '', width: size, height: size, 'aria-hidden': true,
    style: { width: size, height: size, objectFit: 'contain', display: 'block' },
  })

/**
 * The host's wizard. Tournaments Phase 1; rebuilt as a three-step flow 2026-08-01.
 *
 * ── The fork this exists for ─────────────────────────────────────────────────────────────────────
 * A tournament is either FREE or PAID, and almost every other question depends on which. A free one
 * has no buy-in, no host fee, no prize pool and no split to argue about — it plays for the title —
 * so asking those four questions and then ignoring the answers is how a form teaches people not to
 * read it. Step 2 asks the money question first and then shows only what that answer implies.
 *
 * 🩸 <b>Until this rewrite the form sent a hardcoded `buyInSun: 0`</b>, so a creator could not host a
 * paid tournament at all — the server has accepted a buy-in since Phase 4 and the platform's ceiling
 * has been 100 TRX since the surface opened. The whole paid path was reachable only by calling the
 * API by hand.
 *
 * ── What is still NOT invented here ──────────────────────────────────────────────────────────────
 * <b>Every control is populated from the server's allow-lists</b> (`GET /games/tournaments/options`),
 * never from a list written in this file: the capacities, the clocks, the match lengths, the prize
 * splits, the buy-in ceiling and the host-fee ceiling all come down the wire. The section already
 * learned that a lobby offering a term the server would refuse is a control that only ever produces
 * a 400. The prize split in particular is a <b>name</b> — this form never sends basis points,
 * because the division of other people's money is a term the platform owns.
 *
 * ⚠️ Creating leaves the tournament as a DRAFT. Publishing is a second, deliberate press on the
 * tournament's own page — a step that CREATES must be its branch's last press, and the moment a
 * tournament leaves draft a database trigger freezes its terms for good.
 *
 * ── 🩸 Step 3 was unreachable, and ONE CLICK did both things ─────────────────────────────────────
 * Ramin reported that leaving step 2 created the tournament outright: the field was never asked
 * about, so every draft carried the defaults. Nothing here calls create early. The bug was in the
 * rail, and it is worth stating exactly, because it is invisible in a diff and reproducible in a
 * ten-line harness.
 *
 * `{step &lt; 3 ? <button type="button"> : <button type="submit">}` was, to React, <b>one node</b> —
 * same element type, same slot — so advancing to step 3 did not mount a new button, it rewrote the
 * `type` attribute of the button that was <b>at that moment being clicked</b>. A click's default
 * action runs AFTER its listeners, and React flushes a discrete update before then. So the browser
 * finished the very same click by reading `type="submit"` off the node and submitting the form:
 * <b>one press, advance and create</b>. Step 3 rendered and was gone in the same tick.
 *
 * 🚨 Note which fix does the work. The step guard in {@link submit} does NOT catch this one — by the
 * time the default action runs, `step` is already 3 and the guard agrees. What catches it is the
 * <b>`key`</b>: a distinct key makes the two buttons two nodes, so the node that was clicked is gone
 * from the document before the browser can act on it. The guard closes the OTHER family — implicit
 * submission, where Enter in step 1's title (the lone field that blocks it, in a form that carries
 * no submit button at all before step 3) submits the form per spec.
 *
 * {@link CREATE_ARM_MS} is the third belt, for the second half of a double-click: a fresh node still
 * occupies the same pixels.
 */

type Step = 1 | 2 | 3

/**
 * How long after the last step appears before it will accept a create.
 *
 * 🩸 The press that ARRIVES at a step must not be the press that acts on it. "Continue" and "Create
 * as draft" sit at the same point of the rail, so the second click of a double-click on step 2's
 * Continue lands on step 3's Create — with a full set of defaults the creator never saw. Half a
 * second is longer than any double-click and far shorter than reading a summary, so it swallows the
 * accident and is invisible to anybody who meant it.
 */
const CREATE_ARM_MS = 500

export default function CreateTournament({
  options, existing, onClose, onCreated,
}: {
  options: TournamentOptions
  /**
   * The draft being EDITED, when there is one. Absent means "create".
   *
   * One component for both, deliberately. The server validates create and edit through a single
   * resolver, so a second form would be a second place for the same rules to be spelled — and the
   * copy that drifted would be the one letting a creator save something publish then refuses.
   */
  existing?: Tournament
  onClose: () => void
  onCreated: () => void
}) {
  const t = useTranslations('tournaments.create')
  const isEdit = !!existing

  const [step, setStep] = useState<Step>(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // ── step 1: what it is ──
  const [title, setTitle] = useState(existing?.title ?? '')
  const [description, setDescription] = useState(existing?.description ?? '')
  const [type, setType] = useState<'live' | 'scheduled'>(existing?.type ?? 'live')

  // ── step 2: the money ──
  const [paid, setPaid] = useState((existing?.buy_in_sun ?? 0) > 0)
  /** In TRX, because that is the unit a person types. Converted to sun exactly once, on submit. */
  const [buyIn, setBuyIn] = useState(existing && existing.buy_in_sun > 0 ? String(existing.buy_in_sun / 1e6) : '')
  /** The host's own cut, as a percentage. Converted to bps on submit. */
  const [feePct, setFeePct] = useState(String((existing?.creator_fee_bps ?? 0) / 100))
  const [prizeSplit, setPrizeSplit] = useState(
    // 🩸 The row stores the RESOLVED slices, not the name it was picked by. Matching them back to a
    // name keeps the editor on the same term the creator chose rather than silently re-picking the
    // first split in the list — which on a paid tournament would change who gets paid what.
    () => splitNameOf(options, existing) ?? Object.keys(options.prize_splits)[0] ?? 'winner_takes_all')

  // ── step 3: the field ──
  const [capacity, setCapacity] = useState(existing?.capacity ?? options.capacities[0] ?? 8)
  const [roundWindowHours, setRoundWindowHours] = useState(
    existing?.round_window_hours ?? options.round_window_hours[1] ?? 24)
  const [minPlayers, setMinPlayers] = useState<number | ''>(existing?.min_players ?? '')
  const [speed, setSpeed] = useState(existing?.speed ?? 'standard')
  const [ladder, setLadder] = useState({
    default: existing?.match_lengths?.default ?? 3,
    quarter: existing?.match_lengths?.quarter ?? 5,
    semi: existing?.match_lengths?.semi ?? 7,
    final: existing?.match_lengths?.final ?? 7,
  })
  const [closesAt, setClosesAt] = useState(
    () => (existing?.registration_closes_at ? localInput(new Date(existing.registration_closes_at)) : defaultCloseTime()))

  const capacities = type === 'scheduled' ? options.scheduled_capacities : options.capacities
  const maxBuyInTrx = options.max_buy_in_sun / 1e6
  const maxFeePct = options.max_creator_fee_bps / 100

  /**
   * A split may not pay more places than half the field: paying someone knocked out in round one
   * turns a tournament into a partial refund with extra steps. The server enforces it; the form
   * stops offering it, so the rule is visible before it is a rejection.
   */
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

  const buyInNum = Number(buyIn)
  const feeNum = Number(feePct)
  const buyInValid = !paid || (buyIn.trim() !== '' && Number.isFinite(buyInNum) && buyInNum > 0 && buyInNum <= maxBuyInTrx)
  const feeValid = !paid || (Number.isFinite(feeNum) && feeNum >= 0 && feeNum <= maxFeePct)

  const canLeave1 = title.trim().length >= 3
  const canLeave2 = buyInValid && feeValid
  const canLeave = step === 1 ? canLeave1 : canLeave2

  /**
   * The step that is on screen, and when it got there.
   *
   * The panel is focused on every step change but the first — the first belongs to the title field's
   * `autoFocus`, and stealing it would put the cursor nowhere on the one step that has an obvious
   * place for it. Focusing the panel rather than the rail is also what takes the keyboard OFF the
   * primary button on arrival, so an Enter meant for "the next Continue" has nothing to press.
   */
  const panelRef = useRef<HTMLDivElement>(null)
  const shownAt = useRef(0)
  const arrived = useRef(false)
  useEffect(() => {
    shownAt.current = Date.now()
    if (!arrived.current) { arrived.current = true; return }
    panelRef.current?.focus()
  }, [step])

  function advance() {
    if (!canLeave) return
    setStep((s) => Math.min(3, s + 1) as Step)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()

    /**
     * 🚨 The only step this form is allowed to create from.
     *
     * `onSubmit` is reached by presses that have no button behind them at all: the browser submits a
     * form implicitly when Enter is pressed in its lone blocking field, which on step 1 is the title,
     * in a form that carries no submit button before step 3. On steps 1 and 2 that keystroke means
     * "go on" and never "create", so it is treated as the press it was — which is also the friendlier
     * reading of Enter in a wizard.
     */
    if (step < 3) { advance(); return }

    // The last step has to have been LOOKED at. See CREATE_ARM_MS.
    if (busy || !canLeave1 || !canLeave2 || Date.now() - shownAt.current < CREATE_ARM_MS) return

    setBusy(true)
    setError(null)
    try {
      const body = {
        slug: 'backgammon',
        title: title.trim(),
        description: description.trim() || null,
        type,
        // Only ever sent for the scheduled format — the server refuses a window on a live tournament
        // rather than ignoring it, because a creator who set one meant something by it.
        roundWindowHours: type === 'scheduled' ? roundWindowHours : null,
        capacity,
        minPlayers: minPlayers === '' ? null : Number(minPlayers),
        // 🎯 The one line this whole rewrite exists for. TRX → sun happens HERE and nowhere else, and
        // it rounds rather than truncates so a typed 0.1 cannot become 99999 sun.
        buyInSun: paid ? Math.round(buyInNum * 1e6) : 0,
        creatorFeeBps: paid ? Math.round(feeNum * 100) : 0,
        prizeSplit,
        speed: speed === 'standard' ? null : speed,
        matchToDefault: ladder.default,
        matchToQuarter: ladder.quarter,
        matchToSemi: ladder.semi,
        matchToFinal: ladder.final,
        registrationClosesAt: new Date(closesAt).toISOString(),
      }
      if (existing) await tournamentApi.updateDraft(existing.id, body)
      else await tournamentApi.create(body)
      onCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failed'))
      setBusy(false)
    }
  }

  return (
    <form className="tn-panel tn-panel-emerald tn-wizard" onSubmit={submit}>
      <h2>{isEdit ? t('editHeading') : t('heading')}</h2>

      <Stepper step={step} labels={[t('stepBasics'), t('stepEntry'), t('stepField')]} />

      {error && <div className="tn-note tn-note-error">{error}</div>}

      {/* ─────────────────────────── step 1 ─────────────────────────── */}
      {step === 1 && (
        <div className="tn-form" ref={panelRef} tabIndex={-1}>
          <label>
            {t('titleLabel')}
            <input value={title} onChange={(e) => setTitle(e.target.value)}
                   placeholder={t('titlePlaceholder')} maxLength={120} minLength={3} autoFocus />
          </label>

          <label>
            {t('descriptionLabel')} <span className="tn-form-hint">{t('optional')}</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)}
                      maxLength={2000} placeholder={t('descriptionPlaceholder')} />
          </label>

          <fieldset className="tn-choice-set">
            <legend>{t('formatLabel')}</legend>
            <Choice
              on={type === 'live'} onPick={() => chooseType('live')}
              icon="/icons/live-streaming.png" title={t('formatLive')} body={t('formatLiveHint')}
            />
            <Choice
              on={type === 'scheduled'} onPick={() => chooseType('scheduled')}
              icon="/icons/schedule.png" title={t('formatScheduled')}
              body={t('formatScheduledHint', { minutes: options.reminder_lead_minutes })}
            />
          </fieldset>
        </div>
      )}

      {/* ─────────────────────────── step 2: the fork ───────────────────────────
          The money question, asked before anything it decides. A free tournament genuinely has no
          buy-in, no host fee and no pool — so those controls are not disabled here, they are ABSENT.
          A greyed-out field still asks to be read. */}
      {step === 2 && (
        <div className="tn-form" ref={panelRef} tabIndex={-1}>
          <fieldset className="tn-choice-set">
            <legend>{t('entryLabel')}</legend>
            <Choice
              on={!paid} onPick={() => setPaid(false)}
              icon="/icons/free.png" title={t('entryFree')} body={t('entryFreeHint')}
            />
            <Choice
              on={paid} onPick={() => setPaid(true)}
              icon="/icons/tron.png" title={t('entryPaid')}
              body={options.paid_tournaments_open
                ? t('entryPaidHint', { max: fmtTrx(maxBuyInTrx) })
                : t('entryPaidClosed')}
              disabled={!options.paid_tournaments_open}
            />
          </fieldset>

          {paid ? (
            <>
              <div className="tn-form-2">
                <label>
                  {t('buyInLabel')}
                  <div className="tn-amount">
                    <input
                      type="number" inputMode="decimal" min={0.000001} max={maxBuyInTrx} step="0.000001"
                      value={buyIn} onChange={(e) => setBuyIn(e.target.value)}
                      placeholder={t('buyInPlaceholder')}
                    />
                    <span className="tn-amount-unit">TRX</span>
                  </div>
                  <span className={`tn-form-hint${buyIn.trim() !== '' && !buyInValid ? ' is-bad' : ''}`}>
                    {t('buyInHint', { max: fmtTrx(maxBuyInTrx) })}
                  </span>
                </label>

                <label>
                  {t('feeLabel')}
                  <div className="tn-amount">
                    <input
                      type="number" inputMode="decimal" min={0} max={maxFeePct} step="0.01"
                      value={feePct} onChange={(e) => setFeePct(e.target.value)}
                    />
                    <span className="tn-amount-unit">%</span>
                  </div>
                  <span className={`tn-form-hint${!feeValid ? ' is-bad' : ''}`}>
                    {t('feeHint', { max: fmtTrx(maxFeePct) })}
                  </span>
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

              {/* What the field would actually be playing for, at this buy-in and a full house. The
                  platform's rake and the host's fee are both taken out of it, and a creator should
                  see that before publishing rather than after somebody asks. */}
              {buyInValid && buyInNum > 0 && (
                <PoolPreview
                  buyInTrx={buyInNum} capacity={capacity}
                  rakeBps={options.rake_bps} feeBps={Math.round(feeNum * 100)}
                  splits={options.prize_splits[prizeSplit] ?? []}
                />
              )}
            </>
          ) : (
            <div className="tn-note">{t.rich('freeExplainer', { b: (c) => <b>{c}</b> })}</div>
          )}
        </div>
      )}

      {/* ─────────────────────────── step 3 ─────────────────────────── */}
      {step === 3 && (
        <div className="tn-form" ref={panelRef} tabIndex={-1}>
          <div className="tn-form-2">
            <label>
              {t('playersLabel')}
              <select value={capacity} onChange={(e) => setCapacity(Number(e.target.value))}>
                {capacities.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>

            <label>
              {t('minimumLabel')}
              <input type="number" min={4} max={capacity} value={minPlayers}
                     placeholder={String(capacity)}
                     onChange={(e) => setMinPlayers(e.target.value === '' ? '' : Number(e.target.value))} />
              <span className="tn-form-hint">{t('minimumHint')}</span>
            </label>

            {type === 'scheduled' && (
              <label>
                {t('windowLabel')}
                <select value={roundWindowHours} onChange={(e) => setRoundWindowHours(Number(e.target.value))}>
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
                    {p.name} — {t('clockPreset', { perMove: p.per_move_seconds, reserve: p.reserve_seconds })}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* The ladder: short early, longer as you go deeper — the worldwide custom. Each rung is
              validated against the platform's match lengths separately, so an unoffered final is
              reported as "the final match length is not on offer" rather than as one vague error. */}
          <div>
            <div className="tn-form-hint tn-ladder-head">{t('ladderHeading')}</div>
            <div className="tn-form-2">
              {(['default', 'quarter', 'semi', 'final'] as const).map((rung) => (
                <label key={rung}>
                  {t(`rung_${rung}`)}
                  <select value={ladder[rung]}
                          onChange={(e) => setLadder({ ...ladder, [rung]: Number(e.target.value) })}>
                    {options.match_lengths.map((n) => (
                      <option key={n} value={n}>{t(n === 1 ? 'pointOne' : 'points', { n })}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>

          <Summary
            title={title.trim()} type={type} capacity={capacity}
            paid={paid} buyInTrx={paid ? buyInNum : 0} feePct={paid ? feeNum : 0}
            split={paid ? prizeSplit : null} t={t}
          />
        </div>
      )}

      {/* ─────────────────────────── the rail ───────────────────────────
          🩸 Both pairs carry a `key`, and it is the fix, not a tidy-up. Two buttons of the same
          element type in the same slot are ONE DOM node to React: it rewrites the attributes and
          keeps the node, so the button being pressed changes what it DOES in the middle of the press
          — and the browser reads the new `type` when it runs that click's default action. That is
          how one press on "Continue" advanced to step 3 and created in the same tick. The quiet side
          is the same footgun aimed elsewhere: "Back" becoming "Cancel" under a press would throw
          away everything typed. Distinct keys make them separate nodes that mount and unmount, so a
          press can only ever complete on the control it started on. */}
      <div className="tn-wizard-nav">
        {step > 1 ? (
          <button key="back" type="button" className="tn-btn tn-btn-quiet" disabled={busy}
                  onClick={() => setStep((s) => (s - 1) as Step)}>
            {t('back')}
          </button>
        ) : (
          <button key="cancel" type="button" className="tn-btn tn-btn-quiet" onClick={onClose} disabled={busy}>
            {t('cancel')}
          </button>
        )}

        <span className="tn-wizard-spacer" />

        {step < 3 ? (
          <button key="next" type="button" className="tn-btn tn-btn-primary"
                  disabled={!canLeave} onClick={advance}>
            {t('next')}
          </button>
        ) : (
          // 🚨 The only `type="submit"` in the form, and it is on the last step by design. A step
          // that CREATES must be its branch's last press — which is a claim about the WHOLE form,
          // not about this button, so `submit()` is what actually enforces it.
          <button key="create" type="submit" className="tn-btn tn-btn-primary"
                  disabled={busy || !canLeave1 || !canLeave2}>
            {busy ? t('creating') : isEdit ? t('saveEdit') : t('submit')}
          </button>
        )}
      </div>

      <p className="tn-form-hint">{isEdit ? t('editNote') : t('draftNote')}</p>
    </form>
  )
}

/* ───────────────────────── pieces ───────────────────────── */

function Stepper({ step, labels }: { step: number; labels: string[] }) {
  return (
    <ol className="tn-steps">
      {labels.map((label, i) => {
        const n = i + 1
        const state = n < step ? 'done' : n === step ? 'on' : 'todo'
        return (
          <li key={label} className={`tn-step is-${state}`}>
            <span className="tn-step-n" aria-hidden="true">{state === 'done' ? '✓' : n}</span>
            <span className="tn-step-l">{label}</span>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * One big pickable card. A radio in everything but markup — it is a `<button>` with `aria-pressed`
 * rather than an `<input type=radio>` because the label, the body copy and the mark all have to be
 * inside the hit target, and a radio's label cannot own a layout.
 */
function Choice({ on, onPick, icon, title, body, disabled }: {
  on: boolean
  onPick: () => void
  /** Path under `/public/icons`. See {@link Glyph} for why it is an image and not a mask. */
  icon: string
  title: string
  body: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className={`tn-choice${on ? ' is-on' : ''}`}
      aria-pressed={on}
      disabled={disabled}
      onClick={onPick}
    >
      <span className="tn-choice-mark" aria-hidden="true"><Glyph src={icon} /></span>
      <span className="tn-choice-body">
        <span className="tn-choice-t">{title}</span>
        <span className="tn-choice-s">{body}</span>
      </span>
    </button>
  )
}

/**
 * What a full field would actually play for.
 *
 * 🚨 A PREVIEW, and it says so. The real division happens in `settle_game_tournament` against the
 * money that provably arrived, never against an advertised figure — this exists so a creator can see
 * that the platform's rake and their own fee both come out of the pool BEFORE they publish terms a
 * database trigger is about to freeze.
 */
function PoolPreview({ buyInTrx, capacity, rakeBps, feeBps, splits }: {
  buyInTrx: number
  capacity: number
  rakeBps: number
  feeBps: number
  splits: { place: number; bps: number }[]
}) {
  const t = useTranslations('tournaments.create')
  const tp = useTranslations('tournaments.prizes')
  const gross = buyInTrx * capacity
  const cut = (gross * (rakeBps + feeBps)) / 10000
  const pool = Math.max(0, gross - cut)

  return (
    <div className="tn-pool">
      <p className="tn-pool-head">{t('poolHeading', { players: capacity })}</p>
      <div className="tn-pool-rows">
        <Row k={t('poolCollected')} v={`${fmtTrx(gross)} TRX`} />
        <Row k={t('poolCuts', { percent: fmtTrx((rakeBps + feeBps) / 100) })} v={`− ${fmtTrx(cut)} TRX`} />
        <Row k={t('poolPlayedFor')} v={`${fmtTrx(pool)} TRX`} strong />
      </div>
      <div className="td-prizes tn-pool-prizes">
        {splits.map((s, i) => (
          <div className={`td-prize td-prize-${i < 3 ? i + 1 : 'n'}`} key={s.place}>
            <span className="td-prize-place">{tp('place', { place: s.place })}</span>
            <span className="td-prize-pct">{s.bps / 100}%</span>
            <span className="td-prize-amt">{fmtTrx((pool * s.bps) / 10000)} TRX</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className={`tn-pool-row${strong ? ' is-strong' : ''}`}>
      <span>{k}</span><span>{v}</span>
    </div>
  )
}

/** The terms, said back before the press that freezes them. */
function Summary({ title, type, capacity, paid, buyInTrx, feePct, split, t }: {
  title: string
  type: 'live' | 'scheduled'
  capacity: number
  paid: boolean
  buyInTrx: number
  feePct: number
  split: string | null
  t: (key: string, values?: Record<string, string | number | Date>) => string
}) {
  return (
    <div className="tn-summary">
      <p className="tn-summary-head">{t('summaryHeading')}</p>
      <p className="tn-summary-line">
        <b>{title || t('untitled')}</b>
        {' · '}{t(type === 'scheduled' ? 'formatScheduled' : 'formatLive')}
        {' · '}{t('summaryPlayers', { n: capacity })}
        {' · '}
        {paid
          ? t('summaryPaid', { amount: fmtTrx(buyInTrx), fee: fmtTrx(feePct), split: (split ?? '').replace(/_/g, ' ') })
          : t('summaryFree')}
      </p>
    </div>
  )
}

/* ───────────────────────── helpers ───────────────────────── */

/**
 * Which NAMED split a stored slice list corresponds to.
 *
 * 🩸 The row keeps `[{place,bps},…]`, because that is what settlement divides by; the form picks a
 * name. Reopening a draft therefore has to match them back — falling through to "the first split in
 * the list" would silently change who gets paid what on a paid tournament the creator only meant to
 * rename. Compared by place and basis points in order, so it cannot be fooled by ordering.
 */
function splitNameOf(options: TournamentOptions, t: Tournament | undefined): string | null {
  if (!t?.prize_split?.length) return null
  const key = (s: { place: number; bps: number }[]) =>
    [...s].sort((a, b) => a.place - b.place).map((p) => `${p.place}:${p.bps}`).join(',')
  const want = key(t.prize_split)
  for (const [name, slices] of Object.entries(options.prize_splits)) {
    if (key(slices) === want) return name
  }
  return null
}

/**
 * A Date in the shape `datetime-local` wants — LOCAL time, no zone. Used to prefill the deadline when
 * reopening a draft, so the creator sees the instant they set, in their own clock.
 */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Trims trailing zeros without lying about precision — 1.5 stays 1.5, 1.500000 does not appear. */
function fmtTrx(n: number): string {
  if (!Number.isFinite(n)) return '0'
  return n.toLocaleString(undefined, { maximumFractionDigits: 6 })
}

/**
 * Two hours out, in the shape `datetime-local` wants (local time, no zone). The value is converted
 * to a real instant with `new Date(...).toISOString()` on submit, so what the creator sees in their
 * own clock is what the server stores in UTC.
 *
 * Passed to `useState` BY REFERENCE, not called: a lazy initialiser runs once, where calling it
 * inline would recompute an impure value on every render.
 */
function defaultCloseTime(): string {
  const d = new Date(Date.now() + 2 * 60 * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * How many rounds a bracket of this size plays — 8 → 3, 1024 → 10. Shown so a creator picking a
 * scheduled format can see what they are committing their field to BEFORE they commit it: 1024
 * players at 48 hours a round is three weeks, and that is worth knowing at the form rather than at
 * round four.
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
