import { createAdminClient } from '@/lib/supabase/admin'
import { createTtlCache } from '@/lib/ttl-cache'
import { NETWORKS, DEFAULT_NETWORK, toNetworkCode, type NetworkCode, type NetworkConfig } from '@/lib/network'

/**
 * SERVER-ONLY reader for the platform's active TRON network.
 *
 * Reads `platform_settings.current_network` (single source of truth) with a short
 * process-local TTL so high-traffic paths (e.g. on-chain reads) don't hit the DB on
 * every request. A flip on /admin/network revalidates the admin pages and converges
 * everywhere else within the TTL; pass `fresh` to read past the cache immediately.
 */
const cache = createTtlCache<NetworkCode>(10_000)

export async function getActiveNetworkCode(fresh = false): Promise<NetworkCode> {
  return cache.get(
    'current_network',
    async () => {
      try {
        const { data } = await createAdminClient()
          .from('platform_settings')
          .select('value')
          .eq('key', 'current_network')
          .single()
        return toNetworkCode(data?.value)
      } catch {
        return DEFAULT_NETWORK
      }
    },
    fresh,
  )
}

export async function getActiveNetwork(fresh = false): Promise<NetworkConfig> {
  return NETWORKS[await getActiveNetworkCode(fresh)]
}
