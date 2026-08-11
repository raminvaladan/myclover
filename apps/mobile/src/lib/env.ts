import Constants from 'expo-constants'

/**
 * Runtime config. Public values (Supabase URL + anon key) are safe to embed —
 * the anon key is protected by RLS and ships inside every client bundle anyway.
 * Override any value with an `EXPO_PUBLIC_*` entry in `.env`.
 */

/**
 * The self-hosted Supabase stack on the OVH box — the SAME origin the web app and the .NET backend
 * use (`Clover:SupabaseUrl` in both appsettings.json files).
 *
 * 🩸 This used to default to `https://hqgpmgdfwzajmsgdoxab.supabase.co`, the managed project the
 * platform left at the 2026-07-29 cutover. A default is not a harmless convenience when it names a
 * retired backend: a build made without `.env` pointed the app at a database frozen in July, where
 * sign-in fails for reasons that look like a bug in the app. Nothing in this platform may reach
 * Supabase Cloud any more, and a fallback is exactly how that happens by accident.
 */
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'https://db.myclover.win'

/**
 * No fallback, on purpose. The old literal here was the retired project's publishable key, and a key
 * that does not match {@link SUPABASE_URL} does not fail at startup — it fails later, as an
 * unauthorised request that reads like a broken screen. Missing config should say so, loudly, at the
 * moment it is missing.
 */
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
if (!SUPABASE_ANON_KEY) {
  throw new Error(
    'EXPO_PUBLIC_SUPABASE_ANON_KEY is not set. Copy the anon key from the self-hosted stack ' +
      `(${SUPABASE_URL}) into apps/mobile/.env — there is deliberately no built-in default.`,
  )
}

/**
 * Where the platform API lives. In a production build set EXPO_PUBLIC_API_URL.
 * In dev we default to the machine that serves Metro, so Expo Go on a phone
 * (same Wi-Fi) and emulators both reach the backend with no config.
 *
 * 🅿️ This app is parked (see README). The port below moved while it sat still: the NestJS backend
 * on :3000 was replaced by ASP.NET Core on **:5080**, so the old default pointed at a server that
 * no longer exists. Repointed rather than left to rot — but note that nothing in this app has been
 * exercised against the .NET API yet.
 */
const API_PORT = 5080

function resolveApiUrl(): string {
  if (process.env.EXPO_PUBLIC_API_URL) return process.env.EXPO_PUBLIC_API_URL

  const hostUri =
    Constants.expoConfig?.hostUri ??
    (Constants.expoGoConfig?.debuggerHost as string | undefined) ??
    ''
  const host = hostUri.split(':')[0]
  if (host && host !== 'localhost') return `http://${host}:${API_PORT}`
  return `http://localhost:${API_PORT}`
}

export const env = {
  supabaseUrl: SUPABASE_URL,
  supabaseAnonKey: SUPABASE_ANON_KEY,
  apiUrl: resolveApiUrl(),
}
