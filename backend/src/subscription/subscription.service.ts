import {
  Injectable,
  Inject,
  BadRequestException,
  Logger,
  OnModuleInit,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { NotificationService } from '../notification/notification.service'
import { QueueService } from '../queue/queue.service'
import { JobType, QueueJob } from '../queue/queue.types'

export const FREE_LOTTERY_LIMIT = 5
export const PRO_PRICE_SUN = 20_000_000   // 20 USDT (6 decimal)
export const PRO_DURATION_DAYS = 30

@Injectable()
export class SubscriptionService implements OnModuleInit {
  private readonly logger = new Logger(SubscriptionService.name)

  private readonly WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
  private readonly WALLET_KEY     = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'
  private readonly PLATFORM_WALLET_ID      = process.env.PLATFORM_FEE_WALLET_ID      || ''
  private readonly PLATFORM_WALLET_ADDRESS = process.env.PLATFORM_FEE_WALLET_ADDRESS || ''

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly notificationService: NotificationService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    // The Pro payment (gas top-up + USDT transfer + finalize) runs off the request path on
    // the queue. subscription_payment is idempotent — a pending-row reservation + a
    // payment_attempted_at marker + the atomic finalize_subscription_payment RPC — so an
    // at-least-once retry never charges a buyer twice (Phase 3d).
    this.queue.registerHandler(JobType.SUBSCRIPTION_PAYMENT, (job: QueueJob) =>
      this.processSubscriptionPayment(job),
    )
  }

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

  // ─── خرید اشتراک Pro (صف‌محور — Phase 3d) ────────────────────────────────
  // Fast in-request: validate wallet + USDT balance, reserve a `pending` row, enqueue. The
  // slow on-chain work (gas top-up + transfer + finalize) runs on the queue, so the request
  // worker is freed and there is no in-request setTimeout sleep. Returns `processing`; the
  // frontend polls getPurchaseStatus until the plan activates (or the reservation is freed).
  async purchasePro(userId: string) {
    // Pro income → active platform_fee wallet (env fallback for back-compat). The gas wallet
    // is resolved fresh in the worker. Only a fast config gate runs here.
    const feeReg = await this.getActiveWallet('platform_fee')
    const feeWalletAddress = feeReg?.address || this.PLATFORM_WALLET_ADDRESS
    if (!feeWalletAddress)
      throw new BadRequestException('Platform wallet not configured')

    const { data: userWallet, error: walletErr } = await this.supabase
      .from('wallets')
      .select('id, deposit_address')
      .eq('user_id', userId)
      .eq('is_active', true)
      .single()

    if (walletErr || !userWallet)
      throw new BadRequestException('Wallet not found')

    // Fast pre-check so the common "not enough USDT" failure is instant (no "processing"
    // followed by a delayed failure). The worker re-checks at execution time.
    const balanceCheck = await this.walletCall('/transfer/check-balance', {
      wallet_address: userWallet.deposit_address,
      required_usdt: 20,
    })
    if (!balanceCheck.has_enough_usdt) {
      throw new BadRequestException(
        `Insufficient balance. You need 20 USDT. Current balance: ${balanceCheck.usdt_balance?.toFixed(2) ?? 0} USDT`
      )
    }

    // Reserve a pending purchase. The partial unique index (one pending per user) turns a
    // double-click / concurrent POST into a clean failure instead of a double charge — the
    // old synchronous flow had no such guard. expires_at is a placeholder until finalize.
    const { data: pending, error: pErr } = await this.supabase
      .from('subscriptions')
      .insert({ user_id: userId, plan: 'pro', status: 'pending', price_usdt: 20, expires_at: new Date().toISOString() })
      .select('id')
      .single()
    if (pErr || !pending) {
      if ((pErr as { code?: string } | null)?.code === '23505')
        throw new BadRequestException('A Pro purchase is already being processed — please wait a moment.')
      throw new BadRequestException(pErr?.message || 'Could not start the Pro purchase — please try again')
    }

    try {
      await this.queue.enqueue({
        type: JobType.SUBSCRIPTION_PAYMENT,
        subscription_id: pending.id,
        user_id: userId,
        user_wallet_id: userWallet.id,
        user_wallet_address: userWallet.deposit_address,
      })
    } catch (e) {
      // Enqueue failed → free the reservation (nothing moved on-chain) so the user can retry.
      try { await this.supabase.from('subscriptions').delete().eq('id', pending.id) } catch { /* best-effort */ }
      throw e
    }

    return {
      status: 'processing',
      subscription_id: pending.id,
      message: 'Payment is being confirmed on-chain. Your Pro plan activates once it settles.',
    }
  }

  /** Status of a pending/active Pro purchase so the frontend can poll a "processing" buy. */
  async getPurchaseStatus(userId: string, subscriptionId: string) {
    const { data } = await this.supabase
      .from('subscriptions')
      .select('status, expires_at')
      .eq('id', subscriptionId).eq('user_id', userId).maybeSingle()
    if (!data) return { status: 'gone' as const }            // released after a failed payment
    if (data.status === 'active') return { status: 'active' as const, expires_at: data.expires_at }
    if (data.status === 'pending') return { status: 'processing' as const }
    return { status: 'gone' as const }                       // cancelled/expired edge
  }

  /**
   * Queue handler: performs the buyer's on-chain Pro payment for a reserved (pending)
   * subscription, then finalizes it. Idempotent + at-least-once safe (mirrors the ticket flow):
   *  - row gone / already 'active' → finalized before (or released), done.
   *  - not 'pending' → skip.
   *  - payment_attempted_at already set (still pending) → a prior attempt may have transferred;
   *    do NOT re-pay (→ reconcile).
   *  - pre-payment failure → delete the reservation (nothing moved).
   *  - post-payment finalize failure → never release; retry the atomic finalize, and a later
   *    redelivery hits the marker gate so it can't double-pay.
   */
  private async processSubscriptionPayment(job: QueueJob): Promise<void> {
    const subscriptionId = job.subscription_id as string
    const userId = job.user_id as string
    const userWalletId = job.user_wallet_id as string
    const userWalletAddress = job.user_wallet_address as string

    // ── Idempotency gate ──
    const { data: sub } = await this.supabase
      .from('subscriptions').select('status, payment_attempted_at').eq('id', subscriptionId).maybeSingle()
    if (!sub) { this.logger.warn(`subscription_payment: ${subscriptionId} gone — skipping`); return }
    if (sub.status === 'active') { this.logger.log(`subscription_payment: ${subscriptionId} already active`); return }
    if (sub.status !== 'pending') { this.logger.warn(`subscription_payment: ${subscriptionId} is ${sub.status} — skipping`); return }
    if (sub.payment_attempted_at) {
      this.logger.error(`subscription_payment: ${subscriptionId} already attempted — NOT re-paying; needs reconcile`)
      return
    }

    // Resolve platform wallets fresh (income → active platform_fee; gas → active gas; env fallback).
    const feeReg = await this.getActiveWallet('platform_fee')
    const gasReg = await this.getActiveWallet('gas')
    const feeWalletAddress = feeReg?.address || this.PLATFORM_WALLET_ADDRESS
    const gasWalletId = gasReg?.wallet_id || this.PLATFORM_WALLET_ID
    const gasWalletAddress = gasReg?.address || this.PLATFORM_WALLET_ADDRESS
    if (!feeWalletAddress) {
      // Platform misconfigured — free the reservation (nothing moved) so a fixed retry is clean.
      try { await this.supabase.from('subscriptions').delete().eq('id', subscriptionId) } catch { /* best-effort */ }
      this.logger.error(`subscription_payment: ${subscriptionId} — no platform fee wallet; released`)
      return
    }

    let paid = false
    try {
      // Re-check balance at execution (it may have changed since reserve). If short now, free
      // the slot — nothing moved, so it is safe. Rare (checked in-request).
      const balanceCheck = await this.walletCall('/transfer/check-balance', {
        wallet_address: userWalletAddress, required_usdt: 20,
      })
      if (!balanceCheck.has_enough_usdt) {
        try { await this.supabase.from('subscriptions').delete().eq('id', subscriptionId) } catch { /* best-effort */ }
        this.logger.warn(`subscription_payment: ${subscriptionId} insufficient funds at execution — released`)
        return
      }
      const balanceBefore = Math.round(balanceCheck.usdt_balance * 1_000_000)

      // Gas top-up for the buyer. Sleep is fine here — we're in the worker, not the request path.
      if (gasWalletId && (balanceCheck.trx_balance ?? 0) < 10) {
        try {
          await this.walletCall('/transfer/trx', {
            from_wallet_id: gasWalletId, from_wallet_address: gasWalletAddress,
            to_address: userWalletAddress, amount_sun: 3_000_000,
          })
          await new Promise(r => setTimeout(r, 2000))
        } catch (e) { this.logger.warn('TRX fee send failed for subscription', e) }
      }

      // Mark BEFORE paying so a crash in the transfer↔finalize gap is detected on retry
      // (→ reconcile, never a blind re-pay).
      await this.supabase.from('subscriptions')
        .update({ payment_attempted_at: new Date().toISOString() }).eq('id', subscriptionId)

      const transfer = await this.walletCall('/transfer/usdt', {
        from_wallet_id: userWalletId, from_wallet_address: userWalletAddress,
        to_address: feeWalletAddress, amount_usdt: 20,
      })
      paid = true // from here a failure must NOT release the reservation — money has moved

      const txHash: string | null = transfer.tx_hash ?? null
      let result: { status?: string; expires_at?: string } | null = null
      for (let attempt = 1; attempt <= 3; attempt++) {
        const { data, error } = await this.supabase.rpc('finalize_subscription_payment', {
          p_subscription_id: subscriptionId, p_user_id: userId, p_wallet_id: userWalletId,
          p_tx_hash: txHash, p_amount_sun: PRO_PRICE_SUN,
          p_from: userWalletAddress, p_to: feeWalletAddress,
          p_balance_before: balanceBefore, p_duration_days: PRO_DURATION_DAYS,
        })
        if (!error) { result = data as { status?: string; expires_at?: string }; break }
        this.logger.error(`subscription finalize attempt ${attempt} failed (${subscriptionId}, tx ${txHash}): ${error.message}`)
        if (attempt < 3) await new Promise(r => setTimeout(r, 1000))
      }
      if (!result) {
        // Money moved but recording failed after retries — leave 'pending' + marker for
        // reconcile (never release). Re-throw so the worker retries; the marker gate prevents re-pay.
        throw new Error(`subscription finalize failed after payment (tx ${txHash})`)
      }

      const expiresAt = result.expires_at ?? null
      this.logger.log(`✓ subscription_payment ${subscriptionId} tx ${txHash} → expires ${expiresAt}`)
      try {
        await this.notificationService.send({
          userId,
          type: 'subscription_activated' as any,
          title: '⭐ Pro Activated!',
          body: expiresAt
            ? `Pro subscription is active until ${new Date(expiresAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}. Create unlimited lotteries!`
            : 'Pro subscription is active. Create unlimited lotteries!',
          data: { expires_at: expiresAt, tx_hash: txHash },
        })
      } catch (e) { this.logger.warn('subscription notification failed', e) }
    } catch (e) {
      if (!paid) {
        // Pre-payment failure → free the reservation (nothing moved on-chain).
        try { await this.supabase.from('subscriptions').delete().eq('id', subscriptionId) } catch { /* best-effort */ }
        this.logger.error(`subscription_payment ${subscriptionId} failed pre-payment — released: ${e}`)
      }
      throw e // retry (post-payment is reconcile-safe via the marker gate)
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
