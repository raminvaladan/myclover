import 'server-only'
import { cache } from 'react'
import { createAdminClient } from '@/lib/supabase/admin'
import { mapSellerReputation, type SellerReputation } from './public'

/**
 * MY CLOVER — the one service-role read the public product surface needs (marketplace P2).
 *
 * ⚠️ SERVER-ONLY. `import 'server-only'` makes a client bundle that pulls this in fail to build.
 *
 * The product itself is NOT read here: it arrives embedded in the `lotteries` select that
 * `getLotterySnapshot` and `/api/lottery-detail` already run, so the page costs no extra round trip
 * for it. Reputation cannot ride along — it is a function, not a join — so it is the only read here.
 */

/**
 * A seller's fulfilment record, via `seller_fulfilment_stats()` (live since M4).
 *
 * Wrapped in React `cache()` so `generateMetadata` and the page body — two calls in one request —
 * ask once. That is a per-REQUEST cache and nothing longer: this is a trust signal on a page that
 * sells tickets, and a cross-request TTL would let a seller's freshly-failed delivery keep reading as
 * a clean record for the length of the window.
 *
 * The browser holds no EXECUTE on this function (M4 revoked it), which is why the service role is
 * used rather than the caller's own client — the same posture as every other marketplace read.
 *
 * A failure returns null rather than throwing: a reputation strip is context, and losing it must
 * never take a public lottery page down. `hasTrackRecord(null)` is false, so the page falls back to
 * its neutral "first item from this seller" line — which is honest about not knowing.
 */
export const getSellerReputation = cache(async (sellerId: string): Promise<SellerReputation | null> => {
  if (!/^[0-9a-f-]{36}$/i.test(sellerId)) return null
  try {
    const db = createAdminClient()
    const { data, error } = await db.rpc('seller_fulfilment_stats', { p_seller: sellerId })
    if (error) return null
    // A `RETURNS TABLE` function comes back through PostgREST as an ARRAY of rows, even when it can
    // only ever produce one — the mirror image of the to-one-embed trap, and just as silent: reading
    // `data.delivered` off the array yields undefined and every count renders as 0.
    const row = Array.isArray(data) ? data[0] : data
    return mapSellerReputation(row)
  } catch {
    return null
  }
})
