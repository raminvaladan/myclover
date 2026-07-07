using System.Globalization;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Refund engine (Phase 5) — refunds every buyer of a target-based lottery that missed its funding
/// deadline. Runs via the queue (worker <c>refund_execute</c> handler) and, like the draw, is fully
/// idempotent + reconcile-safe: an atomic DB claim (<c>claim_lottery_for_refund</c>, active→refunding) +
/// the process-wide <see cref="DrawLock"/> (a lottery can't draw AND refund at once) stop concurrent runs.
///
/// Per-buyer at-most-once guarantee (mirrors the draw's <c>payout_attempted_at</c>): a <c>refund_claims</c>
/// row is inserted with status <c>pending</c> as an ATTEMPT MARKER immediately BEFORE the transfer, and the
/// completed <c>refund</c> transaction is the definitive done-marker. On any redelivery: a completed refund
/// tx → skip; else a <c>pending</c> marker → the transfer may already have gone out → NEVER re-pay
/// (reconcile + alert). Pre-transfer failures (no wallet / amount below the network fee) leave a
/// <c>failed</c> claim with a reason (no attempt marker → still retryable) + an admin alert.
///
/// Each buyer gets back the native total they paid across all their tickets, MINUS the network fee taken
/// from the amount (native-coin-only — same fee-from-amount as the draw payout). The <c>refund</c> tx
/// insert fires the <c>notify_on_transaction</c> trigger's "↩️ Refund Received", so there is no app-side
/// notify. Signing is delegated to the Go wallet.
/// </summary>
public sealed class RefundService(
    Db db,
    WalletServiceClient wallet,
    QueueClient queue,
    AlertsService alerts,
    ILogger<RefundService> logger,
    DrawLock drawLock)
{
    // ── public entry points ────────────────────────────────────────────────────

    /// <summary>
    /// Claim the lottery for refunding and enqueue a durable <c>refund_execute</c> job. Only the caller
    /// that wins the atomic claim enqueues, so there are no duplicate jobs. Returns whether a job was queued.
    /// </summary>
    public async Task<bool> EnqueueRefundAsync(string lotteryId, CancellationToken ct = default)
    {
        bool claimed;
        try { claimed = await ClaimForRefundAsync(lotteryId, ct); }
        catch (Exception e) { logger.LogError("claim_lottery_for_refund({Id}) failed: {Message}", lotteryId, e.Message); return false; }
        if (!claimed) return false; // already refunding/queued recently, or not in a refundable state
        await queue.EnqueueAsync(new { type = "refund_execute", lottery_id = lotteryId }, 0, ct);
        logger.LogInformation("refund enqueued for lottery {Id}", lotteryId);
        return true;
    }

    /// <summary>
    /// Run a refund. <paramref name="alreadyClaimed"/> is true on the queue path (<c>EnqueueRefundAsync</c>
    /// already won the claim); a direct call claims here. Guards against a concurrent in-process refund/draw
    /// of the same lottery (shared <see cref="DrawLock"/>), then runs the full (idempotent) refund.
    /// </summary>
    public async Task<object> ExecuteRefundAsync(string lotteryId, bool alreadyClaimed = false, CancellationToken ct = default)
    {
        if (!drawLock.TryAcquire(lotteryId))
        {
            logger.LogWarning("refund for {Id} already in progress — skipping duplicate", lotteryId);
            return new { lottery_id = lotteryId, skipped = "already_in_progress" };
        }
        try
        {
            if (!alreadyClaimed)
            {
                bool claimed;
                try { claimed = await ClaimForRefundAsync(lotteryId, ct); }
                catch (PostgresException e) { throw new BadRequestException($"Failed to claim refund: {e.MessageText}"); }
                if (!claimed)
                {
                    logger.LogWarning("refund for {Id} not claimed (already being refunded) — skipping", lotteryId);
                    return new { lottery_id = lotteryId, skipped = "already_being_refunded" };
                }
            }
            return await RunRefundAsync(lotteryId, ct);
        }
        finally
        {
            drawLock.Release(lotteryId);
        }
    }

    private async Task<bool> ClaimForRefundAsync(string lotteryId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            "select claim_lottery_for_refund(@id::uuid)", new { id = lotteryId }, cancellationToken: ct));
    }

    // ── the refund itself ─────────────────────────────────────────────────────

    private async Task<object> RunRefundAsync(string lotteryId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        var lottery = await conn.QuerySingleOrDefaultAsync<RefundLotteryRow?>(new CommandDefinition(
            """
            select status::text as Status, title as Title, lottery_wallet_address as LotteryWalletAddress,
                   lottery_wallet_id as LotteryWalletId, network as Network, token as Token
            from lotteries where id = @id::uuid
            """,
            new { id = lotteryId }, cancellationToken: ct));

        if (lottery is null) throw new NotFoundException("Lottery not found");
        // Idempotent no-op if already finished.
        if (lottery.Status is "completed" or "cancelled" or "refunded")
        {
            logger.LogInformation("refund skipped — lottery {Id} already {Status}", lotteryId, lottery.Status);
            return new { lottery_id = lotteryId, skipped = lottery.Status };
        }
        if (lottery.Status is not ("active" or "refunding"))
            throw new BadRequestException($"Lottery status is {lottery.Status} — cannot refund");
        if (string.IsNullOrEmpty(lottery.LotteryWalletAddress) || lottery.LotteryWalletId is null)
            throw new BadRequestException("Lottery wallet not configured");

        logger.LogInformation("=== Starting refund: {Title} ===", lottery.Title);

        // Lock + stamp for recovery (active→refunding normal, refunding→refunding re-entry).
        await conn.ExecuteAsync(new CommandDefinition(
            """
            update lotteries set status = 'refunding'::lottery_status, draw_enqueued_at = now(), updated_at = now()
            where id = @id::uuid and status in ('active'::lottery_status, 'refunding'::lottery_status)
            """,
            new { id = lotteryId }, cancellationToken: ct));

        // Each buyer's native total paid across ALL their tickets (one completed ticket_purchase tx per batch).
        var buyers = (await conn.QueryAsync<(Guid UserId, long Paid)>(new CommandDefinition(
            """
            select user_id, coalesce(sum(amount), 0) as paid
            from transactions
            where lottery_id = @id::uuid and type = 'ticket_purchase'::tx_type and status = 'completed'::tx_status
            group by user_id
            """,
            new { id = lotteryId }, cancellationToken: ct))).ToList();

        var feeReserve = ChainGas.For(lottery.Network).NativeFeeReserveSmallest;
        var lotteryWalletId = lottery.LotteryWalletId!.Value.ToString();
        var lotteryWalletAddress = lottery.LotteryWalletAddress!;
        logger.LogInformation("Refunding {N} buyer(s) on {Network} (fee-reserve/transfer {Reserve})", buyers.Count, lottery.Network, feeReserve);

        var results = new List<Dictionary<string, object?>>();
        var refundedCount = 0;
        foreach (var (userId, paid) in buyers)
        {
            var uid = userId.ToString();
            string status;
            // RefundBuyerAsync is total (handles its own failures + returns a status). A defensive catch here
            // is only for a truly unexpected error, so one bad buyer never aborts the rest of the refund.
            try
            {
                status = await RefundBuyerAsync(conn, lotteryId, lottery.Title, uid, paid, feeReserve,
                    lotteryWalletId, lotteryWalletAddress, lottery.Network, lottery.Token, ct);
            }
            catch (Exception e)
            {
                logger.LogError("Unexpected error refunding buyer {Uid}: {Message}", uid, e.Message);
                status = "error";
            }
            if (status == "refunded") refundedCount++;
            results.Add(new() { ["user_id"] = uid, ["paid"] = paid / 1e6, ["status"] = status });
        }

        // ── lottery refunded ── (like the draw completing, the lottery is finalized even if some individual
        // refunds are pending reconcile/failed — those live on as refund_claims + alerts for resolution).
        await conn.ExecuteAsync(new CommandDefinition(
            "update lotteries set status = 'refunded'::lottery_status, drawn_at = now(), updated_at = now() where id = @id::uuid",
            new { id = lotteryId }, cancellationToken: ct));

        logger.LogInformation("=== Lottery {Id} REFUNDED ({N}/{Total} buyers paid) ===", lotteryId, refundedCount, buyers.Count);
        return new { lottery_id = lotteryId, title = lottery.Title, status = "refunded", buyers = buyers.Count, refunded = refundedCount, refunds = results };
    }

    // Refund ONE buyer their native total minus the fee-reserve. TOTAL: handles every expected failure
    // internally and returns a status ("already_refunded" | "refunded" | "needs_reconcile" | "failed").
    private async Task<string> RefundBuyerAsync(NpgsqlConnection conn, string lotteryId, string lotteryTitle,
        string userId, long paid, long feeReserve, string lotteryWalletId, string lotteryWalletAddress,
        string network, string token, CancellationToken ct)
    {
        // 1) Definitive done — a completed refund tx for this buyer means we already paid → skip.
        var existing = await conn.QuerySingleOrDefaultAsync<string?>(new CommandDefinition(
            "select tx_hash from transactions where lottery_id = @lid::uuid and user_id = @uid::uuid and type = 'refund'::tx_type limit 1",
            new { lid = lotteryId, uid = userId }, cancellationToken: ct));
        if (existing is not null) return "already_refunded";

        // 2) Attempt marker — a 'pending' refund_claims row means the transfer was already initiated but not
        //    confirmed (a crash in the transfer↔record gap). The coin may have moved → NEVER re-pay.
        var prior = await conn.QuerySingleOrDefaultAsync<string?>(new CommandDefinition(
            "select status from refund_claims where lottery_id = @lid::uuid and user_id = @uid::uuid and ticket_id is null order by created_at desc limit 1",
            new { lid = lotteryId, uid = userId }, cancellationToken: ct));
        if (string.Equals(prior, "pending", StringComparison.Ordinal))
        {
            await AlertReconcileAsync(lotteryId, userId, lotteryTitle, ct);
            return "needs_reconcile";
        }

        // 3) Pre-transfer checks — failures here are RETRYABLE (recorded as a 'failed' claim, NO attempt marker).
        var sendAmount = paid - feeReserve;
        if (sendAmount <= 0)
        {
            await FailAsync(conn, lotteryId, lotteryTitle, userId, Math.Max(paid - feeReserve, 0),
                $"paid {paid} ≤ network fee reserve {feeReserve}", ct);
            return "failed";
        }
        var buyerWallet = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
            "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
            new { uid = userId, net = network }, cancellationToken: ct));
        if (buyerWallet is null)
        {
            await FailAsync(conn, lotteryId, lotteryTitle, userId, sendAmount, $"no active {network} wallet", ct);
            return "failed";
        }

        // 4) Mark the ATTEMPT ('pending') BEFORE transferring — the money-safety gate against a double refund.
        Guid claimId;
        try { claimId = await UpsertRefundClaimAsync(conn, lotteryId, userId, sendAmount, "pending", null, null, ct); }
        catch (Exception e) { logger.LogError("Could not mark refund attempt for {Uid}: {Message}", userId, e.Message); return "error"; }

        // 5) Send the NATIVE refund, NET of the fee-reserve, DIRECT from the lottery wallet.
        string? txHash;
        try
        {
            txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
            {
                from_wallet_id = lotteryWalletId,
                from_wallet_address = lotteryWalletAddress,
                to_address = buyerWallet.Value.DepositAddress,
                amount_smallest = sendAmount.ToString(CultureInfo.InvariantCulture),
                network,
            }, ct);
        }
        catch (Exception e)
        {
            // Transfer threw — the coin MAY have moved. Keep the 'pending' marker (→ reconcile on retry,
            // never re-pay), stamp the reason, and alert.
            logger.LogError("Refund transfer for {Uid} threw — NOT re-paying; needs reconcile: {Message}", userId, e.Message);
            await SetClaimReasonAsync(conn, claimId, $"transfer error: {e.Message}", ct);
            await AlertReconcileAsync(lotteryId, userId, lotteryTitle, ct);
            return "needs_reconcile";
        }

        // 6) Record the refund tx (money moved — retry a few times). The notify_on_transaction trigger raises
        //    the buyer's "↩️ Refund Received" off this insert, so there is no app-side notify.
        var recorded = false;
        for (var attempt = 1; attempt <= 3 && !recorded; attempt++)
        {
            try
            {
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    insert into transactions (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
                    values (@uid::uuid, @wid::uuid, 'refund'::tx_type, 'completed'::tx_status, @amount, @currency, @network, @from, @to, @tx, @lid::uuid, @note, now())
                    """,
                    new { uid = userId, wid = buyerWallet.Value.Id.ToString(), amount = sendAmount, currency = token, network,
                          from = lotteryWalletAddress, to = buyerWallet.Value.DepositAddress, tx = txHash, lid = lotteryId,
                          note = $"Refund — {lotteryTitle}" }, cancellationToken: ct));
                recorded = true;
            }
            catch (Exception e)
            {
                logger.LogError("Refund tx persist attempt {Attempt} failed for {Uid} (tx {Tx}): {Message}", attempt, userId, txHash, e.Message);
                if (attempt < 3) await Task.Delay(1000, ct);
            }
        }
        if (!recorded)
        {
            // Coin moved but the tx couldn't be persisted → keep 'pending' (reconcile on retry) + alert.
            await SetClaimReasonAsync(conn, claimId, $"transfer {txHash} not persisted", ct);
            await AlertReconcileAsync(lotteryId, userId, lotteryTitle, ct);
            return "needs_reconcile";
        }

        // 7) Complete the claim.
        await UpsertRefundClaimAsync(conn, lotteryId, userId, sendAmount, "completed", txHash, claimId, ct);
        logger.LogInformation("Refund {Uid}: {Amt} sent (tx {Tx})", userId, sendAmount / 1e6, txHash);
        await Task.Delay(2000, ct); // pace successive on-chain transfers from the lottery wallet
        return "refunded";
    }

    // ── small helpers ──

    // Upsert a per-buyer refund_claims marker (ticket_id null = per-user aggregate). Single-run-per-lottery
    // (claim + DrawLock) → no concurrent-insert race, so find-or-insert is safe. status ∈ {pending, completed,
    // failed} (a DB CHECK constraint).
    private static async Task<Guid> UpsertRefundClaimAsync(NpgsqlConnection conn, string lotteryId, string userId,
        long amount, string status, string? txHash, Guid? existingId, CancellationToken ct)
    {
        if (existingId is not null)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update refund_claims set refund_amount = @amt, status = @st, tx_hash = @tx, completed_at = case when @st = 'completed' then now() else completed_at end where id = @id",
                new { amt = amount, st = status, tx = txHash, id = existingId.Value }, cancellationToken: ct));
            return existingId.Value;
        }
        var id = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "select id from refund_claims where lottery_id = @lid::uuid and user_id = @uid::uuid and ticket_id is null order by created_at desc limit 1",
            new { lid = lotteryId, uid = userId }, cancellationToken: ct));
        if (id is not null)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update refund_claims set refund_amount = @amt, status = @st, tx_hash = @tx, completed_at = case when @st = 'completed' then now() else completed_at end where id = @id",
                new { amt = amount, st = status, tx = txHash, id = id.Value }, cancellationToken: ct));
            return id.Value;
        }
        return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
            "insert into refund_claims (lottery_id, user_id, refund_amount, status, tx_hash) values (@lid::uuid, @uid::uuid, @amt, @st, @tx) returning id",
            new { lid = lotteryId, uid = userId, amt = amount, st = status, tx = txHash }, cancellationToken: ct));
    }

    private static Task SetClaimReasonAsync(NpgsqlConnection conn, Guid claimId, string reason, CancellationToken ct)
        => conn.ExecuteAsync(new CommandDefinition(
            "update refund_claims set failure_reason = @r where id = @id", new { r = reason, id = claimId }, cancellationToken: ct));

    // A pre-transfer failure (retryable): record a 'failed' claim + reason and a coalesced warn alert.
    private async Task FailAsync(NpgsqlConnection conn, string lotteryId, string lotteryTitle, string userId,
        long amount, string reason, CancellationToken ct)
    {
        try
        {
            var id = await UpsertRefundClaimAsync(conn, lotteryId, userId, amount, "failed", null, null, ct);
            await SetClaimReasonAsync(conn, id, reason, ct);
        }
        catch (Exception e) { logger.LogError("Could not record failed refund for {Uid}: {Message}", userId, e.Message); }
        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "warn", Category = "payout", Title = "Refund could not complete",
            Detail = $"A buyer in \"{lotteryTitle}\" could not be refunded ({reason}). Recorded as a pending refund claim — investigate, then retry.",
            Data = new { lottery_id = lotteryId, user_id = userId, reason },
            DedupKey = $"refund_failed_{lotteryId}", Source = "refund",
        }, ct);
    }

    private Task AlertReconcileAsync(string lotteryId, string userId, string lotteryTitle, CancellationToken ct)
        => alerts.RaiseAsync(new RaiseAlert
        {
            Level = "warn", Category = "payout", Title = "Refund could not be confirmed",
            Detail = $"A refund in \"{lotteryTitle}\" was attempted but not confirmed — the transfer may have gone out. Do NOT re-pay blindly; check the chain, then reconcile.",
            Data = new { lottery_id = lotteryId, user_id = userId },
            DedupKey = $"refund_reconcile_{lotteryId}", Source = "refund",
        }, ct);

    private sealed record RefundLotteryRow(
        string Status, string Title, string? LotteryWalletAddress, Guid? LotteryWalletId, string Network, string Token);
}
