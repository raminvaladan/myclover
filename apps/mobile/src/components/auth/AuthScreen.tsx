import type { ReactNode } from 'react'
import { View, KeyboardAvoidingView, Platform, ScrollView } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { LinearGradient } from 'expo-linear-gradient'
import { StatusBar } from 'expo-status-bar'
import { Logo, Text } from '@/components/ui'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'

interface Props {
  title: ReactNode
  subtitle?: string
  children: ReactNode
  footer?: ReactNode
}

/** Shared branded backdrop (ivory + soft green/gold auras) for auth screens. */
export function AuthScreen({ title, subtitle, children, footer }: Props) {
  const insets = useSafeAreaInsets()
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style="dark" />

      {/* decorative auras */}
      <LinearGradient
        colors={['rgba(116,186,149,0.28)', 'rgba(246,244,237,0)']}
        style={{ position: 'absolute', top: -130, left: -90, width: 320, height: 320, borderRadius: 160 }}
      />
      <LinearGradient
        colors={['rgba(199,146,38,0.20)', 'rgba(246,244,237,0)']}
        style={{ position: 'absolute', top: 30, right: -110, width: 280, height: 280, borderRadius: 140 }}
      />

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: 'center',
            paddingTop: insets.top + 24,
            paddingBottom: insets.bottom + 24,
            paddingHorizontal: 24,
          }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={{ alignItems: 'center', marginBottom: 28 }}>
            <Logo size={52} />
          </View>

          <View style={{ marginBottom: 24 }}>
            <Text
              style={{ fontFamily: fonts.displayBold, fontSize: 34, lineHeight: 38, color: colors.text, textAlign: 'center' }}
            >
              {title}
            </Text>
            {subtitle ? (
              <Text variant="subtitle" color={colors.textSoft} center style={{ marginTop: 6 }}>
                {subtitle}
              </Text>
            ) : null}
          </View>

          {children}

          {footer ? <View style={{ marginTop: 24, alignItems: 'center' }}>{footer}</View> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  )
}
