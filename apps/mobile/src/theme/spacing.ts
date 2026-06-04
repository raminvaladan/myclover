import { Platform } from 'react-native'
import { colors } from './colors'

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  '2xl': 24,
  '3xl': 32,
  '4xl': 40,
  '5xl': 56,
} as const

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  '2xl': 24,
  pill: 999,
} as const

/**
 * Cross-platform elevation. iOS reads shadow*, Android reads elevation —
 * we set both so a single call looks right everywhere.
 */
export function shadow(level: 'sm' | 'md' | 'lg' | 'gold' = 'md') {
  const map = {
    sm: { e: 2, o: 0.05, r: 6, y: 1, c: colors.green },
    md: { e: 6, o: 0.08, r: 16, y: 6, c: colors.green },
    lg: { e: 12, o: 0.12, r: 28, y: 10, c: colors.green },
    gold: { e: 8, o: 0.22, r: 18, y: 6, c: colors.gold },
  }[level]
  return Platform.select({
    ios: {
      shadowColor: map.c,
      shadowOffset: { width: 0, height: map.y },
      shadowOpacity: map.o,
      shadowRadius: map.r,
    },
    android: { elevation: map.e },
    default: {},
  })!
}
