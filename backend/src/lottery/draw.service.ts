import {
  Injectable, Inject, NotFoundException, BadRequestException, Logger, OnModuleInit,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'
import { NotificationService } from '../notification/notification.service'
import { QueueService } from '../queue/queue.service'
import { JobType, QueueJob } from '../queue/queue.types'
import { getActiveNetworkDbValue } from '../common/network'
import { AlertsService } from '../alerts/alerts.service'
import * as crypto from 'crypto'

const TRX_PER_TRANSFER = 5_000_000 // 5 TRX in sun

interface Participant {
  user_id: string
  ticket_id: string
  points: number
}

interface DrawResult {
  winners: { user_id: string; ticket_id: string; place: number; pool: 'merit' | 'random' }[]
  seed: string
  pool_a_hash: string
  pool_b_hash: string
}

function cryptoRandom(): number {
  const buf = crypto.randomBytes(4)
  return buf.readUInt32BE(0) / 0xFFFFFFFF
}

function weightedPick(participants: Participant[], used: Set<string>): Participant | null {
  const available = participants.filter(p => !used.has(p.user_id))
  if (available.length === 0) return null
  const totalPoints = available.reduce((s, p) => s + Math.max(p.points, 1), 0)
  let roll = cryptoRandom() * totalPoints
  for (const p of available) {
    roll -= Math.max(p.points, 1)
    if (roll <= 0) return p
  }
  return available[available.length - 1]
}

function randomPick(participants: Participant[], used: Set<string>): Participant | null {
  const available = participants.filter(p => !used.has(p.user_id))
  if (available.length === 0) return null
  return available[Math.floor(cryptoRandom() * available.length)]
}

function fairDraw(participants: Participant[], winnerCount: number): DrawResult {
  const seed = crypto.createHash('sha256')
    .update(participants.map(p => p.user_id).sort().join(',') + Date.now())
    .digest('hex')
  const poolAHash = crypto.createHash('sha256')
    .update(participants.map(p => `${p.user_id}:${p.points}`).sort().join(','))
    .digest('hex')
  const poolBHash = crypto.createHash('sha256')
    .update(participants.map(p => p.user_id).sort().join(','))
    .digest('hex')

  const winners: DrawResult['winners'] = []
  const usedUsers = new Set<string>()
  const meritWinners = Math.ceil(winnerCount / 2)
  const randomWinners = winnerCount - meritWinners

  for (let i = 0; i < meritWinners && winners.length < winnerCount; i++) {
    const w = weightedPick(participants, usedUsers)
    if (!w) break
    usedUsers.add(w.user_id)
    winners.push({ ...w, place: winners.length + 1, pool: 'merit' })
  }
  for (let i = 0; i < randomWinners && winners.length < winnerCount; i++) {
    const w = randomPick(participants, usedUsers)
    if (!w) break
    usedUsers.add(w.user_id)
    winners.push({ ...w, place: winners.length + 1, pool: 'random' })
  }
  while (winners.length < winnerCount) {
    const w = randomPick(participants, usedUsers)
    if (!w) break
    usedUsers.add(w.user_id)
    winners.push({ ...w, place: winners.length + 1, pool: 'random' })
  }

  return { winners, seed, pool_a_hash: poolAHash, pool_b_hash: poolBHash }
}

@Injectable()
export class DrawService implements OnModuleInit {
  private readonly logger = new Logger(DrawService.name)
  private readonly WALLET_SERVICE: string
  private readonly WALLET_KEY: string
  private readonly PLATFORM_FEE_WALLET_ID: string
  private readonly PLATFORM_FEE_WALLET_ADDRESS: string
  /** Lottery ids currently being drawn in THIS process — blocks a concurrent/duplicate
   *  draw of the same lottery (duplicate queue job, or a visibility-timeout re-read of a
   *  long draw). The worker is single-process, so an in-memory set is sufficient and
   *  removes any double-pay race. Durable cross-restart safety comes from the DB. */
  private readonly drawing = new Set<string>()

  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
    private readonly config: ConfigService,
    private readonly notificationService: NotificationService,
    private readonly queue: QueueService,
    private readonly alerts: AlertsService,
  ) {
    this.WALLET_SERVICE = this.config.get('WALLET_SERVICE_URL') || 'http://localhost:8080'
    this.WALLET_KEY = this.config.get('WALLET_INTERNAL_KEY') || this.config.get('INTERNAL_API_KEY') || 'lottery-internal-secret-2026'
    this.PLATFORM_FEE_WALLET_ID = this.config.get('PLATFORM_FEE_WALLET_ID') || ''
    this.PLATFORM_FEE_WALLET_ADDRESS = this.config.get('PLATFORM_FEE_WALLET_ADDRESS') || ''
    this.logger.log(`Platform wallet: ${this.PLATFORM_FEE_WALLET_ADDRESS}`)
  }

  onModuleInit(): void {
    // The queue worker runs draws asynchronously. A `draw_execute` job carries a
    // lottery_id; executeDraw is idempotent, so a retry (after a crash, or the visibility
    // timeout lapsing on a long draw) never re-draws or double-pays.
    this.queue.registerHandler(JobType.DRAW_EXECUTE, async (job: QueueJob) => {
      const lotteryId = job.lottery_id as string
      if (!lotteryId) throw new Error('draw_execute job missing lottery_id')
      // enqueueDraw already won the atomic claim before queuing this job, so the worker
      // must not re-claim (a fresh 'drawing' stamp would make it skip itself).
      await this.executeDraw(lotteryId, { alreadyClaimed: true })
    })
  }

  /**
   * Atomically claim a lottery for drawing and enqueue the draw job. Used by the scheduler
   * for expired AND crash-stuck (`drawing`) lotteries, so the work always survives a server
   * restart: pgmq is durable, so any enqueued job runs once the server is back. Only the
   * caller that wins the atomic claim enqueues (no duplicate jobs); an in-flight draw with
   * a recent stamp is not re-claimed until it goes stale. Returns whether a job was queued.
   */
  async enqueueDraw(lotteryId: string): Promise<boolean> {
    const { data: claimed, error } = await this.supabase
      .rpc('claim_lottery_for_draw', { p_lottery_id: lotteryId })
    if (error) {
      this.logger.error(`claim_lottery_for_draw(${lotteryId}) failed: ${error.message}`)
      return false
    }
    if (!claimed) return false // already drawing/queued recently, or not in a drawable state
    await this.queue.enqueue({ type: JobType.DRAW_EXECUTE, lottery_id: lotteryId })
    this.logger.log(`draw enqueued for lottery ${lotteryId}`)
    return true
  }

  private async walletPost(endpoint: string, body: object) {
    const res = await fetch(`${this.WALLET_SERVICE}/api/v1${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Key': this.WALLET_KEY },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const err = await res.text()
      throw new BadRequestException(`Wallet service: ${err}`)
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

  async executeDraw(lotteryId: string, opts: { alreadyClaimed?: boolean } = {}) {
    // Guard against a concurrent draw of the same lottery in this process (duplicate queue
    // job, or a visibility-timeout re-read of a long draw).
    if (this.drawing.has(lotteryId)) {
      this.logger.warn(`draw for ${lotteryId} already in progress — skipping duplicate`)
      return { lottery_id: lotteryId, skipped: 'already_in_progress' }
    }
    // Cross-process draw lock (R3): atomically claim active→drawing before running, so two
    // backend instances — or a manual creator/admin draw racing a queued one — can't both
    // draw the same lottery. The queue path already claimed in enqueueDraw (passes
    // alreadyClaimed); a manual draw claims here. claim_lottery_for_draw only succeeds for an
    // 'active' lottery or a STALE 'drawing' (crash recovery), so a fresh in-flight draw is
    // never double-run. With runDraw's DB-level idempotency this can never double-pay.
    if (!opts.alreadyClaimed) {
      const { data: claimed, error } = await this.supabase
        .rpc('claim_lottery_for_draw', { p_lottery_id: lotteryId })
      if (error) throw new BadRequestException(`Failed to claim draw: ${error.message}`)
      if (!claimed) {
        this.logger.warn(`draw for ${lotteryId} not claimed (already being drawn) — skipping`)
        return { lottery_id: lotteryId, skipped: 'already_being_drawn' }
      }
    }
    this.drawing.add(lotteryId)
    try {
      return await this.runDraw(lotteryId)
    } finally {
      this.drawing.delete(lotteryId)
    }
  }

  private async runDraw(lotteryId: string) {
    const { data: lottery, error } = await this.supabase
      .from('lotteries').select('*').eq('id', lotteryId).single()

    if (error || !lottery) throw new NotFoundException('Lottery not found')
    // Idempotent no-op if already finished — a late/duplicate job must not re-run or error.
    if (lottery.status === 'completed' || lottery.status === 'cancelled') {
      this.logger.log(`draw skipped — lottery ${lotteryId} already ${lottery.status}`)
      return { lottery_id: lotteryId, skipped: lottery.status }
    }
    if (!['active', 'drawing'].includes(lottery.status))
      throw new BadRequestException(`Lottery status is ${lottery.status} — nothing to draw`)
    if (!lottery.lottery_wallet_address || !lottery.lottery_wallet_id)
      throw new BadRequestException('Lottery wallet not configured')

    this.logger.log(`=== Starting draw: ${lottery.title} ===`)

    // Lock + stamp for recovery. Accept active→drawing (normal) and drawing→drawing
    // (queue/recovery re-entry). The fresh stamp keeps the scheduler from re-enqueuing
    // this draw until it goes stale.
    const { error: lockErr } = await this.supabase
      .from('lotteries')
      .update({ status: 'drawing', draw_enqueued_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', lotteryId).in('status', ['active', 'drawing'])
    if (lockErr) throw new BadRequestException('Failed to lock lottery — try again')

    const { data: tickets } = await this.supabase
      .from('lottery_tickets')
      .select('id, user_id, users!inner(points)')
      .eq('lottery_id', lotteryId)
      .eq('status', 'active') // never count reserved (unpaid/abandoned) tickets as participants

    const participants: Participant[] = (tickets ?? []).map((t: any) => ({
      user_id: t.user_id,
      ticket_id: t.id,
      points: t.users?.points ?? 0,
    }))

    // Idempotent draw: if winners were already drawn in a prior (crashed) attempt, REUSE
    // them — the seed and the winner set must never change between attempts. Only draw
    // fresh when none exist yet.
    const { data: priorWinners } = await this.supabase
      .from('lottery_winners')
      .select('user_id, ticket_id, place, prize_amount, prize_percent, draw_pool, draw_seed, tx_hash, paid_at, payout_attempted_at')
      .eq('lottery_id', lotteryId)
      .order('place', { ascending: true })

    if (participants.length === 0 && (!priorWinners || priorWinners.length === 0)) {
      // No participants and nothing drawn → nobody paid, cancel (no refunds). No-op return
      // (not a throw) so a queued job completes cleanly instead of retrying forever.
      await this.supabase.from('lotteries').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', lotteryId)
      this.logger.log(`Lottery ${lotteryId} cancelled — no participants`)
      return { lottery_id: lotteryId, status: 'cancelled', reason: 'no participants' }
    }

    let drawResult: DrawResult
    if (priorWinners && priorWinners.length > 0) {
      this.logger.log(`Resuming draw for ${lotteryId} — ${priorWinners.length} winner(s) already recorded`)
      drawResult = {
        winners: priorWinners.map((w: any) => ({
          user_id: w.user_id, ticket_id: w.ticket_id, place: w.place,
          pool: (w.draw_pool ?? 'random') as 'merit' | 'random',
        })),
        seed: priorWinners[0].draw_seed ?? '',
        pool_a_hash: '', pool_b_hash: '',
      }
    } else {
      // Fewer participants than configured winners → everyone wins (draw only that many).
      const wanted = Math.min(lottery.winner_count, participants.length)
      this.logger.log(`Participants: ${participants.length} | Winners configured: ${lottery.winner_count} | Drawing: ${wanted}`)
      drawResult = fairDraw(participants, wanted)
      this.logger.log(`Draw seed: ${drawResult.seed}`)
    }
    const effectiveWinnerCount = drawResult.winners.length

    const totalSun = lottery.total_collected
    const prizePoolSun = Math.floor(totalSun * lottery.winners_percent / 100)
    const platformFeeSun = Math.floor(totalSun * lottery.platform_fee_percent / 100)
    const creatorFeeSun = Math.floor(totalSun * lottery.creator_fee_percent / 100)

    this.logger.log(`Total: ${totalSun / 1e6} USDT | Prize: ${prizePoolSun / 1e6} | Platform: ${platformFeeSun / 1e6} | Creator: ${creatorFeeSun / 1e6}`)

    // Re-normalize the configured place percentages across the winners actually drawn, so
    // the FULL prize pool is paid out even when fewer participants than configured winners
    // showed up (keeps the relative split, no funds stranded).
    const cfgPercentFor = (place: number) =>
      (lottery.winners_config as any[]).find(c => c.place === place)?.percent ?? Math.floor(100 / effectiveWinnerCount)
    const percentSum = drawResult.winners.reduce((s, w) => s + cfgPercentFor(w.place), 0) || 1

    // Persist the drawn winners up-front (no tx yet) when drawing fresh, so the winner set
    // + seed are fixed before any payout (idempotent resume) and payout markers have a row
    // to land on. On a resume, priorWinners already hold these — don't overwrite.
    if (!priorWinners || priorWinners.length === 0) {
      for (const w of drawResult.winners) {
        const prizeSun = Math.floor(prizePoolSun * cfgPercentFor(w.place) / percentSum)
        const percent = Math.round(cfgPercentFor(w.place) / percentSum * 100)
        await this.supabase.from('lottery_winners').upsert({
          lottery_id: lotteryId, user_id: w.user_id, ticket_id: w.ticket_id,
          place: w.place, prize_amount: prizeSun, prize_percent: percent,
          draw_pool: w.pool, draw_seed: drawResult.seed,
        }, { onConflict: 'lottery_id,place' })
      }
    }

    // Resolve treasury wallets from the registry; fall back to env for back-compat.
    // Gas (TRX) is funded from the active `gas` wallet; platform fee (USDT) goes to
    // the active `platform_fee` wallet once one is generated (Phase 2).
    const gasWallet = await this.getActiveWallet('gas')
    const feeWallet = await this.getActiveWallet('platform_fee')
    const gasWalletId = gasWallet?.wallet_id || this.PLATFORM_FEE_WALLET_ID
    const gasWalletAddress = gasWallet?.address || this.PLATFORM_FEE_WALLET_ADDRESS
    const feeWalletId = feeWallet?.wallet_id || this.PLATFORM_FEE_WALLET_ID
    const feeWalletAddress = feeWallet?.address || this.PLATFORM_FEE_WALLET_ADDRESS
    this.logger.log(`Treasury → gas: ${gasWalletAddress} | fee: ${feeWalletAddress}`)

    // TRX کارمزد
    const totalTransfers = drawResult.winners.length + 2
    const trxNeeded = TRX_PER_TRANSFER * totalTransfers
    try {
      await this.walletPost('/transfer/trx', {
        from_wallet_id: gasWalletId,
        from_wallet_address: gasWalletAddress,
        to_address: lottery.lottery_wallet_address,
        amount_sun: trxNeeded,
      })
      this.logger.log('TRX fee transfer ✓')
      await new Promise(r => setTimeout(r, 3000))
    } catch (e) {
      this.logger.error(`TRX fee transfer failed: ${e}`)
      await this.supabase.from('lotteries').update({ status: 'active' }).eq('id', lotteryId)
      throw new BadRequestException(`Cannot fund lottery wallet with TRX: ${e}`)
    }

    const getTRXBalance = async (address: string): Promise<number> => {
      try {
        const r = await fetch(
          `${this.WALLET_SERVICE}/api/v1/wallets/address/${address}/balance`,
          { headers: { 'X-Internal-Key': this.WALLET_KEY } }
        )
        if (!r.ok) return 0
        const d = await r.json()
        return d.trx_balance ?? 0
      } catch { return 0 }
    }

    const payRecipient = async (opts: {
      userId: string; walletId: string; walletAddress: string
      prizeSun: number; txType: 'prize' | 'creator_fee' | 'platform_fee'
      note: string; lotteryId: string; lotteryWalletId: string; lotteryWalletAddress: string
      winnerPlace?: number; winnerPool?: string; winnerPercent?: number
      ticketId?: string; drawSeed?: string
    }) => {
      // ── Idempotency gate (Phase 3b) — never pay the same thing twice on a retry ──
      if (opts.txType === 'prize' && opts.winnerPlace != null) {
        const { data: ex } = await this.supabase
          .from('lottery_winners').select('tx_hash, payout_attempted_at')
          .eq('lottery_id', opts.lotteryId).eq('place', opts.winnerPlace).maybeSingle()
        if (ex?.tx_hash) return { status: 'already_paid', tx_hash: ex.tx_hash }
        if (ex?.payout_attempted_at) {
          // A prior attempt may have sent the transfer but not recorded the hash (crash in
          // the gap). NEVER re-send blindly — leave it as a pending claim for manual
          // reconcile. Guarantees at-most-once on-chain prize transfer.
          this.logger.error(`Winner #${opts.winnerPlace} payout attempted but unconfirmed — NOT re-paying; needs reconcile`)
          const { data: wr } = await this.supabase.from('lottery_winners')
            .select('id').eq('lottery_id', opts.lotteryId).eq('place', opts.winnerPlace).maybeSingle()
          await this.supabase.from('prize_claims').upsert({
            lottery_id: opts.lotteryId, user_id: opts.userId,
            winner_id: wr?.id, prize_amount: opts.prizeSun, status: 'pending',
          }, { onConflict: 'lottery_id,user_id' })
          return { status: 'needs_reconcile' }
        }
      } else if (opts.txType !== 'prize') {
        // Fees: skip if a matching tx is already recorded for this lottery.
        const { data: feeTx } = await this.supabase
          .from('transactions').select('tx_hash')
          .eq('lottery_id', opts.lotteryId).eq('type', opts.txType).maybeSingle()
        if (feeTx) return { status: 'already_paid', tx_hash: feeTx.tx_hash }
      }

      const MIN_TRX = 3
      const trxBalance = await getTRXBalance(opts.walletAddress)

      if (trxBalance < MIN_TRX && opts.txType === 'prize') {
        this.logger.log(`${opts.note} — insufficient TRX (${trxBalance}), creating pending claim`)
        const { data: winnerRec } = await this.supabase.from('lottery_winners').upsert({
          lottery_id: opts.lotteryId, user_id: opts.userId, ticket_id: opts.ticketId,
          place: opts.winnerPlace, prize_amount: opts.prizeSun, prize_percent: opts.winnerPercent,
          draw_pool: opts.winnerPool, draw_seed: opts.drawSeed,
        }, { onConflict: 'lottery_id,place' }).select().single()
        await this.supabase.from('prize_claims').upsert({
          lottery_id: opts.lotteryId, user_id: opts.userId,
          winner_id: winnerRec?.id, prize_amount: opts.prizeSun, status: 'pending',
        }, { onConflict: 'lottery_id,user_id' })
        return { status: 'pending_claim', reason: `Need ${MIN_TRX} TRX (have ${trxBalance.toFixed(2)})` }
      }

      const trxBefore = trxBalance

      // Mark the prize as "payout attempted" BEFORE transferring, so a crash in the gap
      // between the transfer and recording its hash is detected on retry (→ reconcile,
      // never a blind re-pay).
      if (opts.txType === 'prize' && opts.winnerPlace != null) {
        await this.supabase.from('lottery_winners')
          .update({ payout_attempted_at: new Date().toISOString() })
          .eq('lottery_id', opts.lotteryId).eq('place', opts.winnerPlace)
      }

      const transfer = await this.walletPost('/transfer/usdt', {
        from_wallet_id: opts.lotteryWalletId,
        from_wallet_address: opts.lotteryWalletAddress,
        to_address: opts.walletAddress,
        amount_usdt: opts.prizeSun / 1e6,
      })

      if (opts.txType === 'prize') {
        await this.supabase.from('lottery_winners').upsert({
          lottery_id: opts.lotteryId, user_id: opts.userId, ticket_id: opts.ticketId,
          place: opts.winnerPlace, prize_amount: opts.prizeSun, prize_percent: opts.winnerPercent,
          tx_hash: transfer.tx_hash, paid_at: new Date().toISOString(),
          draw_pool: opts.winnerPool, draw_seed: opts.drawSeed,
        }, { onConflict: 'lottery_id,place' })
      }

      const network = await getActiveNetworkDbValue(this.supabase)
      await this.supabase.from('transactions').insert({
        user_id: opts.userId, wallet_id: opts.walletId,
        type: opts.txType, status: 'completed', amount: opts.prizeSun,
        currency: 'USDT', network,
        from_address: opts.lotteryWalletAddress, to_address: opts.walletAddress,
        tx_hash: transfer.tx_hash, lottery_id: opts.lotteryId, note: opts.note,
        confirmed_at: new Date().toISOString(),
      })

      await new Promise(r => setTimeout(r, 2000))
      const trxAfter = await getTRXBalance(opts.walletAddress)
      const trxFee = trxBefore - trxAfter
      if (trxFee > 0.01 && trxFee < 50) {
        await this.supabase.from('transactions').insert({
          user_id: opts.userId, wallet_id: opts.walletId,
          type: 'network_fee', status: 'completed',
          amount: Math.round(trxFee * 1_000_000), currency: 'TRX', network,
          from_address: opts.walletAddress, to_address: 'network',
          tx_hash: transfer.tx_hash, lottery_id: opts.lotteryId,
          note: `⚡ Network fee: ${trxFee.toFixed(4)} TRX — for ${opts.txType} transfer`,
          confirmed_at: new Date().toISOString(),
        })
      }

      return { status: 'paid', tx_hash: transfer.tx_hash, trx_fee: trxFee }
    }

    // ── پرداخت به برندگان (idempotent — already-paid places are skipped) ──────
    const winnerResults: any[] = []
    const winnerUserIds = new Set<string>()

    // Helper: a winner whose payout could not be completed (no wallet, wallet
    // service error, on-chain failure, …) must NEVER be lost. Persist the winner
    // record and a pending prize_claim so the prize stays attributed and can be
    // retried/claimed later — instead of being silently dropped with the funds
    // stranded in the lottery wallet.
    const recordUnpaidWinner = async (
      winner: { user_id: string; ticket_id: string; place: number; pool: 'merit' | 'random' },
      prizeSun: number, percent: number, reason: string,
    ) => {
      try {
        const { data: wRow } = await this.supabase.from('lottery_winners').upsert({
          lottery_id: lotteryId, user_id: winner.user_id, ticket_id: winner.ticket_id,
          place: winner.place, prize_amount: prizeSun, prize_percent: percent,
          draw_pool: winner.pool, draw_seed: drawResult.seed,
        }, { onConflict: 'lottery_id,place' }).select('id').single()
        await this.supabase.from('prize_claims').upsert({
          lottery_id: lotteryId, user_id: winner.user_id,
          winner_id: wRow?.id, prize_amount: prizeSun, status: 'pending',
        }, { onConflict: 'lottery_id,user_id' })
        this.logger.warn(`Winner #${winner.place} recorded as PENDING claim (${prizeSun / 1e6} USDT) — ${reason}`)
        // Surface to the admin immediately (coalesced per lottery): a prize is owed but
        // not yet sent — usually low gas or a wallet-service hiccup, needing a retry.
        await this.alerts.raise({
          level: 'warn', category: 'payout',
          title: 'Prize payout could not complete',
          detail: `A winner in "${lottery.title}" could not be paid (${reason}). Recorded as a pending claim — check gas / the wallet service, then retry the payout.`,
          data: { lottery_id: lotteryId, place: winner.place, prize_sun: prizeSun, reason },
          dedupKey: `payout_failed_${lotteryId}`, source: 'draw',
        })
      } catch (e) {
        this.logger.error(`Could not record pending winner #${winner.place}: ${e}`)
        // Worse: the payout failed AND we could not even persist the pending claim.
        await this.alerts.raise({
          level: 'crit', category: 'payout',
          title: 'Prize could not be paid or recorded',
          detail: `A winner in "${lottery.title}" (#${winner.place}, ${prizeSun / 1e6} USDT) failed to pay and the pending-claim write also failed (${e}). Investigate so the prize is not lost.`,
          data: { lottery_id: lotteryId, place: winner.place, prize_sun: prizeSun },
          dedupKey: `payout_unrecorded_${lotteryId}_${winner.place}`, source: 'draw',
        })
      }
    }

    for (const winner of drawResult.winners) {
      const cfgPercent = cfgPercentFor(winner.place)
      const percent = Math.round(cfgPercent / percentSum * 100) // effective % of the prize pool
      const prizeSun = Math.floor(prizePoolSun * cfgPercent / percentSum)

      // A drawn winner is final regardless of whether the payout succeeds.
      winnerUserIds.add(winner.user_id)

      const { data: winnerWallet } = await this.supabase
        .from('wallets').select('id, deposit_address')
        .eq('user_id', winner.user_id).eq('is_active', true).single()

      if (!winnerWallet) {
        this.logger.warn(`No active wallet for winner ${winner.user_id} (#${winner.place})`)
        await recordUnpaidWinner(winner, prizeSun, percent, 'no active wallet')
        winnerResults.push({ place: winner.place, pool: winner.pool, prize_usdt: prizeSun / 1e6, status: 'pending_claim', reason: 'no active wallet' })
        continue
      }

      try {
        const result = await payRecipient({
          userId: winner.user_id, walletId: winnerWallet.id, walletAddress: winnerWallet.deposit_address,
          prizeSun, txType: 'prize',
          note: `🏆 Prize #${winner.place} (${percent}%) — ${lottery.title}`,
          lotteryId, lotteryWalletId: lottery.lottery_wallet_id,
          lotteryWalletAddress: lottery.lottery_wallet_address,
          winnerPlace: winner.place, winnerPool: winner.pool,
          winnerPercent: percent, ticketId: winner.ticket_id, drawSeed: drawResult.seed,
        })

        if (result.status === 'paid') {
          await this.supabase.rpc('award_points_for_ticket', {
            p_user_id: winner.user_id, p_lottery_id: lotteryId,
            p_points: 100 * (lottery.winner_count - winner.place + 1),
          })

          // ── Notification: برنده شدی ─────────────────────────────────────
          this.notificationService.notifyLotteryWon(
            winner.user_id, lottery.title, lotteryId, winner.place, prizeSun / 1e6,
          ).catch(() => {})
          // ──────────────────────────────────────────────────────────────────
        }

        this.logger.log(`Winner #${winner.place}: ${result.status} — ${prizeSun / 1e6} USDT`)
        winnerResults.push({ place: winner.place, pool: winner.pool, prize_usdt: prizeSun / 1e6, ...result })
      } catch (e) {
        // Payout threw (wallet service down, on-chain revert, timeout, …).
        // Keep the winner + create a pending claim so nothing is lost.
        this.logger.error(`Failed to pay winner #${winner.place}: ${e}`)
        await recordUnpaidWinner(winner, prizeSun, percent, String(e))
        winnerResults.push({ place: winner.place, pool: winner.pool, prize_usdt: prizeSun / 1e6, status: 'pending_claim', reason: String(e) })
      }
    }

    // ── platform fee ─────────────────────────────────────────────────────────
    try {
      const { data: pfWallet } = await this.supabase.from('wallets')
        .select('id').eq('deposit_address', feeWalletAddress).single()
      await payRecipient({
        userId: '00000000-0000-0000-0000-000000000001',
        walletId: pfWallet?.id ?? feeWalletId,
        walletAddress: feeWalletAddress,
        prizeSun: platformFeeSun, txType: 'platform_fee',
        note: `Platform fee (${lottery.platform_fee_percent}%) — ${lottery.title}`,
        lotteryId, lotteryWalletId: lottery.lottery_wallet_id,
        lotteryWalletAddress: lottery.lottery_wallet_address,
      })
      this.logger.log(`Platform fee: ${platformFeeSun / 1e6} USDT ✓`)
    } catch (e) { this.logger.error(`Platform fee failed: ${e}`) }

    // ── creator fee ──────────────────────────────────────────────────────────
    try {
      const { data: cw } = await this.supabase.from('wallets')
        .select('id, deposit_address').eq('user_id', lottery.creator_id).eq('is_active', true).single()
      if (cw) {
        await payRecipient({
          userId: lottery.creator_id, walletId: cw.id, walletAddress: cw.deposit_address,
          prizeSun: creatorFeeSun, txType: 'creator_fee',
          note: `Creator fee (${lottery.creator_fee_percent}%) — ${lottery.title}`,
          lotteryId, lotteryWalletId: lottery.lottery_wallet_id,
          lotteryWalletAddress: lottery.lottery_wallet_address,
        })
        this.logger.log(`Creator fee: ${creatorFeeSun / 1e6} USDT ✓`)

        // ── Notification: درآمد سازنده ──────────────────────────────────────
        this.notificationService.notifyCreatorEarnings(
          lottery.creator_id, lottery.title, lotteryId, creatorFeeSun / 1e6,
        ).catch(() => {})
        // ──────────────────────────────────────────────────────────────────
      }
    } catch (e) { this.logger.error(`Creator fee failed: ${e}`) }

    // ── lottery completed ────────────────────────────────────────────────────
    await this.supabase.from('lotteries').update({
      status: 'completed',
      drawn_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', lotteryId)

    // ── Notifications: lottery closed (همه شرکت‌کنندگان غیر از برنده‌ها) ────
    const { data: allTickets } = await this.supabase
      .from('lottery_tickets').select('user_id').eq('lottery_id', lotteryId)

    if (allTickets) {
      const nonWinners = allTickets
        .map((t: { user_id: string }) => t.user_id)
        .filter(uid => !winnerUserIds.has(uid))

      const closedRows = nonWinners.map(uid => ({
        user_id: uid,
        type: 'lottery_closed' as const,
        title: '🔒 Lottery Closed',
        body: `"${lottery.title}" has ended. Unfortunately you didn't win this time. Better luck next time!`,
        data: { lottery_id: lotteryId },
      }))

      if (closedRows.length > 0) {
        await this.supabase.from('notifications').insert(closedRows)
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    this.logger.log(`=== Lottery ${lotteryId} COMPLETED ===`)

    return {
      lottery_id: lotteryId,
      title: lottery.title,
      draw_seed: drawResult.seed,
      pool_a_hash: drawResult.pool_a_hash,
      pool_b_hash: drawResult.pool_b_hash,
      total_participants: participants.length,
      winners: winnerResults,
      totals: {
        collected_usdt: totalSun / 1e6,
        prize_pool_usdt: prizePoolSun / 1e6,
        platform_fee_usdt: platformFeeSun / 1e6,
        creator_fee_usdt: creatorFeeSun / 1e6,
      },
    }
  }
}
