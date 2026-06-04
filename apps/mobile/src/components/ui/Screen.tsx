import type { ReactNode } from 'react'
import {
  ScrollView,
  View,
  type StyleProp,
  type ViewStyle,
  type RefreshControlProps,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { colors } from '@/theme/colors'
import { spacing } from '@/theme/spacing'

interface Props {
  children: ReactNode
  /** Wrap content in a ScrollView. */
  scroll?: boolean
  /** Apply horizontal screen padding. */
  padded?: boolean
  /** Respect the top safe-area inset (default true). */
  topInset?: boolean
  background?: string
  style?: StyleProp<ViewStyle>
  contentStyle?: StyleProp<ViewStyle>
  refreshControl?: React.ReactElement<RefreshControlProps>
}

/** Ivory, safe-area-aware page shell with a dark status bar. */
export function Screen({
  children,
  scroll,
  padded = true,
  topInset = true,
  background = colors.bg,
  style,
  contentStyle,
  refreshControl,
}: Props) {
  const insets = useSafeAreaInsets()
  const pad: ViewStyle = {
    paddingTop: topInset ? insets.top : 0,
    paddingHorizontal: padded ? spacing.xl : 0,
  }

  return (
    <View style={[{ flex: 1, backgroundColor: background }, style]}>
      <StatusBar style="dark" />
      {scroll ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[pad, { paddingBottom: spacing['4xl'] }, contentStyle]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          refreshControl={refreshControl}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[{ flex: 1 }, pad, contentStyle]}>{children}</View>
      )}
    </View>
  )
}
