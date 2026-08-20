'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import type { AuctionBoard, AuctionQuestion } from '@/lib/marketplace/auctions'
import { answerQuestion, askQuestion, dismissQuestion } from '@/lib/marketplace/auctions-client'

/**
 * Public questions on a listing. Marketplace A5.
 *
 * ── 🎯 Nobody is named. Not even by a number ────────────────────────────────────────────────────
 * A2 made bidders permanently anonymous — "Bidder 2", per auction, meaningless anywhere else —
 * because naming losers alongside what they were willing to pay puts somebody's budget on an indexed
 * page for ever. **A Q&A with a handle beside each question, on a page that also shows the bid
 * history, undoes that in one step**: the reader aligns the two lists. So a question here carries no
 * asker at all, and the seller answering sees no name either — a seller who could align it against
 * the board is a reader who could, and answering a question has never needed to know who asked.
 * `is_you` is the only identity in the payload, and it is served to one person about themselves.
 * An operator can see who asked, in the admin panel, which is where accountability for abuse belongs.
 *
 * ── 🩸 A question is PRIVATE until it is answered ───────────────────────────────────────────────
 * The second product decision, and it does three jobs at once: the seller controls what appears on
 * their own listing, an unanswered question cannot be used to publish anything on somebody else's
 * page, and a spam question nobody answers is seen by nobody. Answering publishes the question and
 * the answer together; dismissing resolves it and it stays private for ever. `AuctionBoardService`
 * is what enforces the row set — this component renders whatever it was given and adds no filter of
 * its own, because a client-side filter is a filter somebody can turn off.
 *
 * ── Moderation is the platform's existing rules ─────────────────────────────────────────────────
 * `platform_settings.comment_moderation`, applied in the API before the text reaches the database.
 * A rejection arrives as a 400 carrying the same sentence the lottery comment path uses, and it is
 * shown verbatim rather than re-translated: a second wording of "links aren't allowed" is a second
 * thing to keep in step with the operator's actual rule.
 */
export default function QandA({
  board, onDone, locale,
}: {
  board: AuctionBoard
  /** Re-read the board. A question, an answer and a dismissal all change what this list contains. */
  onDone: () => Promise<unknown>
  locale: string
}) {
  const t = useTranslations('auctions')

  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string } | null>(null)

  const you = board.you
  const questions = board.questions ?? []
  const answered = questions.filter((q) => q.status === 'answered')
  // Pending rows only ever reach a viewer who is entitled to them — their asker, the seller, an
  // admin. Splitting them here is presentation; the entitlement was decided server-side.
  const pending = questions.filter((q) => q.status === 'pending')

  // Asking is only meaningful while there is still something to decide, which is the same window the
  // SQL enforces (`scheduled` or `live`). A closed auction keeps its answered pairs on the page —
  // they are part of the record of what was being sold.
  const canAsk = you.signed_in && !you.is_seller
    && (board.status === 'live' || board.status === 'scheduled')

  async function run(fn: () => Promise<{ outcome: string }>, okText: string) {
    setBusy(true)
    setMsg(null)
    try {
      const r = await fn()
      if (r.outcome === 'ok') {
        setMsg({ tone: 'ok', text: okText })
        setDraft('')
      } else if (r.outcome === 'too_many_pending') {
        // A decision, not a fault: three unanswered questions on one listing is a full inbox, and
        // the seller has not replied to the first three yet.
        setMsg({ tone: 'warn', text: t('qna.tooMany') })
      } else if (r.outcome === 'own_auction') {
        setMsg({ tone: 'warn', text: t('qna.ownAuction') })
      } else if (r.outcome.startsWith('auction_not_open:')) {
        setMsg({ tone: 'warn', text: t('qna.closed') })
      } else if (r.outcome.startsWith('already_resolved:')) {
        setMsg({ tone: 'warn', text: t('qna.alreadyResolved') })
      } else if (r.outcome === 'not_the_seller') {
        setMsg({ tone: 'bad', text: t('qna.notSeller') })
      } else {
        setMsg({ tone: 'warn', text: t('qna.generic') })
      }
      await onDone()
    } catch (e) {
      // The moderation refusal lands here, and its sentence is the API's — shown as it came.
      setMsg({ tone: 'bad', text: e instanceof Error ? e.message : t('qna.generic') })
    } finally {
      setBusy(false)
    }
  }

  // Nothing to show and nothing to do: render nothing at all rather than an empty heading. A section
  // titled "Questions" with no questions and no way to ask one is furniture.
  if (!answered.length && !pending.length && !canAsk) return null

  return (
    <section className="cl-au-qna">
      <h2 className="cl-au-h2">{t('qna.title')}</h2>

      {answered.length === 0 && pending.length === 0 && (
        <p className="cl-au-note cl-au-note--dim">{t('qna.none')}</p>
      )}

      {answered.map((q) => <Answered key={q.id} q={q} t={t} locale={locale} />)}

      {/* 🩸 Pending questions render in their own block, visually separated and labelled as not
          public. A seller looking at their listing has to be able to tell at a glance which of these
          strangers can see — otherwise the safest thing they can do is answer nothing. */}
      {pending.length > 0 && (
        <div className="cl-au-qna-pending">
          <p className="cl-au-note cl-au-note--dim">
            {you.is_seller ? t('qna.pendingSeller') : t('qna.pendingAsker')}
          </p>
          {pending.map((q) => (
            <Pending
              key={q.id}
              q={q}
              isSeller={you.is_seller}
              busy={busy}
              t={t}
              locale={locale}
              onAnswer={(text) => run(() => answerQuestion(q.id, text), t('qna.answered'))}
              onDismiss={() => run(() => dismissQuestion(q.id), t('qna.dismissed'))}
            />
          ))}
        </div>
      )}

      {canAsk && (
        <div className="cl-au-qna-ask">
          <label className="cl-au-label" htmlFor="cl-au-q">{t('qna.askLabel')}</label>
          <textarea
            id="cl-au-q"
            className="cl-au-textarea"
            rows={3}
            maxLength={500}
            value={draft}
            disabled={busy}
            placeholder={t('qna.askPlaceholder')}
            onChange={(e) => setDraft(e.target.value)}
          />
          {/* 🎯 Said before they write, not after they press: this is the sentence that makes the
              privacy rule a feature instead of a surprise. */}
          <p className="cl-au-help">{t('qna.askNote')}</p>
          <button
            className="cl-au-cta"
            disabled={busy || draft.trim().length === 0}
            onClick={() => void run(() => askQuestion(board.id, draft.trim()), t('qna.asked'))}
          >
            {busy ? t('bidBox.working') : t('qna.ask')}
          </button>
        </div>
      )}

      {msg && <p className={`cl-au-msg cl-au-msg--${msg.tone}`} role="status">{msg.text}</p>}

      {/* A logged-out visitor is told how to join in, rather than shown a form that will 401. */}
      {!you.signed_in && (board.status === 'live' || board.status === 'scheduled') && (
        <p className="cl-au-note cl-au-note--dim">{t('qna.signInToAsk')}</p>
      )}
    </section>
  )
}

/** One published pair. The question, then the seller's answer — nobody's name on either. */
function Answered({
  q, t, locale,
}: {
  q: AuctionQuestion
  t: ReturnType<typeof useTranslations>
  locale: string
}) {
  return (
    <div className="cl-au-qa">
      <p className="cl-au-qa-q">
        <span className="cl-au-qa-tag">{q.is_you ? t('qna.youAsked') : t('qna.someoneAsked')}</span>
        {q.body}
      </p>
      <p className="cl-au-qa-a">
        <span className="cl-au-qa-tag">{t('qna.sellerSaid')}</span>
        {q.answer}
      </p>
      <p className="cl-au-qa-when">
        {new Date(q.answered_at ?? q.created_at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
      </p>
    </div>
  )
}

/**
 * One unanswered question — private, and shown only to somebody entitled to it.
 *
 * The seller gets the answer box and a dismiss control; the asker gets their own words back and a
 * note that nobody else can see them yet.
 */
function Pending({
  q, isSeller, busy, t, locale, onAnswer, onDismiss,
}: {
  q: AuctionQuestion
  isSeller: boolean
  busy: boolean
  t: ReturnType<typeof useTranslations>
  locale: string
  onAnswer: (text: string) => void
  onDismiss: () => void
}) {
  const [text, setText] = useState('')

  return (
    <div className="cl-au-qa is-pending">
      <p className="cl-au-qa-q">
        <span className="cl-au-qa-tag">{q.is_you ? t('qna.youAsked') : t('qna.someoneAsked')}</span>
        {q.body}
      </p>
      <p className="cl-au-qa-when">
        {new Date(q.created_at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
      </p>

      {isSeller && (
        <div className="cl-au-qa-reply">
          <textarea
            className="cl-au-textarea"
            rows={2}
            maxLength={1000}
            value={text}
            disabled={busy}
            placeholder={t('qna.answerPlaceholder')}
            onChange={(e) => setText(e.target.value)}
            aria-label={t('qna.answerPlaceholder')}
          />
          {/* 🎯 The seller is told what pressing this does to somebody else's words. */}
          <p className="cl-au-help">{t('qna.answerNote')}</p>
          <div className="cl-au-qa-actions">
            <button
              className="cl-au-cta"
              disabled={busy || text.trim().length === 0}
              onClick={() => onAnswer(text.trim())}
            >
              {t('qna.answer')}
            </button>
            <button className="cl-au-link" disabled={busy} onClick={onDismiss}>
              {t('qna.dismiss')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
