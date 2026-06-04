import { View } from 'react-native'
import { Lottie } from './Lottie'
import { Text } from './Text'
import { Button } from './Button'
import type { LottieKey } from '@/theme'
import { colors } from '@/theme/colors'

export function Loading({ label, size = 64 }: { label?: string; size?: number }) {
  return (
    <View style={{ paddingVertical: 48, alignItems: 'center', gap: 8 }}>
      <Lottie name="loading" size={size} />
      {label ? (
        <Text variant="body" color={colors.textSoft}>
          {label}
        </Text>
      ) : null}
    </View>
  )
}

export function EmptyState({
  lottie = 'empty',
  title,
  subtitle,
}: {
  lottie?: LottieKey
  title: string
  subtitle?: string
}) {
  return (
    <View style={{ paddingVertical: 40, alignItems: 'center', gap: 12 }}>
      <Lottie name={lottie} size={120} loop={false} />
      <Text variant="title" color={colors.text} center>
        {title}
      </Text>
      {subtitle ? (
        <Text variant="body" color={colors.textSoft} center style={{ maxWidth: 280 }}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  )
}

export function ErrorState({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <View style={{ paddingVertical: 40, alignItems: 'center', gap: 14 }}>
      <Lottie name="error" size={110} loop={false} />
      <Text variant="title" color={colors.text} center>
        Something went wrong
      </Text>
      {message ? (
        <Text variant="body" color={colors.textSoft} center style={{ maxWidth: 280 }}>
          {message}
        </Text>
      ) : null}
      {onRetry ? <Button title="Try again" variant="outline" full={false} onPress={onRetry} /> : null}
    </View>
  )
}
