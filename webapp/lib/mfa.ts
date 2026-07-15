import { createHash, randomInt } from 'crypto'

/**
 * MY CLOVER — server-only helpers for 2FA recovery codes.
 *
 * Supabase MFA (TOTP) has no built-in recovery codes, so we generate our own
 * one-time backup codes, show the raw codes to the user exactly once, and
 * persist only their SHA-256 hash (see migration 20260715120000). A recovery
 * code is later consumed to reset 2FA when the authenticator is lost.
 */

// Crockford-ish alphabet: no I/O/0/1 to avoid transcription ambiguity.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LEN = 10 // 10 chars over a 32-symbol alphabet ≈ 50 bits of entropy

/** Ten human-friendly codes, each formatted `XXXXX-XXXXX`. */
export function generateRecoveryCodes(count = 10): string[] {
  const codes: string[] = []
  for (let i = 0; i < count; i++) {
    let raw = ''
    for (let j = 0; j < CODE_LEN; j++) raw += ALPHABET[randomInt(ALPHABET.length)]
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`)
  }
  return codes
}

/** Normalize user input so formatting/case never affects the match. */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Stable hash stored in the DB. Codes are high-entropy, so a plain SHA-256
 *  (no per-code salt) is sufficient — there is nothing to rainbow-table. */
export function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(normalizeCode(code)).digest('hex')
}
