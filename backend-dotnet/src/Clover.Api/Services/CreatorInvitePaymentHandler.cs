using System.Globalization;
using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// pgmq handler for <c>creator_invite_payment</c> — the invitee's on-chain payment for a PAID creator
/// invitation (Path 2). Mirrors <see cref="TicketPaymentHandler"/>: idempotent + at-least-once safe.
///  • invitation gone / not 'pending' → already handled, done.
///  • payment_attempted_at already set → a prior attempt may have transferred; do NOT re-pay (reconcile).
///  • insufficient funds (checked BEFORE the claim) → leave the invite pending &amp; payable.
///  • post-payment finalize failure → never leave un-recorded; retry finalize, and a later redelivery
///    hits the attempt marker so it can't double-pay.
///
/// <para>
/// ⚠️ Once the claim below wins, its marker is committed, so ANY later failure leaves the invite pending
/// AND unpayable — every redelivery hits the marker gate and returns. That is deliberate (it is the only
/// thing standing between a lost reply and charging the invitee twice), but it means a human has to
/// resolve it. The ambiguous case therefore alerts; a plain post-claim failure only logs and retries.
/// </para>
/// The price is native (sun) set by the inviter, so no USD oracle is involved. 100% goes to the inviter
/// (a platform-fee split is not enabled in v1 — send-invite rejects a non-zero configured fee).
/// </summary>
public sealed class CreatorInvitePaymentHandler(
    Db db,
    WalletServiceClient wallet,
    NotificationService notifications,
    AlertsService alerts,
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

        // ── Read-only pre-check: only to log WHY we are skipping, never to decide it ──
        // The decision is the atomic claim below; this SELECT cannot make it (see the claim's comment).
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

            // Re-check balance at execution (native — it may have changed since the API pre-check),
            // against what is actually spendable: coin held by a live staked match, a pending withdrawal
            // or an admin freeze is in this wallet but is not the invitee's to spend. Marketplace M0 —
            // see SpendableBalance.
            var verdict = await SpendableBalance.AffordAsync(
                conn, wallet, inviteeId, net, inviteeWalletAddress, symbol, priceHuman + feeReserveHuman, scale, ct);
            if (!verdict.Ok)
            {
                // Nothing moved and there is no reservation to release — leave the invite pending & payable.
                logger.LogWarning("creator_invite_payment: {Id} insufficient funds at execution — left pending ({Msg})", invitationId, verdict.Message);
                return;
            }
            var balanceBefore = (long)Math.Round(verdict.ChainNative * scale, MidpointRounding.AwayFromZero);

            // ── The atomic claim: win the right to charge, or charge nothing ──
            // One conditional write replaces a SELECT-then-UPDATE that a double-clicked Pay walked straight
            // through: two jobs both read `payment_attempted_at is null`, both passed, and the invitee paid
            // the inviter TWICE for one invite — the second payment finding no ledger row, because
            // finalize_creator_invite_payment is idempotent and just returned the first one's result.
            // The predicate is re-evaluated under the row lock, so exactly one job can flip it.
            var won = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                """
                update creator_invitations set payment_attempted_at = now()
                where id = @id::uuid and status = 'pending' and payment_attempted_at is null
                returning id
                """,
                new { id = invitationId }, cancellationToken: ct));
            if (won is null)
            {
                logger.LogWarning("creator_invite_payment: {Id} claimed by another job (or no longer pending) — NOT charging", invitationId);
                return;
            }
            // From here the invite is OURS and the marker is committed, so a crash in the transfer↔finalize
            // gap is caught on retry (the pre-check reads the marker → reconcile, never a second charge).

            // ── ONE native transfer: the invitee pays 100% of the price to the inviter ──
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
                    from_wallet_id = inviteeWalletId, from_wallet_address = inviteeWalletAddress,
                    to_address = inviterAddress,
                    amount_smallest = priceSun.ToString(CultureInfo.InvariantCulture), network = net,
                }, ct);
            }
            catch (BadRequestException e)
            {
                // The wallet service answered with an error → genuinely not broadcast. The claim marker is
                // already committed though, so this invite is now stuck pending-and-unpayable until a human
                // clears it — say so loudly rather than letting a retry log the same thing five times.
                logger.LogError("creator_invite_payment {Id} rejected by the wallet service — invite is now held: {Message}", invitationId, e.Message);
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "warn", Category = "payment", Title = "Invite payment failed",
                    Detail = $"The invite payment for invitation {invitationId} was refused by the wallet service ({e.Message}). Nothing was charged, but the attempt marker is set, so the invitee cannot retry until payment_attempted_at is cleared on that invitation.",
                    Data = new { invitation_id = invitationId, invitee_id = inviteeId, amount_sun = priceSun },
                    DedupKey = $"invite_payment_failed_{invitationId}", Source = "payment",
                }, CancellationToken.None);
                return;
            }
            catch (Exception e)
            {
                await HoldUnresolvedAsync(e, invitationId, inviteeId, inviterId, inviteeWalletAddress, inviterAddress, priceSun);
                return;
            }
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
                logger.LogError("creator_invite_payment {Id} failed before the transfer — left pending: {Message}", invitationId, e.Message);
            throw; // retry (post-payment is reconcile-safe via the attempt marker)
        }
    }

    // The transfer left and we do not know what became of it (reply lost, or we shut down mid-request).
    // The attempt marker is committed, so no retry can charge again — but nothing resolves this on its own
    // (this flow has no confirming lifecycle), so it needs a human, not five silent retries.
    private async Task HoldUnresolvedAsync(Exception e, string invitationId, string inviteeId, string inviterId,
        string inviteeWalletAddress, string inviterAddress, double priceSun)
    {
        var txHash = (e as WalletAmbiguousException)?.TxHash;
        logger.LogError("creator_invite_payment {Id} — transfer outcome UNKNOWN (tx {Tx}); NOT re-charging: {Message}",
            invitationId, txHash ?? "unknown", e.Message);

        var howToCheck = txHash is not null
            ? $"Check {txHash} on-chain: if it landed, finalize the invite by hand; if it does not exist, clear payment_attempted_at on the invitation so the invitee can retry."
            : $"There is no hash to check — we never got one back. Look at the invitee's wallet {inviteeWalletAddress} on-chain for an outgoing transfer to {inviterAddress}; clear payment_attempted_at on the invitation if nothing moved.";

        // CancellationToken.None: this fires on shutdown, which is exactly when it must not be dropped.
        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "payment", Title = "Invite payment outcome unknown",
            Detail = $"An invite payment (invitation {invitationId}) could not be resolved — the invitee's coin may or may not have reached the inviter, and they are NOT a creator yet. It will not be charged again. {howToCheck}",
            Data = new { invitation_id = invitationId, invitee_id = inviteeId, inviter_id = inviterId, tx_hash = txHash, amount_sun = priceSun, reason = e.Message },
            DedupKey = $"invite_payment_unknown_{invitationId}", Source = "payment",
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
