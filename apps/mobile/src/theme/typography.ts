/**
 * Brand type system.
 *  - Display: Cormorant Garamond (serif, luxury headings)
 *  - Body:    DM Sans (clean, legible UI text)
 * Family strings match the @expo-google-fonts exports loaded in the root layout.
 */
export const fonts = {
  display: 'CormorantGaramond_600SemiBold',
  displayBold: 'CormorantGaramond_700Bold',
  displayMedium: 'CormorantGaramond_500Medium',

  body: 'DMSans_400Regular',
  bodyMedium: 'DMSans_500Medium',
  bodySemiBold: 'DMSans_600SemiBold',
  bodyBold: 'DMSans_700Bold',
} as const

/** Reusable text presets — pair a fontfamily with size/leading/spacing. */
export const text = {
  hero: { fontFamily: fonts.displayBold, fontSize: 40, lineHeight: 44 },
  h1: { fontFamily: fonts.displayBold, fontSize: 30, lineHeight: 34 },
  h2: { fontFamily: fonts.display, fontSize: 24, lineHeight: 28 },
  title: { fontFamily: fonts.bodyBold, fontSize: 18, lineHeight: 23 },
  subtitle: { fontFamily: fonts.bodyMedium, fontSize: 15, lineHeight: 21 },
  body: { fontFamily: fonts.body, fontSize: 14, lineHeight: 21 },
  label: { fontFamily: fonts.bodyMedium, fontSize: 13, lineHeight: 17 },
  caption: { fontFamily: fonts.body, fontSize: 12, lineHeight: 16 },
  micro: { fontFamily: fonts.bodyMedium, fontSize: 10, lineHeight: 13, letterSpacing: 0.6 },
} as const

export type TextPreset = keyof typeof text
