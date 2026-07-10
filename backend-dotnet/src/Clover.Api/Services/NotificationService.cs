using System.Globalization;
using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>NotificationService</c> — writes rows to <c>notifications</c>. Only the two
/// members the ported modules need in Phase 1 are implemented: <see cref="SendAsync"/> (used by
/// follow → "new_follower") and <see cref="MarkAllReadAsync"/> (used by the controller). The many
/// typed <c>notify*</c> helpers in NestJS are called from not-yet-ported modules (wallet/lottery/
/// subscription/draw) and are added as those modules land.
/// </summary>
public sealed class NotificationService(Db db)
{
    /// <summary>Payload mirroring the NestJS <c>NotifyPayload</c> (data defaults to <c>{}</c>).</summary>
    public sealed record Payload(string UserId, string Type, string Title, string Body, string? DataJson = null);

    /// <summary>
    /// Insert one notification. Best-effort like NestJS: DB errors are swallowed (logged) rather
    /// than thrown, so a failed notification never breaks the originating action (e.g. a follow).
    /// </summary>
    public async Task SendAsync(Payload p, CancellationToken ct = default)
    {
        try
        {
            // The connection open MUST be inside the try: a notification is best-effort and must NEVER
            // surface to the caller — otherwise a failed `db.OpenAsync` (pool exhaustion, a cancelled
            // request token) thrown from an awaited notify() would jump a caller's payout try/catch and
            // misclassify an already-paid draw winner / creator fee as a failure. NestJS fires these
            // detached (`.catch(() => {})`); this is the C# equivalent.
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into notifications (user_id, type, title, body, data)
                values (@UserId::uuid, @Type::notification_type, @Title, @Body, @Data::jsonb)
                """,
                new { p.UserId, p.Type, p.Title, p.Body, Data = p.DataJson ?? "{}" },
                cancellationToken: ct));
        }
        catch (Exception)
        {
            // NestJS logs and continues; never surface a notification failure to the caller.
        }
    }

    // 60-char preview used by the comment notifications (mirrors NestJS: >60 → slice(0,60)+'...').
    private static string Preview(string body) => body.Length > 60 ? body[..60] + "..." : body;

    /// <summary>Port of NestJS <c>notifyCommentPosted</c> — creator gets "🗨️ New Comment".</summary>
    public Task NotifyCommentPostedAsync(string creatorId, string commenterUsername, string lotteryTitle,
        string lotteryId, string commentId, string commentBody, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: creatorId,
            Type: "comment_posted",
            Title: "🗨️ New Comment",
            Body: $"@{commenterUsername} commented on \"{lotteryTitle}\": \"{Preview(commentBody)}\"",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId, comment_id = commentId })), ct);

    /// <summary>Port of NestJS <c>notifyCommentReply</c> — parent author gets "💬 New Reply" (lottery title unused, per source).</summary>
    public Task NotifyCommentReplyAsync(string parentUserId, string replierUsername, string lotteryId,
        string commentId, string replyBody, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: parentUserId,
            Type: "comment_reply",
            Title: "💬 New Reply",
            Body: $"@{replierUsername} replied to your comment: \"{Preview(replyBody)}\"",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId, comment_id = commentId })), ct);

    private static string F2(double n) => n.ToString("F2", CultureInfo.InvariantCulture);

    /// <summary>
    /// Buyer gets "🎫 Ticket Purchased". Native-coin-only: <paramref name="symbol"/> is the chain's
    /// native coin (TRX on TRON), never a token — the amount is already in that coin.
    /// NOTE: currently unused. The `ticket_purchase` transaction row triggers this notification in the
    /// DB (notify_on_transaction), so calling this too would double-notify. Kept for parity + future use.
    /// </summary>
    public Task NotifyTicketPurchasedAsync(string userId, string lotteryTitle, string lotteryId,
        int ticketNumber, double price, string symbol, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "ticket_purchased",
            Title: "🎫 Ticket Purchased",
            Body: $"Ticket #{ticketNumber} for \"{lotteryTitle}\" — {F2(price)} {symbol}",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId, ticket_number = ticketNumber, price, symbol })), ct);

    /// <summary>
    /// Winner gets "🏆 You Won!". The prize settles in the lottery's native coin and pays DIRECT from the
    /// lottery wallet, so a small network fee is withheld from the amount sent (Phase 3). The body states
    /// the gross prize won AND the net amount received, making clear the shortfall is the blockchain
    /// network fee — not a platform cut. <paramref name="netAmount"/> is the amount actually sent on-chain.
    /// </summary>
    public Task NotifyLotteryWonAsync(string userId, string lotteryTitle, string lotteryId,
        int place, double prizeAmount, string symbol, double netAmount, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "lottery_won",
            Title: "🏆 You Won!",
            Body: $"Congratulations! You placed #{place} in \"{lotteryTitle}\" and won {F2(prizeAmount)} {symbol}. "
                + $"After the blockchain network fee, {F2(netAmount)} {symbol} was sent to your wallet.",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId, place, prize_usdt = prizeAmount, net_amount = netAmount, symbol })), ct);

    /// <summary>Creator gets "🎟️ New Ticket Sold". Totals settle in the lottery's native coin.</summary>
    public Task NotifyTicketSoldAsync(string creatorId, string lotteryTitle, string lotteryId,
        int ticketsSold, double totalCollected, string symbol, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: creatorId,
            Type: "lottery_ticket_sold",
            Title: "🎟️ New Ticket Sold",
            Body: $"Ticket #{ticketsSold} sold for \"{lotteryTitle}\". Total: {F2(totalCollected)} {symbol}",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId, tickets_sold = ticketsSold, total_collected = totalCollected, symbol })), ct);

    /// <summary>Creator gets "🎨 Creator Earnings". The fee is paid in the lottery's native coin.</summary>
    public Task NotifyCreatorEarningsAsync(string creatorId, string lotteryTitle, string lotteryId,
        double amount, string symbol, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: creatorId,
            Type: "creator_earnings",
            Title: "🎨 Creator Earnings",
            Body: $"You earned {F2(amount)} {symbol} in creator fees from \"{lotteryTitle}\".",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId, amount, symbol })), ct);

    /// <summary>
    /// Bulk "🔒 Lottery Closed" notifications for the non-winning participants of a completed lottery
    /// (single INSERT via <c>unnest</c>, mirroring the NestJS array insert). Best-effort.
    /// </summary>
    public async Task InsertLotteryClosedBulkAsync(IReadOnlyCollection<string> userIds, string lotteryTitle,
        string lotteryId, CancellationToken ct = default)
    {
        if (userIds.Count == 0) return;
        try
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into notifications (user_id, type, title, body, data)
                select uid::uuid, 'lottery_closed'::notification_type, @Title, @Body, @Data::jsonb
                from unnest(@UserIds) as uid
                """,
                new
                {
                    UserIds = userIds.ToArray(),
                    Title = "🔒 Lottery Closed",
                    Body = $"\"{lotteryTitle}\" has ended. Unfortunately you didn't win this time. Better luck next time!",
                    Data = JsonSerializer.Serialize(new { lottery_id = lotteryId }),
                }, cancellationToken: ct));
        }
        catch (Exception)
        {
            // best-effort — the lottery is already completed + paid; a failed notification never matters.
        }
    }

    /// <summary>Mark every unread notification of a user as read.</summary>
    public async Task MarkAllReadAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition(
            "update notifications set is_read = true where user_id = @userId::uuid and is_read = false",
            new { userId }, cancellationToken: ct));
    }
}
