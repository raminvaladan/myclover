import { useState } from 'react'
import { View, Pressable } from 'react-native'
import { useRouter } from 'expo-router'
import { AuthScreen } from '@/components/auth/AuthScreen'
import { Button, Card, Text, TextField, Lottie } from '@/components/ui'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { supabase } from '@/lib/supabase'

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export default function ForgotPassword() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [sent, setSent] = useState(false)

  const submit = async () => {
    if (!emailRe.test(email)) {
      setError('Enter a valid email')
      return
    }
    setError('')
    setLoading(true)
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: 'myclover://reset-password',
    })
    setLoading(false)
    if (err) setError(err.message)
    else setSent(true)
  }

  if (sent) {
    return (
      <AuthScreen title="Check your inbox" subtitle={`We sent a reset link to ${email}`}>
        <Card style={{ alignItems: 'center', gap: 16, paddingVertical: 24 }}>
          <Lottie name="email" size={120} />
          <Button title="Back to sign in" onPress={() => router.replace('/(auth)/login')} />
        </Card>
      </AuthScreen>
    )
  }

  return (
    <AuthScreen
      title={
        <>
          Forgot <Text style={{ fontFamily: fonts.displayBold, fontSize: 34, color: colors.gold }}>password</Text>
        </>
      }
      subtitle="We'll email you a reset link"
      footer={
        <Pressable onPress={() => router.replace('/(auth)/login')} hitSlop={10}>
          <Text variant="body" color={colors.textSoft}>
            Back to <Text style={{ fontFamily: fonts.bodyBold, color: colors.green }}>Sign in</Text>
          </Text>
        </Pressable>
      }
    >
      <Card style={{ gap: 16 }}>
        {error ? (
          <View style={{ backgroundColor: colors.errorGlow, borderRadius: 12, padding: 12 }}>
            <Text variant="label" color={colors.error}>
              {error}
            </Text>
          </View>
        ) : null}
        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          placeholder="you@example.com"
          onSubmitEditing={submit}
        />
        <Button title="Send reset link" onPress={submit} loading={loading} size="lg" />
      </Card>
    </AuthScreen>
  )
}
