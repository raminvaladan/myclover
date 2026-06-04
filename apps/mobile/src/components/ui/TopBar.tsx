import type { ReactNode } from 'react'
import { View, Pressable } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { Text } from './Text'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'

interface Props {
  title?: string
  right?: ReactNode
  onBack?: () => void
  /** Render over a dark cover image (white controls, transparent bg). */
  transparent?: boolean
}

export function TopBar({ title, right, onBack, transparent }: Props) {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const fg = transparent ? '#fff' : colors.text

  return (
    <View
      style={{
        paddingTop: insets.top + 6,
        paddingHorizontal: 16,
        paddingBottom: 10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        backgroundColor: transparent ? 'transparent' : colors.bg,
      }}
    >
      <Pressable
        onPress={onBack ?? (() => router.back())}
        hitSlop={10}
        style={{
          width: 40,
          height: 40,
          borderRadius: 20,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: transparent ? 'rgba(26,24,20,0.45)' : colors.card,
          borderWidth: transparent ? 0 : 1,
          borderColor: colors.border,
        }}
      >
        <Ionicons name="chevron-back" size={22} color={fg} />
      </Pressable>
      {title ? (
        <Text style={{ fontFamily: fonts.bodyBold, fontSize: 17, color: fg, flex: 1 }} numberOfLines={1}>
          {title}
        </Text>
      ) : (
        <View style={{ flex: 1 }} />
      )}
      {right}
    </View>
  )
}
