import { Injectable, Inject, BadRequestException, Logger } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { getActiveNetworkDbValue } from '../common/network'
import { AlertsService } from '../alerts/alerts.service'

/**
 * Admin treasury operations (on-chain, AdminGuard-gated). Delegates signing to the
 * Go wallet service via the internal key — private keys never leave that service.
 * Platform-owned wallets are tracked in `platform_wallets`; their movements are
 * recorded against the system user so they never surface in user-facing feeds.
 *
 * audit_logs are written by the webapp Server Actions (consistent with the rest of
 * the admin panel); this service only performs the work + records `transactions`.
 */

const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000001'
const SUN = 1_000_000
const SWEEP_MIN_GAS_TRX = 20 // a fee wallet needs gas to send USDT out
const SWEEP_GAS_TOPUP_TRX = 25 // how much TRX to inject when the fee wallet is low

type Role = 'platform_fee' | 'gas'
interface ActiveWallet { id: string; wallet_id: string | null; address: string; label: string | null }

@Injectable()
export class AdminFinanceService {
  private readonly logger = new Logger(AdminFinanceService.name)
  private readonly WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
  private readonly WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly alerts: AlertsService,
  ) {}

  private async walletPost(endpoint: string, body: object, headers: Record<string, string> = {}) {
    const res = await fetch(`${this.WALLET_SERVICE}/api/v1${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Key': this.WALLET_KEY, ...headers },
      body: JSON.stringify(body),
    })
    const text = await res.text()
    if (!res.ok) throw new BadRequestException(`Wallet service: ${text || res.status}`)
    try { return JSON.parse(text) } catch { return {} }
  }

  private async walletBalance(address: string): Promise<{ usdt: number; trx: number }> {
    try {
      const r = await fetch(`${this.WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`, {
        headers: { 'X-Internal-Key': this.WALLET_KEY },
      })
      if (!r.ok) return { usdt: 0, trx: 0 }
      const d = (await r.json()) as { usdt_balance?: number; trx_balance?: number }
      return { usdt: Number(d.usdt_balance || 0), trx: Number(d.trx_balance || 0) }
    } catch {
      return { usdt: 0, trx: 0 }
    }
  }

  private async getActive(role: Role): Promise<ActiveWallet | null> {
    const { data } = await this.supabase
      .from('platform_wallets')
      .select('id, wallet_id, address, label')
      .eq('role', role)
      .eq('is_active', true)
      .maybeSingle()
    return (data as ActiveWallet) ?? null
  }

  private async getSettingsMap() {
    const { data: rows } = await this.supabase.from('platform_settings').select('key, value')
    const s = new Map<string, unknown>((rows || []).map((r: any) => [r.key, r.value]))
    const str = (k: string) => (typeof s.get(k) === 'string' && (s.get(k) as string).trim() ? (s.get(k) as string).trim() : null)
    const num = (k: string, d: number) => { const v = s.get(k); const n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? n : d }
    const bool = (k: string) => s.get(k) === true
    return {
      cold: str('cold_wallet_address'),
      sweepThreshold: num('sweep_threshold_usdt', 20000),
      reserve: num('sweep_reserve_usdt', 0),
      gasLow: num('gas_low_threshold_trx', 50),
      autoSweep: bool('auto_sweep_enabled'),
      autoAlert: bool('auto_alert_enabled'),
      gasAlertLastAt: str('gas_alert_last_at'),
    }
  }

  /** Like walletBalance but returns null when the chain/wallet service can't be reached,
   *  so a transient outage never looks like a genuine zero balance (false "gas low"). */
  private async walletBalanceOrNull(address: string): Promise<{ usdt: number; trx: number } | null> {
    try {
      const r = await fetch(`${this.WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`, {
        headers: { 'X-Internal-Key': this.WALLET_KEY },
      })
      if (!r.ok) return null
      const d = (await r.json()) as { usdt_balance?: number; trx_balance?: number }
      return { usdt: Number(d.usdt_balance || 0), trx: Number(d.trx_balance || 0) }
    } catch {
      return null
    }
  }

  private async recordTx(
    type: 'sweep' | 'gas_topup', walletId: string, amountSun: number, currency: 'USDT' | 'TRX',
    from: string, to: string, txHash: string | null, note: string,
  ) {
    const network = await getActiveNetworkDbValue(this.supabase)
    const { error } = await this.supabase.from('transactions').insert({
      user_id: SYSTEM_USER_ID, wallet_id: walletId, type, status: 'completed',
      amount: amountSun, currency, network,
      from_address: from, to_address: to, tx_hash: txHash, note,
      confirmed_at: new Date().toISOString(),
    })
    if (error) this.logger.warn(`Could not record ${type} tx: ${error.message}`)
  }

  // ── generate a new platform-owned wallet, registered active for `role` ──
  async generateWallet(role: Role, label: string | undefined, adminId: string) {
    // Generate as a "lottery-type" wallet so Go stores it with user_id = NULL.
    // `wallets` is UNIQUE on (user_id, network) and the system user already owns the
    // gas wallet, so a second system-owned wallet on the same network would collide.
    // The platform wallet is tracked by the platform_wallets registry (not user_id),
    // and the encrypted seed still stays inside the Go service. The X-User-ID below
    // is only a log label — lottery-type generation ignores it for the stored user_id.
    const res = await fetch(`${this.WALLET_SERVICE}/api/v1/wallets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Key': this.WALLET_KEY,
        'X-User-ID': `platform-${role}`,
        'X-Entity-Type': 'lottery',
      },
      body: JSON.stringify({}),
    })
    const text = await res.text()
    if (!res.ok) throw new BadRequestException(`Wallet service: ${text || res.status}`)
    const wallet = JSON.parse(text) as { id?: string; deposit_address?: string }
    if (!wallet?.id || !wallet?.deposit_address) throw new BadRequestException('Wallet service returned no wallet')

    // demote the current active wallet for this role, then register the new one
    await this.supabase.from('platform_wallets').update({ is_active: false }).eq('role', role).eq('is_active', true)
    const { error } = await this.supabase.from('platform_wallets').insert({
      role, wallet_id: wallet.id, address: wallet.deposit_address,
      label: label?.trim() || (role === 'platform_fee' ? 'Platform fee wallet' : 'Gas wallet'),
      is_active: true, created_by: adminId,
      notes: `Generated via admin panel on ${new Date().toISOString()}`,
    })
    if (error) throw new BadRequestException(error.message)

    this.logger.log(`Generated ${role} wallet ${wallet.deposit_address}`)
    return { ok: true, role, address: wallet.deposit_address, walletId: wallet.id }
  }

  // ── switch the active wallet for a role (no new wallet generated) ──
  async setActiveWallet(id: string, role: Role) {
    const { data: target } = await this.supabase
      .from('platform_wallets').select('id, role').eq('id', id).maybeSingle()
    if (!target) throw new BadRequestException('Wallet not found in registry')
    if (target.role !== role) throw new BadRequestException('Role mismatch for that wallet')

    await this.supabase.from('platform_wallets').update({ is_active: false }).eq('role', role).eq('is_active', true)
    const { error } = await this.supabase.from('platform_wallets').update({ is_active: true }).eq('id', id)
    if (error) throw new BadRequestException(error.message)
    return { ok: true }
  }

  // ── delete a previously-generated, INACTIVE platform wallet from the registry ──
  // Guards: the wallet must exist, match the role, not be active, and be empty
  // on-chain (verified live) so funds are never orphaned. The encrypted seed in the
  // Go service is intentionally left intact — only the treasury registry row is removed.
  async deleteWallet(id: string, role: Role) {
    const { data: target } = await this.supabase
      .from('platform_wallets').select('id, role, address, is_active').eq('id', id).maybeSingle()
    if (!target) throw new BadRequestException('Wallet not found in registry')
    if (target.role !== role) throw new BadRequestException('Role mismatch for that wallet')
    if (target.is_active) throw new BadRequestException('Cannot delete the active wallet — set another wallet active first')

    // never orphan funds: confirm the wallet is empty, and that we could actually reach
    // the chain to confirm it, before removing it.
    const bal = await this.walletBalanceStrict(target.address)
    if (bal.usdt >= 0.01 || bal.trx >= 1) {
      throw new BadRequestException(
        `Wallet still holds funds (${bal.usdt.toFixed(2)} USDT · ${bal.trx.toFixed(1)} TRX). Move them out before deleting.`,
      )
    }

    const { error } = await this.supabase.from('platform_wallets').delete().eq('id', id)
    if (error) throw new BadRequestException(error.message)
    this.logger.log(`Deleted ${role} wallet ${target.address} from registry`)
    return { ok: true }
  }

  /** Like walletBalance but THROWS if the chain can't be reached — used to gate deletes. */
  private async walletBalanceStrict(address: string): Promise<{ usdt: number; trx: number }> {
    let r: Response
    try {
      r = await fetch(`${this.WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`, {
        headers: { 'X-Internal-Key': this.WALLET_KEY },
      })
    } catch {
      throw new BadRequestException('Cannot verify wallet balance (wallet service unreachable). Try again when it is online.')
    }
    if (!r.ok) throw new BadRequestException('Cannot verify wallet balance (wallet service error). Try again shortly.')
    const d = (await r.json()) as { usdt_balance?: number; trx_balance?: number }
    return { usdt: Number(d.usdt_balance || 0), trx: Number(d.trx_balance || 0) }
  }

  // ── sweep platform-fee USDT to the configured cold wallet ──
  async sweep(amountOverride?: number) {
    const cfg = await this.getSettingsMap()
    const cold = cfg.cold
    const reserve = cfg.reserve
    if (!cold) throw new BadRequestException('No cold wallet address configured (set one in Settings)')

    const fee = await this.getActive('platform_fee')
    if (!fee?.wallet_id) throw new BadRequestException('No active platform-fee wallet — generate one first')

    const bal = await this.walletBalance(fee.address)
    const available = bal.usdt - reserve
    const amount = amountOverride != null ? amountOverride : available
    if (amount <= 0) throw new BadRequestException(`Nothing to sweep (balance ${bal.usdt} USDT, reserve ${reserve})`)
    if (amount > available + 1e-9) throw new BadRequestException(`Amount ${amount} exceeds available ${available.toFixed(6)} USDT`)

    // a USDT transfer burns TRX gas — make sure the fee wallet has some, topping up from the gas wallet
    if (bal.trx < SWEEP_MIN_GAS_TRX) {
      const gas = await this.getActive('gas')
      if (!gas?.wallet_id) throw new BadRequestException('Fee wallet is low on gas and there is no active gas wallet to top it up')
      const topupSun = SWEEP_GAS_TOPUP_TRX * SUN
      const trxRes = await this.walletPost('/transfer/trx', {
        from_wallet_id: gas.wallet_id, from_wallet_address: gas.address,
        to_address: fee.address, amount_sun: topupSun,
      })
      await this.recordTx('gas_topup', gas.wallet_id, topupSun, 'TRX', gas.address, fee.address, trxRes.tx_hash ?? null, 'Gas top-up for sweep')
      await new Promise((r) => setTimeout(r, 3000))
    }

    const transfer = await this.walletPost('/transfer/usdt', {
      from_wallet_id: fee.wallet_id, from_wallet_address: fee.address,
      to_address: cold, amount_usdt: amount,
    })
    const amountSun = Math.round(amount * SUN)
    await this.recordTx('sweep', fee.wallet_id, amountSun, 'USDT', fee.address, cold, transfer.tx_hash ?? null, 'Sweep platform fees to cold storage')
    this.logger.log(`Swept ${amount} USDT → ${cold} (${transfer.tx_hash})`)
    return { ok: true, tx_hash: transfer.tx_hash, amount_usdt: amount, to: cold }
  }

  // ── manual TRX top-up from the gas wallet to any address (e.g. a stuck lottery wallet) ──
  async gasTopup(toAddress: string, amountTrx: number) {
    const gas = await this.getActive('gas')
    if (!gas?.wallet_id) throw new BadRequestException('No active gas wallet')
    const amountSun = Math.round(amountTrx * SUN)
    const res = await this.walletPost('/transfer/trx', {
      from_wallet_id: gas.wallet_id, from_wallet_address: gas.address,
      to_address: toAddress, amount_sun: amountSun,
    })
    await this.recordTx('gas_topup', gas.wallet_id, amountSun, 'TRX', gas.address, toAddress, res.tx_hash ?? null, 'Manual gas top-up')
    this.logger.log(`Gas top-up ${amountTrx} TRX → ${toAddress} (${res.tx_hash})`)
    return { ok: true, tx_hash: res.tx_hash, amount_trx: amountTrx, to: toAddress }
  }

  /* ───────────────── automation (driven by TreasuryScheduler) ───────────────── */

  /**
   * Periodic treasury check, every TreasuryScheduler tick. Two concerns:
   *
   *   • ALERTING is always on — the admin must know about low gas, a wallet-service
   *     outage, or fees ready to sweep regardless of any toggle. These raise/auto-resolve
   *     rows in `admin_alerts` (coalesced by dedup_key, so no per-tick spam) and surface
   *     at /admin/alerts.
   *   • ACTIONS are opt-in — auto-sweep only runs when the admin has enabled it; the
   *     manual controls always work.
   */
  async runAutomations() {
    const s = await this.getSettingsMap()

    await this.checkGasAlert(s)
    await this.checkTreasuryAlert(s)

    if (s.autoSweep && s.cold) {
      const fee = await this.getActive('platform_fee')
      if (fee) {
        const bal = await this.walletBalanceOrNull(fee.address)
        if (bal && bal.usdt >= s.sweepThreshold && bal.usdt - s.reserve > 0) {
          try {
            const r = await this.sweep()
            await this.alerts.raise({
              level: 'info', category: 'treasury', title: '✅ Auto-sweep complete',
              detail: `Swept ${r.amount_usdt} USDT to cold storage.`,
              data: { tx: r.tx_hash, amount: r.amount_usdt }, source: 'treasury',
            })
            await this.alerts.resolve('sweep_failed')
            this.logger.log(`Auto-sweep: ${r.amount_usdt} USDT → cold`)
          } catch (e) {
            await this.alerts.raise({
              level: 'crit', category: 'treasury', title: '❌ Auto-sweep failed',
              detail: `Could not sweep platform fees to cold storage: ${(e as Error)?.message ?? e}`,
              dedupKey: 'sweep_failed', source: 'treasury',
            })
            this.logger.error(`Auto-sweep failed: ${e}`)
          }
        }
      }
    }
  }

  /** Gas wallet health → `gas_low` (warn/crit) + `wallet_service_down` (crit), auto-resolved. */
  private async checkGasAlert(s: { gasLow: number }) {
    const gas = await this.getActive('gas')
    if (!gas) return
    const bal = await this.walletBalanceOrNull(gas.address)
    if (bal === null) {
      await this.alerts.raise({
        level: 'crit', category: 'onchain', title: '❌ Wallet service unreachable',
        detail: 'The Go wallet service did not answer a balance check. On-chain payouts and withdrawals are paused until it recovers.',
        dedupKey: 'wallet_service_down', source: 'treasury',
      })
      return
    }
    await this.alerts.resolve('wallet_service_down')

    if (bal.trx < s.gasLow) {
      await this.alerts.raise({
        level: bal.trx < s.gasLow / 2 ? 'crit' : 'warn', category: 'gas', title: '⚠️ Gas wallet low',
        detail: `The gas wallet is at ${bal.trx.toFixed(1)} TRX (threshold ${s.gasLow}). Top it up so prizes and withdrawals keep settling on time.`,
        data: { trx: bal.trx, threshold: s.gasLow }, dedupKey: 'gas_low', source: 'treasury',
      })
    } else {
      await this.alerts.resolve('gas_low')
    }
  }

  /** Fee treasury → `sweep_needed` info nudge when auto-sweep is OFF and fees have piled up. */
  private async checkTreasuryAlert(s: { cold: string | null; sweepThreshold: number; reserve: number; autoSweep: boolean }) {
    if (!s.cold) return // treasury not configured yet — don't nag
    const fee = await this.getActive('platform_fee')
    if (!fee) return
    const bal = await this.walletBalanceOrNull(fee.address)
    if (bal === null) return // wallet-service outage already surfaced by checkGasAlert
    if (!s.autoSweep && bal.usdt >= s.sweepThreshold && bal.usdt - s.reserve > 0) {
      await this.alerts.raise({
        level: 'info', category: 'treasury', title: '💰 Platform fees ready to sweep',
        detail: `${bal.usdt.toFixed(2)} USDT in the fee wallet (threshold ${s.sweepThreshold}). Sweep it to cold storage from Wallets & Fees.`,
        data: { usdt: bal.usdt, threshold: s.sweepThreshold }, dedupKey: 'sweep_needed', source: 'treasury',
      })
    } else {
      await this.alerts.resolve('sweep_needed')
    }
  }
}
