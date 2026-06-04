import type { ReactNode } from 'react'
import {
  ActivityIndicator,
  Pressable,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { LinearGradient } from 'expo-linear-gradient'
import * as Haptics from 'expo-haptics'
import { colors, gradients } from '@/theme/colors'
import { radius, shadow } from '@/theme/spacing'
import { fonts } from '@/theme/typography'
import { Text } from './Text'

type Variant = 'primary' | 'gold' | 'outline' | 'ghost'
type Size = 'sm' | 'md' | 'lg'

interface Props {
  title: string
  onPress?: () => void
  loading?: boolean
  disabled?: boolean
  variant?: Variant
  size?: Size
  full?: boolean
  leftIcon?: ReactNode
  rightIcon?: ReactNode
  style?: StyleProp<ViewStyle>
}

const HEIGHTS: Record<Size, number> = { sm: 42, md: 52, lg: 58 }
const FONT_SIZE: Record<Size, number> = { sm: 14, md: 15, lg: 16 }

export function Button({
  title,
  onPress,
  loading,
  disabled,
  variant = 'primary',
  size = 'md',
  full = true,
  leftIcon,
  rightIcon,
  style,
}: Props) {
  const isGradient = variant === 'primary' || variant === 'gold'
  const isDisabled = disabled || loading
  const height = HEIGHTS[size]
  const fg =
    variant === 'outline'
      ? colors.green
      : variant === 'ghost'
        ? colors.textSoft
        : colors.onGreen

  const handlePress = () => {
    if (isDisabled) return
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
    onPress?.()
  }

  const inner = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        height,
      }}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <>
          {leftIcon}
          <Text
            style={{ fontFamily: fonts.bodyBold, fontSize: FONT_SIZE[size], color: fg, letterSpacing: 0.2 }}
          >
            {title}
          </Text>
          {rightIcon}
        </>
      )}
    </View>
  )

  return (
    <Pressable
      onPress={handlePress}
      disabled={isDisabled}
      style={({ pressed }) => [
        {
          width: full ? '100%' : undefined,
          borderRadius: radius.pill,
          overflow: 'hidden',
          opacity: isDisabled ? 0.55 : 1,
          transform: [{ scale: pressed ? 0.98 : 1 }],
        },
        !isGradient && {
          backgroundColor: variant === 'outline' ? 'transparent' : 'transparent',
          borderWidth: variant === 'outline' ? 1.5 : 0,
          borderColor: colors.green,
        },
        variant === 'primary' && shadow('md'),
        variant === 'gold' && shadow('gold'),
        style,
      ]}
    >
      {isGradient ? (
        <LinearGradient
          colors={variant === 'gold' ? gradients.goldSolid : gradients.green}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={{ paddingHorizontal: 20 }}
        >
          {inner}
        </LinearGradient>
      ) : (
        <View style={{ paddingHorizontal: 20 }}>{inner}</View>
      )}
    </Pressable>
  )
}
