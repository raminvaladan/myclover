import { supabase } from './supabase'

const BUCKET = 'lottery-images'

/**
 * Best-effort cover upload to the public `lottery-images` bucket
 * ({uid}/{timestamp}.ext). Returns the public URL, or null if storage policy /
 * network prevents it — callers proceed without a cover in that case.
 */
export async function uploadLotteryCover(uri: string, userId: string): Promise<string | null> {
  try {
    const ext = (uri.split('.').pop()?.split('?')[0] || 'jpg').toLowerCase()
    const path = `${userId}/${Date.now()}.${ext}`
    const res = await fetch(uri)
    const bytes = await res.arrayBuffer()
    const contentType = res.headers.get('content-type') || `image/${ext === 'jpg' ? 'jpeg' : ext}`
    const { error } = await supabase.storage.from(BUCKET).upload(path, bytes, { contentType, upsert: true })
    if (error) return null
    return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl
  } catch {
    return null
  }
}
