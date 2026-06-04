import { useState } from 'react'
import { View, Pressable } from 'react-native'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { AuthScreen } from '@/components/auth/AuthScreen'
import { Button, Card, Text, TextField } from '@/components/ui'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { supabase } from '@/lib/supabase'

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const usernameRe = /^[a-zA-Z0-9_]+$/

function passwordError(pw: string): string | undefined {
  if (pw.length < 8) return 'At least 8 characters'
  if (!/[A-Z]/.test(pw)) return 'One uppercase letter'
  if (!/[a-z]/.test(pw)) return 'One lowercase letter'
  if (!/[0-9]/.test(pw)) return 'One number'
  if (!/[^a-zA-Z0-9]/.test(pw)) return 'One special character'
  return undefined
}

export default function Register() {
  const router = useRouter()
  const params = useLocalSearchParams<{ ref?: string }>()
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [referral, setReferral] = useState(params.ref ?? '')
  const [errors, setErrors] = useState<{ username?: string; email?: string; password?: string }>({})
  const [serverError, setServerError] = useState('')
  const [loading, setLoading] = useState(false)

  const submit = async () => {
    const e: typeof errors = {}
    if (username.length < 3 || username.length > 30) e.username = '3–30 characters'
    else if (!usernameRe.test(username)) e.username = 'Letters, numbers, underscore only'
    if (!emailRe.test(email)) e.email = 'Enter a valid email'
    const pwErr = passwordError(password)
    if (pwErr) e.password = pwErr
    setErrors(e)
    setServerError('')
    if (Object.keys(e).length) return

    setLoading(true)
    const { error: signUpError } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: { data: { username: username.trim(), role: 'user' } },
    })
    if (signUpError) {
      setLoading(false)
      setServerError(
        signUpError.message.toLowerCase().includes('already')
          ? 'This email is already registered.'
          : signUpError.message
      )
      return
    }

    // Auto sign-in so the session is live (DB trigger has created public.users).
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    })
    setLoading(false)
    if (signInError) {
      setServerError('Account created! Please sign in.')
      router.replace('/(auth)/login')
    }
    // else: AuthProvider + root gate take it from here.
  }

  return (
    <AuthScreen
      title={
        <>
          Create <Text style={{ fontFamily: fonts.displayBold, fontSize: 34, color: colors.gold }}>account</Text>
        </>
      }
      subtitle="Join MY CLOVER and start hosting"
      footer={
        <Pressable onPress={() => router.replace('/(auth)/login')} hitSlop={10}>
          <Text variant="body" color={colors.textSoft}>
            Already have an account?{' '}
            <Text style={{ fontFamily: fonts.bodyBold, color: colors.green }}>Sign in</Text>
          </Text>
        </Pressable>
      }
    >
      <Card style={{ gap: 14 }}>
        {serverError ? (
          <View style={{ backgroundColor: colors.errorGlow, borderRadius: 12, padding: 12 }}>
            <Text variant="label" color={colors.error}>
              {serverError}
            </Text>
          </View>
        ) : null}

        <TextField
          label="Username"
          value={username}
          onChangeText={setUsername}
          error={errors.username}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="your_username"
        />
        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          error={errors.email}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          placeholder="you@example.com"
        />
        <TextField
          label="Password"
          value={password}
          onChangeText={setPassword}
          error={errors.password}
          secureTextEntry
          placeholder="••••••••"
        />
        <TextField
          label="Referral code (optional)"
          value={referral}
          onChangeText={setReferral}
          autoCapitalize="none"
          placeholder="e.g. ab3f92c1"
        />

        <Button title="Create account" onPress={submit} loading={loading} size="lg" />
      </Card>
    </AuthScreen>
  )
}
