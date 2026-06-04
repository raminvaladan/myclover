import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { authApi } from '../lib/api'
import { useAuthStore } from '../store/auth'

interface AuthContextValue {
  session: Session | null
  initializing: boolean
  refreshProfile: () => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue>({
  session: null,
  initializing: true,
  refreshProfile: async () => {},
  signOut: async () => {},
})

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [initializing, setInitializing] = useState(true)
  const setUser = useAuthStore((s) => s.setUser)
  const clear = useAuthStore((s) => s.clear)

  const loadProfile = useCallback(async () => {
    try {
      const res = await authApi.me()
      setUser(res.data)
    } catch {
      // Backend unreachable or profile not ready — keep the Supabase session.
    }
  }, [setUser])

  useEffect(() => {
    let mounted = true

    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return
      setSession(data.session)
      if (data.session) await loadProfile()
      setInitializing(false)
    })

    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      if (next) void loadProfile()
      else clear()
    })

    return () => {
      mounted = false
      sub.subscription.unsubscribe()
    }
  }, [loadProfile, clear])

  const signOut = useCallback(async () => {
    await supabase.auth.signOut()
    clear()
  }, [clear])

  return (
    <AuthContext.Provider value={{ session, initializing, refreshProfile: loadProfile, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)

/** Current Supabase user id (== public.users.id), or undefined when signed out. */
export const useUserId = () => useContext(AuthContext).session?.user.id
