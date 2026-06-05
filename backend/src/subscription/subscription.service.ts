import {
  Injectable,
  Inject,
  BadRequestException,
  Logger,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { NotificationService } from '../notification/notification.service'

export const FREE_LOTTERY_LIMIT = 5
export const PRO_PRICE_SUN = 20_000_000   // 20 USDT (6 decimal)
export const PRO_DURATION_DAYS = 30

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name)

  private readonly WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
  private readonly WALLET_KEY     = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'
  private readonly PLATFORM_WALLET_ID      = process.env.PLATFORM_FEE_WALLET_ID      || ''
  private readonly PLATFORM_WALLET_ADDRESS = process.env.PLATFORM_FEE_WALLET_ADDRESS || ''

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly notificationService: NotificationService,
  ) {}

  // ─── wallet service helper ────────────────────────────────────────────────
  private async walletCall(endpoint: string, body: object) {
    const res = await fetch(`${this.WALLET_SERVICE}/api/v1${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Key': this.WALLET_KEY },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const err = await res.text()
      throw new BadRequestException(`Wallet service error: ${err}`)
    }
    return res.json()
  }

  /** Active platform wallet for a role from the registry (null → caller falls back to env). */
  private async getActiveWallet(role: 'gas' | 'platform_fee'): Promise<{ wallet_id: string; address: string } | null> {
    const { data } = await this.supabase
      .from('platform_wallets')
      .select('wallet_id, address')
      .eq('role', role)
      .eq('is_active', true)
      .maybeSingle()
    if (!data?.wallet_id || !data?.address) return null
    return { wallet_id: data.wallet_id, address: data.address }
  }

  // ─── وضعیت اشتراک ────────────────────────────────────────────────────────
  async getStatus(userId: string) {
    const { data: sub } = await this.supabase
      .from('subscriptions')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .order('expires_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    const { data: countData } = await this.supabase
      .rpc('lottery_count_this_month', { p_user_id: userId })

    const lotteryCountThisMonth: number = countData ?? 0
    const isPro = !!sub

    return {
      plan: isPro ? 'pro' : 'free',
      is_pro: isPro,
      subscription: sub ?? null,
      lottery_count_this_month: lotteryCountThisMonth,
      lottery_limit: isPro ? null : FREE_LOTTERY_LIMIT,
      can_create_lottery: isPro || lotteryCountThisMonth < FREE_LOTTERY_LIMIT,
      lotteries_remaining: isPro ? null : Math.max(0, FREE_LOTTERY_LIMIT - lotteryCountThisMonth),
    }
  }

  // ─── چک قبل از publish ───────────────────────────────────────────────────
  async checkCanCreateLottery(userId: string): Promise<void> {
    const status = await this.getStatus(userId)
    if (!status.can_create_lottery) {
      throw new BadRequestException(
        `You've reached the ${FREE_LOTTERY_LIMIT} lottery limit for this month. Upgrade to Pro for unlimited lotteries. /pro`
      )
    }
  }

  // ─── خرید اشتراک Pro ─────────────────────────────────────────────────────
  async purchasePro(userId: string) {
    // Pro income → active platform_fee wallet; user gas top-up → active gas wallet.
    // Both fall back to the env wallet for back-compat (before a fee wallet exists).
    const feeReg = await this.getActiveWallet('platform_fee')
    const gasReg = await this.getActiveWallet('gas')
    const feeWalletAddress = feeReg?.address || this.PLATFORM_WALLET_ADDRESS
    const gasWalletId = gasReg?.wallet_id || this.PLATFORM_WALLET_ID
    const gasWalletAddress = gasReg?.address || this.PLATFORM_WALLET_ADDRESS
    if (!feeWalletAddress || !gasWalletId)
      throw new BadRequestException('Platform wallet not configured')

    const { data: userWallet, error: walletErr } = await this.supabase
      .from('wallets')
      .select('id, deposit_address')
      .eq('user_id', userId)
      .eq('is_active', true)
      .single()

    if (walletErr || !userWallet)
      throw new BadRequestException('Wallet not found')

    const balanceCheck = await this.walletCall('/transfer/check-balance', {
      wallet_address: userWallet.deposit_address,
      required_usdt: 20,
    })

    if (!balanceCheck.has_enough_usdt) {
      throw new BadRequestException(
        `Insufficient balance. You need 20 USDT. Current balance: ${balanceCheck.usdt_balance?.toFixed(2) ?? 0} USDT`
      )
    }

    if ((balanceCheck.trx_balance ?? 0) < 10) {
      try {
        await this.walletCall('/transfer/trx', {
          from_wallet_id: gasWalletId,
          from_wallet_address: gasWalletAddress,
          to_address: userWallet.deposit_address,
          amount_sun: 3_000_000,
        })
        await new Promise(r => setTimeout(r, 2000))
      } catch (e) {
        this.logger.warn('TRX fee send failed for subscription', e)
      }
    }

    const transfer = await this.walletCall('/transfer/usdt', {
      from_wallet_id: userWallet.id,
      from_wallet_address: userWallet.deposit_address,
      to_address: feeWalletAddress,
      amount_usdt: 20,
    })

    this.logger.log(`Subscription payment tx: ${transfer.tx_hash}`)

    const { data: existingSub } = await this.supabase
      .from('subscriptions')
      .select('expires_at')
      .eq('user_id', userId)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle()

    const startDate = existingSub ? new Date(existingSub.expires_at) : new Date()
    const expiresAt = new Date(startDate)
    expiresAt.setDate(expiresAt.getDate() + PRO_DURATION_DAYS)

    const balanceBefore = Math.round(balanceCheck.usdt_balance * 1_000_000)

    const { data: tx } = await this.supabase
      .from('transactions')
      .insert({
        wallet_id: userWallet.id,
        user_id: userId,
        type: 'withdrawal',
        amount: PRO_PRICE_SUN,
        status: 'completed',
        currency: 'USDT',
        network: 'tron_nile',
        from_address: userWallet.deposit_address,
        to_address: feeWalletAddress,
        tx_hash: transfer.tx_hash,
        note: '⭐ Pro Subscription — 30 days',
        balance_before: balanceBefore,
        balance_after: balanceBefore - PRO_PRICE_SUN,
        confirmed_at: new Date().toISOString(),
      })
      .select('id')
      .single()

    if (existingSub) {
      await this.supabase
        .from('subscriptions')
        .update({ expires_at: expiresAt.toISOString(), tx_id: tx?.id ?? null })
        .eq('user_id', userId)
        .eq('status', 'active')
    } else {
      const { error: subErr } = await this.supabase
        .from('subscriptions')
        .insert({
          user_id: userId,
          plan: 'pro',
          status: 'active',
          started_at: new Date().toISOString(),
          expires_at: expiresAt.toISOString(),
          tx_id: tx?.id ?? null,
          price_usdt: 20,
        })
      if (subErr) {
        this.logger.error('subscription insert error', subErr.message)
        throw new BadRequestException('Payment successful but subscription activation failed. Contact support.')
      }
    }

    try {
      await this.notificationService.send({
        userId,
        type: 'subscription_activated' as any,
        title: '⭐ Pro Activated!',
        body: `Pro subscription is active until ${expiresAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}. Create unlimited lotteries!`,
        data: { expires_at: expiresAt.toISOString(), tx_hash: transfer.tx_hash, extended: !!existingSub },
      })
    } catch (e) {
      this.logger.warn('subscription notification failed', e)
    }

    return {
      success: true,
      message: existingSub ? 'Pro subscription extended' : 'Pro subscription activated',
      expires_at: expiresAt.toISOString(),
      tx_hash: transfer.tx_hash,
      extended: !!existingSub,
    }
  }

  // ─── تاریخچه ─────────────────────────────────────────────────────────────
  async getHistory(userId: string) {
    const { data, error } = await this.supabase
      .from('subscriptions')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
    if (error) throw new BadRequestException('Error fetching subscription history')
    return data ?? []
  }

  // ─── Expire (cron) ────────────────────────────────────────────────────────
  async expireOldSubscriptions() {
    const { data: expired } = await this.supabase
      .from('subscriptions')
      .update({ status: 'expired' })
      .eq('status', 'active')
      .lt('expires_at', new Date().toISOString())
      .select('user_id')

    if (expired && expired.length > 0) {
      this.logger.log(`Expired ${expired.length} subscriptions`)
      for (const sub of expired) {
        try {
          await this.notificationService.send({
            userId: sub.user_id,
            type: 'subscription_expired' as any,
            title: '⚠️ Pro Expired',
            body: 'Your Pro subscription has expired. Renew to continue hosting unlimited lotteries.',
            data: {},
          })
        } catch {}
      }
    }
  }
}
