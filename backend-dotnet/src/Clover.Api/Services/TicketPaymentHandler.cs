using System.Globalization;
using System.Numerics;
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
    PriceOracleService oracle,
    DrawService draws,
    IOptions<CloverOptions> options,
    ILogger<TicketPaymentHandler> logger) : IJobHandler
{
    private readonly CloverOptions _cfg = options.Value;
    public string JobType => "ticket_payment";

    public async Task HandleAsync(QueueMessage msg, CancellationToken ct)
    {
        // Batch purchase: ONE on-chain payment settles N tickets (the buyer picked a quantity). A legacy
        // single-ticket job (drained right after deploy) carries only `ticket_id` → treat as a batch of one.
        var ticketIds = msg.StrArray("ticket_ids").ToList();
        if (ticketIds.Count == 0 && msg.Str("ticket_id") is { } single) ticketIds.Add(single);
        if (ticketIds.Count == 0) { logger.LogWarning("ticket_payment: job has no ticket ids — skipping"); return; }
        var quantity = ticketIds.Count;
        var firstTicketId = ticketIds[0];

        var userId = msg.Str("user_id")!;
        var lotteryId = msg.Str("lottery_id")!;
        var ticketNumber = (int)(msg.Num("ticket_number") ?? 0);    // FIRST ticket number (anchor for logs/notes)
        var ticketPriceUsdMicro = msg.Num("ticket_price_sun") ?? 0; // PER-TICKET micro-USD
        var lotteryTitle = msg.Str("lottery_title") ?? "";
        var lotteryWalletAddress = msg.Str("lottery_wallet_address")!;
        var userWalletId = msg.Str("user_wallet_id")!;
        var userWalletAddress = msg.Str("user_wallet_address")!;
        var referralCode = msg.Str("referral_code");
        var network = msg.Str("network");
        var token = msg.Str("token");
        var ticketPriceUsd = (decimal)ticketPriceUsdMicro / 1_000_000m; // per-ticket USD price to convert

        await using var conn = await db.OpenAsync(ct);

        // Effective settlement network + per-network gas strategy. A legacy message without a network
        // (drained right after deploy) falls back to the platform's active network — TRON today.
        var net = string.IsNullOrWhiteSpace(network)
            ? (await conn.ExecuteScalarAsync<string?>(new CommandDefinition("select active_network_dbvalue()", cancellationToken: ct)) ?? "tron_nile")
            : network!;
        var chainGas = ChainGas.For(net);

        // The chain's NATIVE coin + decimals (native-coin-only): the buyer pays the live-rate native
        // equivalent of the USD ticket price, and total_collected accrues in native smallest units.
        var chainRow = await conn.QuerySingleOrDefaultAsync<(string? Symbol, int? Decimals)?>(new CommandDefinition(
            "select native_symbol, native_decimals from chains where code = @net", new { net }, cancellationToken: ct));
        var nativeSymbol = chainRow?.Symbol is { Length: > 0 } cs ? cs : (string.IsNullOrEmpty(token) ? "TRX" : token!);
        var nativeDecimals = chainRow?.Decimals ?? 6;
        var nativeScale = Math.Pow(10, nativeDecimals);

        // ── Idempotency gate (on the FIRST ticket — the batch is finalized all-or-nothing) ──
        var ticket = await conn.QuerySingleOrDefaultAsync<(string Status, DateTimeOffset? PaymentAttemptedAt)?>(new CommandDefinition(
            "select status::text, payment_attempted_at from lottery_tickets where id = @id::uuid",
            new { id = firstTicketId }, cancellationToken: ct));
        if (ticket is null) { logger.LogWarning("ticket_payment: {Id} gone — skipping", firstTicketId); return; }
        if (ticket.Value.Status == "active") { logger.LogInformation("ticket_payment: {Id} already finalized", firstTicketId); return; }
        if (ticket.Value.Status != "reserved") { logger.LogWarning("ticket_payment: {Id} is {Status} — skipping", firstTicketId, ticket.Value.Status); return; }
        if (ticket.Value.PaymentAttemptedAt is not null)
        {
            logger.LogError("ticket_payment: {Id} already attempted — NOT re-paying; needs reconcile", firstTicketId);
            return;
        }

        var paid = false;
        try
        {
            // Live USD→native at settlement time (authoritative — the rate may have drifted a little since
            // the in-request pre-check, which is expected). The BATCH costs quantity × the per-ticket amount.
            // Fail-closed: an oracle outage throws → pre-payment failure, so the batch is released and retried.
            var perTicketBig = await oracle.UsdToNativeSmallestAsync(ticketPriceUsd, nativeSymbol, nativeDecimals, ct);
            var totalBig = perTicketBig * quantity;
            if (totalBig > long.MaxValue)
                throw new InvalidOperationException($"native amount overflows int64 for {nativeSymbol} — 18-decimal chains are not yet enabled");
            var totalNativeSmallest = (long)totalBig;
            var totalNativeHuman = (double)totalBig / nativeScale;

            // Re-check balance at execution (native — it may have changed since reserve).
            var balance = await wallet.CheckBalanceAsync(userWalletAddress, totalNativeHuman, net, nativeSymbol, ct);
            if (!balance.HasEnoughUsdt)
            {
                await ReleaseAsync(conn, ticketIds, ct);
                logger.LogWarning("ticket_payment: {Id} (×{Qty}) insufficient funds at execution — released", firstTicketId, quantity);
                return;
            }
            var balanceBeforePurchase = (long)Math.Round((balance.UsdtBalance ?? 0) * nativeScale, MidpointRounding.AwayFromZero);

            // Native-gas subsidy: the buyer makes ONE transfer for the whole batch and burns a little native as
            // its fee, so a buyer who deposited ~exactly the ticket cost needs a small top-up to cover the burn.
            // Scoped to the lottery's network (active gas wallet → env fallback, a TRON wallet → TRON only).
            var gas = await conn.QuerySingleOrDefaultAsync<(Guid? WalletId, string? Address)?>(new CommandDefinition(
                "select wallet_id, address from platform_wallets where role = 'gas' and network = @net and is_active = true",
                new { net }, cancellationToken: ct));
            var gasWalletId = gas?.WalletId?.ToString() ?? (chainGas.IsTron ? _cfg.PlatformFeeWalletId : null);
            var gasWalletAddress = gas?.Address ?? (chainGas.IsTron ? _cfg.PlatformFeeWalletAddress : null);
            if (!string.IsNullOrEmpty(gasWalletId) && (balance.TrxBalance ?? 0) < totalNativeHuman + chainGas.BuyerTopupTriggerNative)
            {
                try
                {
                    var gasTx = await wallet.WalletCallAsync("/transfer/trx", new
                    {
                        from_wallet_id = gasWalletId, from_wallet_address = gasWalletAddress,
                        to_address = userWalletAddress, amount_sun = chainGas.BuyerTopupSmallest, network = net,
                    }, ct);
                    // Record the subsidy so the native deposit monitor won't re-credit this native inflow as
                    // a "deposit" (its dedup is by tx_hash + user). Best-effort.
                    await RecordGasTopupAsync(conn, userId, userWalletId, chainGas.BuyerTopupSmallest, nativeSymbol, net,
                        gasWalletAddress, userWalletAddress, gasTx, ct);
                    await Task.Delay(2000, ct);
                }
                catch (Exception e) { logger.LogWarning("Failed to send gas fee: {Message}", e.Message); }
            }

            // Mark the WHOLE batch BEFORE paying so a crash in the transfer↔finalize gap is caught on retry.
            await conn.ExecuteAsync(new CommandDefinition(
                "update lottery_tickets set payment_attempted_at = now() where id = any(@ids::uuid[])",
                new { ids = ticketIds.ToArray() }, cancellationToken: ct));

            // ONE native transfer of quantity × per-ticket price → the lottery wallet.
            var txHash = await wallet.WalletCallAsync("/transfer/trx", new
            {
                from_wallet_id = userWalletId, from_wallet_address = userWalletAddress,
                to_address = lotteryWalletAddress,
                amount_smallest = totalNativeSmallest.ToString(CultureInfo.InvariantCulture), network = net,
            }, ct);
            paid = true; // from here a failure must NOT release the batch — money has moved

            var lastNumber = ticketNumber + quantity - 1;
            var note = quantity > 1
                ? $"{quantity} tickets (#{ticketNumber}–#{lastNumber}) — {lotteryTitle}"
                : $"Ticket #{ticketNumber} — {lotteryTitle}";

            var finalized = false;
            for (var attempt = 1; attempt <= 3; attempt++)
            {
                try
                {
                    // p_amount_total is the NATIVE smallest-unit total actually paid — added once to
                    // total_collected and stamped on the single ticket_purchase tx that covers the batch.
                    await conn.ExecuteAsync(new CommandDefinition(
                        """
                        select finalize_lottery_tickets(@ids::uuid[], @wid::uuid, @tx, @amount, @from, @to, @note, @bb, @ba)
                        """,
                        new
                        {
                            ids = ticketIds.ToArray(), wid = userWalletId, tx = txHash, amount = totalNativeSmallest,
                            from = userWalletAddress, to = lotteryWalletAddress, note,
                            bb = balanceBeforePurchase, ba = balanceBeforePurchase - totalNativeSmallest,
                        }, cancellationToken: ct));
                    finalized = true;
                    break;
                }
                catch (Exception e) when (e is not OperationCanceledException)
                {
                    // Catch transient transport failures (NpgsqlException / TimeoutException), not just SQL
                    // errors. Because the marker gate blocks a re-finalize on a later job redelivery, this
                    // in-loop 3× retry is the ONLY chance to record the tickets after the coin already moved.
                    logger.LogError("finalize attempt {Attempt} failed for batch {Id} (tx {Tx}): {Message}", attempt, firstTicketId, txHash, e.Message);
                    if (attempt < 3) await Task.Delay(1000, ct);
                }
            }
            if (!finalized)
                throw new InvalidOperationException($"finalize failed after payment (tx {txHash})");

            // best-effort extras — never block a completed purchase
            if (!string.IsNullOrEmpty(referralCode))
            {
                try { await ProcessReferralAsync(conn, userId, lotteryId, referralCode, ticketIds, ct); } catch { /* best-effort */ }
            }
            // Buyer's "🎫 Ticket Purchased" notification is raised by the notify_on_transaction DB trigger off
            // the ticket_purchase tx (correct native symbol + our batch note), so no duplicate app-side notify.
            try
            {
                // Notify the creator once per purchase (guarded so a transient error can't rethrow the whole
                // job — which would skip award_points, and the retry would early-exit on the 'active' gate,
                // permanently dropping the buyer's loyalty points).
                var lot = await conn.QuerySingleOrDefaultAsync<(Guid CreatorId, long TotalCollected)?>(new CommandDefinition(
                    "select creator_id, total_collected from lotteries where id = @id::uuid", new { id = lotteryId }, cancellationToken: ct));
                if (lot is not null)
                    await notifications.NotifyTicketSoldAsync(lot.Value.CreatorId.ToString(), lotteryTitle, lotteryId, lastNumber, lot.Value.TotalCollected / nativeScale, ct);
            }
            catch { /* best-effort */ }
            try
            {
                // +10 loyalty points PER ticket (more tickets → more points → more merit-pool weight at draw).
                await conn.ExecuteAsync(new CommandDefinition(
                    "select award_points_for_ticket(@uid::uuid, @lid::uuid, @pts)", new { uid = userId, lid = lotteryId, pts = 10 * quantity }, cancellationToken: ct));
            }
            catch { /* best-effort */ }
            // Target-based: if this purchase reached the funding target, draw NOW instead of waiting for the
            // 60s scheduler. Best-effort + idempotent (EnqueueDrawAsync wins an atomic claim → at most one draw).
            try
            {
                var tgt = await conn.QuerySingleOrDefaultAsync<(string Type, long TotalCollected, long? TargetAmount)?>(new CommandDefinition(
                    "select type::text as type, total_collected, target_amount from lotteries where id = @id::uuid",
                    new { id = lotteryId }, cancellationToken: ct));
                if (tgt is not null && tgt.Value.Type == "target_based" && tgt.Value.TargetAmount is > 0
                    && tgt.Value.TotalCollected >= tgt.Value.TargetAmount.Value)
                {
                    if (await draws.EnqueueDrawAsync(lotteryId, ct))
                        logger.LogInformation("target reached for {Id} — draw enqueued immediately", lotteryId);
                }
            }
            catch (Exception e) { logger.LogWarning("target-hit check failed for {Id} (scheduler will retry): {Message}", lotteryId, e.Message); }
            logger.LogInformation("✓ ticket_payment batch {Id} (×{Qty}) tx {Tx}", firstTicketId, quantity, txHash);
        }
        catch (Exception e)
        {
            if (!paid)
            {
                await ReleaseAsync(conn, ticketIds, ct);
                logger.LogError("ticket_payment batch {Id} failed pre-payment — released: {Message}", firstTicketId, e.Message);
            }
            throw; // retry (post-payment is reconcile-safe via the marker gate)
        }
    }

    private static async Task ReleaseAsync(NpgsqlConnection conn, IReadOnlyList<string> ticketIds, CancellationToken ct)
    {
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "select release_lottery_tickets(@ids::uuid[])", new { ids = ticketIds.ToArray() }, cancellationToken: ct));
        }
        catch { /* best-effort */ }
    }

    // Record a native-gas subsidy (gas wallet → buyer) as a 'gas_topup' tx keyed by its on-chain hash +
    // the buyer's user_id. This is what lets the native deposit monitor's (tx_hash + user) dedup SKIP the
    // inflow instead of crediting it as an external deposit. 'gas_topup' is not a type the
    // notify_on_transaction trigger acts on, so no user notification is raised. Best-effort: a missing
    // record is logged loudly (the amount is a tiny fixed gas top-up) so it can be reconciled.
    private async Task RecordGasTopupAsync(NpgsqlConnection conn, string userId, string walletId,
        long amountSmallest, string currency, string network, string? from, string to, string? txHash, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(txHash)) return;
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into transactions (user_id, wallet_id, type, status, amount, currency, network,
                                          from_address, to_address, tx_hash, note, confirmed_at)
                values (@userId::uuid, @walletId::uuid, 'gas_topup'::tx_type, 'completed'::tx_status, @amount,
                        @currency, @network, @from, @to, @txHash, 'Gas subsidy for ticket purchase', now())
                """,
                new { userId, walletId, amount = amountSmallest, currency, network, from, to, txHash }, cancellationToken: ct));
        }
        catch (Exception e)
        {
            logger.LogError("Failed to record gas subsidy tx {Tx} for user {Uid}: {Message}", txHash, userId, e.Message);
        }
    }

    // Attribute a referral for this purchase (idempotency handled by the caller's best-effort try/catch).
    // The whole batch counts as one referred purchase → mark every ticket in it with referral_entries = 2.
    private static async Task ProcessReferralAsync(NpgsqlConnection conn, string userId, string lotteryId, string referralCode, IReadOnlyList<string> ticketIds, CancellationToken ct)
    {
        var referrerId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "select id from users where referral_code = @code", new { code = referralCode }, cancellationToken: ct));
        if (referrerId is null || referrerId.Value.ToString() == userId) return;

        await conn.ExecuteAsync(new CommandDefinition(
            "insert into lottery_referrals (lottery_id, referrer_id, referred_id) values (@lid::uuid, @rid, @uid::uuid)",
            new { lid = lotteryId, rid = referrerId.Value, uid = userId }, cancellationToken: ct));
        await conn.ExecuteAsync(new CommandDefinition(
            "update lottery_tickets set referral_entries = 2 where id = any(@ids::uuid[])",
            new { ids = ticketIds.ToArray() }, cancellationToken: ct));
    }
}
