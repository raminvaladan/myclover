import { View } from 'react-native'
import { Screen, Text, Lottie, Logo } from '@/components/ui'
import { useAuthStore } from '@/store/auth'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'

export default function Home() {
  const user = useAuthStore((s) => s.user)
  return (
    <Screen scroll>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: 8,
          marginBottom: 24,
        }}
      >
        <Logo size={34} wordmark={false} />
        {user?.username ? (
          <Text variant="caption" color={colors.textSoft}>
            @{user.username}
          </Text>
        ) : null}
      </View>

      <Text style={{ fontFamily: fonts.display, fontSize: 26, color: colors.text }}>
        Welcome{user?.username ? `, ${user.username}` : ''}
      </Text>
      <Text variant="body" color={colors.textSoft} style={{ marginTop: 6 }}>
        Your dashboard is coming together — KPIs and live lotteries next.
      </Text>

      <View style={{ alignItems: 'center', marginTop: 48, gap: 14 }}>
        <Lottie name="lotteryTime" size={150} />
        <Text variant="subtitle" color={colors.green}>
          Phase 3 — Dashboard
        </Text>
      </View>
    </Screen>
  )
}
