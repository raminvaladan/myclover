'use client'

import { createElement, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { tournamentApi, type PrizeSlice, type Tournament, type TournamentOptions } from '@/lib/games/tournaments'
import { placeIcon } from '@/lib/games/tournament-display'
import Listbox from '@/components/ui/Listbox'
import DateTimePicker from '../../../create/DateTimePicker'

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
const Glyph = ({ src, size = 24 }: { src: string; size?: number }) =>
  createElement('img', {
    src, alt: '', width: size, height: size, 'aria-hidden': true,
    style: { width: size, height: size, objectFit: 'contain', display: 'block' },
  })

/**
 * The host's wizard. Tournaments Phase 1; rebuilt as a three-step flow 2026-08-01; the money step
 * rebuilt around the LOTTERY's model and the whole thing re-dressed 2026-08-03.
 *
 * ── The fork this exists for ─────────────────────────────────────────────────────────────────────
 * A tournament is either FREE or PAID, and almost every other question depends on which. A free one
 * has no buy-in, no prize pool and no split to argue about — it plays for the title — so asking
 * those questions and then ignoring the answers is how a form teaches people not to read it. Step 2
 * asks the money question first and then shows only what that answer implies.
 *
 * ── 🎯 The two questions this form no longer asks (2026-08-03) ────────────────────────────────────
 * <b>"What is your fee?"</b> is gone, and it should never have been a question. Hosting a LOTTERY on
 * this platform has always paid <b>10% to the platform and 10% to the creator</b> — the live rows
 * carry 10/10/80 in `platform_fee_percent`/`creator_fee_percent`/`winners_percent` — so a tournament
 * asking its host to invent their own cut made one product answer the same question two ways. Both
 * numbers now come down the wire (`rake_bps`, `creator_fee_bps`) and this form <b>states</b> them.
 * The server ignores a `creatorFeeBps` in the request entirely; see `TournamentSettings`.
 *
 * <b>"Which of our four splits?"</b> is gone too. The creator draws their own: how many winners, and
 * what each one gets — the lottery's model, down to the medals and the running total. The four named
 * splits survive as PRESETS to start from. The wire carries `winners: [{place, bps}]`; the server
 * validates the shape it will have to divide money by, and the DB trigger refuses anything that does
 * not sum to 10000 bps.
 *
 * ── 🩸 Number fields, and the two ways they have bitten Ramin ─────────────────────────────────────
 * Every numeric control here is a `type="text"` with an `inputMode`, and that is not a stylistic
 * preference — it is the fix for both bugs he named, plus the spinner arrows he asked to be rid of:
 *
 *   1. <b>A prefilled `0` a creator has to notice and delete</b> ends up in front of or behind the
 *      number they meant (`0` + `20` = `020`, or `20` + `0` = `200`). Nothing starts at zero here:
 *      an empty field with a PLACEHOLDER says the same thing and cannot be typed into by accident.
 *   2. <b>A typed number that changes itself.</b> `type="number"` with `min`/`max`/`step` lets the
 *      browser snap and clamp — type 20 into a stepped field and get 18 back. {@link onlyDigits} and
 *      {@link onlyDecimal} keep the RAW string exactly as typed and never rewrite it; validity is
 *      something the form REPORTS, never something it silently corrects.
 *
 * ⚠️ Creating leaves the tournament as a DRAFT. Publishing is a second, deliberate press on the
 * tournament's own page — a step that CREATES must be its branch's last press, and the moment a
 * tournament leaves draft a database trigger freezes its terms for good.
 *
 * ── 🩸 Step 3 was unreachable, and ONE CLICK did both things ─────────────────────────────────────
 * `{step < 3 ? <button type="button"> : <button type="submit">}` was, to React, <b>one node</b> —
 * same element type, same slot — so advancing to step 3 did not mount a new button, it rewrote the
 * `type` attribute of the button that was <b>at that moment being clicked</b>. A click's default
 * action runs AFTER its listeners, and React flushes a discrete update before then. So the browser
 * finished the very same click by reading `type="submit"` off the node and submitting the form:
 * <b>one press, advance and create</b>.
 *
 * 🚨 Note which fix does the work. The step guard in {@link submit} does NOT catch this one — by the
 * time the default action runs, `step` is already 3 and the guard agrees. What catches it is the
 * <b>`key`</b> on each branch. The guard closes the OTHER family — implicit submission, where Enter
 * in step 1's title submits the form per spec. {@link CREATE_ARM_MS} is the third belt, for the
 * second half of a double-click: a fresh node still occupies the same pixels.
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

/** The most places any bracket may pay, before the capacity's own half-the-field cap is applied. */
const MAX_WINNERS = 32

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
  /**
   * In TRX, because that is the unit a person types, and as the RAW STRING they typed it in. Empty
   * rather than "0" — see the header note on the prefilled zero. Converted to sun exactly once, on
   * submit.
   */
  const [buyIn, setBuyIn] = useState(existing && existing.buy_in_sun > 0 ? trimZeros(existing.buy_in_sun / 1e6) : '')

  /**
   * The winners, as PERCENT STRINGS in place order — `['50', '30', '20']`.
   *
   * Strings, not numbers, and that is the whole point: a controlled numeric value cannot be cleared,
   * cannot hold "1" on the way to "15", and snaps back to something the creator did not type. The
   * string is converted to bps once, at submit.
   */
  const [winners, setWinners] = useState<string[]>(() => initialWinners(existing))

  // ── step 3: the field ──
  const [capacity, setCapacity] = useState(existing?.capacity ?? options.capacities[0] ?? 8)
  const [roundWindowHours, setRoundWindowHours] = useState(
    existing?.round_window_hours ?? options.round_window_hours[1] ?? 24)
  /** Also a raw string, also empty by default — the placeholder shows the capacity it defaults to. */
  const [minPlayers, setMinPlayers] = useState(existing?.min_players ? String(existing.min_players) : '')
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
  const rakePct = options.rake_bps / 100
  const feePct = options.creator_fee_bps / 100
  const poolPct = Math.max(0, 100 - rakePct - feePct)

  /**
   * How many places this field may pay: half of it, and never more. Paying somebody knocked out in
   * round one turns a tournament into a partial refund with extra steps — the server enforces it, and
   * the form stops offering it so the rule is visible before it is a rejection.
   */
  const maxWinners = Math.min(
    MAX_WINNERS, options.max_paid_places[String(capacity)] ?? Math.max(1, Math.floor(capacity / 2)))

  const percents = winners.map((w) => Number(w) || 0)
  const totalPercent = percents.reduce((s, n) => s + n, 0)
  /** Place 1 ≥ place 2 ≥ … Not an error — an unusual choice, shown back rather than refused. */
  const descending = percents.every((n, i) => i === 0 || n <= percents[i - 1])
  const winnersValid = !paid
    || (winners.length > 0 && winners.length <= maxWinners && totalPercent === 100 && percents.every((n) => n > 0))

  /**
   * Switching format re-picks the field size when the current one is not on the new list — a live
   * tournament tops out well below a scheduled one, so leaving 512 selected after switching back
   * would submit a capacity the server refuses and blame the creator for it.
   */
  function chooseType(next: 'live' | 'scheduled') {
    setType(next)
    const allowed = next === 'scheduled' ? options.scheduled_capacities : options.capacities
    if (!allowed.includes(capacity)) chooseCapacity(allowed[0] ?? 8)
  }

  /**
   * 🩸 The cross-step dependency, handled where it happens. Winners are drawn on step 2 and the field
   * is sized on step 3, so shrinking the field can strand a split that pays more places than the new
   * bracket may. Trimming alone would leave a total that no longer reaches 100% on a step the creator
   * has already left and would find broken without having touched it — so the trimmed shares are
   * folded back into first place and the split still closes.
   */
  function chooseCapacity(next: number) {
    setCapacity(next)
    const cap = Math.min(MAX_WINNERS, options.max_paid_places[String(next)] ?? Math.max(1, Math.floor(next / 2)))
    setWinners((prev) => (prev.length <= cap ? prev : fold(prev, cap)))
  }

  function setWinnerCount(n: number) {
    const count = Math.max(1, Math.min(maxWinners, n))
    setWinners((prev) => {
      if (count <= prev.length) return fold(prev, count)
      // A new place starts EMPTY, never at 0 — the same rule every other numeric field here keeps.
      return [...prev, ...Array.from({ length: count - prev.length }, () => '')]
    })
  }

  /** A preset is a starting point, not a term: it fills the editor the creator then edits. */
  function applyPreset(slices: PrizeSlice[]) {
    setWinners([...slices].sort((a, b) => a.place - b.place).map((s) => trimZeros(s.bps / 100)))
  }

  const buyInNum = Number(buyIn)
  const buyInValid = !paid
    || (buyIn.trim() !== '' && Number.isFinite(buyInNum) && buyInNum > 0 && buyInNum <= maxBuyInTrx)
  const minNum = minPlayers.trim() === '' ? capacity : Number(minPlayers)
  const minValid = minPlayers.trim() === '' || (Number.isInteger(minNum) && minNum >= 4 && minNum <= capacity)

  const canLeave1 = title.trim().length >= 3
  const canLeave2 = buyInValid && winnersValid
  const canLeave3 = minValid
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
    if (busy || !canLeave1 || !canLeave2 || !canLeave3 || Date.now() - shownAt.current < CREATE_ARM_MS) return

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
        minPlayers: minPlayers.trim() === '' ? null : Number(minPlayers),
        // 🎯 TRX → sun happens HERE and nowhere else, and it rounds rather than truncates so a typed
        // 0.1 cannot become 99999 sun.
        buyInSun: paid ? Math.round(buyInNum * 1e6) : 0,
        // …and percent → bps here, the same once-only conversion. A free tournament still sends a
        // split: the server stores one on every row, and `winner_takes_all` is what a title is.
        winners: paid ? toSlices(percents) : [{ place: 1, bps: 10000 }],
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
          <label className="tn-fld">
            <span className="tn-fld-l">{t('titleLabel')}</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)}
                   placeholder={t('titlePlaceholder')} maxLength={120} minLength={3} autoFocus />
          </label>

          <label className="tn-fld">
            <span className="tn-fld-l">
              {t('descriptionLabel')} <em className="tn-fld-opt">{t('optional')}</em>
            </span>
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
          buy-in, no fees and no pool — so those controls are not disabled here, they are ABSENT.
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
              <label className="tn-fld tn-fld-half">
                <span className="tn-fld-l">{t('buyInLabel')}</span>
                <div className="tn-amount">
                  {/* 🩸 `type="text"`, and every one of the three reasons matters: no spinner arrows,
                      no browser clamping a typed number into a different one, and no `0` sitting in
                      the box waiting to be prepended to what the creator meant. */}
                  <input
                    type="text" inputMode="decimal" autoComplete="off"
                    value={buyIn} onChange={(e) => setBuyIn(onlyDecimal(e.target.value))}
                    placeholder={t('buyInPlaceholder')} aria-label={t('buyInLabel')}
                  />
                  <span className="tn-amount-unit">TRX</span>
                </div>
                <span className={`tn-fld-h${buyIn.trim() !== '' && !buyInValid ? ' is-bad' : ''}`}>
                  {t('buyInHint', { max: fmtTrx(maxBuyInTrx) })}
                </span>
              </label>

              {/* 🎯 What replaced the "Your fee" input. Both numbers are the platform's and neither is
                  a question, so this STATES them — and shows the division as a bar, because "10% and
                  10% come out first" is a thing to see rather than to read twice. */}
              <FeeNotice rake={rakePct} fee={feePct} pool={poolPct} t={t} />

              <WinnersEditor
                winners={winners} total={totalPercent} descending={descending}
                max={maxWinners} capacity={capacity}
                presets={options.prize_splits}
                onCount={setWinnerCount}
                onPercent={(i, v) => setWinners((prev) => prev.map((w, j) => (j === i ? v : w)))}
                onPreset={applyPreset}
                t={t}
              />

              {/* What the field would actually be playing for, at this buy-in and a full house. Both
                  cuts come out of it, and a creator should see that before publishing rather than
                  after somebody asks. */}
              {buyInValid && buyInNum > 0 && winnersValid && (
                <PoolPreview
                  buyInTrx={buyInNum} capacity={capacity}
                  rakeBps={options.rake_bps} feeBps={options.creator_fee_bps}
                  splits={toSlices(percents)}
                />
              )}
            </>
          ) : (
            <div className="tn-note">{t.rich('freeExplainer', { b: (c) => <b>{c}</b> })}</div>
          )}
        </div>
      )}

      {/* ─────────────────────────── step 3 ───────────────────────────
          Three named groups rather than one long ladder of controls. Every row is a real two-column
          grid — `auto-fit` used to leave a lone half-width control stranded beside empty space, which
          is what made this step look assembled rather than designed. */}
      {step === 3 && (
        <div className="tn-form" ref={panelRef} tabIndex={-1}>
          <section className="tn-group">
            <h3 className="tn-group-h">{t('sectionField')}</h3>
            <div className="tn-grid-2">
              <div className="tn-fld">
                <span className="tn-fld-l">{t('playersLabel')}</span>
                <Listbox
                  label={t('playersLabel')} value={String(capacity)}
                  onChange={(v) => chooseCapacity(Number(v))}
                  options={capacities.map((c) => ({ value: String(c), label: t('playersOption', { n: c }) }))}
                />
              </div>

              <label className="tn-fld">
                <span className="tn-fld-l">{t('minimumLabel')}</span>
                {/* Empty by default; the placeholder shows the capacity it falls back to. */}
                <input type="text" inputMode="numeric" autoComplete="off"
                       value={minPlayers} placeholder={String(capacity)}
                       onChange={(e) => setMinPlayers(onlyDigits(e.target.value))} />
                <span className={`tn-fld-h${minValid ? '' : ' is-bad'}`}>
                  {minValid ? t('minimumHint') : t('minimumBad', { max: capacity })}
                </span>
              </label>
            </div>
          </section>

          <section className="tn-group">
            <h3 className="tn-group-h">{t('sectionSchedule')}</h3>
            <div className="tn-grid-2">
              <div className="tn-fld">
                <span className="tn-fld-l">{t('closesLabel')}</span>
                {/* 🩸 The platform's own calendar, not `type="datetime-local"`. The native control
                    opens the BROWSER's picker — Chrome's blue-and-white one — which is the same
                    complaint as the dropdowns: a form that looks like the app until you click it.
                    This is the identical component the lottery's draw time uses, so a creator meets
                    one calendar on this platform rather than two. `escapeClipping` because
                    `.tn-panel` is `overflow: hidden`. */}
                <DateTimePicker
                  value={closesAt} onChange={setClosesAt} escapeClipping
                  min={minutesFromNow(options.registration_min_minutes)}
                  max={daysFromNow(options.registration_max_days)}
                  placeholder={t('closesPlaceholder')}
                />
                <span className="tn-fld-h">
                  {t('closesHint', {
                    min: options.registration_min_minutes,
                    max: options.registration_max_days,
                  })}
                </span>
              </div>

              {type === 'scheduled' && (
                <div className="tn-fld">
                  <span className="tn-fld-l">{t('windowLabel')}</span>
                  <Listbox
                    label={t('windowLabel')} value={String(roundWindowHours)}
                    onChange={(v) => setRoundWindowHours(Number(v))}
                    options={options.round_window_hours.map((h) => ({
                      value: String(h), label: t('hours', { n: h }),
                    }))}
                  />
                  <span className="tn-fld-h">
                    {t('windowHint', {
                      players: capacity,
                      rounds: roundsFor(capacity),
                      length: formatDays(roundsFor(capacity) * roundWindowHours, t),
                    })}
                  </span>
                </div>
              )}
            </div>
          </section>

          <section className="tn-group">
            <h3 className="tn-group-h">{t('sectionPlay')}</h3>
            <div className="tn-fld">
              <span className="tn-fld-l">{t('clockLabel')}</span>
              <Listbox
                label={t('clockLabel')} value={speed} onChange={setSpeed}
                options={options.speed_presets.map((p) => ({
                  value: p.name,
                  label: p.name,
                  // The clock's difference lives in the seconds, not the name — so the seconds get
                  // their own line instead of being an em-dash tail the trigger would truncate.
                  hint: t('clockPreset', { perMove: p.per_move_seconds, reserve: p.reserve_seconds }),
                }))}
              />
            </div>

            {/* The ladder: short early, longer as you go deeper — the worldwide custom. Each rung is
                validated against the platform's match lengths separately, so an unoffered final is
                reported as "the final match length is not on offer" rather than as one vague error. */}
            <div className="tn-fld">
              <span className="tn-fld-l">{t('ladderHeading')}</span>
              <div className="tn-grid-4">
                {(['default', 'quarter', 'semi', 'final'] as const).map((rung) => (
                  <div key={rung} className="tn-rung">
                    <span className="tn-rung-l">{t(`rung_${rung}`)}</span>
                    <Listbox
                      label={t(`rung_${rung}`)} value={String(ladder[rung])}
                      onChange={(v) => setLadder({ ...ladder, [rung]: Number(v) })}
                      options={options.match_lengths.map((n) => ({
                        value: String(n), label: t(n === 1 ? 'pointOne' : 'points', { n }),
                      }))}
                    />
                  </div>
                ))}
              </div>
            </div>
          </section>

          <Summary
            title={title.trim()} type={type} capacity={capacity}
            paid={paid} buyInTrx={paid ? buyInNum : 0} places={paid ? winners.length : 1} t={t}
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
                  disabled={busy || !canLeave1 || !canLeave2 || !canLeave3}>
            {busy ? t('creating') : isEdit ? t('saveEdit') : t('submit')}
          </button>
        )}
      </div>

      <p className="tn-fld-h">{isEdit ? t('editNote') : t('draftNote')}</p>
    </form>
  )
}

/* ───────────────────────── pieces ───────────────────────── */

/**
 * The progress rail. Numbered dots on a track that FILLS behind them, with the labels underneath.
 *
 * The track segments are drawn by each step's own `::before`, spanning from its dot's centre back to
 * the previous one's — which works only because every step is `flex: 1 1 0`, i.e. exactly equal
 * width. A pill-per-step row (what this replaced) has no way to show progress as a continuous thing;
 * it reads as three tabs, which is what Ramin was looking at when he said it was not a design.
 */
function Stepper({ step, labels }: { step: number; labels: string[] }) {
  return (
    <ol className="tn-steps">
      {labels.map((label, i) => {
        const n = i + 1
        const state = n < step ? 'done' : n === step ? 'on' : 'todo'
        return (
          <li key={label} className={`tn-step is-${state}`} aria-current={state === 'on' ? 'step' : undefined}>
            <span className="tn-step-dot" aria-hidden="true">{state === 'done' ? '✓' : n}</span>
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
      <span className="tn-choice-head">
        <span className="tn-choice-mark" aria-hidden="true"><Glyph src={icon} /></span>
        <span className="tn-choice-t">{title}</span>
      </span>
      <span className="tn-choice-s">{body}</span>
    </button>
  )
}

/**
 * Where an entry fee goes, as a bar and three numbers. Replaced the "Your fee" input on 2026-08-03.
 *
 * 🎯 Both cuts are the platform's and neither is negotiable, so the only honest control is no control
 * at all. It reads its numbers from `GET /games/tournaments/options` rather than from a constant
 * here: the day an operator retunes the rake, a hard-coded "10%" in this file becomes a promise the
 * settlement function does not keep.
 */
function FeeNotice({ rake, fee, pool, t }: {
  rake: number
  fee: number
  pool: number
  t: (key: string, values?: Record<string, string | number | Date>) => string
}) {
  return (
    <div className="tn-fees">
      <p className="tn-fees-h">{t('feeNoticeHeading')}</p>
      <div className="tn-fees-bar" aria-hidden="true">
        <span className="tn-fees-seg is-pool" style={{ width: `${pool}%` }} />
        <span className="tn-fees-seg is-you" style={{ width: `${fee}%` }} />
        <span className="tn-fees-seg is-platform" style={{ width: `${rake}%` }} />
      </div>
      <ul className="tn-fees-keys">
        <li className="is-pool"><b>{fmtTrx(pool)}%</b> {t('feeNoticePool')}</li>
        <li className="is-you"><b>{fmtTrx(fee)}%</b> {t('feeNoticeYou')}</li>
        <li className="is-platform"><b>{fmtTrx(rake)}%</b> {t('feeNoticePlatform')}</li>
      </ul>
      <p className="tn-fees-b">{t('feeNoticeBody', { fee: fmtTrx(fee) })}</p>
    </div>
  )
}

/**
 * How many winners, and what each of them gets — the LOTTERY's model, brought here on 2026-08-03
 * because hosting on this platform should ask the same question whichever thing you are hosting.
 *
 * 🩸 The percent boxes hold the RAW STRING typed into them. That is what lets a field be empty on the
 * way to a number, and it is the fix for the two bugs Ramin named: nothing starts at "0", and nothing
 * rewrites what was typed. The total is REPORTED underneath — a form that silently corrected the last
 * box to make the row add up would be deciding how somebody else's prize pool is divided.
 */
function WinnersEditor({
  winners, total, descending, max, capacity, presets, onCount, onPercent, onPreset, t,
}: {
  winners: string[]
  total: number
  descending: boolean
  max: number
  capacity: number
  presets: Record<string, PrizeSlice[]>
  onCount: (n: number) => void
  onPercent: (index: number, value: string) => void
  onPreset: (slices: PrizeSlice[]) => void
  t: (key: string, values?: Record<string, string | number | Date>) => string
}) {
  // A preset that pays more places than this field may is not offered — the same rule the count
  // stepper keeps, so the two controls can never disagree about what is possible.
  const usable = Object.entries(presets).filter(([, slices]) => slices.length <= max)

  return (
    <div className="tn-winners">
      <div className="tn-winners-top">
        <span className="tn-fld-l">{t('winnersLabel')}</span>
        <div className="tn-count">
          <button type="button" className="tn-count-b" onClick={() => onCount(winners.length - 1)}
                  disabled={winners.length <= 1} aria-label={t('winnersFewer')}>−</button>
          <span className="tn-count-v">{winners.length}</span>
          <button type="button" className="tn-count-b" onClick={() => onCount(winners.length + 1)}
                  disabled={winners.length >= max} aria-label={t('winnersMore')}>+</button>
        </div>
      </div>

      {usable.length > 1 && (
        <div className="tn-presets">
          <span className="tn-presets-l">{t('presetsLabel')}</span>
          {usable.map(([name, slices]) => (
            <button key={name} type="button" className="tn-preset" onClick={() => onPreset(slices)}>
              {slices.map((s) => `${fmtTrx(s.bps / 100)}%`).join(' / ')}
            </button>
          ))}
        </div>
      )}

      <ol className="tn-places">
        {winners.map((w, i) => (
          <li key={i} className="tn-place">
            <span className={`tn-medal tn-medal-${i < 3 ? i + 1 : 'n'}`} aria-hidden="true">{i + 1}</span>
            <span className="tn-place-l">{placeLabel(i, t)}</span>
            <span className="tn-place-in">
              <input
                type="text" inputMode="numeric" autoComplete="off"
                value={w} placeholder="0" aria-label={placeLabel(i, t)}
                onChange={(e) => onPercent(i, onlyDigits(e.target.value))}
              />
              <span aria-hidden="true">%</span>
            </span>
          </li>
        ))}
      </ol>

      <div className={`tn-total${total === 100 ? ' is-ok' : ''}`}>
        <span>{t('totalLabel')}</span>
        <span className="tn-total-v">
          {total}%
          {total === 100 ? ' ✓' : total < 100
            ? ` · ${t('totalShort', { n: 100 - total })}`
            : ` · ${t('totalOver', { n: total - 100 })}`}
        </span>
      </div>

      <p className="tn-fld-h">{t('winnersHint', { max, players: capacity })}</p>
      {!descending && <p className="tn-fld-h is-warn">{t('winnersOrderWarn')}</p>}
      {/* A place the creator TYPED a zero into, not one they have not filled in yet. A place added a
          second ago is empty, and greeting that with a red line would be scolding somebody for the
          state the "+" button just put them in — the running total already says what is missing. */}
      {winners.some((w) => w.trim() !== '' && Number(w) === 0) && (
        <p className="tn-fld-h is-bad">{t('winnersZero')}</p>
      )}
    </div>
  )
}

/**
 * What a full field would actually play for.
 *
 * 🚨 A PREVIEW, and it says so. The real division happens in `settle_game_tournament` against the
 * money that provably arrived, never against an advertised figure — this exists so a creator can see
 * that the platform's cut and their own both come out of the pool BEFORE they publish terms a
 * database trigger is about to freeze.
 */
function PoolPreview({ buyInTrx, capacity, rakeBps, feeBps, splits }: {
  buyInTrx: number
  capacity: number
  rakeBps: number
  feeBps: number
  splits: PrizeSlice[]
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
            {/* The same medals the tournament's own page shows, so a host sees what they are
                publishing rather than a plainer preview of it. */}
            <img className="td-prize-medal" src={placeIcon(s.place)} alt="" aria-hidden="true" />
            <span className="td-prize-body">
              <span className="td-prize-place">{tp('place', { place: s.place })}</span>
              <span className="td-prize-pct">{fmtTrx(s.bps / 100)}%</span>
              <span className="td-prize-amt">{fmtTrx((pool * s.bps) / 10000)} TRX</span>
            </span>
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
function Summary({ title, type, capacity, paid, buyInTrx, places, t }: {
  title: string
  type: 'live' | 'scheduled'
  capacity: number
  paid: boolean
  buyInTrx: number
  places: number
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
          ? t('summaryPaid', { amount: fmtTrx(buyInTrx), places })
          : t('summaryFree')}
      </p>
    </div>
  )
}

/* ───────────────────────── helpers ───────────────────────── */

/**
 * 🩸 Digits and nothing else, and the RAW string is what gets kept.
 *
 * This is the fix for the second bug Ramin named — a typed 20 coming back as 18. That is what
 * `type="number"` does with a `step`/`min`/`max`: the browser snaps and clamps a value the person is
 * still typing. Here an out-of-range number stays exactly as typed and the form says so underneath;
 * the value is only ever REJECTED, never rewritten.
 */
function onlyDigits(raw: string): string {
  return raw.replace(/\D/g, '')
}

/**
 * The same rule for an amount: digits and at most one decimal point, kept exactly as typed.
 *
 * A second dot is dropped rather than the whole keystroke, so "1.5.5" is impossible without "1.5"
 * ever having been thrown away. A leading dot is left alone — `Number('.5')` is 0.5, and correcting
 * it to "0.5" mid-typing is precisely the behaviour this file exists to stop.
 */
function onlyDecimal(raw: string): string {
  const cleaned = raw.replace(/[^\d.]/g, '')
  const first = cleaned.indexOf('.')
  if (first === -1) return cleaned
  return cleaned.slice(0, first + 1) + cleaned.slice(first + 1).replace(/\./g, '')
}

/**
 * Percent strings → the wire's basis points, in place order. Called once, at submit, next to the
 * TRX → sun conversion, because a unit should change in exactly one place in a file.
 */
function toSlices(percents: number[]): PrizeSlice[] {
  return percents.map((p, i) => ({ place: i + 1, bps: Math.round(p * 100) }))
}

/**
 * Shrink a split to `count` places WITHOUT breaking the 100% it has to add up to: everything the
 * dropped places held goes to first. See `chooseCapacity` for when this happens and why leaving the
 * total short would be worse than moving somebody's share.
 */
function fold(winners: string[], count: number): string[] {
  const kept = winners.slice(0, count)
  const dropped = winners.slice(count).reduce((s, w) => s + (Number(w) || 0), 0)
  if (dropped === 0) return kept
  kept[0] = String((Number(kept[0]) || 0) + dropped)
  return kept
}

/**
 * The split a draft is being reopened with, as percent strings.
 *
 * 🩸 Read from the ROW, not matched back to a preset name. The row stores the resolved slices, which
 * is what settlement divides by; the old form had to guess which named split they came from and fell
 * through to "the first one in the list" when it could not — which on a paid tournament silently
 * changed who gets paid what. Drawing them straight into the editor cannot get that wrong.
 */
function initialWinners(existing: Tournament | undefined): string[] {
  const split = existing?.prize_split
  if (!split?.length) return ['100']
  return [...split].sort((a, b) => a.place - b.place).map((s) => trimZeros(s.bps / 100))
}

function placeLabel(
  index: number,
  t: (key: string, values?: Record<string, string | number | Date>) => string,
): string {
  if (index === 0) return t('place1')
  if (index === 1) return t('place2')
  if (index === 2) return t('place3')
  return t('placeN', { place: index + 1 })
}

/**
 * The window the deadline may fall in, as real Dates for the calendar to grey out.
 *
 * 🎯 They are the SERVER's two numbers (`registration_min_minutes`, `registration_max_days`), not a
 * pair written here — so a day the API would refuse is a day the picker will not offer, and the rule
 * is visible before it is a rejection. Same discipline the capacities and clocks already follow.
 */
function minutesFromNow(minutes: number): Date {
  return new Date(Date.now() + minutes * 60_000)
}
function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 86_400_000)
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
 * The same trim, but for a value going back INTO a text field — so it must not be localised. A
 * French `toLocaleString` writes "1,5", which `Number()` then reads as NaN and the creator sees their
 * own draft's buy-in vanish.
 */
function trimZeros(n: number): string {
  if (!Number.isFinite(n)) return ''
  return String(Number(n.toFixed(6)))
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
