import { Injectable, Inject, BadRequestException } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'

/**
 * Read-only wallet surface for clients that cannot reach the internal Go wallet
 * service directly (e.g. the mobile app). Mirrors the webapp's /api/wallet,
 * /api/balance and /api/trx-transactions routes but behind the JWT guard.
 */
@Injectable()
export class WalletService {
  private readonly WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
  private readonly WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

  constructor(@Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient) {}

  async getMyWallet(userId: string) {
    const { data, error } = await this.supabase
      .from('wallets')
      .select('id, deposit_address, network, coin_type, is_active, created_at')
      .eq('user_id', userId)
      .eq('is_active', true)
      .maybeSingle()
    if (error) throw new BadRequestException(error.message)
    return data
  }

  async getBalance(userId: string) {
    const wallet = await this.getMyWallet(userId)
    const address = wallet?.deposit_address ?? null
    if (!address) return { usdt_balance: 0, trx_balance: 0, address: null }
    try {
      const res = await fetch(
        `${this.WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`,
        { headers: { 'X-Internal-Key': this.WALLET_KEY, 'X-User-ID': userId } },
      )
      if (!res.ok) return { usdt_balance: 0, trx_balance: 0, address }
      const data = (await res.json()) as { usdt_balance?: number; trx_balance?: number }
      return { usdt_balance: data.usdt_balance ?? 0, trx_balance: data.trx_balance ?? 0, address }
    } catch {
      return { usdt_balance: 0, trx_balance: 0, address }
    }
  }

  async getMyTransactions(userId: string) {
    const { data, error } = await this.supabase
      .from('transactions')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) throw new BadRequestException(error.message)
    return data ?? []
  }
}
