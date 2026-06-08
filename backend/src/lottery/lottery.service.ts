import {
  Injectable, Inject, NotFoundException,
  BadRequestException, ForbiddenException, Logger, OnModuleInit,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import {
  CreateLotteryStep1Dto, CreateLotteryConfigDto,
  BuyTicketDto, UpgradeToCreatorDto, WinnerConfigDto,
} from './dto/lottery.dto'
import { NotificationService } from '../notification/notification.service'
import { SubscriptionService } from '../subscription/subscription.service'
import { QueueService } from '../queue/queue.service'
import { JobType, QueueJob } from '../queue/queue.types'

@Injectable()
export class LotteryService implements OnModuleInit {
  private readonly logger = new Logger(LotteryService.name)
  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly notificationService: NotificationService,
    private readonly subscriptionService: SubscriptionService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit(): void {
    // The buyer's on-chain payment + finalize runs off the request path on the queue.
    // ticket_payment is idempotent (Phase 1 reserve→pay→finalize invariants + a
    // payment_attempted_at marker), so an at-least-once retry never double-charges a buyer.
    this.queue.registerHandler(JobType.TICKET_PAYMENT, (job: QueueJob) =>
      this.processTicketPayment(job),
    )
  }

  async getCategories() {
    const { data, error } = await this.supabase
      .from('lottery_categories').select('id, name, slug, icon').eq('is_active', true).order('name')
    if (error) throw new BadRequestException(error.message)
    return data
  }

  async upgradeToCreator(userId: string, dto: UpgradeToCreatorDto) {
    // Everyone can host — the first lottery auto-promotes the user to creator.
    // Idempotent: if they're already a creator/admin, return their current
    // identity without resetting creator_verified_at or wiping social info.
    const { data: current } = await this.supabase
      .from('users')
      .select('id, username, role, creator_verified_at')
      .eq('id', userId).single()
    if (current && (current.role === 'creator' || current.role === 'admin')) {
      return current
    }

    const { data, error } = await this.supabase
      .from('users')
      .update({
        role: 'creator',
        social_platform: dto.social_platform,
        social_handle: dto.social_handle,
        social_followers: dto.social_followers ?? 0,
        creator_verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId).select('id, username, role, creator_verified_at').single()
    if (error) throw new BadRequestException(error.message)
    return data
  }

  async createStep1(creatorId: string, dto: CreateLotteryStep1Dto) {
    const { data, error } = await this.supabase
      .from('lotteries')
      .insert({
        creator_id: creatorId,
        title: dto.title,
        description: dto.description,
        cover_image: dto.cover_image,
        category_id: dto.category_id,
        tags: dto.tags ?? [],
        status: 'draft',
        draft_step: 1,
        type: 'time_based',
        ticket_price: 0,
        winner_count: 1,
        winners_config: [],
        platform_fee_percent: 10,
        creator_fee_percent: 10,
        winners_percent: 80,
        referral_boost_percent: 10,
      })
      .select().single()
    if (error) throw new BadRequestException(error.message)
    return data
  }

  async createStep2(creatorId: string, lotteryId: string, dto: CreateLotteryConfigDto) {
    await this.assertOwner(creatorId, lotteryId)
    this.validateWinnersConfig(dto.winners_config, dto.winner_count)
    const { data, error } = await this.supabase
      .from('lotteries')
      .update({
        type: 'time_based',
        ticket_price: dto.ticket_price,
        max_tickets: dto.max_tickets,
        winner_count: dto.winner_count,
        winners_config: dto.winners_config,
        ends_at: dto.ends_at,
        draft_step: 2,
        updated_at: new Date().toISOString(),
      })
      .eq('id', lotteryId).select().single()
    if (error) throw new BadRequestException(error.message)
    return data
  }

  async publish(creatorId: string, lotteryId: string) {
    // ── Subscription / limit check ──────────────────────────────────────────
    await this.subscriptionService.checkCanCreateLottery(creatorId)
    // ───────────────────────────────────────────────────────────────────────

    const lottery = await this.assertOwner(creatorId, lotteryId)
    if (lottery.draft_step < 2) throw new BadRequestException('Complete all steps before publishing')
    if (lottery.ticket_price <= 0) throw new BadRequestException('Ticket price must be set')
    if (!lottery.ends_at) throw new BadRequestException('End date must be set')
    if (new Date(lottery.ends_at) <= new Date()) throw new BadRequestException('End date must be in the future')

    const walletRes = await fetch(`${this.WALLET_SERVICE}/api/v1/wallets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-User-ID': lotteryId,
        'X-Internal-Key': this.WALLET_KEY,
        'X-Entity-Type': 'lottery',
      },
      body: JSON.stringify({ coin_type: 195 }),
    })

    let lotteryWalletAddress: string | null = null
    let lotteryWalletId: string | null = null
    if (walletRes.ok) {
      const walletData = await walletRes.json()
      lotteryWalletAddress = walletData.deposit_address
      lotteryWalletId = walletData.id
    } else {
      const errText = await walletRes.text().catch(() => 'unknown')
      throw new BadRequestException(`Failed to create lottery wallet: ${errText}`)
    }

    const { data, error } = await this.supabase
      .from('lotteries')
      .update({
        status: 'active',
        starts_at: new Date().toISOString(),
        lottery_wallet_address: lotteryWalletAddress,
        lottery_wallet_id: lotteryWalletId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', lotteryId).select().single()
    if (error) throw new BadRequestException(error.message)

    this.notificationService.send({
      userId: creatorId,
      type: 'lottery_ticket_sold',
      title: '🎉 Lottery Published!',
      body: `Your lottery "${lottery.title}" is now live and accepting tickets.`,
      data: { lottery_id: lotteryId },
    }).catch(() => {})

    return data
  }

  private readonly WALLET_SERVICE = process.env.WALLET_SERVICE_URL || 'http://localhost:8080'
  private readonly WALLET_KEY = process.env.WALLET_INTERNAL_KEY || 'lottery-internal-secret-2026'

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

  async buyTicket(userId: string, lotteryId: string, dto: BuyTicketDto) {
    // ── 1) Atomic reserve — claims a unique slot + ticket number, or fails cleanly.
    // No money has moved yet. The row-locked RPC also enforces active/own/ended/
    // sold-out/already-owned, so concurrent buys can't oversell or duplicate numbers
    // and counters can't be lost (audit R1+R2).
    const { data: reservedRows, error: resErr } = await this.supabase
      .rpc('reserve_lottery_ticket', { p_lottery_id: lotteryId, p_user_id: userId })
    if (resErr) throw new BadRequestException(this.mapReserveError(resErr.message))
    const reserved = Array.isArray(reservedRows) ? reservedRows[0] : reservedRows
    if (!reserved?.ticket_id) throw new BadRequestException('Could not reserve a ticket — please try again')

    const ticketId: string = reserved.ticket_id
    const ticketNumber: number = reserved.ticket_number
    const ticketPriceSun = Number(reserved.ticket_price)
    const lotteryTitle: string = reserved.lottery_title
    const lotteryWalletAddress: string = reserved.lottery_wallet_address
    const ticketPriceUSDT = ticketPriceSun / 1_000_000

    try {
      // ── 2) Fast in-request pre-checks so common failures are instant (no "processing"
      // followed by a delayed failure): the buyer needs a wallet and enough USDT. The slow
      // on-chain work (gas top-up + transfer + finalize) is handed to the queue (Phase 3c).
      const { data: userWallet } = await this.supabase
        .from('wallets').select('id, deposit_address').eq('user_id', userId).eq('is_active', true).single()
      if (!userWallet) throw new BadRequestException('User wallet not found')

      const balanceCheck = await this.walletCall('/transfer/check-balance', {
        wallet_address: userWallet.deposit_address, required_usdt: ticketPriceUSDT,
      })
      if (!balanceCheck.has_enough_usdt)
        throw new BadRequestException(`Insufficient USDT: you have ${balanceCheck.usdt_balance.toFixed(2)}, need ${ticketPriceUSDT.toFixed(2)} USDT`)

      // ── 3) Enqueue the on-chain payment and return immediately. The worker pays + finalizes
      // and notifies; the ticket flips reserved→active when it settles. Frontend polls status.
      await this.queue.enqueue({
        type: JobType.TICKET_PAYMENT,
        ticket_id: ticketId,
        user_id: userId,
        lottery_id: lotteryId,
        ticket_number: ticketNumber,
        ticket_price_sun: ticketPriceSun,
        lottery_title: lotteryTitle,
        lottery_wallet_address: lotteryWalletAddress,
        user_wallet_id: userWallet.id,
        user_wallet_address: userWallet.deposit_address,
        referral_code: dto.referral_code ?? null,
      })

      return {
        status: 'processing',
        ticket: { id: ticketId, ticket_number: ticketNumber },
        lottery_wallet: lotteryWalletAddress,
        message: 'Payment is being confirmed on-chain. Your ticket activates once it settles.',
      }
    } catch (e) {
      // Pre-payment failure (no wallet / insufficient funds / enqueue error) → free the slot
      // so the user can retry. Nothing moved on-chain yet.
      try { await this.supabase.rpc('release_lottery_ticket', { p_ticket_id: ticketId }) } catch { /* best-effort */ }
      throw e
    }
  }

  /** Status of a reserved/active ticket so the frontend can poll a "processing" purchase. */
  async getTicketStatus(userId: string, ticketId: string) {
    const { data, error } = await this.supabase
      .from('lottery_tickets')
      .select('id, status, ticket_number, lottery_id, payment_attempted_at')
      .eq('id', ticketId).eq('user_id', userId).maybeSingle()
    if (error) throw new BadRequestException(error.message)
    if (!data) return { status: 'gone' as const } // released after a pre-payment failure
    // 'reserved' + payment attempted but not yet active → still confirming on-chain.
    const phase = data.status === 'active' ? 'active' : 'processing'
    return { status: phase, ticket_number: data.ticket_number, lottery_id: data.lottery_id }
  }

  /**
   * Queue handler: performs the buyer's on-chain payment for a reserved ticket, then
   * finalizes it. Idempotent + at-least-once safe:
   *  - ticket already 'active' → finalized before, done.
   *  - ticket gone / not 'reserved' → released or never existed, done.
   *  - payment_attempted_at already set (still reserved) → a prior attempt may have
   *    transferred; do NOT re-pay (reconcile), matching Phase 1's reconcile-safe rule.
   *  - pre-payment failure → release the slot (nothing moved).
   *  - post-payment finalize failure → never release (funds moved); retry finalize, and a
   *    later retry hits the marker gate so it can't double-pay.
   */
  private async processTicketPayment(job: QueueJob): Promise<void> {
    const ticketId = job.ticket_id as string
    const userId = job.user_id as string
    const lotteryId = job.lottery_id as string
    const ticketNumber = job.ticket_number as number
    const ticketPriceSun = job.ticket_price_sun as number
    const lotteryTitle = job.lottery_title as string
    const lotteryWalletAddress = job.lottery_wallet_address as string
    const userWalletId = job.user_wallet_id as string
    const userWalletAddress = job.user_wallet_address as string
    const referralCode = (job.referral_code as string) || null
    const ticketPriceUSDT = ticketPriceSun / 1_000_000

    // ── Idempotency gate ──
    const { data: ticket } = await this.supabase
      .from('lottery_tickets').select('status, payment_attempted_at').eq('id', ticketId).maybeSingle()
    if (!ticket) { this.logger.warn(`ticket_payment: ${ticketId} gone — skipping`); return }
    if (ticket.status === 'active') { this.logger.log(`ticket_payment: ${ticketId} already finalized`); return }
    if (ticket.status !== 'reserved') { this.logger.warn(`ticket_payment: ${ticketId} is ${ticket.status} — skipping`); return }
    if (ticket.payment_attempted_at) {
      // A prior attempt may have sent the transfer but not finalized — never re-pay.
      this.logger.error(`ticket_payment: ${ticketId} already attempted — NOT re-paying; needs reconcile`)
      return
    }

    let paid = false
    try {
      // Re-check balance at execution (it may have changed since reserve). If short now,
      // the buyer can't pay → free the slot. Rare (checked in-request), so just release.
      const balanceCheck = await this.walletCall('/transfer/check-balance', {
        wallet_address: userWalletAddress, required_usdt: ticketPriceUSDT,
      })
      if (!balanceCheck.has_enough_usdt) {
        try { await this.supabase.rpc('release_lottery_ticket', { p_ticket_id: ticketId }) } catch { /* best-effort */ }
        this.logger.warn(`ticket_payment: ${ticketId} insufficient funds at execution — released`)
        return
      }
      const balanceBeforePurchase = Math.round(balanceCheck.usdt_balance * 1_000_000)

      // Gas top-up for the buyer (active gas wallet → env fallback). Sleep is fine here:
      // we're in the worker, not the request path.
      const gasReg = await this.supabase
        .from('platform_wallets').select('wallet_id, address')
        .eq('role', 'gas').eq('is_active', true).maybeSingle()
      const GAS_WALLET_ID = gasReg.data?.wallet_id || process.env.PLATFORM_FEE_WALLET_ID || ''
      const GAS_WALLET_ADDRESS = gasReg.data?.address || process.env.PLATFORM_FEE_WALLET_ADDRESS || ''
      if (GAS_WALLET_ID && balanceCheck.trx_balance < 10) {
        try {
          await this.walletCall('/transfer/trx', {
            from_wallet_id: GAS_WALLET_ID, from_wallet_address: GAS_WALLET_ADDRESS,
            to_address: userWalletAddress, amount_sun: 3_000_000,
          })
          await new Promise(r => setTimeout(r, 2000))
        } catch (e) { this.logger.warn(`Failed to send TRX fee: ${e}`) }
      }

      // Mark BEFORE paying so a crash in the transfer↔finalize gap is detected on retry
      // (→ reconcile, never a blind re-pay).
      await this.supabase.from('lottery_tickets')
        .update({ payment_attempted_at: new Date().toISOString() }).eq('id', ticketId)

      const transfer = await this.walletCall('/transfer/usdt', {
        from_wallet_id: userWalletId, from_wallet_address: userWalletAddress,
        to_address: lotteryWalletAddress, amount_usdt: ticketPriceUSDT,
      })
      paid = true // from here a failure must NOT release the slot — money has moved

      const txHash: string | null = transfer.tx_hash ?? null
      let finalized = false
      for (let attempt = 1; attempt <= 3; attempt++) {
        const { error: finErr } = await this.supabase.rpc('finalize_lottery_ticket', {
          p_ticket_id: ticketId, p_wallet_id: userWalletId, p_tx_hash: txHash,
          p_amount: ticketPriceSun, p_from: userWalletAddress, p_to: lotteryWalletAddress,
          p_note: `Ticket #${ticketNumber} — ${lotteryTitle}`,
          p_balance_before: balanceBeforePurchase, p_balance_after: balanceBeforePurchase - ticketPriceSun,
        })
        if (!finErr) { finalized = true; break }
        this.logger.error(`finalize attempt ${attempt} failed for ticket ${ticketId} (tx ${txHash}): ${finErr.message}`)
        if (attempt < 3) await new Promise(r => setTimeout(r, 1000))
      }
      if (!finalized) {
        // Money moved but recording failed after retries — leave 'reserved' for reconcile
        // (never release). Re-throw so the worker retries; the marker gate prevents re-pay.
        throw new Error(`finalize failed after payment (tx ${txHash})`)
      }

      // best-effort extras — never block a completed purchase
      if (referralCode) await this.processReferral(userId, lotteryId, referralCode).catch(() => {})
      this.notificationService.notifyTicketPurchased(userId, lotteryTitle, lotteryId, ticketNumber, ticketPriceUSDT).catch(() => {})
      if (ticketNumber % 5 === 0 || ticketNumber === 1) {
        const { data: lot } = await this.supabase
          .from('lotteries').select('creator_id, total_collected').eq('id', lotteryId).single()
        if (lot)
          this.notificationService.notifyTicketSold(lot.creator_id, lotteryTitle, lotteryId, ticketNumber, Number(lot.total_collected) / 1_000_000).catch(() => {})
      }
      await this.supabase.rpc('award_points_for_ticket', { p_user_id: userId, p_lottery_id: lotteryId, p_points: 10 })
      this.logger.log(`✓ ticket_payment ${ticketId} (#${ticketNumber}) tx ${txHash}`)
    } catch (e) {
      if (!paid) {
        // Pre-payment failure → release the slot (nothing moved on-chain).
        try { await this.supabase.rpc('release_lottery_ticket', { p_ticket_id: ticketId }) } catch { /* best-effort */ }
        this.logger.error(`ticket_payment ${ticketId} failed pre-payment — released: ${e}`)
      }
      throw e // retry (post-payment is reconcile-safe via the marker gate)
    }
  }

  /** Map a reserve_lottery_ticket RAISE code to a friendly message. */
  private mapReserveError(message: string): string {
    const m = message || ''
    if (m.includes('LOTTERY_NOT_FOUND') || m.includes('LOTTERY_NOT_ACTIVE')) return 'Lottery not found or not active'
    if (m.includes('OWN_LOTTERY')) return 'You cannot buy tickets for your own lottery'
    if (m.includes('LOTTERY_ENDED')) return 'Lottery has ended'
    if (m.includes('WALLET_NOT_READY')) return 'Lottery wallet not set up yet. Please try again shortly.'
    if (m.includes('ALREADY_OWNED')) return 'You have already purchased a ticket for this lottery'
    if (m.includes('PURCHASE_IN_PROGRESS')) return 'A purchase for this lottery is already in progress — please wait a moment.'
    if (m.includes('SOLD_OUT')) return 'Lottery is sold out'
    return 'Could not reserve a ticket — please try again'
  }

  async getLottery(id: string) {
    const { data, error } = await this.supabase
      .from('lotteries').select(`*, category:lottery_categories(name, slug, icon), creator:users!creator_id(username)`).eq('id', id).single()
    if (error || !data) throw new NotFoundException('Lottery not found')
    return data
  }

  async getLotteries(params: { status?: string; category?: string; page?: number; limit?: number }) {
    const page = params.page ?? 1; const limit = Math.min(params.limit ?? 20, 50); const offset = (page - 1) * limit
    let query = this.supabase.from('lotteries')
      .select(`*, category:lottery_categories(name, slug, icon), creator:users!creator_id(username)`, { count: 'exact' })
      .eq('type', 'time_based')
      .eq('hidden', false)                                  // admin-hidden lotteries never show publicly
      .order('pinned', { ascending: false })               // pinned lotteries first
      .order('pinned_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)
    if (params.status) query = query.eq('status', params.status)
    if (params.category) query = query.eq('category_id', params.category)
    const { data, error, count } = await query
    if (error) throw new BadRequestException(error.message)
    return { data, total: count, page, limit }
  }

  async getMyLotteries(creatorId: string) {
    const { data, error } = await this.supabase.from('lotteries')
      .select(`*, category:lottery_categories(name, slug, icon)`).eq('creator_id', creatorId).order('created_at', { ascending: false })
    if (error) throw new BadRequestException(error.message)
    return data
  }

  async getMyTickets(userId: string) {
    const { data, error } = await this.supabase.from('lottery_tickets')
      .select(`*, lottery:lotteries(id, title, status, ends_at, type)`).eq('user_id', userId).order('purchased_at', { ascending: false })
    if (error) throw new BadRequestException(error.message)
    return data
  }

  async getLotteryTickets(lotteryId: string, creatorId: string) {
    await this.assertOwner(creatorId, lotteryId)
    const { data, error } = await this.supabase.from('lottery_tickets')
      .select(`*, user:users(username, email)`).eq('lottery_id', lotteryId).order('ticket_number')
    if (error) throw new BadRequestException(error.message)
    return data
  }

  async cancelLottery(creatorId: string, lotteryId: string) {
    const lottery = await this.assertOwner(creatorId, lotteryId)
    if (!['draft', 'active'].includes(lottery.status)) throw new BadRequestException('Cannot cancel a lottery in this state')
    // Once a lottery has participants it can no longer be cancelled — it must run
    // to its draw (there are no refunds). Only empty (or draft) lotteries can be cancelled.
    if (lottery.status === 'active') {
      const { count } = await this.supabase
        .from('lottery_tickets')
        .select('id', { count: 'exact', head: true })
        .eq('lottery_id', lotteryId)
      if ((count ?? 0) > 0)
        throw new BadRequestException('Cannot cancel: this lottery already has participants and will be drawn at its end time.')
    }
    await this.supabase.from('lotteries').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', lotteryId)
    return { message: 'Lottery cancelled' }
  }

  // Admin cancel (no creator-ownership check). Still refuses to cancel a lottery
  // that already has paying participants — there is no refund engine, so doing so
  // would strand their funds. For those, force the draw instead (everyone is paid).
  async adminCancelLottery(lotteryId: string) {
    const { data: lottery } = await this.supabase
      .from('lotteries').select('status').eq('id', lotteryId).single()
    if (!lottery) throw new NotFoundException('Lottery not found')
    if (['completed', 'cancelled', 'refunded', 'drawing'].includes(lottery.status))
      throw new BadRequestException(`Cannot cancel a lottery that is ${lottery.status}`)
    const { count } = await this.supabase
      .from('lottery_tickets').select('id', { count: 'exact', head: true }).eq('lottery_id', lotteryId)
    if ((count ?? 0) > 0)
      throw new BadRequestException('This lottery has participants — force the draw instead (no refund engine, cancelling would strand their funds).')
    await this.supabase.from('lotteries')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', lotteryId)
    return { message: 'Lottery cancelled' }
  }

  async triggerDraw(lotteryId: string) {
    const { data: lottery } = await this.supabase.from('lotteries').select('*').eq('id', lotteryId).single()
    if (!lottery || lottery.status !== 'active') return
    await this.supabase.from('lotteries').update({ status: 'drawing', updated_at: new Date().toISOString() }).eq('id', lotteryId)
    const { data: tickets } = await this.supabase.from('lottery_tickets').select('id, user_id, referral_entries').eq('lottery_id', lotteryId)
    if (!tickets || tickets.length === 0) {
      // No participants → nobody paid, so just cancel (no refunds).
      await this.supabase.from('lotteries').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', lotteryId)
      return
    }
    const pool: { id: string; user_id: string }[] = []
    for (const t of tickets) for (let i = 0; i < t.referral_entries; i++) pool.push({ id: t.id, user_id: t.user_id })
    // Cap winners at the number of participants — everyone wins when fewer than configured.
    const effectiveWinnerCount = Math.min(lottery.winner_count, new Set(tickets.map((t: { user_id: string }) => t.user_id)).size)
    const winners: { ticket_id: string; user_id: string; place: number }[] = []
    const usedUsers = new Set<string>()
    for (const entry of [...pool].sort(() => Math.random() - 0.5)) {
      if (winners.length >= effectiveWinnerCount) break
      if (usedUsers.has(entry.user_id)) continue
      winners.push({ ticket_id: entry.id, user_id: entry.user_id, place: winners.length + 1 })
      usedUsers.add(entry.user_id)
    }
    const prizePool = Math.floor(lottery.total_collected * (lottery.winners_percent / 100))
    // Re-normalize percentages across actual winners so the full prize pool is distributed.
    const cfgPercentFor = (place: number) =>
      lottery.winners_config.find((c: { place: number }) => c.place === place)?.percent ?? Math.floor(100 / effectiveWinnerCount)
    const percentSum = winners.reduce((s, w) => s + cfgPercentFor(w.place), 0) || 1
    for (const winner of winners) {
      const cfgPercent = cfgPercentFor(winner.place)
      await this.supabase.from('lottery_winners').insert({
        lottery_id: lotteryId, user_id: winner.user_id, ticket_id: winner.ticket_id,
        place: winner.place,
        prize_amount: Math.floor(prizePool * cfgPercent / percentSum),
        prize_percent: Math.round(cfgPercent / percentSum * 100),
      })
    }
    await this.supabase.from('lotteries')
      .update({ status: 'completed', drawn_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', lotteryId)
  }

  private async assertOwner(creatorId: string, lotteryId: string) {
    const { data, error } = await this.supabase.from('lotteries').select('*').eq('id', lotteryId).eq('creator_id', creatorId).single()
    if (error || !data) throw new ForbiddenException('Lottery not found or access denied')
    return data
  }

  private validateWinnersConfig(config: WinnerConfigDto[], winnerCount: number) {
    const normalized = config.map((c, i) => ({
      place: typeof c.place === 'number' ? Math.round(c.place) : i + 1,
      percent: typeof c.percent === 'number' ? Math.round(c.percent) : Number(c.percent) || 0,
    }))
    if (normalized.length !== winnerCount) throw new BadRequestException(`winners_config must have exactly ${winnerCount} entries`)
    const totalPercent = normalized.reduce((s, c) => s + c.percent, 0)
    if (totalPercent !== 100) throw new BadRequestException(`Winner percentages must sum to 100 (got ${totalPercent})`)
    for (let i = 0; i < config.length; i++) { config[i].place = normalized[i].place; config[i].percent = normalized[i].percent }
  }

  private async processReferral(userId: string, lotteryId: string, referralCode: string) {
    const { data: referrer } = await this.supabase.from('users').select('id').eq('referral_code', referralCode).single()
    if (!referrer || referrer.id === userId) return
    await this.supabase.from('lottery_referrals').insert({ lottery_id: lotteryId, referrer_id: referrer.id, referred_id: userId })
    await this.supabase.from('lottery_tickets').update({ referral_entries: 2 })
      .eq('lottery_id', lotteryId).eq('user_id', userId).order('purchased_at', { ascending: false }).limit(1)
  }

}
