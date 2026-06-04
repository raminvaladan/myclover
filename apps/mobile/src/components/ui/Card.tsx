import type { ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { colors } from '@/theme/colors'
import { radius, shadow } from '@/theme/spacing'

interface Props {
  children: ReactNode
  style?: StyleProp<ViewStyle>
  padded?: boolean
  elevated?: boolean
}

/** White, softly-shadowed, gold-friendly surface — the app's default container. */
export function Card({ children, style, padded = true, elevated = true }: Props) {
  return (
    <View
      style={[
        {
          backgroundColor: colors.card,
          borderRadius: radius['2xl'],
          borderWidth: 1,
          borderColor: colors.border,
        },
        padded && { padding: 16 },
        elevated && shadow('md'),
        style,
      ]}
    >
      {children}
    </View>
  )
}
