'use client'

import { useCallback, useEffect, useLayoutEffect, type RefObject } from 'react'

/**
 * Position a popup against a trigger, in VIEWPORT coordinates, so no ancestor can clip it.
 *
 * ── 🩸 Why `position: fixed` and not the obvious `absolute` under the trigger ─────────────────────
 * The tournament wizard lives inside `.tn-panel`, which sets **`overflow: hidden`** — deliberately,
 * because that is what rounds the ends of the panel's 3px accent rail to the border radius. An
 * absolutely positioned dropdown or calendar is therefore cut off the moment it reaches the panel's
 * edge, which is exactly where the last controls on a step are. The same shape already bit `.br-tip`
 * inside `.br-scroll`: <b>a popup that lives inside a clipping ancestor is only ever one layout
 * change away from being a bug</b>, and the fix both times is to leave that coordinate space.
 *
 * ⚠️ `fixed` resolves against the nearest ancestor establishing a containing block — any `transform`,
 * `filter` or `backdrop-filter`. Here that is `.thl-modal`, which has `backdrop-filter: blur(3px)`
 * and is itself `position: fixed; inset: 0`, so its box IS the viewport and the mapping stays 1:1.
 * If a future ancestor gains a transform and is NOT viewport-sized, this is where the offset goes.
 *
 * ── 🩸 It writes to the DOM rather than to state, and that is a rule, not a style ────────────────
 * The obvious shape — measure into `useState`, render the result — is `setState` inside an effect,
 * which `react-hooks/set-state-in-effect` refuses and which costs a second render on every scroll
 * event. Positioning an element you already hold a ref to IS the "update an external system" case
 * effects exist for. It also removes the one-frame flash at 0,0 that a state round-trip would cause.
 * `next build` compiles the state version happily; **`npx eslint app lib` is what rejects it.**
 *
 * The trade-off `fixed` brings is that the popup no longer travels with the trigger, so this
 * re-measures on scroll (captured, so ancestor scrolling counts) and on resize.
 */
export function useAnchoredPopup(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  popupRef: RefObject<HTMLElement | null>,
  {
    /** Make the popup exactly as wide as its trigger — right for a listbox, wrong for a calendar. */
    matchWidth = false,
    gap = 6,
    /** Never squeeze the popup below this before deciding to flip it above the trigger. */
    minHeight = 176,
  }: { matchWidth?: boolean; gap?: number; minHeight?: number } = {},
): void {
  const place = useCallback(() => {
    const anchor = anchorRef.current
    const popup = popupRef.current
    if (!anchor || !popup) return

    const r = anchor.getBoundingClientRect()
    const margin = 8

    // The popup is already in the DOM when this runs, so its own size is a measurement rather than a
    // guess — which is what lets the flip decision be correct on the very first frame.
    //
    // 🩸 `matchWidth` MATCHES the trigger, it does not STARVE the popup. Making the list exactly as
    // wide as its button reads as the obvious behaviour and is right until the button is narrow: the
    // date picker's hour box is 66px, and after the list's border and padding, an option's padding,
    // the grid gap, the tick column and a 17px scrollbar there was **0px left for the text**. Every
    // hour rendered as a bare ellipsis. So take the wider of the two — the trigger's width and what
    // the content actually needs — and only then clamp to the viewport.
    if (matchWidth) {
      popup.style.width = 'max-content'
      // maxHeight is set at the end of this function; clearing it first keeps a scrollbar from
      // appearing during the measurement and being counted as if it were content.
      const heldMaxHeight = popup.style.maxHeight
      popup.style.maxHeight = 'none'
      // getBoundingClientRect, not offsetWidth: offsetWidth is an INTEGER and rounds DOWN, so a
      // content width of 67.31px came back as 67 and the third of a pixel it dropped was exactly
      // what "09" needed — one option in twelve ellipsized, which looks like a font bug rather than
      // a rounding one. Ceil it: a width the content requires must never be rounded down.
      const natural = Math.ceil(popup.getBoundingClientRect().width)
      popup.style.maxHeight = heldMaxHeight
      // ⚠️ `natural` is measured with no scrollbar present. A popup that scrolls must therefore not
      // spend width on one — `.lbx-list` hides it, the way `html` already does app-wide — or it will
      // eat into the text this measurement just made room for. That was half of the 0px above.
      popup.style.width = `${Math.min(
        Math.max(Math.round(r.width), natural),
        window.innerWidth - margin * 2,
      )}px`
    }
    const width = popup.offsetWidth || r.width
    const wanted = popup.offsetHeight || 260

    const below = window.innerHeight - r.bottom - gap - margin
    const above = r.top - gap - margin
    // Flip up only when below genuinely cannot hold it AND above is roomier — flipping for a few
    // pixels moves the list out from under the cursor for no reason.
    const flip = below < Math.min(wanted, minHeight) && above > below

    popup.style.position = 'fixed'
    popup.style.left = `${Math.round(Math.max(margin, Math.min(r.left, window.innerWidth - width - margin)))}px`
    if (flip) {
      popup.style.top = 'auto'
      popup.style.bottom = `${Math.round(window.innerHeight - r.top + gap)}px`
    } else {
      popup.style.bottom = 'auto'
      popup.style.top = `${Math.round(r.bottom + gap)}px`
    }
    popup.style.maxHeight = `${Math.round(Math.max(minHeight, flip ? above : below))}px`
  }, [anchorRef, popupRef, matchWidth, gap, minHeight])

  // Layout, not passive: positioning after paint would show the popup in the wrong place for a frame.
  useLayoutEffect(() => {
    if (open) place()
  }, [open, place])

  useEffect(() => {
    if (!open) return
    const onMove = () => place()
    // `capture: true` — a scroll inside `.thl-modal` does not bubble, and that is the container the
    // wizard actually scrolls in.
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    return () => {
      window.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onMove)
    }
  }, [open, place])
}
