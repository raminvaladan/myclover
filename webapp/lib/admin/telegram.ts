import 'server-only'
import { createClient as createServerClient } from '@/lib/supabase/server'

/**
 * MY CLOVER — admin-side reader for the Telegram channel connection.
 *
 * The bot token is a backend credential and lives only in the .NET API's gitignored appsettings, so the
 * webapp never talks to api.telegram.org directly. It asks our own API, with the signed-in admin's JWT, and
 * the API does the talking. That is also what keeps the token out of a Next.js process that serves public
 * pages.
 *
 * Everything here is a READ. There is deliberately no "send a test message" helper: the channel has
 * thousands of real subscribers, so a test post is not a diagnostic, it is a message to an audience — the
 * status probe below (getMe + getChat + getChatMemberCount + getChatMember) is the connection test.
 */

export interface TelegramStatus {
  /** False when the API environment holds no bot token — everything below is then unset. */
  configured: boolean
  /** True only when the bot answered, the channel resolved, and it may post there. */
  ready: boolean
  /** Why `ready` is false — Telegram's own wording, or a transport error. Null when ready. */
  error: string | null

  botUsername: string | null
  botId: number | null

  chatId: number | null
  channelTitle: string | null
  channelUsername: string | null
  channelUrl: string | null

  /** Live subscriber count, so the blast radius of a post is never abstract in the composer. */
  memberCount: number | null

  botStatus: string | null
  canPostMessages: boolean
  canEditMessages: boolean
  canDeleteMessages: boolean
}

/** The shape returned when we could not even ask — rendered by the panel as a plain failure. */
function unreachable(message: string): TelegramStatus {
  return {
    configured: false, ready: false, error: message,
    botUsername: null, botId: null,
    chatId: null, channelTitle: null, channelUsername: null, channelUrl: null,
    memberCount: null, botStatus: null,
    canPostMessages: false, canEditMessages: false, canDeleteMessages: false,
  }
}

/**
 * Ask the API for the live state of the channel connection.
 *
 * Never cached: the whole point of the panel is to answer "is this working right now?", and a cached
 * "ready" would keep saying yes after the bot had been removed from the channel.
 */
export async function getTelegramStatus(): Promise<TelegramStatus> {
  const supabase = await createServerClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) return unreachable('Not signed in')

  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080'
  try {
    const res = await fetch(`${base}/api/v1/admin/telegram/status`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
      cache: 'no-store',
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      return unreachable(body?.message || `API answered HTTP ${res.status}`)
    }
    return (await res.json()) as TelegramStatus
  } catch {
    return unreachable('The application API is unreachable.')
  }
}
