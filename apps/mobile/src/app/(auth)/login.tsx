import { useState } from 'react'
import { View, Pressable } from 'react-native'
import { useRouter } from 'expo-router'
import { AuthScreen } from '@/components/auth/AuthScreen'
import { Button, Card, Text, TextField } from '@/components/ui'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { supabase } from '@/lib/supabase'

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export default function Login() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({})
  const [serverError, setServerError] = useState('')
  const [loading, setLoading] = useState(false)

  const submit = async () => {
    const e: typeof errors = {}
    if (!emailRe.test(email)) e.email = 'Enter a valid email'
    if (!password) e.password = 'Password is required'
    setErrors(e)
    setServerError('')
    if (Object.keys(e).length) return

    setLoading(true)
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setLoading(false)
    // On success, AuthProvider's onAuthStateChange loads the profile and the
    // root gate redirects into the app — nothing else to do here.
    if (error) setServerError('Invalid email or password.')
  }

  return (
    <AuthScreen
      title={
        <>
          Welcome <Text style={{ fontFamily: fonts.displayBold, fontSize: 34, color: colors.gold }}>back</Text>
        </>
      }
      subtitle="Sign in to your MY CLOVER account"
      footer={
        <Pressable onPress={() => router.push('/(auth)/register')} hitSlop={10}>
          <Text variant="body" color={colors.textSoft}>
            Don&apos;t have an account?{' '}
            <Text style={{ fontFamily: fonts.bodyBold, color: colors.green }}>Create one</Text>
          </Text>
        </Pressable>
      }
    >
      <Card style={{ gap: 16 }}>
        {serverError ? (
          <View style={{ backgroundColor: colors.errorGlow, borderRadius: 12, padding: 12 }}>
            <Text variant="label" color={colors.error}>
              {serverError}
            </Text>
          </View>
        ) : null}

        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          error={errors.email}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          placeholder="you@example.com"
          returnKeyType="next"
        />
        <TextField
          label="Password"
          value={password}
          onChangeText={setPassword}
          error={errors.password}
          secureTextEntry
          placeholder="••••••••"
          returnKeyType="go"
          onSubmitEditing={submit}
        />

        <Pressable
          onPress={() => router.push('/(auth)/forgot-password')}
          hitSlop={8}
          style={{ alignSelf: 'flex-end', marginTop: -4 }}
        >
          <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.green }}>
            Forgot password?
          </Text>
        </Pressable>

        <Button title="Sign in" onPress={submit} loading={loading} size="lg" />
      </Card>
    </AuthScreen>
  )
}
