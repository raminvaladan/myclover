using System.Globalization;
using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// pgmq handler for <c>creator_plan_payment</c> — a creator's on-chain payment for a native-TRX creator
/// PLAN purchase (Phase 5). Mirrors <see cref="CreatorInvitePaymentHandler"/> / <see cref="TicketPaymentHandler"/>:
/// idempotent + at-least-once safe.
///  • subscription gone / not 'pending' → already handled, done.
///  • payment_attempted_at already set → a prior attempt may have transferred; do NOT re-pay (reconcile).
///  • insufficient funds (checked BEFORE the claim) → leave the purchase pending (buyer can cancel &amp; retry).
///  • post-payment finalize failure → never leave un-recorded; retry finalize, and a later redelivery
///    hits the attempt marker so it can't double-pay.
///
/// <para>
/// ⚠️ Once the claim below wins, its marker is committed, so ANY later failure leaves the purchase pending
/// AND unpayable — every redelivery hits the marker gate and returns. That is deliberate (it is the only
/// thing standing between a lost reply and charging the buyer twice), but it means a human has to resolve
/// it. The ambiguous case therefore alerts; a plain post-claim failure only logs and retries.
/// </para>
/// The price (sun) was locked at purchase time from the plan's USD sticker via the live oracle, so no
/// oracle call happens here. The buyer pays 100% to the platform <c>pro</c> wallet (creator-plan income).
/// The atomic finalize RPC renewal-stacks the new duration on any remaining active time.
/// </summary>
public sealed class CreatorPlanPaymentHandler(
    Db db,
    WalletServiceClient wallet,
    NotificationService notifications,
    AlertsService alerts,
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

        // ── Read-only pre-check: only to log WHY we are skipping, never to decide it ──
        // ('active' == paid for creator_subscriptions.) The decision is the atomic claim below.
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

            // Re-check balance at execution (native — it may have changed since the API pre-check),
            // against what is actually spendable: coin held by a live staked match, a pending withdrawal
            // or an admin freeze is in this wallet but is not the buyer's to spend. Marketplace M0 —
            // see SpendableBalance.
            var verdict = await SpendableBalance.AffordAsync(
                conn, wallet, userId, net, buyerWalletAddress, symbol, priceHuman + feeReserveHuman, scale, ct);
            if (!verdict.Ok)
            {
                // Nothing moved and there is no reservation to release — leave the purchase pending
                // (the buyer can cancel it from the plans page and try again with more balance).
                logger.LogWarning("creator_plan_payment: {Id} insufficient funds at execution — left pending ({Msg})", subId, verdict.Message);
                return;
            }
            var balanceBefore = (long)Math.Round(verdict.ChainNative * scale, MidpointRounding.AwayFromZero);

            // ── The atomic claim: win the right to charge, or charge nothing ──
            // Same race, same shape as the ticket + invite handlers: a SELECT-then-UPDATE lets two
            // concurrent jobs both pass the marker check and both charge the buyer, with the second
            // charge leaving no ledger row (the finalize RPC is idempotent and returns the first result).
            // The predicate is re-evaluated under the row lock, so exactly one job can flip it.
            var won = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                """
                update creator_subscriptions set payment_attempted_at = now()
                where id = @id::uuid and status = 'pending' and payment_attempted_at is null
                returning id
                """,
                new { id = subId }, cancellationToken: ct));
            if (won is null)
            {
                logger.LogWarning("creator_plan_payment: {Id} claimed by another job (or no longer pending) — NOT charging", subId);
                return;
            }
            // From here the purchase is OURS and the marker is committed, so a crash in the
            // transfer↔finalize gap is caught on retry (the pre-check reads the marker → reconcile).

            // ── ONE native transfer: the buyer pays 100% to the platform `pro` wallet ──
            // (They cover their own transfer's network-fee burn out of the reserve above.)
            //
            // Its OWN try: from the moment the request leaves, ANY failure — including our own shutdown
            // mid-call (a pm2 restart, i.e. every deploy) — means it may have been signed and broadcast.
            // "We stopped listening" is not "it failed".
            string? txHash;
            try
            {
                txHash = await wallet.WalletCallAsync("/transfer/trx", new
                {
                    from_wallet_id = buyerWalletId, from_wallet_address = buyerWalletAddress,
                    to_address = proAddress,
                    amount_smallest = priceSun.ToString(CultureInfo.InvariantCulture), network = net,
                }, ct);
            }
            catch (BadRequestException e)
            {
                // The wallet service answered with an error → genuinely not broadcast. The claim marker is
                // already committed though, so this purchase is now stuck pending-and-unpayable until a
                // human clears it — say so rather than letting a retry log the same thing five times.
                logger.LogError("creator_plan_payment {Id} rejected by the wallet service — purchase is now held: {Message}", subId, e.Message);
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "warn", Category = "payment", Title = "Plan payment failed",
                    Detail = $"The creator plan purchase {subId} ({planCode}) was refused by the wallet service ({e.Message}). Nothing was charged, but the attempt marker is set, so the buyer cannot retry until payment_attempted_at is cleared on that subscription.",
                    Data = new { subscription_id = subId, user_id = userId, plan_code = planCode, amount_sun = priceSun },
                    DedupKey = $"plan_payment_failed_{subId}", Source = "payment",
                }, CancellationToken.None);
                return;
            }
            catch (Exception e)
            {
                await HoldUnresolvedAsync(e, subId, userId, planCode, buyerWalletAddress, proAddress, priceSun);
                return;
            }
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
                logger.LogError("creator_plan_payment {Id} failed before the transfer — left pending: {Message}", subId, e.Message);
            throw; // retry (post-payment is reconcile-safe via the attempt marker)
        }
    }

    // The transfer left and we do not know what became of it (reply lost, or we shut down mid-request).
    // The attempt marker is committed, so no retry can charge again — but nothing resolves this on its own
    // (this flow has no confirming lifecycle), so it needs a human, not five silent retries.
    private async Task HoldUnresolvedAsync(Exception e, string subId, string userId, string planCode,
        string buyerWalletAddress, string proAddress, double priceSun)
    {
        var txHash = (e as WalletAmbiguousException)?.TxHash;
        logger.LogError("creator_plan_payment {Id} — transfer outcome UNKNOWN (tx {Tx}); NOT re-charging: {Message}",
            subId, txHash ?? "unknown", e.Message);

        var howToCheck = txHash is not null
            ? $"Check {txHash} on-chain: if it landed, finalize the subscription by hand; if it does not exist, clear payment_attempted_at so the buyer can retry."
            : $"There is no hash to check — we never got one back. Look at the buyer's wallet {buyerWalletAddress} on-chain for an outgoing transfer to {proAddress}; clear payment_attempted_at if nothing moved.";

        // CancellationToken.None: this fires on shutdown, which is exactly when it must not be dropped.
        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "payment", Title = "Plan payment outcome unknown",
            Detail = $"A creator plan purchase ({planCode}, subscription {subId}) could not be resolved — the buyer's coin may or may not have reached the platform wallet, and their plan is NOT active. It will not be charged again. {howToCheck}",
            Data = new { subscription_id = subId, user_id = userId, plan_code = planCode, tx_hash = txHash, amount_sun = priceSun, reason = e.Message },
            DedupKey = $"plan_payment_unknown_{subId}", Source = "payment",
        }, CancellationToken.None);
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
