import LottieView from 'lottie-react-native'
import type { StyleProp, ViewStyle } from 'react-native'
import { lottie as registry, type LottieKey } from '@/theme/lottie'

interface Props {
  name: LottieKey
  size?: number
  width?: number
  height?: number
  loop?: boolean
  autoPlay?: boolean
  style?: StyleProp<ViewStyle>
}

/** Thin wrapper over LottieView that resolves a key from the static registry. */
export function Lottie({
  name,
  size = 48,
  width,
  height,
  loop = true,
  autoPlay = true,
  style,
}: Props) {
  return (
    <LottieView
      source={registry[name]}
      autoPlay={autoPlay}
      loop={loop}
      style={[{ width: width ?? size, height: height ?? size }, style]}
    />
  )
}
