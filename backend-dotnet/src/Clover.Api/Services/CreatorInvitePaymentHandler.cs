using System.Globalization;
using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// pgmq handler for <c>creator_invite_payment</c> — the invitee's on-chain payment for a PAID creator
/// invitation (Path 2). Mirrors <see cref="TicketPaymentHandler"/>: idempotent + at-least-once safe.
///  • invitation gone / not 'pending' → already handled, done.
///  • payment_attempted_at already set → a prior attempt may have transferred; do NOT re-pay (reconcile).
///  • pre-payment failure (insufficient / oracle-free here) → leave the invite pending & payable.
///  • post-payment finalize failure → never leave un-recorded; retry finalize, and a later redelivery
///    hits the attempt marker so it can't double-pay.
/// The price is native (sun) set by the inviter, so no USD oracle is involved. 100% goes to the inviter
/// (a platform-fee split is not enabled in v1 — send-invite rejects a non-zero configured fee).
/// </summary>
public sealed class CreatorInvitePaymentHandler(
    Db db,
    WalletServiceClient wallet,
    NotificationService notifications,
    ILogger<CreatorInvitePaymentHandler> logger) : IJobHandler
{
    public string JobType => "creator_invite_payment";

    public async Task HandleAsync(QueueMessage msg, CancellationToken ct)
    {
        var invitationId = msg.Str("invitation_id");
        if (string.IsNullOrEmpty(invitationId)) { logger.LogWarning("creator_invite_payment: job has no invitation_id — skipping"); return; }
        var inviteeId = msg.Str("invitee_id")!;
        var inviterId = msg.Str("inviter_id")!;
        var inviteeWalletId = msg.Str("invitee_wallet_id")!;
        var inviteeWalletAddress = msg.Str("invitee_wallet_address")!;
        var inviterAddress = msg.Str("inviter_address")!;
        var priceSun = msg.Num("price_sun") ?? 0;
        var net = msg.Str("network") ?? "tron_nile";
        var symbol = msg.Str("symbol") ?? "TRX";

        if (priceSun <= 0) { logger.LogWarning("creator_invite_payment: {Id} non-positive price — skipping", invitationId); return; }

        await using var conn = await db.OpenAsync(ct);

        var decimals = await conn.ExecuteScalarAsync<int?>(new CommandDefinition(
            "select native_decimals from chains where code = @net", new { net }, cancellationToken: ct)) ?? 6;
        var scale = Math.Pow(10, decimals);

        // ── Idempotency gate ──
        var inv = await conn.QuerySingleOrDefaultAsync<(string Status, DateTimeOffset? Attempted)?>(new CommandDefinition(
            "select status::text, payment_attempted_at from creator_invitations where id = @id::uuid",
            new { id = invitationId }, cancellationToken: ct));
        if (inv is null) { logger.LogWarning("creator_invite_payment: {Id} gone — skipping", invitationId); return; }
        if (inv.Value.Status == "paid") { logger.LogInformation("creator_invite_payment: {Id} already paid", invitationId); return; }
        if (inv.Value.Status != "pending") { logger.LogWarning("creator_invite_payment: {Id} is {Status} — skipping", invitationId, inv.Value.Status); return; }
        if (inv.Value.Attempted is not null)
        {
            logger.LogError("creator_invite_payment: {Id} already attempted — NOT re-paying; needs reconcile", invitationId);
            return;
        }

        var paid = false;
        try
        {
            var priceHuman = priceSun / scale;
            var feeReserveHuman = ChainGas.For(net).NativeFeeReserveSmallest / scale;

            // Re-check balance at execution (native — it may have changed since the API pre-check).
            var balance = await wallet.CheckBalanceAsync(inviteeWalletAddress, priceHuman + feeReserveHuman, net, symbol, ct);
            if (!balance.HasEnoughUsdt)
            {
                // Nothing moved and there is no reservation to release — leave the invite pending & payable.
                logger.LogWarning("creator_invite_payment: {Id} insufficient funds at execution — left pending", invitationId);
                return;
            }
            var balanceBefore = (long)Math.Round((balance.UsdtBalance ?? 0) * scale, MidpointRounding.AwayFromZero);

            // Mark BEFORE paying so a crash in the transfer↔finalize gap is caught (no double-pay) on retry.
            await conn.ExecuteAsync(new CommandDefinition(
                "update creator_invitations set payment_attempted_at = now() where id = @id::uuid",
                new { id = invitationId }, cancellationToken: ct));

            // ONE native transfer: the invitee pays 100% of the price to the inviter (they cover their own
            // transfer's network-fee burn out of the reserve above).
            var txHash = await wallet.WalletCallAsync("/transfer/trx", new
            {
                from_wallet_id = inviteeWalletId, from_wallet_address = inviteeWalletAddress,
                to_address = inviterAddress,
                amount_smallest = priceSun.ToString(CultureInfo.InvariantCulture), network = net,
            }, ct);
            paid = true; // from here a failure must NOT undo anything — money has moved

            var finalStatus = "";
            for (var attempt = 1; attempt <= 3; attempt++)
            {
                try
                {
                    var resultJson = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                        "select finalize_creator_invite_payment(@iid::uuid, @uid::uuid, @wid::uuid, @tx, @amount, @from, @to, @bb, @net, @sym)",
                        new
                        {
                            iid = invitationId, uid = inviteeId, wid = inviteeWalletId, tx = txHash, amount = priceSun,
                            from = inviteeWalletAddress, to = inviterAddress, bb = balanceBefore, net, sym = symbol,
                        }, cancellationToken: ct));
                    finalStatus = ReadStatus(resultJson);
                    break;
                }
                catch (Exception e) when (e is not OperationCanceledException)
                {
                    // The attempt marker blocks a re-transfer on redelivery, so this in-loop retry is the
                    // only chance to record the payment after the coin already moved.
                    logger.LogError("invite finalize attempt {Attempt} failed for {Id} (tx {Tx}): {Message}", attempt, invitationId, txHash, e.Message);
                    if (attempt < 3) await Task.Delay(1000, ct);
                    else throw new InvalidOperationException($"finalize failed after payment (tx {txHash})");
                }
            }

            if (finalStatus != "paid")
            {
                logger.LogWarning("creator_invite_payment: {Id} finalize returned '{Status}' (money moved, tx {Tx}) — needs reconcile", invitationId, finalStatus, txHash);
                return;
            }

            // best-effort notifications — never block a completed payment
            try
            {
                var inviteeName = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                    "select username from users where id = @id::uuid", new { id = inviteeId }, cancellationToken: ct));
                var who = string.IsNullOrEmpty(inviteeName) ? "Someone" : "@" + inviteeName;
                var amount = priceHuman.ToString("0.######", CultureInfo.InvariantCulture);

                await notifications.SendAsync(new NotificationService.Payload(
                    UserId: inviteeId, Type: "creator_invite_paid",
                    Title: "🎉 You're a Creator!",
                    Body: "Your invite payment settled — you can now host your own lotteries on MY CLOVER.",
                    DataJson: JsonSerializer.Serialize(new { invitation_id = invitationId, tx_hash = txHash })), ct);

                await notifications.SendAsync(new NotificationService.Payload(
                    UserId: inviterId, Type: "creator_invite_paid",
                    Title: "💸 Invite paid",
                    Body: $"{who} accepted your invite — {amount} {symbol} was sent to your wallet.",
                    DataJson: JsonSerializer.Serialize(new { invitation_id = invitationId, amount = amount, symbol })), ct);
            }
            catch { /* best-effort */ }

            logger.LogInformation("✓ creator_invite_payment {Id} tx {Tx}", invitationId, txHash);
        }
        catch (Exception e)
        {
            if (!paid)
                logger.LogError("creator_invite_payment {Id} failed pre-payment — left pending: {Message}", invitationId, e.Message);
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
