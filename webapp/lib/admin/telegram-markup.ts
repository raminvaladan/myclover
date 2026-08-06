/**
 * MY CLOVER — the composer's reading of Telegram's HTML subset.
 *
 * <p><b>What this is, and what it deliberately is not.</b> The server owns the sanitizer:
 * `Clover.Api.Telegram.TelegramText` decides what actually goes to the channel, and nothing here can
 * change that. What the composer needs is the answer to a narrower question — <i>which characters in
 * this draft did the sanitizer recognise as markup, and which pairs did it honour?</i> — so it can
 * colour them, and so the character budget can count what a reader will see rather than what was typed.
 * This file answers that question and only that question.</p>
 *
 * <p><b>Why a second implementation is acceptable here when a live preview was not.</b> A preview
 * claims to show the rendered post; the moment it drifted it would lie about what goes out, and the
 * lie would be invisible. This says something much weaker and much easier to keep honest: "the server
 * will treat these characters as a tag." So the two sides are pinned to ONE corpus —
 * `telegram-markup-fixtures.json` — which `npm run telegram:markup-check` holds this file to and
 * `TelegramMarkupFixtureTests` holds `TelegramText.cs` to. A golden per language only proves each
 * equals itself; the same arrangement, and the same reason, as the tournament and backgammon
 * verifiers.</p>
 *
 * <p><b>Why the scan runs on the raw draft while the server escapes first.</b> `TelegramText` escapes
 * everything and then matches `&lt;…&gt;` tokens. Escaping only ever rewrites `&`, `<` and `>`, and it
 * maps each to a token that contains no `<` or `>` of its own — so `&lt;` appears in the escaped string
 * at exactly the offsets `<` occupies in the draft, and `&gt;` likewise. Matching `<…>` on the draft
 * therefore finds the same tokens at offsets that are still valid for the textarea, which is what the
 * highlighter needs. The fixtures are what prove the equivalence rather than this paragraph.</p>
 */

/** Every tag Telegram documents for HTML parse mode — the same allowlist, in the same order, as TelegramText.cs. */
const ALLOWED = ['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'code', 'pre', 'blockquote', 'tg-spoiler']
const ALLOWED_SET = new Set(ALLOWED)

// Every tag-shaped token, honoured or not. The attribute group is lazy so it stops at the FIRST `>`,
// which is what makes an href's query string safe to sit inside.
const TAG_TOKEN = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(.*?)>/g

// Only http(s) becomes a link, so `javascript:` and `data:` never do, and neither does a bare <a>.
const ANCHOR_HREF = /^\s+href="(https?:\/\/[^"\s]+)"\s*$/i

/**
 * The eight things an author can apply, each with its own colour in the editor.
 *
 * <p>Synonyms collapse: `<strong>` is bold and `<em>` is italic as far as a reader is concerned, so
 * they share a hue. Colouring them apart would suggest a difference the channel does not show.</p>
 */
export type TagFamily = 'b' | 'i' | 'u' | 's' | 'code' | 'quote' | 'spoiler' | 'link'

const FAMILY: Record<string, TagFamily> = {
  b: 'b', strong: 'b',
  i: 'i', em: 'i',
  u: 'u', ins: 'u',
  s: 's', strike: 's', del: 's',
  code: 'code', pre: 'code',
  blockquote: 'quote',
  'tg-spoiler': 'spoiler',
  a: 'link',
}

export function familyOf(tag: string): TagFamily {
  return FAMILY[tag] ?? 'b'
}

/** One tag-shaped run of characters in the draft, and what the sanitizer will do with it. */
export type Token = {
  /** Offsets into the ORIGINAL draft, so they can be handed straight to the textarea. */
  start: number
  end: number
  /** The tag we would emit, lowercased — or null when this is not something we would ever emit. */
  tag: string | null
  isClose: boolean
  /** The validated http(s) href, on an honoured opening anchor only. */
  href: string | null
  /** True only for a token that pairs; an unpaired token is posted as literal text. */
  honoured: boolean
  /** Index of the token this one pairs with, or -1. */
  partner: number
}

/**
 * Find every tag-shaped token and decide which ones pair.
 *
 * <p>A close is honoured only when it closes the tag currently on top of the stack. That single rule
 * rejects orphans AND crossed tags — `<b>x<i>y</b></i>` is balanced by count and Telegram refuses it
 * anyway — which is why this is a stack and not a tally.</p>
 */
export function scan(text: string): Token[] {
  const toks: Token[] = []
  if (!text) return toks

  TAG_TOKEN.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TAG_TOKEN.exec(text)) !== null) {
    const isClose = m[1] === '/'
    const name = m[2].toLowerCase()
    const attrs = m[3]

    let tag: string | null = null
    let href: string | null = null
    if (name === 'a') {
      // An anchor is honoured only with an http(s) href; its close only with no attributes at all.
      if (isClose) {
        if (attrs === '') tag = 'a'
      } else {
        const h = ANCHOR_HREF.exec(attrs)
        if (h) { tag = 'a'; href = h[1] }
      }
    } else if (ALLOWED_SET.has(name) && attrs === '') {
      // An attribute we did not validate is exactly the thing that would be passed through and rejected.
      tag = name
    }

    toks.push({ start: m.index, end: m.index + m[0].length, tag, isClose, href, honoured: false, partner: -1 })
  }

  const open: number[] = []
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    if (t.tag === null) continue
    if (!t.isClose) { open.push(i); continue }
    if (open.length > 0 && toks[open[open.length - 1]].tag === t.tag) {
      const j = open.pop()!
      toks[j].honoured = true; toks[j].partner = i
      t.honoured = true; t.partner = j
    }
    // A close with no matching open on top stays literal — as does everything left on the stack at the
    // end, which is how an unclosed <b> degrades to text instead of a 400 from Telegram.
  }

  return toks
}

const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))

/**
 * Draft → the HTML the server will send. Present so the fixtures can pin this file to `TelegramText`
 * byte for byte; the composer itself never renders it.
 */
export function toHtml(text: string): string {
  if (!text) return ''
  let out = ''
  let pos = 0
  for (const t of scan(text)) {
    if (!t.honoured) continue
    out += escapeHtml(text.slice(pos, t.start))
    out += t.tag === 'a' && !t.isClose
      ? `<a href="${escapeHtml(t.href!)}">`
      : t.isClose ? `</${t.tag}>` : `<${t.tag}>`
    pos = t.end
  }
  return out + escapeHtml(text.slice(pos))
}

/**
 * How long Telegram will consider the post — visible characters, which is what the Bot API's 4096 and
 * 1024 are counted in.
 *
 * <p>Every character of the draft draws itself except the honoured tags, which become entities and draw
 * nothing: an escaped `&amp;` is the one `&` the author typed, and an UNhonoured `<b>` is the four
 * characters a reader sees. So the count is the draft's length less the honoured tokens.</p>
 *
 * <p>This matters more than it looks. The link button writes ~30 characters of href for four characters
 * of visible text, so counting the raw draft would start refusing legal posts as soon as an author used
 * the toolbar — 200 links measure 800 characters to Telegram and about 9 KB to `String.length`.</p>
 */
export function visibleLength(text: string): number {
  if (!text) return 0
  let n = text.length
  for (const t of scan(text)) if (t.honoured) n -= t.end - t.start
  return n
}

/** A piece of the draft as the editor paints it. */
export type MarkupNode =
  | { kind: 'text'; text: string }
  /** Tag-shaped, but the sanitizer will post it as plain text — an unclosed tag, a crossed pair, `<div>`. */
  | { kind: 'inert'; text: string }
  | {
      kind: 'mark'
      tag: string
      family: TagFamily
      /** The delimiters exactly as typed, casing and all — the editor shows the draft, it never rewrites it. */
      open: string
      close: string
      href: string | null
      children: MarkupNode[]
    }

/**
 * The draft as a tree, for painting.
 *
 * <p>Every character of the input appears exactly once in the output — `text`, `inert` and the two
 * delimiter strings of each `mark` concatenate back to the original. The check script asserts that on
 * the whole corpus, because an editor that silently rewrote a draft while showing it would be worse
 * than one with no colour at all.</p>
 */
export function highlight(text: string): MarkupNode[] {
  const toks = scan(text)
  let i = 0
  let pos = 0

  const build = (stopAt: number | null): MarkupNode[] => {
    const out: MarkupNode[] = []
    const flush = (to: number) => {
      if (to > pos) { out.push({ kind: 'text', text: text.slice(pos, to) }); pos = to }
    }

    while (i < toks.length && i !== stopAt) {
      const t = toks[i]

      // An honoured close always belongs to the innermost open, so recursion consumes it as `stopAt`.
      // Reaching one here would mean the pairing pass and this walk disagree; paint it and move on
      // rather than loop.
      if (!t.honoured || t.isClose) {
        flush(t.start)
        out.push({ kind: 'inert', text: text.slice(t.start, t.end) })
        pos = t.end
        i++
        continue
      }

      flush(t.start)
      const openLiteral = text.slice(t.start, t.end)
      const closeTok = toks[t.partner]
      const tag = t.tag!
      const href = t.href
      pos = t.end
      i++

      const children = build(t.partner)
      const closeLiteral = text.slice(closeTok.start, closeTok.end)
      pos = closeTok.end
      i = t.partner + 1

      out.push({ kind: 'mark', tag, family: familyOf(tag), open: openLiteral, close: closeLiteral, href, children })
    }

    flush(stopAt === null ? text.length : toks[stopAt].start)
    return out
  }

  return build(null)
}

/**
 * One toolbar control: the tag it writes, and what it is called. How it is DRAWN is the component's
 * business — B/I/U/S are letterforms and the rest are icons, and neither belongs in a module that also
 * has to run under `node` in the check script.
 */
export type Tool = {
  tag: string
  family: TagFamily
  label: string
  /** Ctrl/⌘ shortcut, lowercase, when there is one. */
  key?: string
  /** The link tool asks for a URL before it can write anything. */
  needsUrl?: boolean
}

/**
 * The controls, in the order they appear. Bold/italic/underline/link carry the shortcuts every editor
 * binds; the rest are click-only rather than inventing bindings an author would have to learn.
 */
export const TOOLS: Tool[] = [
  { tag: 'b', family: 'b', label: 'Bold', key: 'b' },
  { tag: 'i', family: 'i', label: 'Italic', key: 'i' },
  { tag: 'u', family: 'u', label: 'Underline', key: 'u' },
  { tag: 's', family: 's', label: 'Strikethrough' },
  { tag: 'code', family: 'code', label: 'Monospace' },
  { tag: 'blockquote', family: 'quote', label: 'Quote' },
  { tag: 'tg-spoiler', family: 'spoiler', label: 'Spoiler — hidden until tapped' },
  { tag: 'a', family: 'link', label: 'Link', key: 'k', needsUrl: true },
]

/** What the toolbar does to a draft: the new text, and where the selection should land afterwards. */
export type Edit = { text: string; selStart: number; selEnd: number }

const openTagFor = (tag: string, href?: string) => (tag === 'a' ? `<a href="${href ?? ''}">` : `<${tag}>`)

/**
 * Wrap the selection in a tag — or unwrap it, when it is already wrapped in that exact tag.
 *
 * <p>Toggling is what makes the buttons feel like an editor rather than an inserter: pressing Bold on
 * text that is already bold has one obvious meaning. Two shapes count as already-wrapped, because both
 * are what a selection looks like after the user clicked around: the tags sitting immediately outside
 * the selection, and the tags sitting inside it.</p>
 *
 * <p>With nothing selected the pair is inserted empty and the caret goes between the delimiters, so the
 * next keystroke lands inside the formatting.</p>
 */
export function applyTag(text: string, selStart: number, selEnd: number, tag: string, href?: string): Edit {
  const open = openTagFor(tag, href)
  const close = `</${tag}>`
  const selected = text.slice(selStart, selEnd)

  // Already wrapped, tags OUTSIDE the selection: <b>[selected]</b>
  const before = text.slice(0, selStart)
  const after = text.slice(selEnd)
  const outerOpen = outerOpenTag(before, tag)
  if (outerOpen !== null && after.startsWith(close)) {
    const cut = before.slice(0, before.length - outerOpen.length) + selected + after.slice(close.length)
    return { text: cut, selStart: selStart - outerOpen.length, selEnd: selEnd - outerOpen.length }
  }

  // Already wrapped, tags INSIDE the selection: [<b>selected</b>]
  const innerOpen = leadingOpenTag(selected, tag)
  if (innerOpen !== null && selected.endsWith(close) && selected.length >= innerOpen.length + close.length) {
    const inner = selected.slice(innerOpen.length, selected.length - close.length)
    return { text: before + inner + after, selStart, selEnd: selStart + inner.length }
  }

  const next = before + open + selected + close + after
  return selected.length === 0
    // Nothing selected — park the caret between the delimiters.
    ? { text: next, selStart: selStart + open.length, selEnd: selStart + open.length }
    // Something selected — keep it selected, so the colour that just appeared is obviously about it.
    : { text: next, selStart: selStart + open.length, selEnd: selStart + open.length + selected.length }
}

/**
 * Would <see cref="applyTag"/> unwrap rather than wrap? The link button asks, because a selection that
 * is already a link should come apart on the second press instead of stopping to demand a URL for a
 * wrapper it is about to delete.
 */
export function isWrappedWith(text: string, selStart: number, selEnd: number, tag: string): boolean {
  const before = text.slice(0, selStart)
  const selected = text.slice(selStart, selEnd)
  const close = `</${tag}>`
  if (outerOpenTag(before, tag) !== null && text.slice(selEnd).startsWith(close)) return true
  const inner = leadingOpenTag(selected, tag)
  return inner !== null && selected.endsWith(close) && selected.length >= inner.length + close.length
}

/** The opening delimiter for `tag` ending exactly at the end of `before`, or null. */
function outerOpenTag(before: string, tag: string): string | null {
  if (tag !== 'a') return before.endsWith(`<${tag}>`) ? `<${tag}>` : null
  const m = /<a\s+href="[^"]*"\s*>$/i.exec(before)
  return m ? m[0] : null
}

/** The opening delimiter for `tag` at the very start of `selected`, or null. */
function leadingOpenTag(selected: string, tag: string): string | null {
  if (tag !== 'a') return selected.startsWith(`<${tag}>`) ? `<${tag}>` : null
  const m = /^<a\s+href="[^"]*"\s*>/i.exec(selected)
  return m ? m[0] : null
}

/**
 * Remove the delimiters of every honoured pair that touches the selection — the ones inside it and the
 * ones wrapping it.
 *
 * <p>Unpaired tag-shaped text is deliberately left alone. The sanitizer will post it as the literal
 * characters the author typed, which makes it part of the message, and a formatting button has no
 * business deleting words. Only markup that is really markup is stripped.</p>
 *
 * <p>A pair counts as touching the selection when its full span — opening delimiter through closing —
 * overlaps it, so selecting one bold word clears that word's bold, and selecting a paragraph clears
 * everything in it. A zero-width caret sitting inside a pair also touches it, which is what makes
 * "click into the bold text, press Clear" do the obvious thing.</p>
 */
export function clearFormatting(text: string, selStart: number, selEnd: number): Edit {
  const toks = scan(text)
  const doomed = toks.filter((t) => {
    if (!t.honoured) return false
    const partner = toks[t.partner]
    const lo = Math.min(t.start, partner.start)
    const hi = Math.max(t.end, partner.end)
    // Overlap, with a caret (selStart === selEnd) inside the span counting as overlapping.
    return lo <= selEnd && hi >= selStart
  })
  if (doomed.length === 0) return { text, selStart, selEnd }

  let out = ''
  let pos = 0
  let droppedBefore = 0
  let droppedInside = 0
  for (const t of doomed) {
    out += text.slice(pos, t.start)
    const len = t.end - t.start
    if (t.end <= selStart) droppedBefore += len
    else if (t.start < selEnd) droppedInside += len
    pos = t.end
  }
  out += text.slice(pos)
  return { text: out, selStart: selStart - droppedBefore, selEnd: selEnd - droppedBefore - droppedInside }
}
