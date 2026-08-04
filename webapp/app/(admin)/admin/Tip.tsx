/**
 * MY CLOVER admin — the explain-this-number tooltip.
 *
 * A monitoring page is only as useful as the reader's confidence in what each number MEANS. "CPU
 * 9.4%" and "Memory pressure 0.00" are not self-explanatory, and a number nobody trusts gets
 * ignored — which is worse than not showing it. So every metric that could be misread carries one
 * of these: what it is, what a healthy value looks like, and where it was measured.
 *
 * ── Why it is CSS-only ──────────────────────────────────────────────────────────────────────────
 * No state, no effect, no client bundle. The whole System Health page is a server component that
 * re-renders every 20 seconds; adding a client island per tooltip would ship a hydration cost for
 * every metric on the page in exchange for behaviour `:hover` and `:focus-within` already give.
 *
 * ── Keyboard and touch, not just a mouse ────────────────────────────────────────────────────────
 * The trigger is a real `<button>`, so it takes focus and the bubble opens on `:focus-within` —
 * which is also what makes it work on a phone, where there is no hover at all. `aria-label` names
 * the metric rather than reading "question mark button" thirteen times down the page.
 *
 * ── 🩸 There is deliberately NO alignment prop ──────────────────────────────────────────────────
 * The first version had `align="start" | "center" | "end"` and asked each caller to say which way
 * its bubble should open. **Measured, and it was wrong twice on one screen**: a bubble on a
 * left-edge fact opened to `left: -155px`, and one on the last card of a `repeat(auto-fit, …)` grid
 * reached `right: 1305px` in a 1280px window — which gave the whole admin page a horizontal
 * scrollbar. The caller cannot fix that, because in an auto-fit grid **which card is at the edge
 * depends on the viewport width**, and the JSX cannot know it.
 *
 * So position is not the caller's business any more. The CSS anchors each bubble to the *container*
 * it sits in — a tile, a service card, a panel header, a facts row — every one of which is already
 * inside the page. A bubble is therefore a subset of its card, which is a subset of the page, and
 * it cannot leave the viewport at any width. See `.tip-pop` in admin.css.
 */
export function Tip({
  title, body, note,
}: {
  /** The metric's name, repeated in the bubble so the tooltip stands alone when it opens. */
  title: string
  /** What the number means, in a sentence a person who did not build this can act on. */
  body: string
  /** Optional second line: the healthy range, or where the figure is read from. */
  note?: string
}) {
  return (
    <span className="tip">
      <button type="button" className="tip-btn" aria-label={`What does “${title}” mean?`}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
          <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
      </button>
      <span className="tip-pop" role="tooltip">
        <b>{title}</b>
        <span>{body}</span>
        {note && <em>{note}</em>}
      </span>
    </span>
  )
}

/**
 * A section heading with its own explanation — used to introduce each band of the page ("The
 * machine", "The tiers", "The database") so the reader knows what they are looking at before they
 * look at it.
 */
export function SectionHead({ title, sub, tip }: { title: string; sub: string; tip?: React.ReactNode }) {
  return (
    <div className="mon-sec">
      <h2>{title}{tip}</h2>
      <p>{sub}</p>
    </div>
  )
}
