import { Pressable, View } from 'react-native'
import { Text, Lottie } from '@/components/ui'
import type { LottieKey } from '@/theme'
import { colors } from '@/theme/colors'
import { radius, shadow } from '@/theme/spacing'
import { fonts } from '@/theme/typography'

interface Props {
  label: string
  value: string
  sub?: string
  lottie: LottieKey
  gold?: boolean
  onPress?: () => void
}

export function KpiCard({ label, value, sub, lottie, gold, onPress }: Props) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        {
          flex: 1,
          backgroundColor: colors.card,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: gold ? 'rgba(199,146,38,0.28)' : colors.border,
          paddingHorizontal: 12,
          paddingVertical: 12,
          gap: 4,
          transform: [{ scale: pressed && onPress ? 0.98 : 1 }],
        },
        shadow('sm'),
      ]}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 11, color: colors.textSoft }}>{label}</Text>
        <Lottie name={lottie} size={26} />
      </View>
      <Text style={{ fontFamily: fonts.displayBold, fontSize: 23, color: gold ? colors.gold : colors.text }}>
        {value}
      </Text>
      {sub ? (
        <Text style={{ fontFamily: fonts.body, fontSize: 10, color: colors.textSoft }} numberOfLines={1}>
          {sub}
        </Text>
      ) : null}
    </Pressable>
  )
}
