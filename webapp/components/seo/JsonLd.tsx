/**
 * Renders one or more JSON-LD structured-data blocks as an inline
 * `<script type="application/ld+json">`. Server component (no 'use client').
 *
 * CSP: next.config.ts ships CSP Report-Only with `script-src 'self' 'unsafe-inline'`,
 * so this inline block neither reports nor blocks. Even under an enforcing policy,
 * `type="application/ld+json"` is *data*, not executable script — the browser never runs
 * it — so CSP's script-src does not gate it. No CSP change is needed for Phase 4.
 *
 * ⚠️ Render this as a SIBLING of the `Ssr*Hero` blocks, never a child: the heroes carry
 * class `ssr-hero` and get `display:none` once the client hydrates (globals.css). A
 * <script> has no visual box so display:none would be moot, but keeping it outside the
 * hero also future-proofs against the hero being unmounted rather than merely hidden —
 * the structured data must survive the hydrated view (that is what crawlers read).
 *
 * XSS: JSON.stringify escapes quotes, but a `</script>` sequence inside a user-supplied
 * string value (a lottery title, a bio) would still close the tag early. Escaping every
 * `<` to its unicode form neutralises that without changing what a JSON parser sees.
 */
export default function JsonLd({ data }: { data: object | object[] }) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />
}
