using System.Globalization;
using System.Text.Json;
using Clover.Core.Config;
using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>SubscriptionService.processSubscriptionPayment</c> — the queue handler that pays a
/// buyer's on-chain Pro payment for a RESERVED (pending) subscription, then finalizes it. Idempotent +
/// at-least-once safe (mirrors the ticket flow): row gone / already 'active' → done; not 'pending' →
/// skip; payment_attempted_at set → reconcile (never re-pay); pre-payment failure → delete the
/// reservation; post-payment finalize failure → never release, retry the atomic finalize (the marker
/// gate prevents a double-charge on redelivery).
/// </summary>
public sealed class SubscriptionPaymentHandler(
    Db db,
    WalletServiceClient wallet,
    NotificationService notifications,
    IOptions<CloverOptions> options,
    ILogger<SubscriptionPaymentHandler> logger) : IJobHandler
{
    private const long ProPriceSun = 20_000_000; // 20 USDT (6 decimals)
    private const int ProDurationDays = 30;
    private readonly CloverOptions _cfg = options.Value;
    public string JobType => "subscription_payment";

    public async Task HandleAsync(QueueMessage msg, CancellationToken ct)
    {
        var subscriptionId = msg.Str("subscription_id")!;
        var userId = msg.Str("user_id")!;
        var userWalletId = msg.Str("user_wallet_id")!;
        var userWalletAddress = msg.Str("user_wallet_address")!;

        await using var conn = await db.OpenAsync(ct);

        // ⛔ Pro is disabled (native-coin-only rework — the old flow charged a fixed 20 USDT). Defensively
        // neutralize any in-flight/stale job so it NEVER pays. Clear a still-'pending' reservation (never
        // touch an already-active, paid subscription). The original flow is retained below (behind this
        // guard, kept reachable via a non-constant local) for when Pro returns with a native pricing model.
        var proPaymentEnabled = false;
        if (!proPaymentEnabled)
        {
            var status = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select status::text from subscriptions where id = @id::uuid", new { id = subscriptionId }, cancellationToken: ct));
            if (status == "pending")
            {
                await DeleteAsync(conn, subscriptionId, ct);
                logger.LogWarning("subscription_payment: {Id} — Pro disabled; pending reservation cleared, not paid", subscriptionId);
            }
            return;
        }

        // ── Idempotency gate ──
        var sub = await conn.QuerySingleOrDefaultAsync<(string Status, DateTimeOffset? PaymentAttemptedAt)?>(new CommandDefinition(
            "select status::text, payment_attempted_at from subscriptions where id = @id::uuid",
            new { id = subscriptionId }, cancellationToken: ct));
        if (sub is null) { logger.LogWarning("subscription_payment: {Id} gone — skipping", subscriptionId); return; }
        if (sub.Value.Status == "active") { logger.LogInformation("subscription_payment: {Id} already active", subscriptionId); return; }
        if (sub.Value.Status != "pending") { logger.LogWarning("subscription_payment: {Id} is {Status} — skipping", subscriptionId, sub.Value.Status); return; }
        if (sub.Value.PaymentAttemptedAt is not null)
        {
            logger.LogError("subscription_payment: {Id} already attempted — NOT re-paying; needs reconcile", subscriptionId);
            return;
        }

        // Pro settles on the platform's active network (the user pays from their active wallet to the
        // platform-fee treasury). Resolve it + its gas strategy; TRON today, so the flow is unchanged.
        var net = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select active_network_dbvalue()", cancellationToken: ct)) ?? "tron_nile";
        var chainGas = ChainGas.For(net);

        // Resolve platform wallets fresh, scoped to that network (income → active platform_fee; gas →
        // active gas; env fallback is a TRON wallet, so only for TRON).
        var feeReg = await GetActiveWalletAsync(conn, "platform_fee", net, ct);
        var gasReg = await GetActiveWalletAsync(conn, "gas", net, ct);
        var feeWalletAddress = feeReg?.Address ?? (chainGas.IsTron ? _cfg.PlatformFeeWalletAddress : null);
        var gasWalletId = gasReg?.WalletId ?? (chainGas.IsTron ? _cfg.PlatformFeeWalletId : null);
        var gasWalletAddress = gasReg?.Address ?? (chainGas.IsTron ? _cfg.PlatformFeeWalletAddress : null);
        if (string.IsNullOrEmpty(feeWalletAddress))
        {
            await DeleteAsync(conn, subscriptionId, ct);
            logger.LogError("subscription_payment: {Id} — no platform fee wallet; released", subscriptionId);
            return;
        }

        var paid = false;
        try
        {
            var balance = await wallet.CheckBalanceAsync(userWalletAddress, 20, net, "USDT", ct);
            if (!balance.HasEnoughUsdt)
            {
                await DeleteAsync(conn, subscriptionId, ct);
                logger.LogWarning("subscription_payment: {Id} insufficient funds at execution — released", subscriptionId);
                return;
            }
            var balanceBefore = (long)Math.Round((balance.UsdtBalance ?? 0) * 1_000_000, MidpointRounding.AwayFromZero);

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
                catch (Exception e) { logger.LogWarning("gas fee send failed for subscription: {Message}", e.Message); }
            }

            // Mark BEFORE paying so a crash in the transfer↔finalize gap is detected on retry (→ reconcile).
            await conn.ExecuteAsync(new CommandDefinition(
                "update subscriptions set payment_attempted_at = now() where id = @id::uuid", new { id = subscriptionId }, cancellationToken: ct));

            var txHash = await wallet.WalletCallAsync("/transfer/usdt", new
            {
                from_wallet_id = userWalletId, from_wallet_address = userWalletAddress,
                to_address = feeWalletAddress, amount_usdt = 20, network = net, token = "USDT",
            }, ct);
            paid = true; // from here a failure must NOT release the reservation — money has moved

            string? resultJson = null;
            for (var attempt = 1; attempt <= 3; attempt++)
            {
                try
                {
                    resultJson = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                        """
                        select finalize_subscription_payment(@sid::uuid, @uid::uuid, @wid::uuid, @tx, @amount, @from, @to, @bb, @days)::text
                        """,
                        new
                        {
                            sid = subscriptionId, uid = userId, wid = userWalletId, tx = txHash, amount = ProPriceSun,
                            from = userWalletAddress, to = feeWalletAddress, bb = balanceBefore, days = ProDurationDays,
                        }, cancellationToken: ct));
                    break;
                }
                catch (Exception e) when (e is not OperationCanceledException)
                {
                    // Catch transient transport failures too (not just SQL errors) — the marker gate makes
                    // this in-loop 3× retry the only chance to record the sub after the USDT already moved.
                    logger.LogError("subscription finalize attempt {Attempt} failed ({Id}, tx {Tx}): {Message}", attempt, subscriptionId, txHash, e.Message);
                    if (attempt < 3) await Task.Delay(1000, ct);
                }
            }
            if (resultJson is null)
                throw new InvalidOperationException($"subscription finalize failed after payment (tx {txHash})");

            var expiresAt = ReadExpiresAt(resultJson);
            logger.LogInformation("✓ subscription_payment {Id} tx {Tx} → expires {Expires}", subscriptionId, txHash, expiresAt);
            try
            {
                var body = expiresAt is not null
                    ? $"Pro subscription is active until {FormatDate(expiresAt)}. Create unlimited lotteries!"
                    : "Pro subscription is active. Create unlimited lotteries!";
                await notifications.SendAsync(new NotificationService.Payload(
                    UserId: userId, Type: "subscription_activated", Title: "⭐ Pro Activated!", Body: body,
                    DataJson: JsonSerializer.Serialize(new { expires_at = expiresAt, tx_hash = txHash })), ct);
            }
            catch (Exception e) { logger.LogWarning("subscription notification failed: {Message}", e.Message); }
        }
        catch (Exception e)
        {
            if (!paid)
            {
                await DeleteAsync(conn, subscriptionId, ct);
                logger.LogError("subscription_payment {Id} failed pre-payment — released: {Message}", subscriptionId, e.Message);
            }
            throw; // retry (post-payment is reconcile-safe via the marker gate)
        }
    }

    private static async Task<(string? WalletId, string? Address)?> GetActiveWalletAsync(NpgsqlConnection conn, string role, string network, CancellationToken ct)
    {
        var row = await conn.QuerySingleOrDefaultAsync<(Guid? WalletId, string? Address)?>(new CommandDefinition(
            "select wallet_id, address from platform_wallets where role = @role and network = @network and is_active = true",
            new { role, network }, cancellationToken: ct));
        if (row is null || row.Value.WalletId is null || string.IsNullOrEmpty(row.Value.Address)) return null;
        return (row.Value.WalletId.Value.ToString(), row.Value.Address);
    }

    private static async Task DeleteAsync(NpgsqlConnection conn, string subscriptionId, CancellationToken ct)
    {
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "delete from subscriptions where id = @id::uuid", new { id = subscriptionId }, cancellationToken: ct));
        }
        catch { /* best-effort */ }
    }

    private static string? ReadExpiresAt(string resultJson)
    {
        try
        {
            using var doc = JsonDocument.Parse(resultJson);
            if (doc.RootElement.ValueKind == JsonValueKind.Object
                && doc.RootElement.TryGetProperty("expires_at", out var e)
                && e.ValueKind == JsonValueKind.String)
                return e.GetString();
        }
        catch { /* fall through */ }
        return null;
    }

    // Mirrors JS new Date(x).toLocaleDateString('en-US', {month:'long',day:'numeric',year:'numeric'}) with
    // NO timeZone option — which renders in the process's LOCAL timezone. Use LocalDateTime (not UtcDateTime)
    // so the "active until <date>" body matches NestJS on a non-UTC host (e.g. the day can differ near the
    // UTC/local midnight boundary). Unlike the comment mute message, this one is intentionally local.
    private static string FormatDate(string iso)
        => DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var d)
            ? d.LocalDateTime.ToString("MMMM d, yyyy", CultureInfo.InvariantCulture)
            : iso;
}
