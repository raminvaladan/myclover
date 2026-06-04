import Constants from 'expo-constants'

/**
 * Runtime config. Public values (Supabase URL + anon key) are safe to embed —
 * the anon key is protected by RLS and ships inside every client bundle anyway.
 * Override any value with an `EXPO_PUBLIC_*` entry in `.env`.
 */

// Public Supabase project (same project the web app uses).
const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'https://hqgpmgdfwzajmsgdoxab.supabase.co'
// Modern publishable key (copy-safe). `.env` overrides with the exact anon key.
const SUPABASE_ANON_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? 'sb_publishable_sun3Dkkg5SeEyCvaN3I6eQ_0SWo1XdT'

/**
 * Where the NestJS backend lives. In a production build set EXPO_PUBLIC_API_URL.
 * In dev we default to the machine that serves Metro on port 3000, so Expo Go
 * on a phone (same Wi-Fi) and emulators both reach the backend with no config.
 */
function resolveApiUrl(): string {
  if (process.env.EXPO_PUBLIC_API_URL) return process.env.EXPO_PUBLIC_API_URL

  const hostUri =
    Constants.expoConfig?.hostUri ??
    (Constants.expoGoConfig?.debuggerHost as string | undefined) ??
    ''
  const host = hostUri.split(':')[0]
  if (host && host !== 'localhost') return `http://${host}:3000`
  return 'http://localhost:3000'
}

export const env = {
  supabaseUrl: SUPABASE_URL,
  supabaseAnonKey: SUPABASE_ANON_KEY,
  apiUrl: resolveApiUrl(),
}
