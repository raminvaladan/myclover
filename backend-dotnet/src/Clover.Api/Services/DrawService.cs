using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Config;
using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>DrawService</c> — the provably-fair draw engine + on-chain prize/fee payout
/// orchestration. Runs both synchronously (manual creator/admin draw routes call
/// <see cref="ExecuteDrawAsync"/>) and via the queue (the worker's <c>draw_execute</c> handler).
/// EVERY step is idempotent + reconcile-safe: an atomic DB claim (<c>claim_lottery_for_draw</c>) + a
/// process-wide <see cref="DrawLock"/> stop double-draws; per-place payout markers
/// (<c>payout_attempted_at</c> / <c>tx_hash</c>) guarantee an at-most-once on-chain prize transfer even
/// under at-least-once redelivery; a winner whose payout can't complete is never lost (recorded as a
/// pending <c>prize_claims</c> row + an admin alert). Signing is delegated to the Go wallet service.
/// </summary>
public sealed class DrawService(
    Db db,
    WalletServiceClient wallet,
    NotificationService notifications,
    QueueClient queue,
    AlertsService alerts,
    IOptions<CloverOptions> options,
    ILogger<DrawService> logger,
    DrawLock drawLock)
{
    private const string SystemUserId = "00000000-0000-0000-0000-000000000001";
    private readonly CloverOptions _cfg = options.Value;

    // ── public entry points ────────────────────────────────────────────────────

    /// <summary>
    /// Claim the lottery for drawing and enqueue a durable <c>draw_execute</c> job (used by the
    /// scheduler for expired + crash-stuck lotteries). Only the caller that wins the atomic claim
    /// enqueues, so there are no duplicate jobs. Returns whether a job was queued.
    /// </summary>
    public async Task<bool> EnqueueDrawAsync(string lotteryId, CancellationToken ct = default)
    {
        bool claimed;
        try { claimed = await ClaimForDrawAsync(lotteryId, ct); }
        catch (Exception e) { logger.LogError("claim_lottery_for_draw({Id}) failed: {Message}", lotteryId, e.Message); return false; }
        if (!claimed) return false; // already drawing/queued recently, or not in a drawable state
        await queue.EnqueueAsync(new { type = "draw_execute", lottery_id = lotteryId }, 0, ct);
        logger.LogInformation("draw enqueued for lottery {Id}", lotteryId);
        return true;
    }

    /// <summary>
    /// Run a draw. <paramref name="alreadyClaimed"/> is true on the queue path (<c>enqueueDraw</c>
    /// already won the claim); a manual draw claims here. Guards against a concurrent in-process draw
    /// of the same lottery, then runs the full (idempotent) payout.
    /// </summary>
    public async Task<object> ExecuteDrawAsync(string lotteryId, bool alreadyClaimed = false, CancellationToken ct = default)
    {
        if (!drawLock.TryAcquire(lotteryId))
        {
            logger.LogWarning("draw for {Id} already in progress — skipping duplicate", lotteryId);
            return new { lottery_id = lotteryId, skipped = "already_in_progress" };
        }
        try
        {
            if (!alreadyClaimed)
            {
                bool claimed;
                try { claimed = await ClaimForDrawAsync(lotteryId, ct); }
                catch (PostgresException e) { throw new BadRequestException($"Failed to claim draw: {e.MessageText}"); }
                if (!claimed)
                {
                    logger.LogWarning("draw for {Id} not claimed (already being drawn) — skipping", lotteryId);
                    return new { lottery_id = lotteryId, skipped = "already_being_drawn" };
                }
            }
            return await RunDrawAsync(lotteryId, ct);
        }
        finally
        {
            drawLock.Release(lotteryId);
        }
    }

    private async Task<bool> ClaimForDrawAsync(string lotteryId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            "select claim_lottery_for_draw(@id::uuid)", new { id = lotteryId }, cancellationToken: ct));
    }

    // ── the draw itself ─────────────────────────────────────────────────────────

    private async Task<object> RunDrawAsync(string lotteryId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);

        var lottery = await conn.QuerySingleOrDefaultAsync<LotteryRow?>(new CommandDefinition(
            """
            select status::text as Status, title as Title, lottery_wallet_address as LotteryWalletAddress,
                   lottery_wallet_id as LotteryWalletId, winner_count as WinnerCount,
                   winners_config::text as WinnersConfigJson, total_collected as TotalCollected,
                   winners_percent as WinnersPercent, platform_fee_percent as PlatformFeePercent,
                   creator_fee_percent as CreatorFeePercent, creator_id as CreatorId,
                   network as Network, token as Token
            from lotteries where id = @id::uuid
            """,
            new { id = lotteryId }, cancellationToken: ct));

        if (lottery is null) throw new NotFoundException("Lottery not found");
        // Idempotent no-op if already finished — a late/duplicate job must not re-run or error.
        if (lottery.Status is "completed" or "cancelled")
        {
            logger.LogInformation("draw skipped — lottery {Id} already {Status}", lotteryId, lottery.Status);
            return new { lottery_id = lotteryId, skipped = lottery.Status };
        }
        if (lottery.Status is not ("active" or "drawing"))
            throw new BadRequestException($"Lottery status is {lottery.Status} — nothing to draw");
        if (string.IsNullOrEmpty(lottery.LotteryWalletAddress) || lottery.LotteryWalletId is null)
            throw new BadRequestException("Lottery wallet not configured");

        logger.LogInformation("=== Starting draw: {Title} ===", lottery.Title);

        // Lock + stamp for recovery (active→drawing normal, drawing→drawing re-entry).
        var locked = await conn.ExecuteAsync(new CommandDefinition(
            """
            update lotteries set status = 'drawing'::lottery_status, draw_enqueued_at = now(), updated_at = now()
            where id = @id::uuid and status in ('active'::lottery_status, 'drawing'::lottery_status)
            """,
            new { id = lotteryId }, cancellationToken: ct));
        // NestJS treats only a DB error as a failure here; a 0-row update is not an error.
        _ = locked;

        var ticketRows = await conn.QueryAsync<(Guid Id, Guid UserId, int Points)>(new CommandDefinition(
            """
            select t.id, t.user_id, coalesce(u.points, 0) as points
            from lottery_tickets t join users u on u.id = t.user_id
            where t.lottery_id = @id::uuid and t.status = 'active'
            """,
            new { id = lotteryId }, cancellationToken: ct));
        var participants = ticketRows
            .Select(t => new Participant(t.UserId.ToString(), t.Id.ToString(), t.Points))
            .ToList();

        var priorWinners = (await conn.QueryAsync<(Guid UserId, Guid TicketId, int Place, string? DrawPool, string? DrawSeed)>(new CommandDefinition(
            "select user_id, ticket_id, place, draw_pool, draw_seed from lottery_winners where lottery_id = @id::uuid order by place asc",
            new { id = lotteryId }, cancellationToken: ct))).ToList();

        if (participants.Count == 0 && priorWinners.Count == 0)
        {
            // No participants and nothing drawn → nobody paid, cancel (no refunds). No-op return.
            await conn.ExecuteAsync(new CommandDefinition(
                "update lotteries set status = 'cancelled'::lottery_status, updated_at = now() where id = @id::uuid",
                new { id = lotteryId }, cancellationToken: ct));
            logger.LogInformation("Lottery {Id} cancelled — no participants", lotteryId);
            return new { lottery_id = lotteryId, status = "cancelled", reason = "no participants" };
        }

        DrawResult drawResult;
        if (priorWinners.Count > 0)
        {
            logger.LogInformation("Resuming draw for {Id} — {N} winner(s) already recorded", lotteryId, priorWinners.Count);
            drawResult = new DrawResult(
                priorWinners.Select(w => new DrawWinner(w.UserId.ToString(), w.TicketId.ToString(), w.Place, w.DrawPool ?? "random")).ToList(),
                priorWinners[0].DrawSeed ?? "", "", "");
        }
        else
        {
            var wanted = Math.Min(lottery.WinnerCount, participants.Count);
            logger.LogInformation("Participants: {P} | Winners configured: {W} | Drawing: {D}", participants.Count, lottery.WinnerCount, wanted);

            // Monthly top-3 cap: a user may not take places 1–3 more than 2× per calendar month (lower
            // places are uncapped). Load the users who already hit that cap this month so the draw re-rolls
            // any top-3 slot that lands on them (they stay eligible for places ≥4). won_at is stamped at
            // draw time whether the prize was paid or left pending, so this counts being DRAWN into the top
            // three, not merely being paid.
            var cappedUsers = (await conn.QueryAsync<Guid>(new CommandDefinition(
                """
                select user_id from lottery_winners
                where place <= 3 and won_at >= date_trunc('month', now())
                group by user_id having count(distinct lottery_id) >= 2
                """,
                cancellationToken: ct))).Select(u => u.ToString()).ToHashSet();
            if (cappedUsers.Count > 0)
                logger.LogInformation("Monthly top-3 cap active — {N} user(s) barred from places 1–3", cappedUsers.Count);

            drawResult = FairDraw(participants, wanted, cappedUsers);
            logger.LogInformation("Draw seed: {Seed}", drawResult.Seed);
        }
        var effectiveWinnerCount = drawResult.Winners.Count;

        var totalSun = lottery.TotalCollected;
        var prizePoolSun = totalSun * lottery.WinnersPercent / 100;
        var platformFeeSun = totalSun * lottery.PlatformFeePercent / 100;
        var creatorFeeSun = totalSun * lottery.CreatorFeePercent / 100;

        // Re-normalize the configured place percentages across the winners actually drawn.
        var cfg = ParseWinnersConfig(lottery.WinnersConfigJson);
        int CfgPercentFor(int place) => cfg.TryGetValue(place, out var p)
            ? p
            : (effectiveWinnerCount > 0 ? (int)Math.Floor(100.0 / effectiveWinnerCount) : 0);
        var percentSum = drawResult.Winners.Sum(w => CfgPercentFor(w.Place));
        if (percentSum == 0) percentSum = 1;

        // Persist the drawn winners up-front (no tx yet) when drawing fresh (idempotent resume anchor).
        if (priorWinners.Count == 0)
        {
            foreach (var w in drawResult.Winners)
            {
                var prizeSun = prizePoolSun * CfgPercentFor(w.Place) / percentSum;
                var percent = (int)Math.Round((double)CfgPercentFor(w.Place) / percentSum * 100, MidpointRounding.AwayFromZero);
                await UpsertWinnerAsync(conn, lotteryId, w.UserId, w.TicketId, w.Place, prizeSun, percent, w.Pool, drawResult.Seed, ct);
            }
        }

        // Resolve the platform-fee treasury wallet scoped to the LOTTERY's settlement network. The env
        // fallback wallet is a TRON wallet, so it only applies to TRON-family networks.
        //
        // The gas wallet is RETIRED (Phase 3 removed it from payouts; Phase 6 removed it entirely). In the
        // native-coin model prizes + fees pay DIRECT from the lottery wallet, and each transfer's network
        // burn is covered by a small fee-reserve withheld from the amount sent (see PayRecipientAsync), so
        // the lottery wallet needs NO external gas top-up. The freed treasury slot is replaced by the Pro
        // wallet (Pro-subscription income). `gas` below is the per-chain ChainGas STRATEGY, not a wallet.
        var gas = ChainGas.For(lottery.Network);
        var feeWallet = await GetActiveWalletAsync("platform_fee", lottery.Network, ct);
        var envFeeId = gas.IsTron ? _cfg.PlatformFeeWalletId : null;
        var envFeeAddr = gas.IsTron ? _cfg.PlatformFeeWalletAddress : null;
        var feeWalletId = feeWallet?.WalletId ?? envFeeId;
        var feeWalletAddress = feeWallet?.Address ?? envFeeAddr;
        logger.LogInformation("Treasury ({Network}) → fee: {Fee} | fee-reserve/transfer: {Reserve} smallest (from-amount)",
            lottery.Network, feeWalletAddress, gas.NativeFeeReserveSmallest);

        var lotteryWalletId = lottery.LotteryWalletId!.Value.ToString();
        var lotteryWalletAddress = lottery.LotteryWalletAddress!;

        // ── pay winners (idempotent — already-paid places are skipped) ──
        var winnerResults = new List<Dictionary<string, object?>>();
        var winnerUserIds = new HashSet<string>();

        foreach (var winner in drawResult.Winners)
        {
            var cfgPercent = CfgPercentFor(winner.Place);
            var percent = (int)Math.Round((double)cfgPercent / percentSum * 100, MidpointRounding.AwayFromZero);
            var prizeSun = prizePoolSun * cfgPercent / percentSum;

            winnerUserIds.Add(winner.UserId); // a drawn winner is final regardless of payout outcome

            // The prize settles in the lottery's native coin, so pay the winner's wallet ON THE LOTTERY'S
            // NETWORK. Multi-chain: a user holds one wallet per network (wallets is UNIQUE(user_id, network)),
            // so scope by network → at most one row. An UNSCOPED lookup returns several rows for a multi-chain
            // winner: QuerySingleOrDefault would THROW and abort the draw, and the old count==1 fallback wrongly
            // treated such winners as "no wallet". No wallet on this chain → null → a pending claim (they can
            // claim later, which pays the correct-chain wallet).
            var winnerWallet = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
                "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
                new { uid = winner.UserId, net = lottery.Network }, cancellationToken: ct));

            if (winnerWallet is null)
            {
                logger.LogWarning("No active wallet for winner {Uid} (#{Place})", winner.UserId, winner.Place);
                await RecordUnpaidWinnerAsync(conn, lotteryId, lottery.Title, winner, prizeSun, percent, drawResult.Seed, "no active wallet", ct);
                winnerResults.Add(new() { ["place"] = winner.Place, ["pool"] = winner.Pool, ["prize_usdt"] = prizeSun / 1e6, ["status"] = "pending_claim", ["reason"] = "no active wallet" });
                continue;
            }

            try
            {
                var result = await PayRecipientAsync(conn, new PayOpts(
                    UserId: winner.UserId, WalletId: winnerWallet.Value.Id.ToString(), WalletAddress: winnerWallet.Value.DepositAddress,
                    PrizeSun: prizeSun, TxType: "prize",
                    Note: $"🏆 Prize #{winner.Place} ({percent}%) — {lottery.Title}",
                    LotteryId: lotteryId, LotteryWalletId: lotteryWalletId, LotteryWalletAddress: lotteryWalletAddress,
                    Network: lottery.Network, Token: lottery.Token,
                    WinnerPlace: winner.Place, WinnerPool: winner.Pool, WinnerPercent: percent,
                    TicketId: winner.TicketId, DrawSeed: drawResult.Seed), ct);

                if (result.Status == "paid")
                {
                    await AwardPointsAsync(conn, winner.UserId, lotteryId, 100 * (lottery.WinnerCount - winner.Place + 1), ct);
                    // Winner is told the gross prize they won AND the net actually received; the difference
                    // is the blockchain network fee withheld from the amount (native-coin-only), not a cut.
                    var grossNative = prizeSun / 1e6;
                    var netNative = grossNative - (result.TrxFee ?? 0);
                    await notifications.NotifyLotteryWonAsync(winner.UserId, lottery.Title, lotteryId, winner.Place, grossNative, lottery.Token, netNative, ct);
                }

                logger.LogInformation("Winner #{Place}: {Status} — {Usdt} USDT", winner.Place, result.Status, prizeSun / 1e6);
                var row = new Dictionary<string, object?> { ["place"] = winner.Place, ["pool"] = winner.Pool, ["prize_usdt"] = prizeSun / 1e6, ["status"] = result.Status };
                if (result.TxHash is not null) row["tx_hash"] = result.TxHash;
                if (result.TrxFee is not null) row["trx_fee"] = result.TrxFee;
                if (result.Reason is not null) row["reason"] = result.Reason;
                winnerResults.Add(row);
            }
            catch (Exception e)
            {
                logger.LogError("Failed to pay winner #{Place}: {Message}", winner.Place, e.Message);
                await RecordUnpaidWinnerAsync(conn, lotteryId, lottery.Title, winner, prizeSun, percent, drawResult.Seed, e.Message, ct);
                winnerResults.Add(new() { ["place"] = winner.Place, ["pool"] = winner.Pool, ["prize_usdt"] = prizeSun / 1e6, ["status"] = "pending_claim", ["reason"] = e.Message });
            }
        }

        // ── platform fee ── (skip if no fee wallet on this network — e.g. an EVM chain not yet funded)
        if (!string.IsNullOrEmpty(feeWalletAddress))
        {
            try
            {
                var pfWalletId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                    "select id from wallets where deposit_address = @addr", new { addr = feeWalletAddress }, cancellationToken: ct));
                await PayRecipientAsync(conn, new PayOpts(
                    UserId: SystemUserId, WalletId: pfWalletId?.ToString() ?? feeWalletId!, WalletAddress: feeWalletAddress,
                    PrizeSun: platformFeeSun, TxType: "platform_fee",
                    Note: $"Platform fee ({lottery.PlatformFeePercent}%) — {lottery.Title}",
                    LotteryId: lotteryId, LotteryWalletId: lotteryWalletId, LotteryWalletAddress: lotteryWalletAddress,
                    Network: lottery.Network, Token: lottery.Token), ct);
                logger.LogInformation("Platform fee: {Usdt} USDT ✓", platformFeeSun / 1e6);
            }
            catch (Exception e) { logger.LogError("Platform fee failed: {Message}", e.Message); }
        }
        else
        {
            logger.LogWarning("Platform fee skipped — no active platform_fee wallet on {Network}", lottery.Network);
        }

        // ── creator fee ──
        try
        {
            // Creator fee → the creator's wallet ON THE LOTTERY'S NETWORK (multi-chain: one wallet per
            // network; an unscoped QuerySingleOrDefault THROWS for a creator with wallets on several chains).
            var cw = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
                "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
                new { uid = lottery.CreatorId.ToString(), net = lottery.Network }, cancellationToken: ct));
            if (cw is not null)
            {
                await PayRecipientAsync(conn, new PayOpts(
                    UserId: lottery.CreatorId.ToString(), WalletId: cw.Value.Id.ToString(), WalletAddress: cw.Value.DepositAddress,
                    PrizeSun: creatorFeeSun, TxType: "creator_fee",
                    Note: $"Creator fee ({lottery.CreatorFeePercent}%) — {lottery.Title}",
                    LotteryId: lotteryId, LotteryWalletId: lotteryWalletId, LotteryWalletAddress: lotteryWalletAddress,
                    Network: lottery.Network, Token: lottery.Token), ct);
                logger.LogInformation("Creator fee: {Usdt} USDT ✓", creatorFeeSun / 1e6);
                await notifications.NotifyCreatorEarningsAsync(lottery.CreatorId.ToString(), lottery.Title, lotteryId, creatorFeeSun / 1e6, ct);
            }
        }
        catch (Exception e) { logger.LogError("Creator fee failed: {Message}", e.Message); }

        // ── sweep the residual gas-reserve buffer back to the platform treasury ──
        // Native-coin-only withholds a fixed fee-reserve per payout (ChainGas.NativeFeeReserveSmallest) to
        // cover each transfer's on-chain burn; the real burn is smaller, so the unused reserve accumulates in
        // the lottery wallet (≈ reserve × payouts). Drain it to the platform-fee treasury so a completed
        // lottery strands no funds. Best-effort — a sweep failure never blocks completion.
        try
        {
            await SweepResidualAsync(conn, lotteryId, lotteryWalletId, lotteryWalletAddress,
                feeWalletId, feeWalletAddress, lottery.Network, lottery.Token, effectiveWinnerCount,
                gas.NativeFeeReserveSmallest, ct);
        }
        catch (Exception e) { logger.LogError("Residual sweep failed for {Id}: {Message}", lotteryId, e.Message); }

        // ── lottery completed ──
        await conn.ExecuteAsync(new CommandDefinition(
            "update lotteries set status = 'completed'::lottery_status, drawn_at = now(), updated_at = now() where id = @id::uuid",
            new { id = lotteryId }, cancellationToken: ct));

        // ── notify non-winning participants (best-effort bulk) ──
        var allTicketUsers = (await conn.QueryAsync<Guid>(new CommandDefinition(
            "select user_id from lottery_tickets where lottery_id = @id::uuid", new { id = lotteryId }, cancellationToken: ct)))
            .Select(u => u.ToString()).ToList();
        var nonWinners = allTicketUsers.Where(uid => !winnerUserIds.Contains(uid)).ToList();
        await notifications.InsertLotteryClosedBulkAsync(nonWinners, lottery.Title, lotteryId, ct);

        logger.LogInformation("=== Lottery {Id} COMPLETED ===", lotteryId);

        return new
        {
            lottery_id = lotteryId,
            title = lottery.Title,
            draw_seed = drawResult.Seed,
            pool_a_hash = drawResult.PoolAHash,
            pool_b_hash = drawResult.PoolBHash,
            total_participants = participants.Count,
            winners = winnerResults,
            totals = new
            {
                collected_usdt = totalSun / 1e6,
                prize_pool_usdt = prizePoolSun / 1e6,
                platform_fee_usdt = platformFeeSun / 1e6,
                creator_fee_usdt = creatorFeeSun / 1e6,
            },
        };
    }

    // ── one recipient payout (prize / platform_fee / creator_fee) ──
    private async Task<PayResult> PayRecipientAsync(NpgsqlConnection conn, PayOpts o, CancellationToken ct)
    {
        // Idempotency gate — never pay the same thing twice on a retry.
        if (o.TxType == "prize" && o.WinnerPlace is not null)
        {
            var ex = await conn.QuerySingleOrDefaultAsync<(string? TxHash, DateTimeOffset? PayoutAttemptedAt)?>(new CommandDefinition(
                "select tx_hash, payout_attempted_at from lottery_winners where lottery_id = @lid::uuid and place = @place",
                new { lid = o.LotteryId, place = o.WinnerPlace }, cancellationToken: ct));
            if (ex?.TxHash is { Length: > 0 }) return new PayResult("already_paid", TxHash: ex.Value.TxHash);
            if (ex?.PayoutAttemptedAt is not null)
            {
                // A prior attempt may have sent the transfer but not recorded the hash → reconcile, never re-pay.
                logger.LogError("Winner #{Place} payout attempted but unconfirmed — NOT re-paying; needs reconcile", o.WinnerPlace);
                var wrId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                    "select id from lottery_winners where lottery_id = @lid::uuid and place = @place",
                    new { lid = o.LotteryId, place = o.WinnerPlace }, cancellationToken: ct));
                await UpsertPrizeClaimAsync(conn, o.LotteryId, o.UserId, wrId, o.PrizeSun, ct);
                return new PayResult("needs_reconcile");
            }
        }
        else if (o.TxType != "prize")
        {
            var feeTx = await conn.QuerySingleOrDefaultAsync<(string? TxHash, bool Found)?>(new CommandDefinition(
                "select tx_hash, true as found from transactions where lottery_id = @lid::uuid and type = @type::tx_type limit 1",
                new { lid = o.LotteryId, type = o.TxType }, cancellationToken: ct));
            if (feeTx is not null) return new PayResult("already_paid", TxHash: feeTx.Value.TxHash);
        }

        // Native-coin-only (Phase 3): the gas wallet is retired, so the LOTTERY wallet pays this transfer's
        // network burn from its OWN balance. Withhold a small per-transfer fee-reserve from the amount sent
        // — the withheld native coin covers the burn, so no external gas top-up is needed. The recipient
        // nets (amount − reserve); that shortfall is the NETWORK FEE, not a platform cut. A recipient needs
        // no native gas to RECEIVE, so there is still no recipient-balance gate; if the lottery wallet is
        // short the transfer throws and the caller records a pending claim.
        var feeReserve = ChainGas.For(o.Network).NativeFeeReserveSmallest;
        var sendAmount = o.PrizeSun - feeReserve;
        if (sendAmount <= 0)
            throw new BadRequestException(
                $"{o.TxType} amount {o.PrizeSun} ≤ network fee reserve {feeReserve} on {o.Network} — too small to transfer");

        // Mark BEFORE transferring so a crash in the transfer↔record gap is detected on retry (→ reconcile).
        if (o.TxType == "prize" && o.WinnerPlace is not null)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update lottery_winners set payout_attempted_at = now() where lottery_id = @lid::uuid and place = @place",
                new { lid = o.LotteryId, place = o.WinnerPlace }, cancellationToken: ct));
        }

        // Send the NATIVE prize/fee, NET of the fee-reserve. amount_smallest is the native smallest-unit
        // integer as a string (overflow-safe); the Go native endpoint parses it as a big integer.
        var txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
        {
            from_wallet_id = o.LotteryWalletId,
            from_wallet_address = o.LotteryWalletAddress,
            to_address = o.WalletAddress,
            amount_smallest = sendAmount.ToString(CultureInfo.InvariantCulture),
            network = o.Network,
        }, ct);

        if (o.TxType == "prize")
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into lottery_winners (lottery_id, user_id, ticket_id, place, prize_amount, prize_percent, tx_hash, paid_at, draw_pool, draw_seed)
                values (@lid::uuid, @uid::uuid, @tid::uuid, @place, @prize, @percent, @tx, now(), @pool, @seed)
                on conflict (lottery_id, place) do update set
                  user_id = excluded.user_id, ticket_id = excluded.ticket_id, prize_amount = excluded.prize_amount,
                  prize_percent = excluded.prize_percent, tx_hash = excluded.tx_hash, paid_at = excluded.paid_at,
                  draw_pool = excluded.draw_pool, draw_seed = excluded.draw_seed
                """,
                new { lid = o.LotteryId, uid = o.UserId, tid = o.TicketId, place = o.WinnerPlace, prize = o.PrizeSun, percent = o.WinnerPercent ?? 0, tx = txHash, pool = o.WinnerPool, seed = o.DrawSeed },
                cancellationToken: ct));
        }

        // Ledger row stamped with the lottery's OWN settlement coin + network (native-coin-only) and the NET
        // amount actually sent on-chain (prize/fee − fee-reserve) so the ledger + the user's wallet activity
        // match the real transfer and the on-chain tx. This also fixes the prior latent bug that stamped
        // every value tx with active_network_dbvalue() (the globally-active network) instead of the
        // lottery's own network.
        await conn.ExecuteAsync(new CommandDefinition(
            """
            insert into transactions (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
            values (@uid::uuid, @wid::uuid, @type::tx_type, 'completed'::tx_status, @amount, @currency, @network, @from, @to, @tx, @lid::uuid, @note, now())
            """,
            new { uid = o.UserId, wid = o.WalletId, type = o.TxType, amount = sendAmount, currency = o.Token, network = o.Network, from = o.LotteryWalletAddress, to = o.WalletAddress, tx = txHash, lid = o.LotteryId, note = o.Note },
            cancellationToken: ct));

        // Pace successive on-chain transfers from the lottery wallet. (No separate network-fee row: a native
        // transfer burns its gas from the very coin being sent, so — unlike a token transfer whose TRX gas
        // was isolable by a recipient balance diff — the gas cost is implicit in the lottery wallet's funded
        // buffer and cannot be attributed to the recipient.)
        await Task.Delay(2000, ct);

        return new PayResult("paid", TxHash: txHash, TrxFee: feeReserve / 1e6);
    }

    // Drain the lottery wallet's residual (the unused per-transfer gas reserve) to the platform-fee treasury
    // after payouts, so a completed lottery strands no funds. SAFE by construction:
    //   • idempotent — at most one 'sweep' tx per lottery;
    //   • NEVER sweeps money owed to unpaid winners — pending prize_claims are reserved out;
    //   • a sanity ceiling SKIPS (never over-sweeps) if the balance looks like it still holds an
    //     unconfirmed payout, so a genuine prize can never be swept to the treasury by mistake.
    private async Task SweepResidualAsync(NpgsqlConnection conn, string lotteryId, string lotteryWalletId,
        string lotteryWalletAddress, string? feeWalletId, string? feeWalletAddress, string network, string token,
        int winnerCount, long feeReserve, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(feeWalletAddress)) return; // no treasury on this network → nowhere to send

        // Idempotency — at most one residual sweep per lottery (survives an idempotent re-draw).
        var alreadySwept = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            "select exists(select 1 from transactions where lottery_id = @lid::uuid and type = 'sweep'::tx_type)",
            new { lid = lotteryId }, cancellationToken: ct));
        if (alreadySwept) { logger.LogInformation("Residual already swept for {Id} — skipping", lotteryId); return; }

        // Let the final payout confirm on-chain before reading the balance (TRON ~3s blocks; the last payout
        // already had its own 2s pace-delay, so this is ≥7s since it was broadcast).
        await Task.Delay(5000, ct);

        // Money owed to winners with no wallet on this chain stays in the lottery wallet as PENDING claims —
        // never sweep it. Reserve the gross prize per pending claim (conservative: covers the later payout + gas).
        var pendingClaimsSun = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            "select coalesce(sum(prize_amount), 0)::bigint from prize_claims where lottery_id = @lid::uuid and status = 'pending'",
            new { lid = lotteryId }, cancellationToken: ct));

        var bal = await wallet.GetTreasuryBalanceOrNullAsync(lotteryWalletAddress, network, ct);
        if (bal is null) { logger.LogWarning("Residual sweep for {Id}: balance unavailable — skipping", lotteryId); return; }
        var balanceSun = (long)Math.Round(bal.Trx * 1_000_000);

        // Sweepable = balance − money reserved for pending claims − this sweep's own gas buffer.
        var sweepable = balanceSun - pendingClaimsSun - feeReserve;
        if (sweepable <= feeReserve)
        {
            logger.LogInformation("Residual sweep for {Id}: nothing to sweep (balance {B}, pending {P})", lotteryId, balanceSun, pendingClaimsSun);
            return;
        }

        // Safety ceiling — the residual is only the unused gas reserve (≈ reserve × the outgoing transfers,
        // ≤ winners + 2 fees). If it's far larger, a real payout is probably still unconfirmed (or there is an
        // accounting gap): SKIP rather than risk sweeping a genuine prize. It just stays this once — no fund
        // loss, and no regression vs. today's behaviour.
        var ceiling = feeReserve * (winnerCount + 4);
        if (sweepable > ceiling)
        {
            logger.LogWarning("Residual sweep for {Id} skipped — sweepable {S} exceeds safety ceiling {C} (unconfirmed payout?)", lotteryId, sweepable, ceiling);
            return;
        }

        var pfWalletId = feeWalletId ?? (await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "select id from wallets where deposit_address = @addr", new { addr = feeWalletAddress }, cancellationToken: ct)))?.ToString();
        if (string.IsNullOrEmpty(pfWalletId)) { logger.LogWarning("Residual sweep for {Id}: no platform-fee wallet id — skipping", lotteryId); return; }

        var txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
        {
            from_wallet_id = lotteryWalletId,
            from_wallet_address = lotteryWalletAddress,
            to_address = feeWalletAddress,
            amount_smallest = sweepable.ToString(CultureInfo.InvariantCulture),
            network,
        }, ct);
        if (string.IsNullOrEmpty(txHash)) { logger.LogWarning("Residual sweep for {Id}: transfer returned no hash — not recording", lotteryId); return; }

        await conn.ExecuteAsync(new CommandDefinition(
            """
            insert into transactions (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
            values (@uid::uuid, @wid::uuid, 'sweep'::tx_type, 'completed'::tx_status, @amount, @currency, @network, @from, @to, @tx, @lid::uuid, @note, now())
            """,
            new { uid = SystemUserId, wid = pfWalletId, amount = sweepable, currency = token, network, from = lotteryWalletAddress, to = feeWalletAddress, tx = txHash, lid = lotteryId, note = "Residual gas-reserve swept to platform treasury" },
            cancellationToken: ct));

        logger.LogInformation("Residual swept for {Id}: {Native} {Token} → platform treasury", lotteryId, sweepable / 1e6, token);
    }

    // A winner whose payout can't complete is never lost: persist the winner + a pending prize_claim
    // and surface an admin alert (coalesced per lottery).
    private async Task RecordUnpaidWinnerAsync(NpgsqlConnection conn, string lotteryId, string lotteryTitle,
        DrawWinner winner, long prizeSun, int percent, string seed, string reason, CancellationToken ct)
    {
        try
        {
            var winnerId = await UpsertWinnerReturningIdAsync(conn, lotteryId, winner.UserId, winner.TicketId, winner.Place, prizeSun, percent, winner.Pool, seed, ct);
            await UpsertPrizeClaimAsync(conn, lotteryId, winner.UserId, winnerId, prizeSun, ct);
            logger.LogWarning("Winner #{Place} recorded as PENDING claim ({Usdt} USDT) — {Reason}", winner.Place, prizeSun / 1e6, reason);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "warn", Category = "payout", Title = "Prize payout could not complete",
                Detail = $"A winner in \"{lotteryTitle}\" could not be paid ({reason}). Recorded as a pending claim — check the lottery wallet balance / the wallet service, then retry the payout.",
                Data = new { lottery_id = lotteryId, place = winner.Place, prize_sun = prizeSun, reason },
                DedupKey = $"payout_failed_{lotteryId}", Source = "draw",
            }, ct);
        }
        catch (Exception e)
        {
            logger.LogError("Could not record pending winner #{Place}: {Message}", winner.Place, e.Message);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "payout", Title = "Prize could not be paid or recorded",
                Detail = $"A winner in \"{lotteryTitle}\" (#{winner.Place}, {prizeSun / 1e6} USDT) failed to pay and the pending-claim write also failed ({e.Message}). Investigate so the prize is not lost.",
                Data = new { lottery_id = lotteryId, place = winner.Place, prize_sun = prizeSun },
                DedupKey = $"payout_unrecorded_{lotteryId}_{winner.Place}", Source = "draw",
            }, ct);
        }
    }

    // ── small DB helpers ──

    private static Task UpsertWinnerAsync(NpgsqlConnection conn, string lotteryId, string userId, string ticketId,
        int place, long prizeSun, int percent, string pool, string seed, CancellationToken ct)
        => conn.ExecuteAsync(new CommandDefinition(
            """
            insert into lottery_winners (lottery_id, user_id, ticket_id, place, prize_amount, prize_percent, draw_pool, draw_seed)
            values (@lid::uuid, @uid::uuid, @tid::uuid, @place, @prize, @percent, @pool, @seed)
            on conflict (lottery_id, place) do update set
              user_id = excluded.user_id, ticket_id = excluded.ticket_id, prize_amount = excluded.prize_amount,
              prize_percent = excluded.prize_percent, draw_pool = excluded.draw_pool, draw_seed = excluded.draw_seed
            """,
            new { lid = lotteryId, uid = userId, tid = ticketId, place, prize = prizeSun, percent, pool, seed }, cancellationToken: ct));

    private static Task<Guid?> UpsertWinnerReturningIdAsync(NpgsqlConnection conn, string lotteryId, string userId, string ticketId,
        int place, long prizeSun, int percent, string? pool, string? seed, CancellationToken ct)
        => conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            """
            insert into lottery_winners (lottery_id, user_id, ticket_id, place, prize_amount, prize_percent, draw_pool, draw_seed)
            values (@lid::uuid, @uid::uuid, @tid::uuid, @place, @prize, @percent, @pool, @seed)
            on conflict (lottery_id, place) do update set
              user_id = excluded.user_id, ticket_id = excluded.ticket_id, prize_amount = excluded.prize_amount,
              prize_percent = excluded.prize_percent, draw_pool = excluded.draw_pool, draw_seed = excluded.draw_seed
            returning id
            """,
            new { lid = lotteryId, uid = userId, tid = ticketId, place, prize = prizeSun, percent, pool, seed }, cancellationToken: ct));

    private static Task UpsertPrizeClaimAsync(NpgsqlConnection conn, string lotteryId, string userId, Guid? winnerId, long prizeSun, CancellationToken ct)
        => conn.ExecuteAsync(new CommandDefinition(
            """
            insert into prize_claims (lottery_id, user_id, winner_id, prize_amount, status)
            values (@lid::uuid, @uid::uuid, @wid, @prize, 'pending')
            on conflict (lottery_id, user_id) do update set
              winner_id = excluded.winner_id, prize_amount = excluded.prize_amount, status = excluded.status
            """,
            new { lid = lotteryId, uid = userId, wid = winnerId, prize = prizeSun }, cancellationToken: ct));

    private static async Task AwardPointsAsync(NpgsqlConnection conn, string userId, string lotteryId, int points, CancellationToken ct)
    {
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "select award_points_for_ticket(@uid::uuid, @lid::uuid, @points)",
                new { uid = userId, lid = lotteryId, points }, cancellationToken: ct));
        }
        catch { /* best-effort (NestJS ignores the RPC error) */ }
    }

    private async Task<(string WalletId, string Address)?> GetActiveWalletAsync(string role, string network, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<(Guid? WalletId, string? Address)?>(new CommandDefinition(
            "select wallet_id, address from platform_wallets where role = @role and network = @network and is_active = true",
            new { role, network }, cancellationToken: ct));
        if (row is null || row.Value.WalletId is null || string.IsNullOrEmpty(row.Value.Address)) return null;
        return (row.Value.WalletId.Value.ToString(), row.Value.Address!);
    }

    // ── provably-fair draw (crypto) ──

    private static double CryptoRandom()
    {
        Span<byte> buf = stackalloc byte[4];
        RandomNumberGenerator.Fill(buf);
        uint v = ((uint)buf[0] << 24) | ((uint)buf[1] << 16) | ((uint)buf[2] << 8) | buf[3];
        return v / (double)0xFFFFFFFF;
    }

    private static Participant? WeightedPick(List<Participant> participants, HashSet<string> used, HashSet<string>? alsoExclude = null)
    {
        var available = participants.Where(p => !used.Contains(p.UserId) && (alsoExclude is null || !alsoExclude.Contains(p.UserId))).ToList();
        if (available.Count == 0) return null;
        var totalPoints = available.Sum(p => Math.Max(p.Points, 1));
        var roll = CryptoRandom() * totalPoints;
        foreach (var p in available)
        {
            roll -= Math.Max(p.Points, 1);
            if (roll <= 0) return p;
        }
        return available[^1];
    }

    private static Participant? RandomPick(List<Participant> participants, HashSet<string> used, HashSet<string>? alsoExclude = null)
    {
        var available = participants.Where(p => !used.Contains(p.UserId) && (alsoExclude is null || !alsoExclude.Contains(p.UserId))).ToList();
        if (available.Count == 0) return null;
        return available[(int)Math.Floor(CryptoRandom() * available.Count)];
    }

    // One place = a fair 50/50 coin flip between two pools: the POINTS pool (users with points>0, picked
    // weighted by points → "merit") and the NO-POINTS pool (points=0, picked uniformly → "random"). If one
    // pool is empty (after exclusions) the other is used. <paramref name="alsoExclude"/> removes the
    // monthly-capped users from a top-3 pick. Returns null only when both pools are exhausted.
    private static (Participant Winner, string Pool)? PickForPlace(
        List<Participant> withPoints, List<Participant> noPoints, HashSet<string> used, HashSet<string>? alsoExclude)
    {
        bool Eligible(Participant p) => !used.Contains(p.UserId) && (alsoExclude is null || !alsoExclude.Contains(p.UserId));
        var hasPoints = withPoints.Any(Eligible);
        var hasNoPoints = noPoints.Any(Eligible);
        if (!hasPoints && !hasNoPoints) return null;

        // Fair coin only when BOTH pools can supply a candidate; otherwise fall to the non-empty pool.
        var pickPoints = hasPoints && (!hasNoPoints || CryptoRandom() < 0.5);
        var winner = pickPoints
            ? WeightedPick(withPoints, used, alsoExclude)
            : RandomPick(noPoints, used, alsoExclude);
        return winner is null ? null : (winner, pickPoints ? "merit" : "random");
    }

    // Provably-fair draw. For EVERY place, PickForPlace runs an independent 50/50 coin flip between the
    // points pool (weighted by points) and the no-points pool (uniform). The participants list holds one
    // entry per ACTIVE TICKET, so a user with N tickets appears N times in whichever pool they belong to →
    // more tickets, more chances in both. A user wins at most once (usedUsers). The monthly top-3 cap bars
    // capped users from places 1–3 only; they stay eligible for places ≥4.
    private static DrawResult FairDraw(List<Participant> participants, int winnerCount, HashSet<string> cappedUsers)
    {
        var seed = Sha256Hex(
            string.Join(",", participants.Select(p => p.UserId).OrderBy(x => x, StringComparer.Ordinal))
            + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        var poolAHash = Sha256Hex(
            string.Join(",", participants.Select(p => $"{p.UserId}:{p.Points}").OrderBy(x => x, StringComparer.Ordinal)));
        var poolBHash = Sha256Hex(
            string.Join(",", participants.Select(p => p.UserId).OrderBy(x => x, StringComparer.Ordinal)));

        // Split the (one-entry-per-active-ticket) participants into the two draw pools by points.
        var withPoints = participants.Where(p => p.Points > 0).ToList();
        var noPoints = participants.Where(p => p.Points <= 0).ToList();

        var winners = new List<DrawWinner>();
        var usedUsers = new HashSet<string>();

        for (var place = 1; place <= winnerCount; place++)
        {
            // Places 1–3 exclude the monthly-capped users; places ≥4 are uncapped.
            var capExclude = place <= 3 ? cappedUsers : null;
            var pick = PickForPlace(withPoints, noPoints, usedUsers, capExclude);
            // If every remaining candidate for a top-3 slot is capped, fill it anyway (a paid place beats an
            // empty one) by re-picking without the cap exclusion.
            if (pick is null && capExclude is { Count: > 0 })
                pick = PickForPlace(withPoints, noPoints, usedUsers, null);
            if (pick is null) break; // no eligible participants remain
            usedUsers.Add(pick.Value.Winner.UserId);
            winners.Add(new DrawWinner(pick.Value.Winner.UserId, pick.Value.Winner.TicketId, place, pick.Value.Pool));
        }

        return new DrawResult(winners, seed, poolAHash, poolBHash);
    }

    // SHA256.HashData is static + thread-safe — safe under the worker's concurrent draws.
    private static string Sha256Hex(string input)
        => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)));

    private static Dictionary<int, int> ParseWinnersConfig(string? json)
    {
        var map = new Dictionary<int, int>();
        if (string.IsNullOrEmpty(json)) return map;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return map;
            foreach (var el in doc.RootElement.EnumerateArray())
            {
                if (el.ValueKind != JsonValueKind.Object) continue;
                if (el.TryGetProperty("place", out var pl) && pl.ValueKind == JsonValueKind.Number && pl.TryGetInt32(out var place)
                    && el.TryGetProperty("percent", out var pc) && pc.ValueKind == JsonValueKind.Number && pc.TryGetInt32(out var percent))
                    map[place] = percent;
            }
        }
        catch { /* malformed config → all places fall back to the even split */ }
        return map;
    }

    private sealed record LotteryRow(
        string Status, string Title, string? LotteryWalletAddress, Guid? LotteryWalletId,
        int WinnerCount, string? WinnersConfigJson, long TotalCollected,
        int WinnersPercent, int PlatformFeePercent, int CreatorFeePercent, Guid CreatorId,
        string Network, string Token);

    private sealed record Participant(string UserId, string TicketId, int Points);
    private sealed record DrawWinner(string UserId, string TicketId, int Place, string Pool);
    private sealed record DrawResult(List<DrawWinner> Winners, string Seed, string PoolAHash, string PoolBHash);

    private sealed record PayOpts(
        string UserId, string WalletId, string WalletAddress, long PrizeSun, string TxType,
        string Note, string LotteryId, string LotteryWalletId, string LotteryWalletAddress,
        string Network, string Token,
        int? WinnerPlace = null, string? WinnerPool = null, int? WinnerPercent = null,
        string? TicketId = null, string? DrawSeed = null);

    private sealed record PayResult(string Status, string? TxHash = null, double? TrxFee = null, string? Reason = null);
}
