import { View } from 'react-native'
import { Screen, Text, Lottie } from '@/components/ui'
import type { LottieKey } from '@/theme'
import { colors } from '@/theme/colors'

interface Props {
  title: string
  lottie?: LottieKey
  note?: string
}

/** Temporary branded screen used while later phases fill in the real content. */
export function Placeholder({
  title,
  lottie = 'empty',
  note = 'Building this screen next.',
}: Props) {
  return (
    <Screen>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 }}>
        <Lottie name={lottie} size={130} />
        <Text variant="h2" color={colors.green}>
          {title}
        </Text>
        <Text variant="body" color={colors.textSoft} center>
          {note}
        </Text>
      </View>
    </Screen>
  )
}
