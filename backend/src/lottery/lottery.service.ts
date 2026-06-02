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
    const { data: lottery, error: lErr } = await this.supabase
      .from('lotteries').select('*').eq('id', lotteryId).eq('status', 'active').single()
    if (lErr || !lottery) throw new NotFoundException('Lottery not found or not active')
    if (lottery.creator_id === userId) throw new ForbiddenException('You cannot buy tickets for your own lottery')

    const { data: existingTicket } = await this.supabase
      .from('lottery_tickets').select('id').eq('lottery_id', lotteryId).eq('user_id', userId).maybeSingle()
    if (existingTicket) throw new BadRequestException('You have already purchased a ticket for this lottery')
    if (lottery.ends_at && new Date(lottery.ends_at) < new Date()) throw new BadRequestException('Lottery has ended')
    if (lottery.max_tickets && lottery.tickets_sold >= lottery.max_tickets) throw new BadRequestException('Lottery is sold out')
    if (!lottery.lottery_wallet_address) throw new BadRequestException('Lottery wallet not set up yet. Please try again shortly.')

    const { data: userWallet } = await this.supabase
      .from('wallets').select('id, deposit_address').eq('user_id', userId).eq('is_active', true).single()
    if (!userWallet) throw new BadRequestException('User wallet not found')

    const ticketPriceUSDT = lottery.ticket_price / 1_000_000
    const balanceCheck = await this.walletCall('/transfer/check-balance', {
      wallet_address: userWallet.deposit_address, required_usdt: ticketPriceUSDT,
    })
    const balanceBeforePurchase = Math.round(balanceCheck.usdt_balance * 1_000_000)
    if (!balanceCheck.has_enough_usdt)
      throw new BadRequestException(`Insufficient USDT: you have ${balanceCheck.usdt_balance.toFixed(2)}, need ${ticketPriceUSDT.toFixed(2)} USDT`)

    const PLATFORM_FEE_WALLET_ID = process.env.PLATFORM_FEE_WALLET_ID || ''
    const PLATFORM_FEE_WALLET_ADDRESS = process.env.PLATFORM_FEE_WALLET_ADDRESS || ''
    if (PLATFORM_FEE_WALLET_ID && balanceCheck.trx_balance < 10) {
      try {
        await this.walletCall('/transfer/trx', {
          from_wallet_id: PLATFORM_FEE_WALLET_ID,
          from_wallet_address: PLATFORM_FEE_WALLET_ADDRESS,
          to_address: userWallet.deposit_address,
          amount_sun: 3_000_000,
        })
        await new Promise(r => setTimeout(r, 2000))
      } catch (e) { console.warn('Failed to send TRX fee:', e) }
    }

    const transfer = await this.walletCall('/transfer/usdt', {
      from_wallet_id: userWallet.id,
      from_wallet_address: userWallet.deposit_address,
      to_address: lottery.lottery_wallet_address,
      amount_usdt: ticketPriceUSDT,
    })

    const ticketNumber = lottery.tickets_sold + 1
    const { data: tx, error: txErr } = await this.supabase
      .from('transactions')
      .insert({
        user_id: userId, wallet_id: userWallet.id, type: 'ticket_purchase', status: 'completed',
        amount: lottery.ticket_price, fee: 0, currency: 'USDT', network: 'tron_nile',
        from_address: userWallet.deposit_address, to_address: lottery.lottery_wallet_address,
        tx_hash: transfer.tx_hash, lottery_id: lotteryId,
        note: `Ticket #${ticketNumber} — ${lottery.title}`,
        metadata: { lottery_id: lotteryId, ticket_number: ticketNumber },
        balance_before: balanceBeforePurchase,
        balance_after: balanceBeforePurchase - lottery.ticket_price,
        confirmed_at: new Date().toISOString(),
      }).select().single()
    if (txErr) throw new BadRequestException(txErr.message)

    const { data: ticket, error: tickErr } = await this.supabase
      .from('lottery_tickets')
      .insert({ lottery_id: lotteryId, user_id: userId, transaction_id: tx.id, ticket_number: ticketNumber, referral_entries: 1 })
      .select().single()
    if (tickErr) throw new BadRequestException(tickErr.message)

    await this.supabase.from('transactions').update({ ticket_id: ticket.id }).eq('id', tx.id)

    const newTotal = lottery.total_collected + lottery.ticket_price
    await this.supabase.from('lotteries')
      .update({ tickets_sold: ticketNumber, total_collected: newTotal, updated_at: new Date().toISOString() })
      .eq('id', lotteryId)

    if (dto.referral_code) await this.processReferral(userId, lotteryId, dto.referral_code)

    this.notificationService.notifyTicketPurchased(userId, lottery.title, lotteryId, ticketNumber, ticketPriceUSDT).catch(() => {})
    if (ticketNumber % 5 === 0 || ticketNumber === 1)
      this.notificationService.notifyTicketSold(lottery.creator_id, lottery.title, lotteryId, ticketNumber, newTotal / 1_000_000).catch(() => {})

    await this.supabase.rpc('award_points_for_ticket', { p_user_id: userId, p_lottery_id: lotteryId, p_points: 10 })
    return { ticket, transaction: tx, tx_hash: transfer.tx_hash, lottery_wallet: lottery.lottery_wallet_address }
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
      .eq('type', 'time_based').order('created_at', { ascending: false }).range(offset, offset + limit - 1)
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
    await this.supabase.from('lotteries').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', lotteryId)
    if (lottery.status === 'active') await this.refundTickets(lotteryId, lottery.title)
    return { message: 'Lottery cancelled' }
  }

  async triggerDraw(lotteryId: string) {
    const { data: lottery } = await this.supabase.from('lotteries').select('*').eq('id', lotteryId).single()
    if (!lottery || lottery.status !== 'active') return
    await this.supabase.from('lotteries').update({ status: 'drawing', updated_at: new Date().toISOString() }).eq('id', lotteryId)
    const { data: tickets } = await this.supabase.from('lottery_tickets').select('id, user_id, referral_entries').eq('lottery_id', lotteryId)
    if (!tickets || tickets.length === 0) {
      await this.supabase.from('lotteries').update({ status: 'refunded', updated_at: new Date().toISOString() }).eq('id', lotteryId)
      return
    }
    const pool: { id: string; user_id: string }[] = []
    for (const t of tickets) for (let i = 0; i < t.referral_entries; i++) pool.push({ id: t.id, user_id: t.user_id })
    const winners: { ticket_id: string; user_id: string; place: number }[] = []
    const usedUsers = new Set<string>()
    for (const entry of [...pool].sort(() => Math.random() - 0.5)) {
      if (winners.length >= lottery.winner_count) break
      if (usedUsers.has(entry.user_id)) continue
      winners.push({ ticket_id: entry.id, user_id: entry.user_id, place: winners.length + 1 })
      usedUsers.add(entry.user_id)
    }
    const prizePool = Math.floor(lottery.total_collected * (lottery.winners_percent / 100))
    for (const winner of winners) {
      const config = lottery.winners_config.find((c: { place: number }) => c.place === winner.place)
      const percent = config?.percent ?? Math.floor(100 / lottery.winner_count)
      await this.supabase.from('lottery_winners').insert({
        lottery_id: lotteryId, user_id: winner.user_id, ticket_id: winner.ticket_id,
        place: winner.place, prize_amount: Math.floor(prizePool * (percent / 100)), prize_percent: percent,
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

  private async refundTickets(lotteryId: string, lotteryTitle?: string) {
    const { data: lottery } = await this.supabase.from('lotteries')
      .select('ticket_price, title, lottery_wallet_address, lottery_wallet_id').eq('id', lotteryId).single()
    if (!lottery) return
    const title = lotteryTitle ?? lottery.title
    const { data: tickets } = await this.supabase.from('lottery_tickets').select('id, user_id, transaction_id').eq('lottery_id', lotteryId)
    if (!tickets || tickets.length === 0) {
      await this.supabase.from('lotteries').update({ status: 'refunded', updated_at: new Date().toISOString() }).eq('id', lotteryId)
      return
    }
    const refundAmountUsdt = lottery.ticket_price / 1_000_000
    const PLATFORM_FEE_WALLET_ID = process.env.PLATFORM_FEE_WALLET_ID || ''
    const PLATFORM_FEE_WALLET_ADDRESS = process.env.PLATFORM_FEE_WALLET_ADDRESS || ''
    if (PLATFORM_FEE_WALLET_ID && lottery.lottery_wallet_address) {
      try {
        await this.walletCall('/transfer/trx', {
          from_wallet_id: PLATFORM_FEE_WALLET_ID, from_wallet_address: PLATFORM_FEE_WALLET_ADDRESS,
          to_address: lottery.lottery_wallet_address, amount_sun: tickets.length * 3_000_000,
        })
        await new Promise(r => setTimeout(r, 3000))
      } catch (e) { this.logger.error(`Failed to fund lottery wallet with TRX: ${e}`) }
    }
    for (const t of tickets) {
      const { data: existing } = await this.supabase.from('refund_claims').select('id, status')
        .eq('lottery_id', lotteryId).eq('user_id', t.user_id).maybeSingle()
      if (existing?.status === 'completed') continue
      const { data: userWallet } = await this.supabase.from('wallets').select('id, deposit_address')
        .eq('user_id', t.user_id).eq('is_active', true).single()
      if (!userWallet) continue
      let hasTrx = false
      try {
        const balRes = await fetch(`${this.WALLET_SERVICE}/api/v1/wallets/address/${userWallet.deposit_address}/balance`,
          { headers: { 'X-Internal-Key': this.WALLET_KEY } })
        if (balRes.ok) { const bal = await balRes.json(); hasTrx = (bal.trx_balance ?? 0) >= 10 }
      } catch {}
      if (!hasTrx) {
        if (!existing) await this.supabase.from('refund_claims').insert({
          lottery_id: lotteryId, user_id: t.user_id, ticket_id: t.id,
          refund_amount: lottery.ticket_price, status: 'pending',
          failure_reason: 'Insufficient TRX for network fee.',
        })
        this.notificationService.send({
          userId: t.user_id, type: 'lottery_refunded',
          title: '↩️ Refund Pending — Action Required',
          body: `"${title}" refund needs TRX for fees. Add TRX and claim your ${refundAmountUsdt.toFixed(2)} USDT.`,
          data: { lottery_id: lotteryId, refund_amount_usdt: refundAmountUsdt, needs_trx: true },
        }).catch(() => {})
        continue
      }
      try {
        const transfer = await this.walletCall('/transfer/usdt', {
          from_wallet_id: lottery.lottery_wallet_id, from_wallet_address: lottery.lottery_wallet_address,
          to_address: userWallet.deposit_address, amount_usdt: refundAmountUsdt,
        })
        if (t.transaction_id) await this.supabase.from('transactions')
          .update({ status: 'refunded', refunded_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('id', t.transaction_id)
        await this.supabase.from('transactions').insert({
          user_id: t.user_id, wallet_id: userWallet.id, type: 'refund', status: 'completed',
          amount: lottery.ticket_price, currency: 'USDT', network: 'tron_nile',
          from_address: lottery.lottery_wallet_address, to_address: userWallet.deposit_address,
          tx_hash: transfer.tx_hash, lottery_id: lotteryId, note: `↩️ Refund — ${title}`,
          confirmed_at: new Date().toISOString(),
        })
        await this.supabase.from('refund_claims').upsert({
          lottery_id: lotteryId, user_id: t.user_id, ticket_id: t.id,
          refund_amount: lottery.ticket_price, status: 'completed',
          tx_hash: transfer.tx_hash, completed_at: new Date().toISOString(),
        }, { onConflict: 'lottery_id,user_id' })
        this.notificationService.notifyLotteryRefunded(t.user_id, title, lotteryId, refundAmountUsdt).catch(() => {})
      } catch (err) {
        this.logger.error(`Refund failed for user ${t.user_id}:`, err)
        await this.supabase.from('refund_claims').upsert({
          lottery_id: lotteryId, user_id: t.user_id, ticket_id: t.id,
          refund_amount: lottery.ticket_price, status: 'failed', failure_reason: String(err),
        }, { onConflict: 'lottery_id,user_id' })
      }
    }
    await this.supabase.from('lotteries').update({ status: 'refunded', updated_at: new Date().toISOString() }).eq('id', lotteryId)
  }
}
