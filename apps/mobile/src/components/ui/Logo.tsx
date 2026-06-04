import { View } from 'react-native'
import { Image } from 'expo-image'
import { brand } from '@/theme/icons'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { Text } from './Text'

interface Props {
  size?: number
  wordmark?: boolean
  variant?: 'green' | 'black'
  color?: string
}

/** Clover mark + optional "MY CLOVER" wordmark. */
export function Logo({ size = 40, wordmark = true, variant = 'green', color = colors.green }: Props) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Image source={brand[variant]} style={{ width: size, height: size }} contentFit="contain" />
      {wordmark && (
        <Text style={{ fontFamily: fonts.displayBold, fontSize: size * 0.52, color, letterSpacing: 1.5 }}>
          MY CLOVER
        </Text>
      )}
    </View>
  )
}
