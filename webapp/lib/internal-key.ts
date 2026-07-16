/**
 * Secrets this app sends to services it does not own.
 *
 * Both of these used to be written as `process.env.X || '<a literal>'` at eight call sites. The literal
 * is committed to this repo and published in its git history, so the fallback never protected anything —
 * it only guaranteed that a deploy which forgot the env var would keep working while authenticating with
 * a password anyone can read. There is deliberately no fallback here: a failed request is recoverable,
 * a public custody key is not.
 *
 * Both read lazily, inside the request handler. A module-scope throw would fire during `next build`,
 * which evaluates route modules, turning a missing env var into a broken build instead of a clear
 * runtime error on the one route that needs it.
 */

/**
 * The shared secret authorising "move funds from any wallet to any address" against the Go wallet
 * service. Must equal that service's INTERNAL_API_KEY, which now refuses to start without it.
 */
export function walletInternalKey(): string {
  const key = process.env.WALLET_INTERNAL_KEY
  if (!key) {
    throw new Error(
      'WALLET_INTERNAL_KEY is not set — refusing to call the wallet service. ' +
        "Set it in the environment; it must equal the Go wallet service's INTERNAL_API_KEY."
    )
  }
  return key
}

/**
 * TronGrid API key for the public chain reads this app makes directly (prize pools on lottery pages).
 * Not a custody secret — the blast radius of a burned key is rate-limiting, not theft — so this one
 * degrades to an unauthenticated call rather than failing the request. TronGrid serves anonymous
 * traffic at a lower quota, which is the right trade for a read that only renders a number.
 */
export function tronGridKey(): string | null {
  return process.env.TRON_PRO_API_KEY || null
}
