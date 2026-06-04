import { Text as RNText, type TextProps } from 'react-native'
import { colors } from '@/theme/colors'
import { text as presets, type TextPreset } from '@/theme/typography'

interface Props extends TextProps {
  variant?: TextPreset
  color?: string
  center?: boolean
  uppercase?: boolean
}

/** Brand-aware text. Pick a preset; override colour/alignment as needed. */
export function Text({
  variant = 'body',
  color = colors.text,
  center,
  uppercase,
  style,
  ...rest
}: Props) {
  return (
    <RNText
      {...rest}
      style={[
        presets[variant],
        { color },
        center && { textAlign: 'center' },
        uppercase && { textTransform: 'uppercase' },
        style,
      ]}
    />
  )
}
