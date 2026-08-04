'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { QRCodeSVG } from 'qrcode.react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { countryName, flagClass, isCountryCode } from '@/lib/countries'
import { networkFromDbValue, explorerTxUrl } from '@/lib/network'
import {
  tournamentApi, bracketSizeFor, byesFor, trx,
  type Tournament, type TournamentEntry, type TournamentBracket, type TournamentUser,
} from '@/lib/games/tournaments'
import { placeIcon } from '@/lib/games/tournament-display'
import Bracket from '../Bracket'
import ConfirmDialog from '../ConfirmDialog'
import CreateTournament from '../CreateTournament'
import TournamentEntryModal from '../TournamentEntryModal'
import TournamentReceiptModal, {
  entryReceipt, refundReceipt, refundOf, type TournamentReceiptData,
} from '../TournamentReceiptModal'
import type { TournamentOptions } from '@/lib/games/tournaments'
import '../tournaments.css'

/**
 * How often a live tournament re-reads itself. The engine ticks every 10 s, so anything faster only
 * asks the same question twice — and the one moment that genuinely matters (a round opening under
 * you) is announced by a notification as well, because a presence window nobody was told about is a
 * forfeit waiting to happen.
 */
const LIVE_POLL_MS = 10_000

/** One queued confirmation: what to say, and what to do if the reader says yes. */
interface PendingConfirm {
  title: string
  body: string
  confirmLabel: string
  tone?: 'primary' | 'danger'
  run: () => Promise<Tournament>
}

/**
 * /play/backgammon/tournaments/[id] — one tournament. Phase 1; redesigned 2026-08-01.
 *
 * Everything that CHANGES something goes through the API and then re-renders from the row the API
 * hands back, rather than from a locally patched copy. Registration is decided under a row lock on
 * the server, so the only truthful "seats taken" is the one that comes back from the write;
 * optimistically incrementing it would show a player a seat they may not have got.
 *
 * ── What the redesign changed, and why ───────────────────────────────────────────────────────────
 * The page was six visually identical panels stacked in a column: the prize pool — the reason
 * anybody is on the page — carried exactly the same weight as the registration deadline. It now
 * leads with a hero and a stat strip, and each section takes its OWN accent colour, because a page
 * where everything is the same colour is a page with no hierarchy at all. The bracket moved into
 * `Bracket.tsx` and became an actual tree with edges.
 */
export default function TournamentDetailClient({ id }: { id: string }) {
  // 🩸 NO `useDarkDashboard()` here — this page went IVORY on 2026-08-03. That hook exists to
  // make the header's black PNG icons visible ON a dark page; calling it on an ivory one
  // inverts them to white-on-ivory and causes the exact bug it was written to fix.
  const tr = useTranslations('tournaments.room')
  const ts = useTranslations('tournaments.status')
  const tp = useTranslations('tournaments.prizes')
  const locale = useLocale()

  const [t, setT] = useState<Tournament | null>(null)
  const [entries, setEntries] = useState<TournamentEntry[]>([])
  /** The drawn tree, once one exists. Named `tree` because `bracket` below is the SIZE a field would
   *  play in — two different things one word would happily confuse. */
  const [tree, setTree] = useState<TournamentBracket | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [meId, setMeId] = useState<string | null>(null)
  /** Printed on the receipt. A detail: its absence must never hold up the page. */
  const [meName, setMeName] = useState<string | null>(null)

  // 🩸 `getSession()`, never `getUser()`: getUser is a NETWORK round trip to the auth server, and
  // this only needs the id already sitting in local storage to underline one row in a list.
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const supabase = createClient()
        const { data } = await supabase.auth.getSession()
        const uid = data.session?.user?.id ?? null
        if (!alive) return
        setMeId(uid)
        if (!uid) return
        // The name goes on a formal document, so it is read from the profile rather than guessed
        // from auth metadata — which carries whatever an OAuth provider happened to send.
        const { data: profile } = await supabase.from('users').select('username').eq('id', uid).single()
        if (alive) setMeName((profile as { username?: string } | null)?.username ?? null)
      } catch {
        /* logged out, or the profile read failed: the receipt simply omits the row */
      }
    })()
    return () => { alive = false }
  }, [])

  const loadEntries = useCallback(async (tid: string) => {
    try {
      const data = await tournamentApi.entries(tid)
      setEntries(data?.entries ?? [])
    } catch { /* the field is a detail; a failure here must not blank the page */ }
  }, [])

  /** The tree, once one exists. Same posture as the field: a failure here must not blank the page. */
  const loadBracket = useCallback(async (tid: string, drawn: boolean) => {
    if (!drawn) return
    try {
      setTree(await tournamentApi.bracket(tid))
    } catch { /* the bracket is a detail */ }
  }, [])

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const data = await tournamentApi.get(id)
        if (!alive) return
        setT(data)
        if (data) {
          await loadEntries(data.id)
          await loadBracket(data.id, !!data.drawn_at)
        }
      } catch (e) {
        // 404 covers "does not exist", "is a draft that is not yours" and "the surface is dark" —
        // the server refuses to distinguish them, so neither does this page.
        if (!alive) return
        setNotFound(true)
        setError(e instanceof Error ? e.message : tr('detailLoadError'))
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [id, loadEntries, loadBracket, tr])

  /**
   * While the bracket is being played, re-read it. The engine advances on its own clock — a round can
   * open, a board can appear and an opponent can walk over without this page having done anything —
   * so a static render would tell a player they had nothing to do while their window ran out.
   */
  const isRunning = t?.status === 'running'
  useEffect(() => {
    if (!isRunning) return
    let alive = true
    const timer = setInterval(() => {
      void (async () => {
        try {
          const fresh = await tournamentApi.get(id)
          if (!alive) return
          setT(fresh)
          await loadBracket(id, true)
        } catch { /* a dropped poll is not worth an error on screen; the next one retries */ }
      })()
    }, LIVE_POLL_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [id, isRunning, loadBracket])

  /**
   * The pending confirmation, if one is open.
   *
   * 🩸 `window.confirm` is gone from this page. It painted the browser's own grey box in the
   * BROWSER's language — not the reader's, on a 22-locale app — with "OK" on a press that freezes a
   * tournament's terms forever, and it could say nothing about what was being frozen. Worse, some
   * mobile browsers suppress it outright, which turns "are you sure?" into "done".
   */
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null)

  /**
   * Editing a DRAFT. 🩸 Ramin's question was fair: if a draft cannot be changed, the extra press
   * buys nothing — create, look, and your only options were publish or cancel, so a typo in the
   * title meant starting again. The database has always allowed this (the terms lock fires only once
   * a row LEAVES draft); there was simply no endpoint and no button.
   *
   * `options` is fetched only when the host actually opens the editor. It is a creator-only call and
   * the overwhelming majority of readers on this page are not the host.
   */
  const [editing, setEditing] = useState(false)
  const [options, setOptions] = useState<TournamentOptions | null>(null)

  /**
   * The paid-entry purchase window. Entry-receipt Phase 2.
   *
   * Opened by the enter button on a PAID tournament, and re-opened from the pending strip by a player
   * who closed it while their buy-in was still settling — in which case it resumes watching the entry
   * it is handed rather than starting a second purchase.
   */
  const [entering, setEntering] = useState(false)

  /**
   * The receipt this reader has asked to look at. Entry-receipt Phase 3.
   *
   * A document that can only be seen once, in the seconds after paying, is not a receipt — so both
   * the entry's and the refund's are reachable here for as long as the entry exists.
   */
  const [receipt, setReceipt] = useState<TournamentReceiptData | null>(null)

  useEffect(() => {
    if (!editing || options) return
    let alive = true
    ;(async () => {
      try {
        const o = await tournamentApi.options()
        if (alive) setOptions(o)
      } catch (e) {
        if (alive) {
          setError(e instanceof Error ? e.message : tr('actionFailed'))
          setEditing(false)
        }
      }
    })()
    return () => { alive = false }
  }, [editing, options, tr])

  const run = useCallback(async (fn: () => Promise<Tournament>) => {
    setBusy(true)
    setError(null)
    try {
      const updated = await fn()
      setT(updated)
      if (updated) {
        await loadEntries(updated.id)
        await loadBracket(updated.id, !!updated.drawn_at)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('actionFailed'))
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }, [loadEntries, loadBracket, tr])

  /** Straight through when there is nothing to confirm; otherwise the dialog owns the press. */
  function act(fn: () => Promise<Tournament>, ask?: Omit<PendingConfirm, 'run'>) {
    if (!ask) { void run(fn); return }
    setConfirm({ ...ask, run: fn })
  }

  if (loading) return <Shell><div className="tn-empty"><p>{tr('loading')}</p></div></Shell>
  if (notFound || !t) {
    return (
      <Shell>
        <div className="tn-empty">
          <span className="tn-empty-mark" aria-hidden="true">🏆</span>
          <h2>{tr('unavailable')}</h2>
          <Link className="tn-btn tn-btn-quiet" href="/play/backgammon/tournaments">{tr('allTournaments')}</Link>
        </div>
      </Shell>
    )
  }

  const isIn = t.viewer.entry_status === 'confirmed'
  // 🚨 A buy-in that has been broadcast is money not yet proven: it does not count toward the field,
  // it does not enter the draw, and the page must not tell the player they are in.
  const isPaying = t.viewer.entry_status === 'confirming' || t.viewer.entry_status === 'pending_payment'
  const openForEntry = t.status === 'registration'
  /*
   * 🩸 SEAT questions read `entries_held`; FIELD and MONEY questions read `entries_confirmed`.
   *
   * That is not a preference, it is two lines of existing server code. `RegisterAsync` refuses on
   * `confirming + confirmed`, so "is it full" has to be the same set or a player is shown a free seat
   * and then turned away at the boundary. `SealAsync` builds the field from `confirmed` alone, so the
   * minimum, the bracket size, the byes and everything about the pool stay with the proven money.
   */
  const full = t.entries_held >= t.capacity
  const bracket = t.entries_confirmed >= 2 ? bracketSizeFor(t.entries_confirmed) : null
  const byes = t.entries_confirmed >= 2 ? byesFor(t.entries_confirmed) : 0
  /**
   * What is actually played for: the collected pool less the platform's and the host's locked cuts.
   * A DISPLAY figure only — the real division happens in `settle_game_tournament` against the money
   * that provably arrived, and this must never become the thing that decides a payout.
   */
  const collected = openForEntry ? t.entries_confirmed * t.buy_in_sun : t.prize_pool_sun
  const pool = Math.max(0, collected - Math.floor((collected * (t.rake_bps + t.creator_fee_bps)) / 10000))

  /**
   * What a FULL field would play for — used only while nothing has actually been collected.
   *
   * 🎯 A draft that reads "0 TRX" beside every prize percentage tells its creator nothing except
   * that they have not published yet, which they knew. The projection answers the question they
   * came with: what is this event worth? It is computed from the row's OWN frozen fee snapshot, not
   * from the platform's current settings, so a tournament created before the fees moved keeps
   * quoting the terms it was created with.
   *
   * 🚨 Shown ONLY as a projection and labelled as one. The real division happens in
   * `settle_game_tournament` against money that provably arrived — never against an advertised
   * figure — and a page that blurred the two would be the page that got quoted back at us.
   */
  const projectedPool = t.is_free ? 0 : Math.max(0, Math.floor(
    (t.capacity * t.buy_in_sun * (10000 - t.rake_bps - t.creator_fee_bps)) / 10000))
  const showProjection = pool === 0 && projectedPool > 0
    && (t.status === 'draft' || t.status === 'registration')
  const shownPool = showProjection ? projectedPool : pool
  const champion = entries.find((e) => e.placement === 1)?.user ?? null

  /*
   * The receipts this reader is entitled to. Both are null unless coin actually moved: a FREE entry
   * has nothing to prove, so `entryReceipt` returns null and neither button appears.
   */
  const myEntry = t.viewer.entry
  const myEntryDoc = myEntry ? entryReceipt(t, myEntry, meName) : null
  const myRefund = refundOf(myEntry)
  const myRefundDoc = myEntry && myRefund ? refundReceipt(t, myEntry, myRefund, meName) : null
  const hostCc = isCountryCode(t.creator?.country) ? t.creator!.country!.toUpperCase() : null

  return (
    <Shell>
      {/* ── the hero ───────────────────────────────────────────────────────────────────────────
             Title, who is accountable for it, what state it is in, and the four numbers a reader
             came for. Everything below is detail; this is the answer. */}
      <header className={`td-hero td-hero-${t.status}`}>
        <div className="td-hero-top">
          <div className="tn-mark" aria-hidden="true"><i className="tn-mark-ico" /></div>
          <div className="td-hero-id">
            <h1>{t.title}</h1>
            <p className="td-hero-by">
              {hostCc && (
                <span className={`tn-flag ${flagClass(hostCc)}`} title={countryName(hostCc, locale)} />
              )}
              {tr('by', { name: t.creator?.username ?? tr('aCreator') })}
              <span className="tn-badge">{tr(t.type === 'scheduled' ? 'formatScheduled' : 'formatLive')}</span>
              <span className="tn-badge tn-badge-quiet">{t.speed}</span>
              {t.cube_enabled && <span className="tn-badge tn-badge-quiet">{tr('cubeOn')}</span>}
            </p>
          </div>
          <span className={`tn-pill tn-pill-${t.status}`}>
            {t.status === 'running' && <span className="tn-pill-dot" aria-hidden="true" />}
            {ts(t.status)}
          </span>
        </div>

        <div className="tn-stats td-hero-stats">
          {/* HELD — the number the capacity gate decides on. */}
          <Stat v={`${t.entries_held}/${t.capacity}`} l={tr('statField')} />
          <Stat
            v={t.is_free ? tr('free') : trx(t.buy_in_sun)}
            l={t.is_free ? tr('statEntry') : tr('statEntryTrx')}
            tone={t.is_free ? 'free' : undefined}
          />
          <Stat v={pool > 0 ? trx(pool) : '—'} l={tr('statPrize')} tone={pool > 0 ? 'gold' : undefined} />
          <Stat v={`${t.match_lengths?.final ?? 1}`} l={tr('statFinal')} />
        </div>
      </header>

      {error && <div className="tn-note tn-note-error">{error}</div>}

      {/* ── the draft, said out loud ────────────────────────────────────────────────────────────
             A `DRAFT` pill in the corner is a label, not an answer. The two questions a creator
             actually has at this moment are "can anyone see this?" and "what happens when I press
             Publish?", and neither was answered anywhere on the page. Creator-only: a draft is not
             visible to anybody else, so nobody else can ever read this. */}
      {t.status === 'draft' && t.viewer.is_creator && (
        <div className="td-draft">
          <span className="td-draft-mark" aria-hidden="true">✎</span>
          <div>
            <h2>{tr('draftHeading')}</h2>
            <p>{tr('draftBody')}</p>
          </div>
        </div>
      )}

      {t.status === 'cancelled' && (
        <div className="tn-note tn-note-warn">
          <b>{tr('cancelledLabel')}</b>{t.cancel_reason ? ` ${t.cancel_reason}` : ''} {tr('cancelledNote')}
        </div>
      )}

      {/* The champion, once there is one. Above everything else a finished tournament could say,
          because it is the only thing anybody opens a finished tournament to find out. */}
      {t.status === 'finished' && champion && (
        <div className="td-champion">
          <span className="td-champion-mark" aria-hidden="true">🏆</span>
          <div>
            <h2>{tr('championLabel')}</h2>
            <p>{champion.username ?? tr('aPlayer')}</p>
          </div>
        </div>
      )}

      {t.description && <div className="tn-note">{t.description}</div>}

      {/* ── your next match. The engine seats a round without anybody pressing anything and puts a
             forfeit clock on it, so this is the most important thing on the page while it exists. ── */}
      {t.viewer.next_match && (
        <NextMatchCard
          next={t.viewer.next_match}
          scheduled={t.type === 'scheduled'}
          meId={meId}
          onSchedule={async (fn) => {
            setError(null)
            try {
              await fn()
              setT(await tournamentApi.get(id))
            } catch (e) {
              setError(e instanceof Error ? e.message : tr('actionFailed'))
            }
          }}
          tournamentId={t.id}
        />
      )}

      {/* ── editing the draft ── */}
      {editing && options && (
        <CreateTournament
          options={options}
          existing={t}
          onClose={() => setEditing(false)}
          onCreated={() => {
            setEditing(false)
            // Re-read rather than patch locally: the server resolves every term against its own
            // allow-lists, so what it stored is the only truthful answer to "what did I just save".
            void run(async () => (await tournamentApi.get(id))!)
          }}
        />
      )}

      {/* ── the actions ── */}
      <section className="tn-panel tn-panel-emerald">
        <h2>{tr('youHeading')}</h2>
        <div className="tn-btn-row">
          {t.viewer.is_creator ? (
            <>
              {t.status === 'draft' && !editing && (
                <button className="tn-btn" disabled={busy} onClick={() => setEditing(true)}>
                  {tr('editDraft')}
                </button>
              )}
              {t.status === 'draft' && (
                <button className="tn-btn tn-btn-primary" disabled={busy}
                        onClick={() => act(() => tournamentApi.open(t.id), {
                          title: tr('publishTitle'),
                          body: tr('publishBody'),
                          confirmLabel: tr('publish'),
                        })}>
                  {tr('publish')}
                </button>
              )}
              {t.status === 'registration' && (
                <button className="tn-btn" disabled={busy}
                        onClick={() => act(async () => { await tournamentApi.seal(t.id); return (await tournamentApi.get(t.id))! }, {
                          title: tr('sealTitle'),
                          body: tr('confirmSeal', { field: t.entries_confirmed, min: t.min_players }),
                          confirmLabel: tr('seal'),
                        })}>
                  {tr('seal')}
                </button>
              )}
              {(t.status === 'draft' || t.status === 'registration') && (
                <button className="tn-btn tn-btn-danger" disabled={busy}
                        onClick={() => act(() => tournamentApi.cancel(t.id), {
                          title: tr('cancelTitle'),
                          body: tr('confirmCancel'),
                          confirmLabel: tr('cancelTournament'),
                          tone: 'danger',
                        })}>
                  {tr('cancelTournament')}
                </button>
              )}
              <span className="tn-form-hint">
                {tr('hostingNote')}
                {/* 🩸 Say why the Edit button is NOT here. Ramin looked for it on a published
                    tournament and found nothing — and an absent control explains nothing by
                    itself. Editing is a draft-only power because a database trigger freezes the
                    advertised terms the moment a tournament leaves draft, which is the whole
                    reason a stranger can trust what they entered. */}
                {t.status !== 'draft' && <> {tr('termsLocked')}</>}
              </span>
            </>
          ) : isPaying ? (
            /* 🩸 A player who closed the purchase window mid-payment must not be lost. Their coin is
               moving whether or not they are watching, so the page says so, links the transaction,
               and offers the window back — reopening RESUMES the poll rather than paying again. */
            <div className="td-paying">
              <div className="td-paying-txt">
                <p className="td-paying-t">{tr('payingTitle')}</p>
                <p className="td-paying-b">
                  {tr('payingBody')}
                  {t.viewer.entry?.amount_sun != null &&
                    ` · ${tr('payingAmount', { amount: trx(t.viewer.entry.amount_sun) })}`}
                </p>
              </div>
              <button className="tn-btn" onClick={() => setEntering(true)}>{tr('payingWatch')}</button>
              {t.viewer.entry?.tx_hash && (
                <a className="tn-btn tn-btn-quiet"
                   href={explorerTxUrl(t.viewer.entry.tx_hash, networkFromDbValue(t.viewer.entry.network ?? t.network))}
                   target="_blank" rel="noopener noreferrer">
                  {tr('payingOnChain')}
                </a>
              )}
            </div>
          ) : isIn ? (
            <>
              <button className="tn-btn" disabled={busy || !openForEntry}
                      onClick={() => act(() => tournamentApi.withdraw(t.id))}>
                {tr('withdraw')}
              </button>
              <span className="tn-form-hint">
                {openForEntry ? tr('inAndCanLeave') : tr('inAndLocked')}
              </span>
            </>
          ) : (
            <>
              {/* Free stays ONE press: it is free and it is reversible — the withdraw button is
                  right here — so a confirmation would be ceremony. Paid opens the purchase window,
                  which is where the money, the promise and the transaction are shown. */}
              <button className="tn-btn tn-btn-primary" disabled={busy || !openForEntry || full}
                      onClick={() => {
                        if (t.is_free) { void run(() => tournamentApi.register(t.id)); return }
                        setEntering(true)
                      }}>
                {full ? tr('fullLabel') : !openForEntry ? tr('closedLabel')
                  : t.is_free ? tr('register') : tr('enterPaid', { amount: trx(t.buy_in_sun) })}
              </button>
              {t.is_free && openForEntry && !full && (
                <span className="tn-form-hint">{tr('freeToEnter')}</span>
              )}
            </>
          )}
        </div>

        {/* ── the paperwork. Outside the branches above on purpose: a refunded entry falls through
               all of them, and its receipt is the one a player is most likely to come back for. ── */}
        {myEntryDoc && (
          <div className="td-receipt-row">
            <button className="tn-btn" onClick={() => setReceipt(myEntryDoc)}>{tr('viewReceipt')}</button>
            {myRefundDoc && (
              <button className="tn-btn" onClick={() => setReceipt(myRefundDoc)}>{tr('viewRefundReceipt')}</button>
            )}
          </div>
        )}

        {openForEntry && (
          <div className="tn-meter">
            <div className="tn-meter-bar">
              {/* HELD: the bar has to fill at the rate seats actually become unavailable. */}
              <div className={`tn-meter-fill${full ? ' is-full' : ''}`}
                   style={{ width: `${Math.min(100, (t.entries_held / t.capacity) * 100)}%` }} />
            </div>
            <p className="tn-meter-note">
              {/* CONFIRMED: the minimum and the bracket are decided on money that is proven. */}
              {t.entries_confirmed < t.min_players
                ? tr('needsMoreLong', { n: t.min_players - t.entries_confirmed })
                : bracket
                  ? byes > 0
                    ? tr(byes === 1 ? 'wouldDrawWithOneBye' : 'wouldDrawWithByes', { size: bracket, byes })
                    : tr('wouldDrawClean', { size: bracket })
                  : tr('enoughToRun')}
              {/* The quiet second line. Without it the meter and the minimum disagree by a seat and
                  nothing on the page explains why. */}
              {t.entries_paying > 0 &&
                ` · ${tr(t.entries_paying === 1 ? 'onePaying' : 'nPaying', { n: t.entries_paying })}`}
            </p>
          </div>
        )}
      </section>

      {/* ── the link to share ───────────────────────────────────────────────────────────────────
             🩸 Ramin, 2026-08-04: publishing a tournament told its host nothing about WHERE it now
             lives. Publish flipped a pill from DRAFT to REGISTRATION and that was the whole of the
             feedback — the one thing the host needs next, the URL to paste into a group chat, was a
             quiet "Public bracket page" button at the very bottom of the page, below the terms.

             Shown to EVERYBODY once it is published, not just the host: a field fills faster when
             the players already in it can invite too, and the page this points at is public anyway.

             🚨 Never on a DRAFT — nobody else can open one, so the link would 404 for every person
             the host sent it to, which is worse than no link at all. Never on a CANCELLED one
             either: there is nothing left to invite anybody to. ── */}
      {t.status !== 'draft' && t.status !== 'cancelled' && <ShareCard t={t} />}

      {/* ── the purchase. Paid tournaments only; a free entry is one press. ── */}
      {entering && (
        <TournamentEntryModal
          tournament={t}
          resume={isPaying ? t.viewer.entry : null}
          playerUsername={meName}
          onClose={() => setEntering(false)}
          onSettled={() => { void run(async () => (await tournamentApi.get(id))!) }}
        />
      )}

      {/* ── a receipt reopened from the page ── */}
      <TournamentReceiptModal receipt={receipt} onClose={() => setReceipt(null)} />

      {/* ── the bracket. Moved above the reference tables: once a tournament is drawn, the tree is
             what the page is FOR, and it was previously below four panels of terms. ── */}
      {tree && tree.rounds.length > 0 && (
        <section className="tn-panel tn-panel-blue">
          <h2>{tr('bracketHeading', { players: tree.bracket_size ?? 0 })}</h2>
          {/* `entries` is passed for the SEEDS — the number the published draw assigned each player,
              which is what makes a pairing checkable against `/verify/tournament/[id]`. The bracket
              nodes do not carry it, and this page already holds the field. */}
          <Bracket tree={tree} meId={meId} entries={entries} />
        </section>
      )}

      {/* ── the prizes ── */}
      <section className="tn-panel tn-panel-gold">
        <h2>{tr('prizesHeading')}</h2>
        {t.is_free ? (
          <p className="tn-form-hint tn-flush">{tr('freeTournament')}</p>
        ) : (
          <>
            <div className="td-prizes">
              {t.prize_split.map((s, i) => (
                <div className={`td-prize td-prize-${i < 3 ? i + 1 : 'n'}`} key={s.place}>
                  {/* Gold, silver, bronze, then the cup — keyed on the PLACE, never on the row's
                      index, so a split printed out of order still hands each medal to its own
                      place. `alt=""` because the place is already spelled beside it in words. */}
                  <img className="td-prize-medal" src={placeIcon(s.place)} alt="" aria-hidden="true" />
                  <span className="td-prize-body">
                    <span className="td-prize-place">{tp('place', { place: s.place })}</span>
                    <span className="td-prize-pct">{s.bps / 100}%</span>
                    {shownPool > 0 && (
                      <span className={`td-prize-amt${showProjection ? ' is-projected' : ''}`}>
                        {showProjection && '≈ '}{trx(Math.floor((shownPool * s.bps) / 10000))} TRX
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </div>
            <p className="tn-form-hint">
              {/* A projection is introduced BEFORE its numbers, not footnoted after them. */}
              {showProjection
                ? tr('projected', { players: t.capacity, amount: trx(projectedPool) })
                : t.status === 'registration'
                  ? tr('inSoFar', { amount: trx(t.entries_confirmed * t.buy_in_sun) })
                  : tr('collected', { amount: trx(t.prize_pool_sun) })}
              {!showProjection && (t.rake_bps > 0 || t.creator_fee_bps > 0) &&
                ` · ${tr('cutsNote', {
                  percent: ((t.rake_bps + t.creator_fee_bps) / 100).toFixed(2),
                  played: trx(pool),
                })}`}
              {'. '}
              {/* The rule Phase 4 is built on, said plainly to the people it affects. */}
              {tr('tiedPlacesNote')}
            </p>
          </>
        )}
      </section>

      {/* ── the field ── */}
      <section className="tn-panel tn-panel-emerald">
        <h2>{tr('fieldHeading')} · {entries.length}</h2>
        {entries.length === 0 ? (
          <p className="tn-form-hint tn-flush">{tr('fieldEmpty')}</p>
        ) : (
          <div className="td-field">
            {entries.map((e) => <Entrant key={e.user.id} entry={e} me={e.user.id === meId} locale={locale} />)}
          </div>
        )}
      </section>

      {/* ── the terms ── */}
      <section className="tn-panel tn-panel-steel">
        <h2>{tr('formatHeading')}</h2>
        <dl className="tn-grid">
          <Cell k={tr('seats')} v={`${t.entries_held} / ${t.capacity}`} />
          <Cell k={tr('minimum')} v={String(t.min_players)} />
          <Cell k={tr('clock')} v={t.speed} />
          <Cell k={tr('cube')} v={t.cube_enabled ? tr('on') : tr('off')} />
          <Cell k={tr('matchLengths')} v={tr('matchLengthsValue', {
            final: t.match_lengths?.final ?? 1,
            semi: t.match_lengths?.semi ?? 1,
            early: t.match_lengths?.default ?? 1,
          })} small />
          <Cell
            k={tr('registrationCloses')}
            v={t.registration_closes_at ? new Date(t.registration_closes_at).toLocaleString() : '—'}
            small
          />
        </dl>
      </section>

      {/* ── the draw, and the chain it is anchored to ── */}
      {(t.status === 'drawing' || t.drawn_at) && (
        <section className="tn-panel tn-panel-violet">
          <h2>{tr('drawHeading')}</h2>
          {t.status === 'drawing' ? (
            <>
              <p className="tn-form-hint">{tr('drawPending')}</p>
              <div className="tn-btn-row">
                {/* Not owner-gated, deliberately: the draw is deterministic from values already
                    published, so whoever presses it cannot change the outcome — and a waiting field
                    should not depend on the host being awake. */}
                <button className="tn-btn tn-btn-primary" disabled={busy}
                        onClick={() => act(async () => { await tournamentApi.draw(t.id); return (await tournamentApi.get(t.id))! })}>
                  {tr('drawNow')}
                </button>
                <a className="tn-btn tn-btn-quiet" href={`/verify/tournament/${t.id}`}
                   target="_blank" rel="noopener noreferrer">
                  {tr('seeCommitment')}
                </a>
              </div>
            </>
          ) : (
            <>
              <p className="tn-form-hint">
                {tr('drawDone', {
                  when: t.drawn_at ? new Date(t.drawn_at).toLocaleString() : '—',
                  size: t.bracket_size ?? 0,
                })}
              </p>
              <div className="tn-btn-row">
                <a className="tn-btn tn-btn-primary" href={`/verify/tournament/${t.id}`}
                   target="_blank" rel="noopener noreferrer">
                  {tr('verifyDraw')}
                </a>
                <a className="tn-btn tn-btn-quiet" href={`/tournaments/${t.id}`}
                   target="_blank" rel="noopener noreferrer">
                  {tr('publicPage')}
                </a>
              </div>
            </>
          )}
        </section>
      )}

      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title ?? ''}
        body={confirm?.body ?? ''}
        confirmLabel={confirm?.confirmLabel ?? ''}
        cancelLabel={tr('cancel')}
        tone={confirm?.tone}
        busy={busy}
        onConfirm={() => { if (confirm) void run(confirm.run) }}
        onCancel={() => setConfirm(null)}
      />

      <div className="tn-btn-row">
        <Link className="tn-btn tn-btn-quiet" href="/play/backgammon/tournaments">{tr('allTournaments')}</Link>
        {/* A plain <a>, not next/Link — `/tournaments` is a different route group served through the
            intl middleware, and a client-side navigation into it would skip the locale resolution it
            depends on. */}
        <a className="tn-btn tn-btn-quiet" href={`/tournaments/${t.id}`}
           target="_blank" rel="noopener noreferrer">
          {tr('publicPage')}
        </a>
      </div>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="tn"><div className="tn-in tn-detail">{children}</div></div>
}

function Stat({ v, l, tone }: { v: string; l: string; tone?: 'gold' | 'free' }) {
  return (
    <div className={`tn-stat${tone ? ` tn-stat-${tone}` : ''}`}>
      <span className="tn-stat-v">{v}</span>
      <span className="tn-stat-l">{l}</span>
    </div>
  )
}

function Cell({ k, v, small }: { k: string; v: string; small?: boolean }) {
  return (
    <div className="tn-cell">
      <dt>{k}</dt>
      <dd className={small ? 'is-small' : undefined}>{v}</dd>
    </div>
  )
}

/**
 * The link a published tournament actually lives at, the code behind it, and a QR of the same.
 *
 * ⚠️ ITS OWN COMPONENT, not a block inlined into the page. The page returns early for `loading` and
 * for `notFound`, so the `useState`/`useEffect` this needs would be hooks below an early return —
 * which `tsc` and `next build` both accept and only `eslint` catches, right before it breaks the
 * page at runtime. See `docs/` and the eslint note in the webapp README.
 *
 * ── Why the link is built from `share_code` and not from the id ─────────────────────────────────
 * `TournamentService.GetJsonAsync` resolves either ("one tournament, by id or by share code"), and
 * the controller's route is `{idOrCode}` rather than `{id:guid}`, so both URLs serve the same page.
 * The code is ten characters against a UUID's thirty-six, which is the difference between a link
 * that survives being pasted into a chat message and one that gets wrapped. Nothing is duplicated
 * in a search index either: `/tournaments/[id]`'s canonical is written from the resolved `t.id`,
 * so whichever of the two a visitor arrives on, one URL is the one that gets indexed.
 *
 * ── Why "tournament link" and not "referral link" ───────────────────────────────────────────────
 * The lottery's card calls its twin a REFERRAL link, and this deliberately does not. Nothing pays a
 * tournament host for bringing someone in — there is no referral credit on this path — and a label
 * promising one would be a promise the settlement code has never made. It is a share link.
 */
function ShareCard({ t }: { t: Tournament }) {
  const tr = useTranslations('tournaments.room')
  /** Client-only, so the server render and the first client render agree. */
  const [origin, setOrigin] = useState('')
  const [copied, setCopied] = useState<'link' | 'code' | null>(null)

  // 🩸 Through a frame, not straight out of the effect body: `react-hooks/set-state-in-effect`
  // refuses a synchronous setState in an effect, and `next build` would NOT have told us — the same
  // trap the webapp README records. `LotteryDetailClient` reads its own origin exactly this way.
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOrigin(window.location.origin))
    return () => cancelAnimationFrame(frame)
  }, [])

  const link = origin ? `${origin}/tournaments/${t.share_code}` : ''

  /** `writeText` rejects on a denied permission and outside a secure context; a copy button that
   *  did not work must not also throw an unhandled rejection into the console. */
  const copy = (what: 'link' | 'code', value: string) => {
    if (!value) return
    void navigator.clipboard?.writeText(value).then(
      () => { setCopied(what); setTimeout(() => setCopied((c) => (c === what ? null : c)), 2000) },
      () => {},
    )
  }

  return (
    <section className="td-share">
      <div className="td-share-qr">
        {link ? (
          <QRCodeSVG
            value={link}
            size={112}
            /* H, because the clover in the middle covers modules that the code then has to be able
               to reconstruct. Same settings as the lottery ticket's QR. */
            level="H"
            fgColor="#1C3F2A"
            bgColor="#FFFFFF"
            imageSettings={{ src: '/logo-black.png', height: 26, width: 26, excavate: true }}
            title={tr('shareHeading')}
          />
        ) : (
          /* Reserve the box while the origin is being read, so the card does not jump. */
          <div className="td-share-qr-wait" aria-hidden="true" />
        )}
      </div>

      <div className="td-share-body">
        <h2><span className="td-share-mark" aria-hidden="true">🔗</span>{tr('shareHeading')}</h2>
        <p className="td-share-note">{tr('shareBody')}</p>

        <div className="td-share-fields">
          <div className="td-share-field">
            <span className="td-share-k">{tr('shareLink')}</span>
            <div className="td-share-row">
              <span className="td-share-v">{link || '…'}</span>
              <button type="button" className="td-share-copy" disabled={!link}
                      aria-label={`${tr('copy')} — ${tr('shareLink')}`}
                      onClick={() => copy('link', link)}>
                {copied === 'link' ? '✓' : tr('copy')}
              </button>
            </div>
          </div>

          <div className="td-share-field">
            <span className="td-share-k">{tr('shareCode')}</span>
            <div className="td-share-row">
              <span className="td-share-v is-code">{t.share_code}</span>
              <button type="button" className="td-share-copy"
                      aria-label={`${tr('copy')} — ${tr('shareCode')}`}
                      onClick={() => copy('code', t.share_code)}>
                {copied === 'code' ? '✓' : tr('copy')}
              </button>
            </div>
          </div>
        </div>

        {/* A plain <a>, not next/Link — `/tournaments` is a different route group served through the
            intl middleware, and a client-side navigation into it would skip the locale resolution
            it depends on. Same reason as the row at the foot of the page. */}
        <a className="td-share-open" href={link || `/tournaments/${t.share_code}`}
           target="_blank" rel="noopener noreferrer">
          {tr('shareOpen')}
        </a>
      </div>
    </section>
  )
}

/** One entrant: avatar, name, flag, seed, and their finishing place once there is one. */
function Entrant({ entry, me, locale }: { entry: TournamentEntry; me: boolean; locale: string }) {
  const tr = useTranslations('tournaments.room')
  const tp = useTranslations('tournaments.prizes')
  const u: TournamentUser = entry.user
  const cc = isCountryCode(u.country) ? u.country!.toUpperCase() : null

  return (
    <div className={`td-entrant${me ? ' is-me' : ''}${entry.placement === 1 ? ' is-champion' : ''}`}>
      <span className="td-entrant-seed">{entry.seed ?? '·'}</span>
      <span
        className="br-ava"
        style={u.avatar_url ? { backgroundImage: `url(${JSON.stringify(u.avatar_url)})` } : undefined}
        aria-hidden="true"
      >
        {(u.username?.trim()?.[0] ?? '·').toUpperCase()}
      </span>
      <span className="td-entrant-name">{u.username ?? tr('aPlayer')}</span>
      {cc && <span className={`tn-flag ${flagClass(cc)}`} title={countryName(cc, locale)} />}
      {me && <span className="tn-tag tn-tag-in">{tr('you')}</span>}
      {entry.placement != null && (
        <span className={`td-entrant-place${entry.placement <= 3 ? ` is-p${entry.placement}` : ''}`}>
          {tp('place', { place: entry.placement })}
        </span>
      )}
    </div>
  )
}

/**
 * The one card that can cost a player their tournament if it is not read.
 *
 * Three states, and they say different things because they ARE different things: waiting for the
 * round to open (a break between rounds — nothing to do yet), your board exists (go, and here is the
 * deadline), and the match is under way (resume it).
 *
 * The board is opened at `/play/backgammon`, not at a per-match URL: the table resumes whatever match
 * this player is in, and a tournament board is an ordinary match. One entry point, no second way in.
 */
function NextMatchCard({ next, scheduled, meId, tournamentId, onSchedule }: {
  next: NonNullable<Tournament['viewer']['next_match']>
  /** Phase 6: a scheduled tournament's board is not dealt until the appointment arrives. */
  scheduled: boolean
  meId: string | null
  tournamentId: string
  onSchedule: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const tr = useTranslations('tournaments.room')
  const opponent = next.opponent?.username ?? tr('yourOpponent')
  const waiting = next.status === 'pending' && !next.match_id
  const live = next.status === 'in_progress'
  const appointment = next.scheduled_at ? new Date(next.scheduled_at) : null
  // No comparison against "now": `Date.now()` in a render body is impure and eslint refuses it. It is
  // not needed either — a scheduled pairing that is still `pending` with no board IS waiting for its
  // appointment, whether that instant is a minute away or a minute past.
  const dueLater = scheduled && waiting && !!appointment

  return (
    <div className="tn-next">
      <div className="tn-next-mark" aria-hidden="true">{live ? '🔴' : dueLater ? '📅' : '⏱'}</div>
      <div className="tn-next-body">
        <h2>
          {live ? tr('nextLive')
            : dueLater ? tr('nextScheduled')
            : waiting ? tr('nextUpNext')
            : tr('nextReady')}
        </h2>
        <p>
          {tr.rich('nextLine', {
            b: (c) => <b>{c}</b>,
            round: next.round,
            opponent,
            length: next.match_to,
          })}
          {dueLater
            // The whole point of the scheduled type: the board arrives at a time, not on a press.
            ? <> {tr.rich('nextDealtAt', { b: (c) => <b>{c}</b>, when: appointment.toLocaleString() })}</>
            : waiting
              ? ` ${tr('nextOpensWithRound')}`
              : next.window_ends_at
                ? ` ${tr('nextSeatBy', { when: new Date(next.window_ends_at).toLocaleTimeString() })}`
                : ''}
        </p>
        {dueLater && (
          <RescheduleRow next={next} meId={meId} tournamentId={tournamentId}
                         appointment={appointment} onSchedule={onSchedule} />
        )}
      </div>
      {!waiting && (
        <Link className="tn-btn tn-btn-primary" href="/play/backgammon">
          {live ? tr('backToBoard') : tr('takeSeat')}
        </Link>
      )}
    </div>
  )
}

/**
 * Mutual-agreement rescheduling, Phase 6. Three states and they are genuinely different: nothing
 * proposed (offer a time), you proposed (wait, or withdraw), they proposed (accept, or decline).
 *
 * <b>Earlier only.</b> The input is capped at the current appointment, because pushing a match back
 * would let two players extend a round the rest of the field is waiting on. The server enforces it;
 * this stops the creator of the request from being told off for something the form could prevent.
 */
function RescheduleRow({ next, meId, tournamentId, appointment, onSchedule }: {
  next: NonNullable<Tournament['viewer']['next_match']>
  meId: string | null
  tournamentId: string
  appointment: Date
  onSchedule: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const tr = useTranslations('tournaments.room')
  const [when, setWhen] = useState('')
  const [open, setOpen] = useState(false)

  const proposal = next.proposed_start_at ? new Date(next.proposed_start_at) : null
  const mine = !!proposal && !!meId && next.proposed_by === meId

  if (proposal) {
    return (
      <div className="tn-btn-row tn-btn-row-tight">
        <span className="tn-form-hint">
          {mine
            ? tr.rich('proposalMine', {
                b: (c) => <b>{c}</b>,
                when: proposal.toLocaleString(),
                opponent: next.opponent?.username ?? tr('them'),
              })
            : tr.rich('proposalTheirs', {
                b: (c) => <b>{c}</b>,
                when: proposal.toLocaleString(),
                opponent: next.opponent?.username ?? tr('yourOpponentCap'),
              })}
        </span>
        {!mine && (
          <button type="button" className="tn-btn tn-btn-primary"
                  onClick={() => onSchedule(() => tournamentApi.acceptProposal(tournamentId, next.node_id))}>
            {tr('accept')}
          </button>
        )}
        <button type="button" className="tn-btn tn-btn-quiet"
                onClick={() => onSchedule(() => tournamentApi.declineProposal(tournamentId, next.node_id))}>
          {mine ? tr('withdrawProposal') : tr('decline')}
        </button>
      </div>
    )
  }

  if (!open) {
    return (
      <div className="tn-btn-row tn-btn-row-tight">
        <button type="button" className="tn-btn tn-btn-quiet" onClick={() => setOpen(true)}>
          {tr('proposeEarlier')}
        </button>
      </div>
    )
  }

  return (
    <div className="tn-btn-row tn-btn-row-tight">
      <input type="datetime-local" className="tn-input"
             value={when} max={localInput(appointment)} onChange={(e) => setWhen(e.target.value)} />
      <button type="button" className="tn-btn tn-btn-primary" disabled={!when}
              onClick={() => onSchedule(async () => {
                await tournamentApi.propose(tournamentId, next.node_id, new Date(when).toISOString())
                setOpen(false)
                setWhen('')
              })}>
        {tr('propose')}
      </button>
      <button type="button" className="tn-btn tn-btn-quiet" onClick={() => { setOpen(false); setWhen('') }}>
        {tr('cancel')}
      </button>
    </div>
  )
}

/**
 * A Date in the shape `datetime-local` wants — LOCAL time, no zone. Used only as the input's `max`,
 * so the picker refuses a time past the appointment in the reader's own clock; the value that
 * travels is converted back to a real instant with `toISOString()`.
 */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
