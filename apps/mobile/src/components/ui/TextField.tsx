import { useState, type ReactNode } from 'react'
import { View, TextInput, type TextInputProps } from 'react-native'
import { colors } from '@/theme/colors'
import { radius } from '@/theme/spacing'
import { fonts } from '@/theme/typography'
import { Text } from './Text'

interface Props extends TextInputProps {
  label?: string
  error?: string
  leftSlot?: ReactNode
  rightSlot?: ReactNode
}

export function TextField({ label, error, leftSlot, rightSlot, style, onFocus, onBlur, ...rest }: Props) {
  const [focused, setFocused] = useState(false)

  const borderColor = error ? colors.error : focused ? colors.borderFocus : 'transparent'

  return (
    <View style={{ gap: 6 }}>
      {label ? (
        <Text variant="label" color={colors.textSoft}>
          {label}
        </Text>
      ) : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          backgroundColor: colors.input,
          borderRadius: radius.lg,
          borderWidth: 1.5,
          borderColor,
          paddingHorizontal: 16,
        }}
      >
        {leftSlot}
        <TextInput
          {...rest}
          onFocus={(e) => {
            setFocused(true)
            onFocus?.(e)
          }}
          onBlur={(e) => {
            setFocused(false)
            onBlur?.(e)
          }}
          placeholderTextColor={colors.textFaint}
          style={[
            { flex: 1, height: 52, fontFamily: fonts.body, fontSize: 15, color: colors.text },
            style,
          ]}
        />
        {rightSlot}
      </View>
      {error ? (
        <Text variant="caption" color={colors.error}>
          {error}
        </Text>
      ) : null}
    </View>
  )
}
