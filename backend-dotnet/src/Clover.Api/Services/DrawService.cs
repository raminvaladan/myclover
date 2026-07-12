using System.Globalization;
using System.Numerics;
using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Config;
using Clover.Core.Data;
using Clover.Core.Draw;
using Dapper;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The provably-fair "Live Glass Draw" engine + on-chain prize/fee payout. Two phases (Phase 2 of the
/// redesign):
///   • SEAL (<see cref="SealAsync"/>): when a lottery closes (time end / target hit) it is FROZEN — the
///     participant line + their weights are snapshotted, a secret server seed is committed
///     (SHA256(server_seed) published), a FUTURE beacon block height is chosen, and a countdown is set
///     (<c>draw_scheduled_at</c>). Nothing is drawn yet.
///   • REVEAL (<see cref="ExecuteDrawAsync"/> → <see cref="RunDrawAsync"/>): after the countdown the beacon
///     block hash is now final; the master seed = SHA256(server_seed | block_hash | participants_hash)
///     deterministically drives <see cref="ProvablyFairDraw"/> over the FROZEN line, and the winners are
///     paid. Anyone can recompute the result from the published seeds — see the transcript tables.
///
/// EVERY step stays idempotent + reconcile-safe: an atomic DB claim (<c>claim_lottery_for_draw</c>, now
/// sealed→drawing) + a process-wide <see cref="DrawLock"/> stop double-draws; per-place payout markers
/// (<c>payout_attempted_at</c> / <c>tx_hash</c>) guarantee an at-most-once on-chain prize transfer even
/// under at-least-once redelivery; a winner whose payout can't complete is recorded as a pending
/// <c>prize_claims</c> row + an admin alert. Signing is delegated to the Go wallet service.
/// </summary>
public sealed class DrawService(
    Db db,
    WalletServiceClient wallet,
    TronBeaconClient beacon,
    NotificationService notifications,
    QueueClient queue,
    AlertsService alerts,
    IOptions<CloverOptions> options,
    ILogger<DrawService> logger,
    DrawLock drawLock)
{
    private const string SystemUserId = "00000000-0000-0000-0000-000000000001";

    // Blocks ahead the beacon commits to at seal. Unknowable at seal, yet final long before the ≥5-min
    // countdown elapses (TRON ~3s blocks → ~60s ahead, well inside SR finality). Not a wallet — pure entropy.
    private const int BeaconOffsetBlocks = 20;

    private readonly CloverOptions _cfg = options.Value;

    // ── public entry points ────────────────────────────────────────────────────

    /// <summary>
    /// Freeze a closed lottery and start its countdown: snapshot the weighted line, publish the commitment,
    /// pick the beacon block, set <c>draw_scheduled_at = now() + countdown</c>, flip active→sealed. Atomic +
    /// idempotent (a non-active lottery is skipped; a 0-participant lottery is cancelled). The scheduler and
    /// the target-hit path both call this; the reveal fires later when the countdown elapses.
    /// </summary>
    public async Task<object> SealAsync(string lotteryId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var lot = await conn.QuerySingleOrDefaultAsync<(string Status, string? Network, string Title)?>(new CommandDefinition(
            "select status::text as Status, network as Network, title as Title from lotteries where id = @id::uuid",
            new { id = lotteryId }, cancellationToken: ct));
        if (lot is null) throw new NotFoundException("Lottery not found");
        if (lot.Value.Status != "active")
        {
            logger.LogInformation("seal skipped — lottery {Id} is {Status}", lotteryId, lot.Value.Status);
            return new { lottery_id = lotteryId, skipped = lot.Value.Status };
        }
        var network = lot.Value.Network ?? "";
        var settings = await LoadDrawSettingsAsync(conn, ct);

        // Freeze the participant set: one entry per ACTIVE ticket (buying is closed once not active).
        // Points drive the boost and are LOCKED at purchase (points_at_purchase) so they can't be inflated
        // between buy and seal; tickets bought before that column existed fall back to the user's live points.
        var entries = (await conn.QueryAsync<(Guid Id, Guid UserId, int Points, string? Code)>(new CommandDefinition(
            """
            select t.id, t.user_id, coalesce(t.points_at_purchase, u.points, 0) as points, t.ticket_code
            from lottery_tickets t join users u on u.id = t.user_id
            where t.lottery_id = @id::uuid and t.status = 'active'
            """,
            new { id = lotteryId }, cancellationToken: ct)))
            .Select(t => new DrawEntry(t.Id.ToString(), t.Code ?? "", t.UserId.ToString(), t.Points))
            .ToList();

        if (entries.Count == 0)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update lotteries set status = 'cancelled'::lottery_status, updated_at = now() where id = @id::uuid and status = 'active'::lottery_status",
                new { id = lotteryId }, cancellationToken: ct));
            logger.LogInformation("Lottery {Id} cancelled at seal — no participants", lotteryId);
            return new { lottery_id = lotteryId, status = "cancelled", reason = "no participants" };
        }

        // Resolve the frozen weighted line (base + capped points boost + per-user cap) + the participants hash.
        var (line, participantsHash, totalWeight) = ProvablyFairDraw.ComputeLine(entries, settings);

        // Public-randomness beacon: commit to a FUTURE block on the lottery's chain (unknowable now).
        var head = await beacon.GetHeadNumberAsync(network, ct);
        if (head is null)
            throw new BadRequestException($"Beacon head unavailable on '{network}' — seal will retry");
        var beaconHeight = head.Value + BeaconOffsetBlocks;

        var serverSeed = DrawCrypto.NewServerSeedHex();
        var commitment = DrawCrypto.Commit(serverSeed);

        // Snapshot the RESOLVED knobs that shape this draw's weighted line (Phase 6). The knobs are read
        // live from platform_settings and are admin-retunable, so pinning the exact (clamped) values used
        // HERE keeps the public verifier's line-integrity + participants_hash checks green for this draw
        // forever, even after an admin later retunes the live settings. FromJson(snapshot) reproduces the
        // same DrawSettings; the canonical rebuild mirrors exactly what the draw used (post-clamp).
        var settingsSnapshot = JsonSerializer.Serialize(new
        {
            points_boost_max = settings.BoostMaxMilli / 1000.0,
            points_half_boost = settings.HalfBoostPoints,
            user_weight_cap_percent = settings.UserWeightCapPercent,
            countdown_seconds = settings.CountdownSeconds,
        });

        // Atomic seal: flip active→sealed AND write the commitment/beacon/entries in one transaction.
        await using var tx = await conn.BeginTransactionAsync(ct);
        var flipped = await conn.ExecuteAsync(new CommandDefinition(
            """
            update lotteries set
              status = 'sealed'::lottery_status,
              sealed_at = now(),
              draw_scheduled_at = now() + make_interval(secs => @cd),
              draw_commitment = @commit,
              server_seed = @seed,
              participants_hash = @ph,
              beacon_network = @net,
              beacon_block_height = @h,
              draw_settings_snapshot = @snap::jsonb,
              updated_at = now()
            where id = @id::uuid and status = 'active'::lottery_status
            """,
            new { id = lotteryId, cd = settings.CountdownSeconds, commit = commitment, seed = serverSeed, ph = participantsHash, net = network, h = beaconHeight, snap = settingsSnapshot },
            tx, cancellationToken: ct));
        if (flipped == 0)
        {
            await tx.RollbackAsync(ct); // lost the race — another worker sealed it
            return new { lottery_id = lotteryId, skipped = "not_active" };
        }
        foreach (var t in line)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into lottery_draw_entries (lottery_id, ticket_id, user_id, ticket_code, points, weight, seq)
                values (@lid::uuid, @tid::uuid, @uid::uuid, @code, @points, @weight::numeric, @seq)
                on conflict (lottery_id, ticket_id) do nothing
                """,
                new { lid = lotteryId, tid = t.TicketId, uid = t.UserId, code = t.TicketCode, points = t.Points, weight = t.Weight.ToString(), seq = t.Seq },
                tx, cancellationToken: ct));
        }
        await tx.CommitAsync(ct);

        logger.LogInformation("=== Sealed: {Title} — {N} entries, draw in {Cd}s (beacon block #{H} on {Net}) ===",
            lot.Value.Title, line.Count, settings.CountdownSeconds, beaconHeight, network);
        return new
        {
            lottery_id = lotteryId,
            status = "sealed",
            participants = line.Count,
            commitment,
            participants_hash = participantsHash,
            beacon = new { network, block_height = beaconHeight },
            countdown_seconds = settings.CountdownSeconds,
        };
    }

    /// <summary>
    /// Claim a lottery for the REVEAL and enqueue a durable <c>draw_execute</c> job (the scheduler uses this
    /// once a sealed lottery's countdown elapses, and to recover a crash-stuck <c>drawing</c>). Only the
    /// caller that wins the atomic claim (sealed→drawing) enqueues, so there are no duplicate jobs.
    /// </summary>
    public async Task<bool> EnqueueDrawAsync(string lotteryId, CancellationToken ct = default)
    {
        bool claimed;
        try { claimed = await ClaimForDrawAsync(lotteryId, ct); }
        catch (Exception e) { logger.LogError("claim_lottery_for_draw({Id}) failed: {Message}", lotteryId, e.Message); return false; }
        if (!claimed) return false; // not sealed-and-due, already revealing, or a fresh in-flight draw
        await queue.EnqueueAsync(new { type = "draw_execute", lottery_id = lotteryId }, 0, ct);
        logger.LogInformation("reveal enqueued for lottery {Id}", lotteryId);
        return true;
    }

    /// <summary>
    /// Run the reveal. <paramref name="alreadyClaimed"/> is true on the queue path (<c>EnqueueDrawAsync</c>
    /// already won the claim); a direct call claims here. Guards against a concurrent in-process reveal of the
    /// same lottery, then runs the full (idempotent) draw + payout.
    /// </summary>
    public async Task<object> ExecuteDrawAsync(string lotteryId, bool alreadyClaimed = false, CancellationToken ct = default)
    {
        if (!drawLock.TryAcquire(lotteryId))
        {
            logger.LogWarning("reveal for {Id} already in progress — skipping duplicate", lotteryId);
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
                    logger.LogWarning("reveal for {Id} not claimed (not sealed-and-due / already drawing) — skipping", lotteryId);
                    return new { lottery_id = lotteryId, skipped = "not_claimable" };
                }
            }
            return await RunDrawAsync(lotteryId, ct);
        }
        finally
        {
            drawLock.Release(lotteryId);
        }
    }

    /// <summary>
    /// Admin control (Phase 6): force the reveal NOW — bypass the countdown, or recover a stuck draw —
    /// then run the idempotent reveal. Makes the lottery claimable first:
    ///   • <c>sealed</c>  → pull <c>draw_scheduled_at</c> to now() so the reveal is immediately due AND the
    ///     paced show anchors at now (events emit from t+0 instead of a past/future countdown);
    ///   • <c>drawing</c> → clear <c>draw_enqueued_at</c> so the stale-guard in <c>claim_lottery_for_draw</c>
    ///     re-claims without waiting out its 10-min staleness window (crash recovery).
    /// A <c>completed</c>/<c>cancelled</c> lottery is a no-op; an <c>active</c>/<c>draft</c> one must be
    /// SEALED first (there is nothing to reveal). Idempotency (deterministic winners from the frozen line +
    /// per-place payout markers) makes a recover safe even if the normal scheduler races it.
    /// </summary>
    public async Task<object> ForceRevealAsync(string lotteryId, CancellationToken ct = default)
    {
        await using (var conn = await db.OpenAsync(ct))
        {
            var status = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select status::text from lotteries where id = @id::uuid", new { id = lotteryId }, cancellationToken: ct));
            if (status is null) throw new NotFoundException("Lottery not found");
            if (status is "completed" or "cancelled")
                return new { lottery_id = lotteryId, skipped = status };

            if (status is "sealed")
                await conn.ExecuteAsync(new CommandDefinition(
                    "update lotteries set draw_scheduled_at = now(), updated_at = now() where id = @id::uuid and status = 'sealed'::lottery_status",
                    new { id = lotteryId }, cancellationToken: ct));
            else if (status is "drawing")
                await conn.ExecuteAsync(new CommandDefinition(
                    "update lotteries set draw_enqueued_at = null, updated_at = now() where id = @id::uuid and status = 'drawing'::lottery_status",
                    new { id = lotteryId }, cancellationToken: ct));
            else
                throw new BadRequestException($"Lottery is {status} — seal it first (nothing to reveal)");
        }

        // Run synchronously (CancellationToken.None so an admin disconnect can't cancel a mid-write reveal).
        return await ExecuteDrawAsync(lotteryId, alreadyClaimed: false, CancellationToken.None);
    }

    /// <summary>
    /// Admin control (Phase 6): retry the lottery's PENDING prize claims — a winner who had no wallet on
    /// the lottery's chain at draw time (recorded as a pending <c>prize_claims</c> row) can be paid once
    /// they have one, without waiting for them to self-claim. Mirrors the user-facing claim path exactly:
    /// atomically flip each row pending→claiming (so a concurrent retry / the user's own claim cannot
    /// double-pay), send the FULL recorded native prize from the lottery wallet, then finalize (claim +
    /// winner + ledger). A winner still without a wallet is released back to pending and reported. The
    /// lottery wallet keeps this money reserved (the residual sweep excludes pending claims), so the funds
    /// are there.
    /// </summary>
    public async Task<object> RetryPendingPayoutsAsync(string lotteryId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var lot = await conn.QuerySingleOrDefaultAsync<(string Title, Guid? WalletId, string? WalletAddr, string Network, string Token)?>(new CommandDefinition(
            "select title as Title, lottery_wallet_id as WalletId, lottery_wallet_address as WalletAddr, network as Network, token as Token from lotteries where id = @id::uuid",
            new { id = lotteryId }, cancellationToken: ct));
        if (lot is null) throw new NotFoundException("Lottery not found");
        if (lot.Value.WalletId is null || string.IsNullOrEmpty(lot.Value.WalletAddr))
            throw new BadRequestException("Lottery wallet not configured");

        var pending = (await conn.QueryAsync<(Guid Id, Guid UserId, long PrizeAmount)>(new CommandDefinition(
            "select id, user_id, prize_amount from prize_claims where lottery_id = @id::uuid and status = 'pending' order by prize_amount desc",
            new { id = lotteryId }, cancellationToken: ct))).ToList();

        var results = new List<object>();
        var paid = 0;
        foreach (var claim in pending)
        {
            // Atomic pending→claiming: a concurrent retry / the user's own claim cannot also match
            // status='pending', so a prize is paid AT MOST ONCE.
            var won = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                "update prize_claims set status = 'claiming', claimed_at = now() where id = @cid and status = 'pending' returning id",
                new { cid = claim.Id }, cancellationToken: ct));
            if (won is null) { results.Add(new { claim_id = claim.Id, status = "skipped", reason = "already being claimed" }); continue; }

            async Task ReleaseAsync() => await conn.ExecuteAsync(new CommandDefinition(
                "update prize_claims set status = 'pending', claimed_at = null where id = @cid", new { cid = claim.Id }, cancellationToken: ct));

            // Winner's wallet ON THE LOTTERY'S NETWORK (multi-chain: one active wallet per network).
            var w = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
                "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
                new { uid = claim.UserId.ToString(), net = lot.Value.Network }, cancellationToken: ct));
            if (w is null)
            {
                await ReleaseAsync();
                results.Add(new { claim_id = claim.Id, status = "pending", reason = "winner has no wallet on this network yet" });
                continue;
            }

            try
            {
                // Send the FULL recorded native prize (prize_amount is native smallest-units) — same as the
                // user-facing claim path; the lottery wallet covers the burn from its own funded buffer.
                var txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
                {
                    from_wallet_id = lot.Value.WalletId!.Value.ToString(),
                    from_wallet_address = lot.Value.WalletAddr,
                    to_address = w.Value.DepositAddress,
                    amount_smallest = claim.PrizeAmount.ToString(CultureInfo.InvariantCulture),
                    network = lot.Value.Network,
                }, ct);
                if (string.IsNullOrEmpty(txHash))
                {
                    await ReleaseAsync();
                    results.Add(new { claim_id = claim.Id, status = "failed", reason = "transfer returned no hash" });
                    continue;
                }

                // Finalize — the money has moved, so from here we NEVER release (a DB blip leaving the row
                // 'claiming' with the tx sent is a reconcile case, not a double-pay: it can't be re-claimed).
                await conn.ExecuteAsync(new CommandDefinition(
                    "update prize_claims set status = 'claimed', claimed_at = now(), tx_hash = @tx where id = @cid",
                    new { cid = claim.Id, tx = txHash }, cancellationToken: ct));
                await conn.ExecuteAsync(new CommandDefinition(
                    "update lottery_winners set tx_hash = @tx, paid_at = now() where lottery_id = @lid::uuid and user_id = @uid::uuid",
                    new { tx = txHash, lid = lotteryId, uid = claim.UserId.ToString() }, cancellationToken: ct));
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    insert into transactions (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
                    values (@uid::uuid, @wid::uuid, 'prize'::tx_type, 'completed'::tx_status, @amount, @currency, @network, @from, @to, @tx, @lid::uuid, @note, now())
                    """,
                    new { uid = claim.UserId.ToString(), wid = w.Value.Id.ToString(), amount = claim.PrizeAmount, currency = lot.Value.Token, network = lot.Value.Network, from = lot.Value.WalletAddr, to = w.Value.DepositAddress, tx = txHash, lid = lotteryId, note = $"🏆 Prize retry — {lot.Value.Title}" },
                    cancellationToken: ct));

                paid++;
                results.Add(new { claim_id = claim.Id, status = "paid", tx_hash = txHash, prize_native = claim.PrizeAmount / 1e6 });
                await Task.Delay(2000, ct); // pace successive on-chain transfers from the lottery wallet
            }
            catch (Exception e)
            {
                await ReleaseAsync();
                logger.LogError("Retry payout for claim {Cid} failed: {Message}", claim.Id, e.Message);
                results.Add(new { claim_id = claim.Id, status = "failed", reason = e.Message });
            }
        }

        logger.LogInformation("Retry payouts for {Id}: {Paid}/{Total} paid", lotteryId, paid, pending.Count);
        return new { lottery_id = lotteryId, pending = pending.Count, paid, results };
    }

    /// <summary>
    /// Retry a lottery's PENDING FEE claims — a platform or creator fee whose on-chain transfer failed
    /// during the draw (recorded as a pending <c>fee_claims</c> row instead of being stranded in the
    /// lottery wallet). Driven by the <c>LotteryDrawScheduler</c> tick and the admin retry-payouts button.
    /// Mirrors <see cref="RetryPendingPayoutsAsync"/>: atomically flip each row pending→claiming (so a
    /// concurrent retry can't double-pay), re-resolve the recipient wallet fresh (the ACTIVE platform_fee
    /// treasury wallet / the creator's current wallet on the lottery's network — a wallet rotation between
    /// draw and retry can't misdirect funds), then pay via <see cref="PayRecipientAsync"/> — whose
    /// transactions-row idempotency gate is the real at-most-once guarantee (a completed fee tx ⇒
    /// already_paid, never a second send). Success → the row is marked paid and the lottery wallet drains
    /// toward ~0; a still-missing wallet or a transient failure releases the row back to pending.
    /// </summary>
    public async Task<object> RetryPendingFeePayoutsAsync(string lotteryId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var lot = await conn.QuerySingleOrDefaultAsync<(string Title, Guid? WalletId, string? WalletAddr, string Network, string Token)?>(new CommandDefinition(
            "select title as Title, lottery_wallet_id as WalletId, lottery_wallet_address as WalletAddr, network as Network, token as Token from lotteries where id = @id::uuid",
            new { id = lotteryId }, cancellationToken: ct));
        if (lot is null) throw new NotFoundException("Lottery not found");
        if (lot.Value.WalletId is null || string.IsNullOrEmpty(lot.Value.WalletAddr))
            throw new BadRequestException("Lottery wallet not configured");

        var pending = (await conn.QueryAsync<(Guid Id, string FeeType, Guid RecipientUserId, long Amount)>(new CommandDefinition(
            "select id, fee_type, recipient_user_id, amount from fee_claims where lottery_id = @id::uuid and status = 'pending' order by amount desc",
            new { id = lotteryId }, cancellationToken: ct))).ToList();

        var lotteryWalletId = lot.Value.WalletId!.Value.ToString();
        var results = new List<object>();
        var paid = 0;
        foreach (var claim in pending)
        {
            // Atomic pending→claiming so a concurrent retry / the admin button can't also send this fee.
            var won = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                "update fee_claims set status = 'claiming', updated_at = now() where id = @cid and status = 'pending' returning id",
                new { cid = claim.Id }, cancellationToken: ct));
            if (won is null) { results.Add(new { claim_id = claim.Id, status = "skipped", reason = "already being claimed" }); continue; }

            async Task ReleaseAsync(string err) => await conn.ExecuteAsync(new CommandDefinition(
                "update fee_claims set status = 'pending', attempts = attempts + 1, last_error = @e, updated_at = now() where id = @cid",
                new { cid = claim.Id, e = Trunc(err) }, cancellationToken: ct));

            // Re-resolve the recipient wallet fresh: platform fee → the active platform_fee treasury wallet
            // on the network; creator fee → the creator's current active wallet on the network.
            string recipientUserId, recipientWalletId, recipientAddress;
            if (claim.FeeType == "platform_fee")
            {
                var rec = await ResolvePlatformFeeRecipientAsync(conn, lot.Value.Network, ct);
                if (rec is null)
                {
                    await ReleaseAsync("no active platform_fee wallet on this network");
                    results.Add(new { claim_id = claim.Id, fee_type = claim.FeeType, status = "pending", reason = "no active platform_fee wallet yet" });
                    continue;
                }
                recipientUserId = SystemUserId; recipientWalletId = rec.Value.WalletId; recipientAddress = rec.Value.Address;
            }
            else
            {
                var cw = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
                    "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
                    new { uid = claim.RecipientUserId.ToString(), net = lot.Value.Network }, cancellationToken: ct));
                if (cw is null)
                {
                    await ReleaseAsync("recipient has no wallet on this network yet");
                    results.Add(new { claim_id = claim.Id, fee_type = claim.FeeType, status = "pending", reason = "recipient has no wallet on this network yet" });
                    continue;
                }
                recipientUserId = claim.RecipientUserId.ToString(); recipientWalletId = cw.Value.Id.ToString(); recipientAddress = cw.Value.DepositAddress;
            }

            try
            {
                var label = claim.FeeType == "platform_fee" ? "Platform fee" : "Creator fee";
                var r = await PayRecipientAsync(conn, new PayOpts(
                    UserId: recipientUserId, WalletId: recipientWalletId, WalletAddress: recipientAddress,
                    PrizeSun: claim.Amount, TxType: claim.FeeType,
                    Note: $"{label} retry — {lot.Value.Title}",
                    LotteryId: lotteryId, LotteryWalletId: lotteryWalletId, LotteryWalletAddress: lot.Value.WalletAddr!,
                    Network: lot.Value.Network, Token: lot.Value.Token), ct);

                // paid or already_paid — the money has moved (or a prior attempt moved it) → finalize; from
                // here we never release (PayRecipientAsync's gate makes a re-claim a no-op, not a double-pay).
                await conn.ExecuteAsync(new CommandDefinition(
                    "update fee_claims set status = 'paid', tx_hash = coalesce(@tx, tx_hash), updated_at = now() where id = @cid",
                    new { cid = claim.Id, tx = r.TxHash }, cancellationToken: ct));
                if (claim.FeeType == "creator_fee")
                    await notifications.NotifyCreatorEarningsAsync(recipientUserId, lot.Value.Title, lotteryId, claim.Amount / 1e6, lot.Value.Token, ct);
                paid++;
                results.Add(new { claim_id = claim.Id, fee_type = claim.FeeType, status = r.Status, tx_hash = r.TxHash, fee_native = claim.Amount / 1e6 });
                await Task.Delay(2000, ct); // pace successive on-chain transfers from the lottery wallet
            }
            catch (Exception e)
            {
                await ReleaseAsync(e.Message);
                logger.LogError("Fee retry for claim {Cid} ({FeeType}) failed: {Message}", claim.Id, claim.FeeType, e.Message);
                results.Add(new { claim_id = claim.Id, fee_type = claim.FeeType, status = "failed", reason = e.Message });
            }
        }

        if (pending.Count > 0)
            logger.LogInformation("Fee retry for {Id}: {Paid}/{Total} paid", lotteryId, paid, pending.Count);
        return new { lottery_id = lotteryId, pending = pending.Count, paid, results };
    }

    private async Task<bool> ClaimForDrawAsync(string lotteryId, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            "select claim_lottery_for_draw(@id::uuid)", new { id = lotteryId }, cancellationToken: ct));
    }

    private static async Task<DrawSettings> LoadDrawSettingsAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        var json = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select value::text from platform_settings where key = 'draw_settings'", cancellationToken: ct));
        return DrawSettings.FromJson(json);
    }

    private static async Task<List<WeightedTicket>> LoadFrozenLineAsync(NpgsqlConnection conn, string lotteryId, CancellationToken ct)
    {
        var rows = await conn.QueryAsync<(int Seq, Guid TicketId, string? Code, Guid UserId, int Points, string Weight)>(new CommandDefinition(
            "select seq, ticket_id, ticket_code, user_id, points, weight::text as weight from lottery_draw_entries where lottery_id = @id::uuid order by seq",
            new { id = lotteryId }, cancellationToken: ct));
        return rows
            .Select(r => new WeightedTicket(r.Seq, r.TicketId.ToString(), r.Code ?? "", r.UserId.ToString(), r.Points, BigInteger.Parse(r.Weight)))
            .ToList();
    }

    private static async Task PersistTranscriptAsync(NpgsqlConnection conn, string lotteryId, IReadOnlyList<DrawWinnerResult> sampled, CancellationToken ct)
    {
        foreach (var w in sampled)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into lottery_draw_transcript (lottery_id, place, winning_number, total_weight, digit_width, winner_user_id, winner_ticket_id, winner_ticket_code, winner_weight)
                values (@lid::uuid, @place, @wn::numeric, @tot::numeric, @dw, @uid::uuid, @tid::uuid, @code, @w::numeric)
                on conflict (lottery_id, place) do update set
                  winning_number = excluded.winning_number, total_weight = excluded.total_weight, digit_width = excluded.digit_width,
                  winner_user_id = excluded.winner_user_id, winner_ticket_id = excluded.winner_ticket_id,
                  winner_ticket_code = excluded.winner_ticket_code, winner_weight = excluded.winner_weight
                """,
                new { lid = lotteryId, place = w.Place, wn = w.WinningNumber.ToString(), tot = w.TotalAtPlace.ToString(), dw = w.DigitWidth, uid = w.UserId, tid = w.TicketId, code = w.TicketCode, w = w.Weight.ToString() },
                cancellationToken: ct));
        }
    }

    // ── the reveal itself ───────────────────────────────────────────────────────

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
                   network as Network, token as Token,
                   draw_commitment as DrawCommitment, server_seed as ServerSeed, master_seed as MasterSeed,
                   participants_hash as ParticipantsHash, beacon_network as BeaconNetwork,
                   beacon_block_height as BeaconBlockHeight, beacon_block_hash as BeaconBlockHash
            from lotteries where id = @id::uuid
            """,
            new { id = lotteryId }, cancellationToken: ct));

        if (lottery is null) throw new NotFoundException("Lottery not found");
        // Idempotent no-op if already finished — a late/duplicate job must not re-run or error.
        if (lottery.Status is "completed" or "cancelled")
        {
            logger.LogInformation("reveal skipped — lottery {Id} already {Status}", lotteryId, lottery.Status);
            return new { lottery_id = lotteryId, skipped = lottery.Status };
        }
        if (lottery.Status is not ("sealed" or "drawing"))
            throw new BadRequestException($"Lottery status is {lottery.Status} — must be sealed to reveal");
        if (string.IsNullOrEmpty(lottery.LotteryWalletAddress) || lottery.LotteryWalletId is null)
            throw new BadRequestException("Lottery wallet not configured");

        logger.LogInformation("=== Revealing draw: {Title} ===", lottery.Title);

        // Lock + stamp for recovery (sealed→drawing normal, drawing→drawing re-entry).
        await conn.ExecuteAsync(new CommandDefinition(
            """
            update lotteries set status = 'drawing'::lottery_status, draw_enqueued_at = now(), updated_at = now()
            where id = @id::uuid and status in ('sealed'::lottery_status, 'drawing'::lottery_status)
            """,
            new { id = lotteryId }, cancellationToken: ct));

        // The FROZEN weighted line (snapshot at seal) + any winners already recorded (idempotent resume).
        var participants = await LoadFrozenLineAsync(conn, lotteryId, ct);
        var priorWinners = (await conn.QueryAsync<(Guid UserId, Guid TicketId, int Place)>(new CommandDefinition(
            "select user_id, ticket_id, place from lottery_winners where lottery_id = @id::uuid order by place asc",
            new { id = lotteryId }, cancellationToken: ct))).ToList();

        if (participants.Count == 0 && priorWinners.Count == 0)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update lotteries set status = 'cancelled'::lottery_status, updated_at = now() where id = @id::uuid",
                new { id = lotteryId }, cancellationToken: ct));
            logger.LogInformation("Lottery {Id} cancelled — no frozen participants", lotteryId);
            return new { lottery_id = lotteryId, status = "cancelled", reason = "no participants" };
        }

        // Public-randomness beacon: fetch the committed future block's hash (final by now — countdown ≫ finality).
        var blockHash = lottery.BeaconBlockHash;
        if (string.IsNullOrEmpty(blockHash))
        {
            if (string.IsNullOrEmpty(lottery.BeaconNetwork) || lottery.BeaconBlockHeight is null)
                throw new BadRequestException("Lottery is missing its beacon — cannot reveal (was it sealed?)");
            blockHash = await beacon.GetBlockHashAsync(lottery.BeaconNetwork, lottery.BeaconBlockHeight.Value, ct);
            if (string.IsNullOrEmpty(blockHash))
                throw new BadRequestException($"Beacon block #{lottery.BeaconBlockHeight} not final yet on {lottery.BeaconNetwork} — will retry");
            await conn.ExecuteAsync(new CommandDefinition(
                "update lotteries set beacon_block_hash = @h, updated_at = now() where id = @id::uuid",
                new { id = lotteryId, h = blockHash }, cancellationToken: ct));
        }

        // Deterministic master seed = SHA256(server_seed | block_hash | participants_hash). Persist for the verifier.
        var masterSeed = lottery.MasterSeed;
        if (string.IsNullOrEmpty(masterSeed))
        {
            if (string.IsNullOrEmpty(lottery.ServerSeed) || string.IsNullOrEmpty(lottery.ParticipantsHash))
                throw new BadRequestException("Lottery is missing its seal secret — cannot reveal");
            masterSeed = DrawCrypto.MasterSeed(lottery.ServerSeed, blockHash, lottery.ParticipantsHash);
            await conn.ExecuteAsync(new CommandDefinition(
                "update lotteries set master_seed = @m, updated_at = now() where id = @id::uuid",
                new { id = lotteryId, m = masterSeed }, cancellationToken: ct));
        }

        // Draw the winners from the frozen line (fresh) or resume the already-recorded ones (crash recovery).
        List<DrawWinner> drawnWinners;
        if (priorWinners.Count > 0)
        {
            logger.LogInformation("Resuming reveal for {Id} — {N} winner(s) already recorded", lotteryId, priorWinners.Count);
            drawnWinners = priorWinners.Select(w => new DrawWinner(w.UserId.ToString(), w.TicketId.ToString(), w.Place, "weighted")).ToList();
        }
        else
        {
            var sampled = ProvablyFairDraw.Sample(participants, lottery.WinnerCount, masterSeed);
            drawnWinners = sampled.Select(s => new DrawWinner(s.UserId, s.TicketId, s.Place, "weighted")).ToList();
            await PersistTranscriptAsync(conn, lotteryId, sampled, ct);
            logger.LogInformation("Master seed {Seed} → drew {N} winner(s) from {P} tickets", masterSeed, drawnWinners.Count, participants.Count);
        }

        var drawResult = new DrawResult(drawnWinners, masterSeed, lottery.DrawCommitment ?? "", lottery.ParticipantsHash ?? "");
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
            // so scope by network → at most one row. No wallet on this chain → null → a pending claim (they can
            // claim later, which pays the correct-chain wallet).
            var winnerWallet = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
                "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
                new { uid = winner.UserId, net = lottery.Network }, cancellationToken: ct));

            if (winnerWallet is null)
            {
                logger.LogWarning("No active wallet for winner {Uid} (#{Place})", winner.UserId, winner.Place);
                await RecordUnpaidWinnerAsync(conn, lotteryId, lottery.Title, winner, prizeSun, percent, drawResult.Seed, "no active wallet", lottery.Token, ct);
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

                logger.LogInformation("Winner #{Place}: {Status} — {Amount} {Symbol}", winner.Place, result.Status, prizeSun / 1e6, lottery.Token);
                var row = new Dictionary<string, object?> { ["place"] = winner.Place, ["pool"] = winner.Pool, ["prize_usdt"] = prizeSun / 1e6, ["status"] = result.Status };
                if (result.TxHash is not null) row["tx_hash"] = result.TxHash;
                if (result.TrxFee is not null) row["trx_fee"] = result.TrxFee;
                if (result.Reason is not null) row["reason"] = result.Reason;
                winnerResults.Add(row);
            }
            catch (Exception e)
            {
                logger.LogError("Failed to pay winner #{Place}: {Message}", winner.Place, e.Message);
                await RecordUnpaidWinnerAsync(conn, lotteryId, lottery.Title, winner, prizeSun, percent, drawResult.Seed, e.Message, lottery.Token, ct);
                winnerResults.Add(new() { ["place"] = winner.Place, ["pool"] = winner.Pool, ["prize_usdt"] = prizeSun / 1e6, ["status"] = "pending_claim", ["reason"] = e.Message });
            }
        }

        // ── platform fee ── (pending+retry safety net, same as prizes: a transient on-chain failure is
        // retried in-flight, then recorded as a pending fee_claim rather than stranding the fee in the
        // lottery wallet — the bug that stranded the Hermes-1 creator fee)
        if (!string.IsNullOrEmpty(feeWalletAddress))
        {
            var pfWalletId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                "select id from wallets where deposit_address = @addr", new { addr = feeWalletAddress }, cancellationToken: ct));
            await PayFeeWithRetryAsync(conn, new PayOpts(
                UserId: SystemUserId, WalletId: pfWalletId?.ToString() ?? feeWalletId!, WalletAddress: feeWalletAddress,
                PrizeSun: platformFeeSun, TxType: "platform_fee",
                Note: $"Platform fee ({lottery.PlatformFeePercent}%) — {lottery.Title}",
                LotteryId: lotteryId, LotteryWalletId: lotteryWalletId, LotteryWalletAddress: lotteryWalletAddress,
                Network: lottery.Network, Token: lottery.Token),
                "platform_fee", SystemUserId, lottery.Title, ct);
        }
        else
        {
            // No active platform_fee wallet on this chain yet → record pending so it's paid once one exists
            // (rather than dropping the fee), and the residual sweep leaves it reserved.
            logger.LogWarning("Platform fee — no active platform_fee wallet on {Network}; recording pending fee claim", lottery.Network);
            await RecordUnpaidFeeAsync(conn, lotteryId, lottery.Title, "platform_fee", SystemUserId, platformFeeSun, lottery.Network, lottery.Token, "no active platform_fee wallet on this network", ct);
        }

        // ── creator fee ── (same pending+retry safety net)
        {
            // Creator fee → the creator's wallet ON THE LOTTERY'S NETWORK (multi-chain: one wallet per
            // network; an unscoped QuerySingleOrDefault THROWS for a creator with wallets on several chains).
            var cw = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
                "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
                new { uid = lottery.CreatorId.ToString(), net = lottery.Network }, cancellationToken: ct));
            if (cw is not null)
            {
                var paid = await PayFeeWithRetryAsync(conn, new PayOpts(
                    UserId: lottery.CreatorId.ToString(), WalletId: cw.Value.Id.ToString(), WalletAddress: cw.Value.DepositAddress,
                    PrizeSun: creatorFeeSun, TxType: "creator_fee",
                    Note: $"Creator fee ({lottery.CreatorFeePercent}%) — {lottery.Title}",
                    LotteryId: lotteryId, LotteryWalletId: lotteryWalletId, LotteryWalletAddress: lotteryWalletAddress,
                    Network: lottery.Network, Token: lottery.Token),
                    "creator_fee", lottery.CreatorId.ToString(), lottery.Title, ct);
                if (paid)
                    await notifications.NotifyCreatorEarningsAsync(lottery.CreatorId.ToString(), lottery.Title, lotteryId, creatorFeeSun / 1e6, lottery.Token, ct);
            }
            else
            {
                // Creator has no wallet on this chain yet → record pending (paid on retry once they have one)
                // instead of silently no-op'ing, the pre-fix behaviour that stranded the fee in the wallet.
                logger.LogWarning("Creator fee — creator {Uid} has no wallet on {Network}; recording pending fee claim", lottery.CreatorId, lottery.Network);
                await RecordUnpaidFeeAsync(conn, lotteryId, lottery.Title, "creator_fee", lottery.CreatorId.ToString(), creatorFeeSun, lottery.Network, lottery.Token, "creator has no wallet on this network yet", ct);
            }
        }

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
            master_seed = drawResult.Seed,
            commitment = drawResult.PoolAHash,
            participants_hash = drawResult.PoolBHash,
            beacon = new { network = lottery.BeaconNetwork, block_height = lottery.BeaconBlockHeight, block_hash = blockHash },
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
        DrawWinner winner, long prizeSun, int percent, string seed, string reason, string symbol, CancellationToken ct)
    {
        try
        {
            var winnerId = await UpsertWinnerReturningIdAsync(conn, lotteryId, winner.UserId, winner.TicketId, winner.Place, prizeSun, percent, winner.Pool, seed, ct);
            await UpsertPrizeClaimAsync(conn, lotteryId, winner.UserId, winnerId, prizeSun, ct);
            logger.LogWarning("Winner #{Place} recorded as PENDING claim ({Amount} {Symbol}) — {Reason}", winner.Place, prizeSun / 1e6, symbol, reason);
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
                Detail = $"A winner in \"{lotteryTitle}\" (#{winner.Place}, {prizeSun / 1e6} {symbol}) failed to pay and the pending-claim write also failed ({e.Message}). Investigate so the prize is not lost.",
                Data = new { lottery_id = lotteryId, place = winner.Place, prize_sun = prizeSun },
                DedupKey = $"payout_unrecorded_{lotteryId}_{winner.Place}", Source = "draw",
            }, ct);
        }
    }

    // Pay a platform/creator FEE with a short in-flight retry, so the transient wallet-service/TronGrid
    // hiccup that stranded the Hermes-1 creator fee (a "missing txID" rate-limit at tx-creation — pre-
    // broadcast, so re-sending is safe) self-heals WITHIN the draw and the lottery wallet still drains to
    // ~0. Each attempt re-runs PayRecipientAsync's idempotency gate (a completed fee tx ⇒ already_paid), so
    // a retry never books a fee twice. On exhaustion the fee is recorded as a pending fee_claim (drained
    // later by RetryPendingFeePayoutsAsync) rather than logged-and-forgotten. Returns true iff it was paid.
    private async Task<bool> PayFeeWithRetryAsync(NpgsqlConnection conn, PayOpts o, string feeType,
        string recipientUserId, string lotteryTitle, CancellationToken ct)
    {
        const int maxAttempts = 3;
        for (var attempt = 1; attempt <= maxAttempts; attempt++)
        {
            try
            {
                var r = await PayRecipientAsync(conn, o, ct);
                logger.LogInformation("{FeeType}: {Status} — {Amount} {Symbol} ✓ (attempt {Attempt})", feeType, r.Status, o.PrizeSun / 1e6, o.Token, attempt);
                return true; // paid / already_paid
            }
            catch (Exception e) when (attempt < maxAttempts)
            {
                logger.LogWarning("{FeeType} attempt {Attempt}/{Max} failed: {Message} — retrying", feeType, attempt, maxAttempts, e.Message);
                await Task.Delay(2500, ct);
            }
            catch (Exception e)
            {
                logger.LogError("{FeeType} failed after {Max} attempts: {Message} — recording pending fee claim", feeType, maxAttempts, e.Message);
                await RecordUnpaidFeeAsync(conn, o.LotteryId, lotteryTitle, feeType, recipientUserId, o.PrizeSun, o.Network, o.Token, e.Message, ct);
                return false;
            }
        }
        return false; // unreachable — the final attempt always returns; keeps the compiler happy
    }

    // A platform/creator FEE whose payout can't complete is never stranded silently: persist a pending
    // fee_claim (idempotent per lottery+fee_type) + surface an admin alert. RetryPendingFeePayoutsAsync
    // drains it later. Never overwrites an already-'paid' row.
    private async Task RecordUnpaidFeeAsync(NpgsqlConnection conn, string lotteryId, string lotteryTitle,
        string feeType, string recipientUserId, long amountSun, string network, string token, string reason, CancellationToken ct)
    {
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into fee_claims (lottery_id, fee_type, recipient_user_id, amount, network, token, status, attempts, last_error, updated_at)
                values (@lid::uuid, @ft, @uid::uuid, @amt, @net, @tok, 'pending', 1, @err, now())
                on conflict (lottery_id, fee_type) do update set
                  status = case when fee_claims.status = 'paid' then 'paid' else 'pending' end,
                  amount = excluded.amount, network = excluded.network, token = excluded.token,
                  attempts = fee_claims.attempts + 1, last_error = excluded.last_error, updated_at = now()
                """,
                new { lid = lotteryId, ft = feeType, uid = recipientUserId, amt = amountSun, net = network, tok = token, err = Trunc(reason) },
                cancellationToken: ct));
            logger.LogWarning("{FeeType} for \"{Title}\" recorded as PENDING ({Amount} {Symbol}) — {Reason}", feeType, lotteryTitle, amountSun / 1e6, token, reason);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "warn", Category = "payout", Title = "Fee payout could not complete",
                Detail = $"The {feeType.Replace('_', ' ')} for \"{lotteryTitle}\" could not be paid ({reason}). Recorded as a pending fee claim — it is retried automatically and the funds stay reserved in the lottery wallet.",
                Data = new { lottery_id = lotteryId, fee_type = feeType, amount_sun = amountSun, reason },
                DedupKey = $"fee_payout_failed_{lotteryId}_{feeType}", Source = "draw",
            }, ct);
        }
        catch (Exception e)
        {
            logger.LogError("Could not record pending fee {FeeType} for {Id}: {Message}", feeType, lotteryId, e.Message);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "payout", Title = "Fee could not be paid or recorded",
                Detail = $"The {feeType.Replace('_', ' ')} for \"{lotteryTitle}\" ({amountSun / 1e6} {token}) failed to pay and the pending-claim write also failed ({e.Message}). Investigate so the fee is not stranded.",
                Data = new { lottery_id = lotteryId, fee_type = feeType, amount_sun = amountSun },
                DedupKey = $"fee_unrecorded_{lotteryId}_{feeType}", Source = "draw",
            }, ct);
        }
    }

    // The active platform_fee treasury recipient on a network: (wallets.id, address). Prefers the
    // platform_wallets registry, falling back to the TRON env wallet (TRON-family only), mirroring the draw
    // path — so a retry always pays whatever platform_fee wallet is active NOW.
    private async Task<(string WalletId, string Address)?> ResolvePlatformFeeRecipientAsync(NpgsqlConnection conn, string network, CancellationToken ct)
    {
        var gas = ChainGas.For(network);
        var feeWallet = await GetActiveWalletAsync("platform_fee", network, ct);
        var address = feeWallet?.Address ?? (gas.IsTron ? _cfg.PlatformFeeWalletAddress : null);
        if (string.IsNullOrEmpty(address)) return null;
        var walletId = feeWallet?.WalletId
            ?? (await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
                  "select id from wallets where deposit_address = @addr", new { addr = address }, cancellationToken: ct)))?.ToString()
            ?? (gas.IsTron ? _cfg.PlatformFeeWalletId : null);
        return string.IsNullOrEmpty(walletId) ? null : (walletId, address);
    }

    private static string Trunc(string s) => string.IsNullOrEmpty(s) || s.Length <= 500 ? s : s[..500];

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
        string Network, string Token,
        string? DrawCommitment, string? ServerSeed, string? MasterSeed, string? ParticipantsHash,
        string? BeaconNetwork, long? BeaconBlockHeight, string? BeaconBlockHash);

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
