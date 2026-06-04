import { View } from 'react-native'
import { Screen, Text, Card, Button } from '@/components/ui'
import { useAuthStore } from '@/store/auth'
import { useAuth } from '@/providers/auth'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { initials } from '@/utils/format'

export default function Profile() {
  const user = useAuthStore((s) => s.user)
  const { signOut } = useAuth()

  return (
    <Screen scroll>
      <Text style={{ fontFamily: fonts.display, fontSize: 26, color: colors.text, marginTop: 8, marginBottom: 20 }}>
        Profile
      </Text>

      <Card style={{ alignItems: 'center', gap: 12, paddingVertical: 28 }}>
        <View
          style={{
            width: 84,
            height: 84,
            borderRadius: 42,
            backgroundColor: colors.green,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text style={{ fontFamily: fonts.displayBold, fontSize: 30, color: colors.onGreen }}>
            {initials(user?.username)}
          </Text>
        </View>
        <Text variant="title">{user?.username ?? 'Guest'}</Text>
        {user?.email ? (
          <Text variant="body" color={colors.textSoft}>
            {user.email}
          </Text>
        ) : null}
      </Card>

      <View style={{ marginTop: 24 }}>
        <Button title="Sign out" variant="outline" onPress={signOut} />
      </View>
    </Screen>
  )
}
