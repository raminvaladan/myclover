import { Injectable, Inject } from '@nestjs/common'
import { SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_ADMIN } from '../supabase/supabase.module'

export type NotificationType =
  | 'deposit'
  | 'withdrawal'
  | 'ticket_purchased'
  | 'lottery_won'
  | 'lottery_closed'
  | 'lottery_refunded'
  | 'lottery_ticket_sold'
  | 'new_follower'
  | 'subscription_activated'
  | 'subscription_expired'
  | 'comment_reply'
  | 'comment_posted'

interface NotifyPayload {
  userId: string
  type: NotificationType
  title: string
  body: string
  data?: Record<string, unknown>
}

@Injectable()
export class NotificationService {
  constructor(
    @Inject(SUPABASE_ADMIN) private readonly supabase: SupabaseClient,
  ) {}

  async send(payload: NotifyPayload): Promise<void> {
    const { error } = await this.supabase
      .from('notifications')
      .insert({
        user_id: payload.userId,
        type: payload.type,
        title: payload.title,
        body: payload.body,
        data: payload.data ?? {},
      })
    if (error) console.error('[NotificationService] insert error:', error.message)
  }

  async notifyDeposit(userId: string, amountUsdt: number, txHash: string) {
    await this.send({
      userId,
      type: 'deposit',
      title: '💰 Deposit Received',
      body: `${amountUsdt.toFixed(2)} USDT has been added to your wallet.`,
      data: { amount_usdt: amountUsdt, tx_hash: txHash },
    })
  }

  async notifyWithdrawal(userId: string, amountUsdt: number, toAddress: string, txHash: string) {
    await this.send({
      userId,
      type: 'withdrawal',
      title: '↑ Withdrawal Sent',
      body: `${amountUsdt.toFixed(2)} USDT sent to ${toAddress.slice(0, 8)}...${toAddress.slice(-6)}`,
      data: { amount_usdt: amountUsdt, to_address: toAddress, tx_hash: txHash },
    })
  }

  async notifyTicketPurchased(
    userId: string,
    lotteryTitle: string,
    lotteryId: string,
    ticketNumber: number,
    priceUsdt: number,
  ) {
    await this.send({
      userId,
      type: 'ticket_purchased',
      title: '🎫 Ticket Purchased',
      body: `Ticket #${ticketNumber} for "${lotteryTitle}" — ${priceUsdt.toFixed(2)} USDT`,
      data: { lottery_id: lotteryId, ticket_number: ticketNumber, price_usdt: priceUsdt },
    })
  }

  async notifyLotteryWon(
    userId: string,
    lotteryTitle: string,
    lotteryId: string,
    place: number,
    prizeUsdt: number,
  ) {
    await this.send({
      userId,
      type: 'lottery_won',
      title: '🏆 You Won!',
      body: `Congratulations! You placed #${place} in "${lotteryTitle}" and won ${prizeUsdt.toFixed(2)} USDT.`,
      data: { lottery_id: lotteryId, place, prize_usdt: prizeUsdt },
    })
  }

  async notifyLotteryClosed(userId: string, lotteryTitle: string, lotteryId: string) {
    await this.send({
      userId,
      type: 'lottery_closed',
      title: '🔒 Lottery Closed',
      body: `"${lotteryTitle}" has ended. Check the results!`,
      data: { lottery_id: lotteryId },
    })
  }

  async notifyLotteryRefunded(
    userId: string,
    lotteryTitle: string,
    lotteryId: string,
    refundUsdt: number,
  ) {
    await this.send({
      userId,
      type: 'lottery_refunded',
      title: '↩️ Lottery Refunded',
      body: `"${lotteryTitle}" did not reach its target. ${refundUsdt.toFixed(2)} USDT will be refunded.`,
      data: { lottery_id: lotteryId, refund_usdt: refundUsdt },
    })
  }

  async notifyTicketSold(
    creatorId: string,
    lotteryTitle: string,
    lotteryId: string,
    ticketsSold: number,
    totalCollectedUsdt: number,
  ) {
    await this.send({
      userId: creatorId,
      type: 'lottery_ticket_sold',
      title: '🎟️ New Ticket Sold',
      body: `Ticket #${ticketsSold} sold for "${lotteryTitle}". Total: ${totalCollectedUsdt.toFixed(2)} USDT`,
      data: { lottery_id: lotteryId, tickets_sold: ticketsSold, total_collected_usdt: totalCollectedUsdt },
    })
  }

  // notify همه شرکت‌کنندگان یه لاتاری (closed یا refunded)
  async notifyAllParticipants(
    lotteryId: string,
    type: Extract<NotificationType, 'lottery_closed' | 'lottery_refunded'>,
    title: string,
    body: string,
    data?: Record<string, unknown>,
  ) {
    const { data: tickets } = await this.supabase
      .from('lottery_tickets')
      .select('user_id')
      .eq('lottery_id', lotteryId)

    if (!tickets || tickets.length === 0) return

    const rows = tickets.map((t: { user_id: string }) => ({
      user_id: t.user_id,
      type,
      title,
      body,
      data: data ?? {},
    }))

    const { error } = await this.supabase.from('notifications').insert(rows)
    if (error) console.error('[NotificationService] bulk insert error:', error.message)
  }

  async markAllRead(userId: string) {
    await this.supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', userId)
      .eq('is_read', false)
  }

  async notifyCommentReply(
    parentUserId: string,
    replierUsername: string,
    lotteryTitle: string,
    lotteryId: string,
    commentId: string,
    replyBody: string,
  ) {
    const preview = replyBody.length > 60 ? replyBody.slice(0, 60) + '...' : replyBody
    await this.send({
      userId: parentUserId,
      type: 'comment_reply',
      title: '💬 New Reply',
      body: `@${replierUsername} replied to your comment: "${preview}"`,
      data: { lottery_id: lotteryId, comment_id: commentId },
    })
  }

  async notifyCommentPosted(
    creatorId: string,
    commenterUsername: string,
    lotteryTitle: string,
    lotteryId: string,
    commentId: string,
    commentBody: string,
  ) {
    const preview = commentBody.length > 60 ? commentBody.slice(0, 60) + '...' : commentBody
    await this.send({
      userId: creatorId,
      type: 'comment_posted',
      title: '🗨️ New Comment',
      body: `@${commenterUsername} commented on "${lotteryTitle}": "${preview}"`,
      data: { lottery_id: lotteryId, comment_id: commentId },
    })
  }
}
