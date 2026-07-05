using Clover.Core.Config;
using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>LotteryService.processTicketPayment</c> — the queue handler that performs a
/// buyer's on-chain USDT payment for a RESERVED ticket, then finalizes it. Idempotent + at-least-once
/// safe:
///  • ticket gone / not 'reserved' → released or never existed, done.
///  • payment_attempted_at already set (still reserved) → a prior attempt may have transferred; do NOT
///    re-pay (leave for reconcile).
///  • pre-payment failure → release the slot (nothing moved).
///  • post-payment finalize failure → never release (funds moved); retry finalize, and a later retry
///    hits the marker gate so it can't double-pay.
/// </summary>
public sealed class TicketPaymentHandler(
    Db db,
    WalletServiceClient wallet,
    NotificationService notifications,
    IOptions<CloverOptions> options,
    ILogger<TicketPaymentHandler> logger) : IJobHandler
{
    private readonly CloverOptions _cfg = options.Value;
    public string JobType => "ticket_payment";

    public async Task HandleAsync(QueueMessage msg, CancellationToken ct)
    {
        var ticketId = msg.Str("ticket_id")!;
        var userId = msg.Str("user_id")!;
        var lotteryId = msg.Str("lottery_id")!;
        var ticketNumber = (int)(msg.Num("ticket_number") ?? 0);
        var ticketPriceSun = msg.Num("ticket_price_sun") ?? 0;
        var lotteryTitle = msg.Str("lottery_title") ?? "";
        var lotteryWalletAddress = msg.Str("lottery_wallet_address")!;
        var userWalletId = msg.Str("user_wallet_id")!;
        var userWalletAddress = msg.Str("user_wallet_address")!;
        var referralCode = msg.Str("referral_code");
        var network = msg.Str("network");
        var token = msg.Str("token");
        var ticketPriceUsdt = ticketPriceSun / 1_000_000.0;

        await using var conn = await db.OpenAsync(ct);

        // Effective settlement network + per-network gas strategy. A legacy message without a network
        // (drained right after deploy) falls back to the platform's active network — TRON today, so the
        // whole flow is unchanged.
        var net = string.IsNullOrWhiteSpace(network)
            ? (await conn.ExecuteScalarAsync<string?>(new CommandDefinition("select active_network_dbvalue()", cancellationToken: ct)) ?? "tron_nile")
            : network!;
        var chainGas = ChainGas.For(net);

        // ── Idempotency gate ──
        var ticket = await conn.QuerySingleOrDefaultAsync<(string Status, DateTimeOffset? PaymentAttemptedAt)?>(new CommandDefinition(
            "select status::text, payment_attempted_at from lottery_tickets where id = @id::uuid",
            new { id = ticketId }, cancellationToken: ct));
        if (ticket is null) { logger.LogWarning("ticket_payment: {Id} gone — skipping", ticketId); return; }
        if (ticket.Value.Status == "active") { logger.LogInformation("ticket_payment: {Id} already finalized", ticketId); return; }
        if (ticket.Value.Status != "reserved") { logger.LogWarning("ticket_payment: {Id} is {Status} — skipping", ticketId, ticket.Value.Status); return; }
        if (ticket.Value.PaymentAttemptedAt is not null)
        {
            logger.LogError("ticket_payment: {Id} already attempted — NOT re-paying; needs reconcile", ticketId);
            return;
        }

        var paid = false;
        try
        {
            // Re-check balance at execution (it may have changed since reserve).
            var balance = await wallet.CheckBalanceAsync(userWalletAddress, ticketPriceUsdt, net, token, ct);
            if (!balance.HasEnoughUsdt)
            {
                await ReleaseAsync(conn, ticketId, ct);
                logger.LogWarning("ticket_payment: {Id} insufficient funds at execution — released", ticketId);
                return;
            }
            var balanceBeforePurchase = (long)Math.Round((balance.UsdtBalance ?? 0) * 1_000_000, MidpointRounding.AwayFromZero);

            // Native-gas top-up for the buyer, scoped to the lottery's network (active gas wallet → env
            // fallback, which is a TRON wallet so it only applies to TRON). Worker path — sleeping is fine.
            var gas = await conn.QuerySingleOrDefaultAsync<(Guid? WalletId, string? Address)?>(new CommandDefinition(
                "select wallet_id, address from platform_wallets where role = 'gas' and network = @net and is_active = true",
                new { net }, cancellationToken: ct));
            var gasWalletId = gas?.WalletId?.ToString() ?? (chainGas.IsTron ? _cfg.PlatformFeeWalletId : null);
            var gasWalletAddress = gas?.Address ?? (chainGas.IsTron ? _cfg.PlatformFeeWalletAddress : null);
            if (!string.IsNullOrEmpty(gasWalletId) && (balance.TrxBalance ?? 0) < chainGas.BuyerTopupTriggerNative)
            {
                try
                {
                    await wallet.WalletCallAsync("/transfer/trx", new
                    {
                        from_wallet_id = gasWalletId, from_wallet_address = gasWalletAddress,
                        to_address = userWalletAddress, amount_sun = chainGas.BuyerTopupSmallest, network = net,
                    }, ct);
                    await Task.Delay(2000, ct);
                }
                catch (Exception e) { logger.LogWarning("Failed to send gas fee: {Message}", e.Message); }
            }

            // Mark BEFORE paying so a crash in the transfer↔finalize gap is detected on retry (→ reconcile).
            await conn.ExecuteAsync(new CommandDefinition(
                "update lottery_tickets set payment_attempted_at = now() where id = @id::uuid", new { id = ticketId }, cancellationToken: ct));

            var txHash = await wallet.WalletCallAsync("/transfer/usdt", new
            {
                from_wallet_id = userWalletId, from_wallet_address = userWalletAddress,
                to_address = lotteryWalletAddress, amount_usdt = ticketPriceUsdt, network = net, token = token ?? "",
            }, ct);
            paid = true; // from here a failure must NOT release the slot — money has moved

            var finalized = false;
            for (var attempt = 1; attempt <= 3; attempt++)
            {
                try
                {
                    await conn.ExecuteAsync(new CommandDefinition(
                        """
                        select finalize_lottery_ticket(@tid::uuid, @wid::uuid, @tx, @amount, @from, @to, @note, @bb, @ba)
                        """,
                        new
                        {
                            tid = ticketId, wid = userWalletId, tx = txHash, amount = ticketPriceSun,
                            from = userWalletAddress, to = lotteryWalletAddress,
                            note = $"Ticket #{ticketNumber} — {lotteryTitle}",
                            bb = balanceBeforePurchase, ba = balanceBeforePurchase - ticketPriceSun,
                        }, cancellationToken: ct));
                    finalized = true;
                    break;
                }
                catch (Exception e) when (e is not OperationCanceledException)
                {
                    // Catch transient transport failures (NpgsqlException / TimeoutException), not just SQL
                    // errors (PostgresException). NestJS's supabase.rpc() loop retries ALL finalize failures,
                    // and because the marker gate blocks a re-finalize on a later job redelivery, this in-loop
                    // 3× retry is the ONLY chance to record the ticket after the USDT already moved.
                    logger.LogError("finalize attempt {Attempt} failed for ticket {Id} (tx {Tx}): {Message}", attempt, ticketId, txHash, e.Message);
                    if (attempt < 3) await Task.Delay(1000, ct);
                }
            }
            if (!finalized)
                throw new InvalidOperationException($"finalize failed after payment (tx {txHash})");

            // best-effort extras — never block a completed purchase
            if (!string.IsNullOrEmpty(referralCode))
            {
                try { await ProcessReferralAsync(conn, userId, lotteryId, referralCode, ct); } catch { /* best-effort */ }
            }
            await notifications.NotifyTicketPurchasedAsync(userId, lotteryTitle, lotteryId, ticketNumber, ticketPriceUsdt, ct);
            if (ticketNumber % 5 == 0 || ticketNumber == 1)
            {
                // Best-effort: NestJS uses .single() here (null on failure) so a transient error silently
                // skips notifyTicketSold and STILL awards points below. Guard the Dapper lookup so a throw
                // can't rethrow the whole job — which would skip award_points, and the retry would early-exit
                // on the status='active' gate, permanently dropping the buyer's loyalty points.
                try
                {
                    var lot = await conn.QuerySingleOrDefaultAsync<(Guid CreatorId, long TotalCollected)?>(new CommandDefinition(
                        "select creator_id, total_collected from lotteries where id = @id::uuid", new { id = lotteryId }, cancellationToken: ct));
                    if (lot is not null)
                        await notifications.NotifyTicketSoldAsync(lot.Value.CreatorId.ToString(), lotteryTitle, lotteryId, ticketNumber, lot.Value.TotalCollected / 1_000_000.0, ct);
                }
                catch { /* best-effort */ }
            }
            try
            {
                await conn.ExecuteAsync(new CommandDefinition(
                    "select award_points_for_ticket(@uid::uuid, @lid::uuid, 10)", new { uid = userId, lid = lotteryId }, cancellationToken: ct));
            }
            catch { /* best-effort */ }
            logger.LogInformation("✓ ticket_payment {Id} (#{Number}) tx {Tx}", ticketId, ticketNumber, txHash);
        }
        catch (Exception e)
        {
            if (!paid)
            {
                await ReleaseAsync(conn, ticketId, ct);
                logger.LogError("ticket_payment {Id} failed pre-payment — released: {Message}", ticketId, e.Message);
            }
            throw; // retry (post-payment is reconcile-safe via the marker gate)
        }
    }

    private static async Task ReleaseAsync(NpgsqlConnection conn, string ticketId, CancellationToken ct)
    {
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "select release_lottery_ticket(@tid::uuid)", new { tid = ticketId }, cancellationToken: ct));
        }
        catch { /* best-effort */ }
    }

    // Attribute a referral (idempotency handled by the caller's best-effort try/catch).
    private static async Task ProcessReferralAsync(NpgsqlConnection conn, string userId, string lotteryId, string referralCode, CancellationToken ct)
    {
        var referrerId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "select id from users where referral_code = @code", new { code = referralCode }, cancellationToken: ct));
        if (referrerId is null || referrerId.Value.ToString() == userId) return;

        await conn.ExecuteAsync(new CommandDefinition(
            "insert into lottery_referrals (lottery_id, referrer_id, referred_id) values (@lid::uuid, @rid, @uid::uuid)",
            new { lid = lotteryId, rid = referrerId.Value, uid = userId }, cancellationToken: ct));
        await conn.ExecuteAsync(new CommandDefinition(
            """
            update lottery_tickets set referral_entries = 2
            where id = (
              select id from lottery_tickets where lottery_id = @lid::uuid and user_id = @uid::uuid
              order by purchased_at desc limit 1
            )
            """,
            new { lid = lotteryId, uid = userId }, cancellationToken: ct));
    }
}
