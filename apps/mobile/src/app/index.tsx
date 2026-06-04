import { View } from 'react-native'
import { Logo, Lottie } from '@/components/ui'
import { colors } from '@/theme/colors'

/** Entry route at `/`. The root layout's auth gate redirects away from here. */
export default function Index() {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.bg,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 28,
      }}
    >
      <Logo size={58} />
      <Lottie name="loading" size={56} />
    </View>
  )
}
