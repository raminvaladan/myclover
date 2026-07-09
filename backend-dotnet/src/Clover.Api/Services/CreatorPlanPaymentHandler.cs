using System.Globalization;
using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// pgmq handler for <c>creator_plan_payment</c> — a creator's on-chain payment for a native-TRX creator
/// PLAN purchase (Phase 5). Mirrors <see cref="CreatorInvitePaymentHandler"/> / <see cref="TicketPaymentHandler"/>:
/// idempotent + at-least-once safe.
///  • subscription gone / not 'pending' → already handled, done.
///  • payment_attempted_at already set → a prior attempt may have transferred; do NOT re-pay (reconcile).
///  • pre-payment failure (insufficient) → leave the purchase pending (the buyer can cancel &amp; retry).
///  • post-payment finalize failure → never leave un-recorded; retry finalize, and a later redelivery
///    hits the attempt marker so it can't double-pay.
/// The price (sun) was locked at purchase time from the plan's USD sticker via the live oracle, so no
/// oracle call happens here. The buyer pays 100% to the platform <c>pro</c> wallet (creator-plan income).
/// The atomic finalize RPC renewal-stacks the new duration on any remaining active time.
/// </summary>
public sealed class CreatorPlanPaymentHandler(
    Db db,
    WalletServiceClient wallet,
    NotificationService notifications,
    ILogger<CreatorPlanPaymentHandler> logger) : IJobHandler
{
    public string JobType => "creator_plan_payment";

    public async Task HandleAsync(QueueMessage msg, CancellationToken ct)
    {
        var subId = msg.Str("subscription_id");
        if (string.IsNullOrEmpty(subId)) { logger.LogWarning("creator_plan_payment: job has no subscription_id — skipping"); return; }
        var userId = msg.Str("user_id")!;
        var buyerWalletId = msg.Str("buyer_wallet_id")!;
        var buyerWalletAddress = msg.Str("buyer_wallet_address")!;
        var proAddress = msg.Str("to_address")!;
        var priceSun = msg.Num("price_sun") ?? 0;
        var durationDays = (int)(msg.Num("duration_days") ?? 30);
        var planCode = msg.Str("plan_code") ?? "";
        var net = msg.Str("network") ?? "tron_nile";
        var symbol = msg.Str("symbol") ?? "TRX";

        if (priceSun <= 0) { logger.LogWarning("creator_plan_payment: {Id} non-positive price — skipping", subId); return; }

        await using var conn = await db.OpenAsync(ct);

        var decimals = await conn.ExecuteScalarAsync<int?>(new CommandDefinition(
            "select native_decimals from chains where code = @net", new { net }, cancellationToken: ct)) ?? 6;
        var scale = Math.Pow(10, decimals);

        // ── Idempotency gate (for creator_subscriptions, 'active' == paid) ──
        var sub = await conn.QuerySingleOrDefaultAsync<(string Status, DateTimeOffset? Attempted)?>(new CommandDefinition(
            "select status::text, payment_attempted_at from creator_subscriptions where id = @id::uuid",
            new { id = subId }, cancellationToken: ct));
        if (sub is null) { logger.LogWarning("creator_plan_payment: {Id} gone — skipping", subId); return; }
        if (sub.Value.Status == "active") { logger.LogInformation("creator_plan_payment: {Id} already active", subId); return; }
        if (sub.Value.Status != "pending") { logger.LogWarning("creator_plan_payment: {Id} is {Status} — skipping", subId, sub.Value.Status); return; }
        if (sub.Value.Attempted is not null)
        {
            logger.LogError("creator_plan_payment: {Id} already attempted — NOT re-paying; needs reconcile", subId);
            return;
        }

        var paid = false;
        try
        {
            var priceHuman = priceSun / scale;
            var feeReserveHuman = ChainGas.For(net).NativeFeeReserveSmallest / scale;

            // Re-check balance at execution (native — it may have changed since the API pre-check).
            var balance = await wallet.CheckBalanceAsync(buyerWalletAddress, priceHuman + feeReserveHuman, net, symbol, ct);
            if (!balance.HasEnoughUsdt)
            {
                // Nothing moved and there is no reservation to release — leave the purchase pending
                // (the buyer can cancel it from the plans page and try again with more balance).
                logger.LogWarning("creator_plan_payment: {Id} insufficient funds at execution — left pending", subId);
                return;
            }
            var balanceBefore = (long)Math.Round((balance.UsdtBalance ?? 0) * scale, MidpointRounding.AwayFromZero);

            // Mark BEFORE paying so a crash in the transfer↔finalize gap is caught (no double-pay) on retry.
            await conn.ExecuteAsync(new CommandDefinition(
                "update creator_subscriptions set payment_attempted_at = now() where id = @id::uuid",
                new { id = subId }, cancellationToken: ct));

            // ONE native transfer: the buyer pays 100% of the price to the platform `pro` wallet (they
            // cover their own transfer's network-fee burn out of the reserve above).
            var txHash = await wallet.WalletCallAsync("/transfer/trx", new
            {
                from_wallet_id = buyerWalletId, from_wallet_address = buyerWalletAddress,
                to_address = proAddress,
                amount_smallest = priceSun.ToString(CultureInfo.InvariantCulture), network = net,
            }, ct);
            paid = true; // from here a failure must NOT undo anything — money has moved

            var finalStatus = "";
            for (var attempt = 1; attempt <= 3; attempt++)
            {
                try
                {
                    var resultJson = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                        "select finalize_creator_plan_payment(@sid::uuid, @uid::uuid, @wid::uuid, @tx, @amount, @from, @to, @bb, @dur, @net, @sym)",
                        new
                        {
                            sid = subId, uid = userId, wid = buyerWalletId, tx = txHash, amount = priceSun,
                            from = buyerWalletAddress, to = proAddress, bb = balanceBefore, dur = durationDays, net, sym = symbol,
                        }, cancellationToken: ct));
                    finalStatus = ReadStatus(resultJson);
                    break;
                }
                catch (Exception e) when (e is not OperationCanceledException)
                {
                    // The attempt marker blocks a re-transfer on redelivery, so this in-loop retry is the
                    // only chance to record the payment after the coin already moved.
                    logger.LogError("plan finalize attempt {Attempt} failed for {Id} (tx {Tx}): {Message}", attempt, subId, txHash, e.Message);
                    if (attempt < 3) await Task.Delay(1000, ct);
                    else throw new InvalidOperationException($"finalize failed after payment (tx {txHash})");
                }
            }

            if (finalStatus != "active")
            {
                logger.LogWarning("creator_plan_payment: {Id} finalize returned '{Status}' (money moved, tx {Tx}) — needs reconcile", subId, finalStatus, txHash);
                return;
            }

            // best-effort notification — never block a completed payment
            try
            {
                var amount = priceHuman.ToString("0.######", CultureInfo.InvariantCulture);
                await notifications.SendAsync(new NotificationService.Payload(
                    UserId: userId, Type: "creator_plan_activated",
                    Title: "⭐ Plan activated",
                    Body: $"Your creator plan is active — {amount} {symbol} paid. Your monthly lottery limit has been raised.",
                    DataJson: JsonSerializer.Serialize(new { subscription_id = subId, plan_code = planCode, tx_hash = txHash })), ct);
            }
            catch { /* best-effort */ }

            logger.LogInformation("✓ creator_plan_payment {Id} ({Plan}) tx {Tx}", subId, planCode, txHash);
        }
        catch (Exception e)
        {
            if (!paid)
                logger.LogError("creator_plan_payment {Id} failed pre-payment — left pending: {Message}", subId, e.Message);
            throw; // retry (post-payment is reconcile-safe via the attempt marker)
        }
    }

    private static string ReadStatus(string? json)
    {
        if (string.IsNullOrEmpty(json)) return "";
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.TryGetProperty("status", out var s) ? s.GetString() ?? "" : "";
        }
        catch { return ""; }
    }
}
