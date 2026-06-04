/**
 * MY CLOVER palette — Ivory + Forest Green + Gold.
 * Kept in lockstep with `webapp/app/globals.css` so web and native never drift.
 */
export const colors = {
  ivory: '#F6F4ED',
  bg: '#F6F4ED',
  card: '#FFFFFF',
  input: '#EDEADE',

  border: 'rgba(28, 63, 42, 0.12)',
  borderStrong: 'rgba(28, 63, 42, 0.20)',
  borderFocus: '#2E6B50',

  text: '#1A1814',
  textSoft: '#6A6558',
  textFaint: '#9A9486',

  green: '#1C3F2A',
  greenMid: '#2E6B50',
  greenLite: '#74BA95',
  greenGlow: 'rgba(28, 63, 42, 0.10)',

  gold: '#C79226',
  goldLite: '#E8C578',
  goldGlow: 'rgba(199, 146, 38, 0.12)',

  success: '#2E6B50',
  error: '#C0492F',
  errorGlow: 'rgba(192, 73, 47, 0.12)',

  white: '#FFFFFF',
  onGreen: '#FFFFFF',
  overlay: 'rgba(26, 24, 20, 0.55)',
  scrim: 'rgba(26, 24, 20, 0.32)',
} as const

/** LinearGradient colour tuples (always 2+ stops). */
export const gradients = {
  green: ['#1C3F2A', '#2E6B50'] as const,
  greenDeep: ['#16331F', '#1C3F2A'] as const,
  goldTint: ['rgba(199,146,38,0.12)', 'rgba(232,197,120,0.16)'] as const,
  goldSolid: ['#C79226', '#E8C578'] as const,
  ivory: ['#F6F4ED', '#EFEADC'] as const,
} as const

export type ColorKey = keyof typeof colors
