import {
  Injectable, Inject, NotFoundException,
  BadRequestException, ForbiddenException, Logger,
} from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import {
  CreateLotteryStep1Dto, CreateLotteryConfigDto,
  BuyTicketDto, UpgradeToCreatorDto, WinnerConfigDto,
} from './dto/lottery.dto'
import { NotificationService } from '../notification/notification.service'
import { SubscriptionService } from '../subscription/subscription.service'

@Injectable()
export class LotteryService {
  private readonly logger = new Logger(LotteryService.name)
  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly notificationService: NotificationService,
    private readonly subscriptionService: SubscriptionService,
  ) {}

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

    let paid = false
    try {
      const { data: userWallet } = await this.supabase
        .from('wallets').select('id, deposit_address').eq('user_id', userId).eq('is_active', true).single()
      if (!userWallet) throw new BadRequestException('User wallet not found')

      const balanceCheck = await this.walletCall('/transfer/check-balance', {
        wallet_address: userWallet.deposit_address, required_usdt: ticketPriceUSDT,
      })
      const balanceBeforePurchase = Math.round(balanceCheck.usdt_balance * 1_000_000)
      if (!balanceCheck.has_enough_usdt)
        throw new BadRequestException(`Insufficient USDT: you have ${balanceCheck.usdt_balance.toFixed(2)}, need ${ticketPriceUSDT.toFixed(2)} USDT`)

      // Gas top-up for the buyer comes from the active gas wallet (registry → env fallback).
      const gasReg = await this.supabase
        .from('platform_wallets').select('wallet_id, address')
        .eq('role', 'gas').eq('is_active', true).maybeSingle()
      const GAS_WALLET_ID = gasReg.data?.wallet_id || process.env.PLATFORM_FEE_WALLET_ID || ''
      const GAS_WALLET_ADDRESS = gasReg.data?.address || process.env.PLATFORM_FEE_WALLET_ADDRESS || ''
      if (GAS_WALLET_ID && balanceCheck.trx_balance < 10) {
        try {
          await this.walletCall('/transfer/trx', {
            from_wallet_id: GAS_WALLET_ID,
            from_wallet_address: GAS_WALLET_ADDRESS,
            to_address: userWallet.deposit_address,
            amount_sun: 3_000_000,
          })
          await new Promise(r => setTimeout(r, 2000))
        } catch (e) { this.logger.warn(`Failed to send TRX fee: ${e}`) }
      }

      // ── 2) Move the money — slot is reserved, ticket not yet finalized ──
      const transfer = await this.walletCall('/transfer/usdt', {
        from_wallet_id: userWallet.id,
        from_wallet_address: userWallet.deposit_address,
        to_address: lotteryWalletAddress,
        amount_usdt: ticketPriceUSDT,
      })
      paid = true // from here a failure must NOT release the slot — money has moved

      // ── 3) Atomic finalize — records the tx, activates the ticket, bumps collected.
      // Retry a few times: it's pure DB work, so a transient error shouldn't strand a
      // paid ticket as 'reserved'. The RPC is idempotent (returns the same tx).
      let txHash: string | null = transfer.tx_hash ?? null
      let finalized = false
      for (let attempt = 1; attempt <= 3; attempt++) {
        const { error: finErr } = await this.supabase.rpc('finalize_lottery_ticket', {
          p_ticket_id: ticketId, p_wallet_id: userWallet.id, p_tx_hash: txHash,
          p_amount: ticketPriceSun, p_from: userWallet.deposit_address, p_to: lotteryWalletAddress,
          p_note: `Ticket #${ticketNumber} — ${lotteryTitle}`,
          p_balance_before: balanceBeforePurchase, p_balance_after: balanceBeforePurchase - ticketPriceSun,
        })
        if (!finErr) { finalized = true; break }
        this.logger.error(`finalize attempt ${attempt} failed for ticket ${ticketId} (tx ${txHash}): ${finErr.message}`)
        if (attempt < 3) await new Promise(r => setTimeout(r, 1000))
      }
      if (!finalized) {
        // Money moved but the record could not be written after retries. The 'reserved'
        // ticket + on-chain tx remain for reconciliation — never release (would strand funds).
        throw new BadRequestException('Payment sent but recording failed — our team will reconcile it. Please do not retry.')
      }

      // best-effort extras — never block or fail a completed purchase
      if (dto.referral_code) await this.processReferral(userId, lotteryId, dto.referral_code).catch(() => {})
      this.notificationService.notifyTicketPurchased(userId, lotteryTitle, lotteryId, ticketNumber, ticketPriceUSDT).catch(() => {})
      if (ticketNumber % 5 === 0 || ticketNumber === 1) {
        const { data: lot } = await this.supabase
          .from('lotteries').select('creator_id, total_collected').eq('id', lotteryId).single()
        if (lot)
          this.notificationService.notifyTicketSold(lot.creator_id, lotteryTitle, lotteryId, ticketNumber, Number(lot.total_collected) / 1_000_000).catch(() => {})
      }
      await this.supabase.rpc('award_points_for_ticket', { p_user_id: userId, p_lottery_id: lotteryId, p_points: 10 })

      return { ticket: { id: ticketId, ticket_number: ticketNumber }, tx_hash: txHash, lottery_wallet: lotteryWalletAddress }
    } catch (e) {
      // Pre-payment failure → free the reserved slot so the user can retry (nothing moved).
      // Post-payment failures (paid=true) are left intact for reconciliation.
      if (!paid) {
        try { await this.supabase.rpc('release_lottery_ticket', { p_ticket_id: ticketId }) } catch { /* best-effort */ }
      }
      throw e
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
