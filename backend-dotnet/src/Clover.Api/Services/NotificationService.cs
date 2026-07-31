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

    /* ═══════════════════════════ games ═══════════════════════════
     *
     * The section shipped with none of these. A player challenged by name, or whose open challenge was
     * taken while they were on another page, or whose staked match settled on-chain, was told nothing —
     * and every one of those is something that happened TO them while they were not looking, which is
     * what a notification is for.
     *
     * `game_match_won` and `game_payout_paid` are deliberately two events rather than one. Booking a
     * result and moving coin are different facts, and this codebase has already paid once for treating
     * a broadcast as a settlement on the deposit path. The first says who won; only the second says the
     * money is yours.
     */

    private static string TrxText(long sun) =>
        (sun / 1_000_000m).ToString("0.##", CultureInfo.InvariantCulture);

    /// <summary>Somebody called this player out by name. They are, by definition, not looking at the lobby.</summary>
    public Task NotifyGameChallengeAsync(string userId, string challengerName, string gameName,
        long stakeSun, string matchId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "game_challenge_received",
            Title: "🎲 You have been challenged",
            Body: stakeSun > 0
                ? $"@{challengerName} challenged you to {gameName} for {TrxText(stakeSun)} TRX."
                : $"@{challengerName} challenged you to a free game of {gameName}.",
            DataJson: JsonSerializer.Serialize(new { match_id = matchId, stake_sun = stakeSun })), ct);

    /// <summary>Their challenge was taken. The clock starts whether or not they are on the page.</summary>
    public Task NotifyGameMatchStartedAsync(string userId, string opponentName, string gameName,
        string matchId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "game_match_started",
            Title: "▶️ Your match has started",
            Body: $"@{opponentName} took your {gameName} challenge — it is on now, and the clock is running.",
            DataJson: JsonSerializer.Serialize(new { match_id = matchId })), ct);

    /// <summary>The result, to the winner. For a staked match this is a claim, not a receipt.</summary>
    public Task NotifyGameWonAsync(string userId, string opponentName, string gameName,
        long stakeSun, string matchId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "game_match_won",
            Title: "🏆 You won",
            Body: stakeSun > 0
                ? $"You beat @{opponentName} at {gameName}. Your winnings are being settled on-chain."
                : $"You beat @{opponentName} at {gameName}.",
            DataJson: JsonSerializer.Serialize(new { match_id = matchId, stake_sun = stakeSun })), ct);

    /// <summary>The same event from the other seat. Said plainly — a stake left their wallet.</summary>
    public Task NotifyGameLostAsync(string userId, string opponentName, string gameName,
        long stakeSun, string matchId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "game_match_lost",
            Title: "🎲 Match over",
            Body: stakeSun > 0
                ? $"@{opponentName} won your {gameName} match. Your {TrxText(stakeSun)} TRX stake has gone to settle it."
                : $"@{opponentName} won your {gameName} match.",
            DataJson: JsonSerializer.Serialize(new { match_id = matchId, stake_sun = stakeSun })), ct);

    /// <summary>The chain confirmed. The ONLY message here that means the coin has actually arrived.</summary>
    public Task NotifyGamePayoutPaidAsync(string userId, long amountSun, string txHash,
        string matchId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "game_payout_paid",
            Title: "💰 Winnings received",
            Body: $"{TrxText(amountSun)} TRX has landed in your wallet — confirmed on-chain.",
            DataJson: JsonSerializer.Serialize(new { match_id = matchId, amount_sun = amountSun, tx_hash = txHash })), ct);

    /* ───────────────────────── tournaments (Phase 3) ───────────────────────── */
    //
    // Phase 3 shipped two, and both exist because a tournament puts a player on a clock they did not
    // start. Phase 6 added three more for the scheduled type, where that clock can be 48 hours out.
    // Phase 7 completes the suite with the three below the fold — eliminated, advanced, payout paid —
    // which are not about a clock at all: they are what tells a player what HAPPENED to them.

    /// <summary>
    /// A bracket pairing has a board. <b>This is the message the presence window makes necessary:</b>
    /// the round opened without the player pressing anything, and a five-minute clock nobody announced
    /// is a forfeit waiting to happen.
    /// </summary>
    public Task NotifyTournamentMatchReadyAsync(string userId, string tournamentTitle, string opponentName,
        int minutes, string tournamentId, string matchId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "tournament_match_ready",
            Title: "🏆 Your tournament match is ready",
            Body: $"You are up against @{opponentName} in “{tournamentTitle}”. Take your seat within {minutes} minutes or the match is awarded to them.",
            DataJson: JsonSerializer.Serialize(new { tournament_id = tournamentId, match_id = matchId })), ct);

    /* ── the scheduled (deadline) type. Tournaments Phase 6 ─────────────────────────────────────
     *
     * 🚨 Why a scheduled tournament needs three messages where a live one needs one. A live round's
     * board arrives while the player is already watching the bracket. A scheduled round puts somebody
     * on a forfeit clock **up to 48 hours later, at a time they did not choose** — the appointment
     * defaults to the round deadline. The only thing that makes that fair is that they were told when
     * it is, told again before it, and given a way to move it. */

    /// <summary>
    /// A scheduled round has opened and this player now has an appointment. Carries the time, and says
    /// the thing that makes the default acceptable: they may agree an earlier one with their opponent.
    /// </summary>
    public Task NotifyTournamentRoundScheduledAsync(string userId, string tournamentTitle, string opponentName,
        DateTime scheduledAtUtc, string tournamentId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "tournament_round_scheduled",
            Title: "🏆 Your next tournament match is scheduled",
            // The time is sent as an ISO instant in the DATA and described in words in the body, so the
            // client renders it in the reader's own timezone. A UTC clock time in the body would be
            // wrong for almost everybody who reads it.
            Body: $"You are up against @{opponentName} in “{tournamentTitle}”. If you agree nothing, the board is dealt at the round deadline — you and your opponent can agree an earlier time from the tournament page.",
            DataJson: JsonSerializer.Serialize(new
            {
                tournament_id = tournamentId,
                scheduled_at = Iso(scheduledAtUtc),
            })), ct);

    /// <summary>
    /// The appointment is approaching. Sent once per pairing — the stamp is on the node, because the
    /// sweeper has no memory between ticks and would otherwise resend this every ten seconds.
    /// </summary>
    public Task NotifyTournamentMatchReminderAsync(string userId, string tournamentTitle, string opponentName,
        DateTime scheduledAtUtc, string tournamentId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "tournament_match_reminder",
            Title: "⏰ Your tournament match is coming up",
            Body: $"Your match against @{opponentName} in “{tournamentTitle}” starts soon. Be at the table when it does — a pairing that never takes its seat is awarded to whoever did.",
            DataJson: JsonSerializer.Serialize(new
            {
                tournament_id = tournamentId,
                scheduled_at = Iso(scheduledAtUtc),
            })), ct);

    /// <summary>
    /// An opponent has offered an earlier time — or has accepted the one this player offered. One type
    /// for both directions: "we could play at 19:00" and "we are now playing at 19:00" are the same
    /// news arriving from opposite ends, and splitting them would buy a second enum value nothing else
    /// distinguishes.
    /// </summary>
    public Task NotifyTournamentRescheduleAsync(string userId, string tournamentTitle, string opponentName,
        DateTime proposedAtUtc, bool agreed, string tournamentId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "tournament_reschedule_proposed",
            Title: agreed ? "✅ New match time agreed" : "🕑 Your opponent proposed an earlier time",
            Body: agreed
                ? $"@{opponentName} accepted — your match in “{tournamentTitle}” now starts at the agreed time."
                : $"@{opponentName} would like to play your “{tournamentTitle}” match earlier. Open the tournament to accept, or leave it and play at the round deadline.",
            DataJson: JsonSerializer.Serialize(new
            {
                tournament_id = tournamentId,
                proposed_at = Iso(proposedAtUtc),
                agreed,
            })), ct);

    /// <summary>
    /// A UTC instant the client can render in the reader's own timezone. Npgsql hands a
    /// <c>timestamptz</c> back with <c>Kind=Utc</c>, but a value that has been through a DTO can
    /// arrive Unspecified — saying so explicitly is what stops an instant from silently shifting by
    /// the server's offset.
    /// </summary>
    private static string Iso(DateTime utc)
        => DateTime.SpecifyKind(utc, DateTimeKind.Utc).ToString("o");

    /// <summary>The tournament is over. Sent to everyone who played, naming where they finished.</summary>
    public Task NotifyTournamentFinishedAsync(string userId, string tournamentTitle, int placement,
        string tournamentId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "tournament_finished",
            Title: placement == 1 ? "🥇 You won the tournament" : "🏆 Tournament finished",
            Body: placement == 1
                ? $"You are the champion of “{tournamentTitle}”."
                : $"“{tournamentTitle}” is over — you finished {Ordinal(placement)}.",
            DataJson: JsonSerializer.Serialize(new { tournament_id = tournamentId, placement })), ct);

    /* ── what happened to you. Tournaments Phase 7 ──────────────────────────────────────────────
     *
     * The five above all answer "when do I play?". These three answer "what happened?", and they
     * exist because a SCHEDULED bracket makes the silence between rounds enormous: a player knocked
     * out on Monday used to hear nothing until `tournament_finished` fired days later, and a player
     * who WON on Monday heard nothing until the whole round completed at the deadline. In a live
     * tournament both gaps are a minute; in a 1024-player scheduled one they are the whole event.
     *
     * 🎯 Both are sent from a write that is already guarded on being unwritten — the placement stamp
     * and the next-round seat — so they are idempotent by construction rather than by a stamp column
     * somebody has to remember to check. The sweeper has no memory between ticks; that is the only
     * shape that survives it. */

    /// <summary>
    /// Their tournament is over. Sent the moment the placement is stamped, not when the bracket ends —
    /// see the block comment above for why that distinction is the whole point of this message.
    /// </summary>
    public Task NotifyTournamentEliminatedAsync(string userId, string tournamentTitle, string roundName,
        int placement, bool inTheMoney, string tournamentId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "tournament_eliminated",
            Title: "🎲 You are out of the tournament",
            // "in the money" is stated as a possibility, never as an amount: what a placement is worth
            // is decided by settle_game_tournament from what the ledger says arrived, and a body that
            // named a figure here would be quoting the ADVERTISED pool. The receipt is a separate
            // message that fires when the coin actually lands.
            Body: inTheMoney
                ? $"You went out in {roundName} of “{tournamentTitle}” and finished {Ordinal(placement)} — a paid place. Your prize is settled on-chain once the tournament ends."
                : $"You went out in {roundName} of “{tournamentTitle}” and finished {Ordinal(placement)}. Thanks for playing.",
            DataJson: JsonSerializer.Serialize(new
            {
                tournament_id = tournamentId,
                placement,
                in_the_money = inTheMoney,
            })), ct);

    /// <summary>
    /// They are through, and this is <b>the round summary</b>: how far they have come and how much of
    /// the field is left. Sent when their winner is written into the next round's seat, which is hours
    /// or days before that round OPENS in a scheduled tournament — the gap this fills.
    /// </summary>
    public Task NotifyTournamentAdvancedAsync(string userId, string tournamentTitle, string nextRoundName,
        int remaining, string tournamentId, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: userId,
            Type: "tournament_advanced",
            Title: "✅ You are through to the next round",
            // No time, deliberately. When the next round is actually played is decided when it OPENS,
            // and `tournament_round_scheduled` / `tournament_match_ready` carry that. Putting a guess
            // here would be the one thing worse than saying nothing.
            Body: remaining > 2
                ? $"You won your match in “{tournamentTitle}” and are into {nextRoundName} — {remaining} players left. You will be told when it starts."
                : $"You won your match in “{tournamentTitle}” and are into {nextRoundName}. You will be told when it starts.",
            DataJson: JsonSerializer.Serialize(new
            {
                tournament_id = tournamentId,
                remaining,
            })), ct);

    /// <summary>
    /// Coin from a tournament has landed. <b>The only message here that means the money moved</b> —
    /// everything else says where somebody came.
    ///
    /// <para>One type for three recipients rather than three types, because the fact it reports is the
    /// same one in all three cases: a transfer confirmed on-chain. The <c>kind</c> is in the data and
    /// in the wording, so a refund never arrives titled as winnings.</para>
    ///
    /// <para>It replaces a misuse: the confirmation path used to send <c>game_payout_paid</c> with an
    /// EMPTY match id, so a tournament prize arrived as "Winnings received" linked to a match that does
    /// not exist — and a refund arrived under the same title.</para>
    /// </summary>
    public Task NotifyTournamentPayoutPaidAsync(string userId, string kind, long amountSun, string txHash,
        string? tournamentId, string? tournamentTitle, CancellationToken ct = default)
    {
        var where = string.IsNullOrWhiteSpace(tournamentTitle) ? "a tournament" : $"“{tournamentTitle}”";
        var (title, body) = kind switch
        {
            "tournament_prize" => ("💰 Tournament prize received",
                $"{TrxText(amountSun)} TRX from {where} has landed in your wallet — confirmed on-chain."),
            "tournament_creator_fee" => ("💰 Host fee received",
                $"Your host fee of {TrxText(amountSun)} TRX from {where} has landed in your wallet — confirmed on-chain."),
            "tournament_refund" => ("↩️ Tournament entry refunded",
                $"{where} did not go ahead, so your {TrxText(amountSun)} TRX buy-in has been returned — confirmed on-chain."),
            _ => ("💰 Tournament payment received",
                $"{TrxText(amountSun)} TRX from {where} has landed in your wallet — confirmed on-chain."),
        };

        return SendAsync(new Payload(
            UserId: userId,
            Type: "tournament_payout_paid",
            Title: title,
            Body: body,
            DataJson: JsonSerializer.Serialize(new
            {
                tournament_id = tournamentId,
                kind,
                amount_sun = amountSun,
                tx_hash = txHash,
            })), ct);
    }

    /// <summary>
    /// 1st, 2nd, 3rd… Written out rather than sent as a bare number because a placement is a BAND:
    /// both semifinal losers are 3rd, and "3rd" reads honestly for either of them where "position 3 of
    /// 4" would not.
    /// </summary>
    private static string Ordinal(int n)
    {
        var suffix = (n % 100) is >= 11 and <= 13 ? "th"
            : (n % 10) switch { 1 => "st", 2 => "nd", 3 => "rd", _ => "th" };
        return n.ToString(CultureInfo.InvariantCulture) + suffix;
    }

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
