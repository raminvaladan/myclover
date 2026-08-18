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
    DrawLock drawLock,
    IndexNowClient indexNow)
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

        var lot = await conn.QuerySingleOrDefaultAsync<(string Status, string? Network, string Title, int WinnerCount, string? WinnersConfigJson)?>(new CommandDefinition(
            """
            select status::text as Status, network as Network, title as Title,
                   winner_count as WinnerCount, winners_config::text as WinnersConfigJson
            from lotteries where id = @id::uuid
            """,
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

        // The payout terms this draw is sealed against. They shape no weight — they are hashed in (canonical
        // v2) purely so that restating what the places pay, after buyers have committed, is detectable.
        var terms = DrawTerms.FromJson(lot.Value.WinnerCount, lot.Value.WinnersConfigJson);

        // Resolve the frozen weighted line (base + capped points boost + per-user cap) + the participants hash.
        var (line, participantsHash, totalWeight) = ProvablyFairDraw.ComputeLine(entries, settings, terms);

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
        //
        // `canonical_version` rides along because it is the one thing a verifier cannot infer: it says which
        // byte format participants_hash was taken over. Draws sealed before 2026-07-17 have no such key, and
        // an absent key means v1 — which is what keeps their /verify pages green instead of failing them for
        // a format they never used. Note what is NOT pinned here: the payout terms. Pinning is for values an
        // admin may legitimately change; the terms may not change at all, so they are read live at verify and
        // must still rebuild this same hash.
        var settingsSnapshot = JsonSerializer.Serialize(new
        {
            points_boost_max = settings.BoostMaxMilli / 1000.0,
            points_half_boost = settings.HalfBoostPoints,
            user_weight_cap_percent = settings.UserWeightCapPercent,
            countdown_seconds = settings.CountdownSeconds,
            canonical_version = ProvablyFairDraw.CanonicalVersion,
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

            // Send the FULL recorded native prize (prize_amount is native smallest-units) — same as the
            // user-facing claim path; the lottery wallet covers the burn from its own funded buffer.
            //
            // The transfer gets its OWN try/catch, and the release lives only in it. Releasing is only safe
            // while nothing has been sent: past this point the claim going back to 'pending' means a SECOND
            // transfer for a prize already on its way.
            string? txHash;
            try
            {
                txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
                {
                    from_wallet_id = lot.Value.WalletId!.Value.ToString(),
                    from_wallet_address = lot.Value.WalletAddr,
                    to_address = w.Value.DepositAddress,
                    amount_smallest = claim.PrizeAmount.ToString(CultureInfo.InvariantCulture),
                    network = lot.Value.Network,
                    accept_unconfirmed = true, // this path records the hash unconfirmed + reconciles it
                }, ct);
            }
            catch (BadRequestException e)
            {
                // The wallet service ANSWERED with an error. It now reports its own uncertainty as a 202
                // carrying the hash, so an error reply means the transfer was genuinely not broadcast —
                // which makes releasing safe, and lets a transient fault (no gas, service restarting) heal
                // on the next retry instead of needing a human.
                await ReleaseAsync();
                logger.LogError("Retry payout for claim {Cid} rejected — released for retry: {Message}", claim.Id, e.Message);
                results.Add(new { claim_id = claim.Id, status = "failed", reason = e.Message });
                continue;
            }
            catch (Exception e)
            {
                // We never got an answer (timeout / transport). The wallet service may have signed and
                // broadcast before the reply was lost, so this is exactly the case where releasing pays
                // twice. Leave it 'claiming' — no automatic path touches it again — and get a human.
                logger.LogError("Retry payout for claim {Cid} got no answer — NOT releasing (may have been sent): {Message}", claim.Id, e.Message);
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "crit", Category = "payout", Title = "Prize retry outcome unknown",
                    Detail = $"The retry of prize claim {claim.Id} for \"{lot.Value.Title}\" got no reply from the wallet service ({e.Message}), so the transfer may or may not have been sent. The claim is held (not released) so it cannot be paid twice. Check the lottery wallet {lot.Value.WalletAddr} on-chain: if the transfer is not there, set the claim back to status='pending' to retry it.",
                    Data = new { lottery_id = lotteryId, claim_id = claim.Id, amount = claim.PrizeAmount },
                    DedupKey = $"prize_retry_unknown_{claim.Id}", Source = "draw",
                }, ct);
                results.Add(new { claim_id = claim.Id, status = "needs_reconcile", reason = e.Message });
                continue;
            }

            if (string.IsNullOrEmpty(txHash))
            {
                // 2xx with no hash — nothing to reconcile against, so treat it as not sent and release.
                await ReleaseAsync();
                results.Add(new { claim_id = claim.Id, status = "failed", reason = "transfer returned no hash" });
                continue;
            }

            // The transfer is away, so from here we NEVER release — but it is NOT paid yet, only sent.
            // The row stays 'claiming' (which already means "in flight, hands off" and, unlike 'pending',
            // is invisible to the user's claim button and the admin retry), the winner's tx_hash is
            // recorded without paid_at, and the ledger row is 'confirming'.
            // ReconcileConfirmingPayoutsAsync finalizes all three once the chain confirms — or, if the
            // transfer reverted, releases the claim back to 'pending' so this retry can mint a NEW
            // transfer. Writing 'claimed' + paid_at here is exactly the bug: it would lock the winner out
            // of a prize that never arrived.
            //
            // The ledger row goes in FIRST: it is the reconciler's only handle on this payout (it queries
            // transactions where status='confirming'). Written last, a failure before it would leave the
            // money sent, the claim stuck 'claiming', and nothing that ever looks again.
            try
            {
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    insert into transactions (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
                    values (@uid::uuid, @wid::uuid, 'prize'::tx_type, 'confirming'::tx_status, @amount, @currency, @network, @from, @to, @tx, @lid::uuid, @note, null)
                    """,
                    new { uid = claim.UserId.ToString(), wid = w.Value.Id.ToString(), amount = claim.PrizeAmount, currency = lot.Value.Token, network = lot.Value.Network, from = lot.Value.WalletAddr, to = w.Value.DepositAddress, tx = txHash, lid = lotteryId, note = $"🏆 Prize retry — {lot.Value.Title}" },
                    cancellationToken: ct));
                await conn.ExecuteAsync(new CommandDefinition(
                    "update lottery_winners set tx_hash = @tx, paid_at = null where lottery_id = @lid::uuid and user_id = @uid::uuid",
                    new { tx = txHash, lid = lotteryId, uid = claim.UserId.ToString() }, cancellationToken: ct));
                await conn.ExecuteAsync(new CommandDefinition(
                    "update prize_claims set claimed_at = now(), tx_hash = @tx where id = @cid",
                    new { cid = claim.Id, tx = txHash }, cancellationToken: ct));

                paid++;
                results.Add(new { claim_id = claim.Id, status = "confirming", tx_hash = txHash, prize_native = claim.PrizeAmount / 1e6 });
                await Task.Delay(2000, ct); // pace successive on-chain transfers from the lottery wallet
            }
            catch (Exception e)
            {
                // Money is on-chain; only the bookkeeping failed. Never release — alert instead.
                logger.LogError("Retry payout for claim {Cid} sent (tx {Tx}) but not recorded: {Message}", claim.Id, txHash, e.Message);
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "crit", Category = "payout", Title = "Prize sent but not recorded",
                    Detail = $"The retry of prize claim {claim.Id} for \"{lot.Value.Title}\" broadcast tx {txHash}, but recording it failed ({e.Message}). The claim is held so it cannot be paid twice; reconcile the tx by hand.",
                    Data = new { lottery_id = lotteryId, claim_id = claim.Id, tx_hash = txHash },
                    DedupKey = $"prize_retry_unrecorded_{claim.Id}", Source = "draw",
                }, ct);
                results.Add(new { claim_id = claim.Id, status = "needs_reconcile", tx_hash = txHash, reason = e.Message });
            }
        }

        logger.LogInformation("Retry payouts for {Id}: {Paid}/{Total} sent (confirming)", lotteryId, paid, pending.Count);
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
    /// <param name="reviveStalled">
    /// True only when a HUMAN pressed retry. A claim parked as <c>stalled</c> is out of automatic
    /// retries by design, so the scheduler passes false and never resurrects one — otherwise the cap
    /// would undo itself on the next tick and the alert would start recurring again, which is the exact
    /// bug parking was introduced to fix. An admin pressing the button is a decision, and it resets the
    /// attempt counter so the claim gets a genuinely fresh run at the cap.
    /// </param>
    public async Task<object> RetryPendingFeePayoutsAsync(string lotteryId, CancellationToken ct = default, bool reviveStalled = false)
    {
        await using var conn = await db.OpenAsync(ct);

        var lot = await conn.QuerySingleOrDefaultAsync<(string Title, Guid? WalletId, string? WalletAddr, string Network, string Token)?>(new CommandDefinition(
            "select title as Title, lottery_wallet_id as WalletId, lottery_wallet_address as WalletAddr, network as Network, token as Token from lotteries where id = @id::uuid",
            new { id = lotteryId }, cancellationToken: ct));
        if (lot is null) throw new NotFoundException("Lottery not found");
        if (lot.Value.WalletId is null || string.IsNullOrEmpty(lot.Value.WalletAddr))
            throw new BadRequestException("Lottery wallet not configured");

        var revived = 0;
        if (reviveStalled)
        {
            revived = await conn.ExecuteAsync(new CommandDefinition(
                "update fee_claims set status = 'pending', attempts = 0, updated_at = now() where lottery_id = @id::uuid and status = 'stalled'",
                new { id = lotteryId }, cancellationToken: ct));
            if (revived > 0) logger.LogInformation("Admin retry revived {N} stalled fee claim(s) for {Id}", revived, lotteryId);
        }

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

                // The transfer is away (or a prior attempt's already is) → never release from here;
                // PayRecipientAsync's gate makes a re-claim a no-op, not a double-pay.
                //
                // 'paid' is only written once the chain has confirmed it. Until then the row STAYS
                // 'claiming' — which already means "in flight, hands off" and, unlike 'pending', is not
                // picked up by the 60s drain. That is what keeps a broadcast-but-unconfirmed fee from
                // being sent a second time, and it needs no new status: the reconciler moves 'claiming' →
                // 'paid' on success, or back to 'pending' if the transfer reverted.
                // (fee_claims.status is CHECK-constrained to pending|claiming|paid, so 'confirming' would
                // need a migration to say what 'claiming' already says.)
                if (r.Status == "already_paid")
                    await conn.ExecuteAsync(new CommandDefinition(
                        "update fee_claims set status = 'paid', tx_hash = coalesce(@tx, tx_hash), updated_at = now() where id = @cid",
                        new { cid = claim.Id, tx = r.TxHash }, cancellationToken: ct));
                else
                    await conn.ExecuteAsync(new CommandDefinition(
                        "update fee_claims set tx_hash = coalesce(@tx, tx_hash), updated_at = now() where id = @cid",
                        new { cid = claim.Id, tx = r.TxHash }, cancellationToken: ct));

                // No "earnings arrived" notification here, in EITHER branch. The reconciler is the single
                // place that sends it, at the single moment it becomes true (the chain confirming the
                // transfer) — and 'already_paid' means the reconciler has already been there and already
                // sent it, so firing here would just tell the creator twice.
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

    /// <summary>
    /// Resolve every payout that has been BROADCAST but not yet confirmed (<c>transactions.status =
    /// 'confirming'</c>) against the chain's actual verdict, and finalize it. Driven every 60s by the
    /// worker's <c>PayoutReconcilerScheduler</c>.
    /// <para>
    /// <b>Why this exists.</b> "TronGrid accepted the broadcast" and "the winner has the money" are
    /// different facts, and the payout path used to treat them as one: it stamped <c>paid_at</c> +
    /// <c>completed</c> the moment the broadcast returned. A transfer that then reverted or was dropped
    /// left a winner marked paid, locked out by the idempotency gate forever, with their prize still
    /// sitting in the lottery wallet — invisible, because nothing ever looked again. This is the "look
    /// again" step, and it is the only place allowed to write <c>paid_at</c>.
    /// </para>
    /// <para>
    /// <b>The three answers.</b> Success → stamp it paid. Reverted → the money provably did NOT move and
    /// this hash never will, so the row is failed, the hash cleared, and the claim released so a retry can
    /// mint a NEW transfer. Pending → say nothing and look again next tick.
    /// </para>
    /// <para>
    /// <b>Why a stuck payout is escalated, not auto-retried.</b> A transfer that never mines is
    /// indistinguishable — from the hash alone — from one that is simply slow: TronGrid answers "not
    /// found" to both. Clearing the hash on a timeout would therefore be a guess, and the failure mode of
    /// guessing wrong is paying a prize twice. Proving it dead needs the transaction's own expiration,
    /// captured at broadcast; until then an old unconfirmed payout raises a crit alert and waits for a
    /// human. The money is provably still in the lottery wallet either way (SweepResidualAsync's ceiling
    /// refuses to sweep a balance that still looks like it holds a prize), so waiting costs nothing but
    /// time — and re-paying could cost the prize twice.
    /// </para>
    /// </summary>
    /// <summary>
    /// The in-flight payouts THIS reconciler owns — everything except the types another one owns.
    /// Named rather than inlined so <c>ReconcilerOwnershipTests</c> can read the real SQL and prove
    /// that no type is claimed twice. See <c>TournamentMoneyService.InFlightSql</c>.
    /// </summary>
    private const string ConfirmingPayoutsSql =
            """
            select t.id as Id, t.tx_hash as TxHash, t.type::text as TxType, t.user_id as UserId,
                   t.lottery_id as LotteryId, t.network as Network, t.amount as Amount, t.currency as Currency,
                   t.created_at as CreatedAt, l.title as LotteryTitle
            from transactions t
            left join lotteries l on l.id = t.lottery_id
            where t.status = 'confirming'::tx_status and t.tx_hash is not null
              -- Games Phase 5. The two game legs are reconciled by GameEscrowService, which owns the
              -- follow-up work this method knows nothing about: releasing the loser's escrow hold and
              -- unlocking the second leg. Left in, they would be flipped to 'completed' here, the hold
              -- would never be released, and the loser's coin would stay reserved forever. A money path
              -- gets exactly one owner.
              --
              -- 🩸 AND THE TOURNAMENT PAIR, ADDED 2026-08-01 AFTER IT HAPPENED FOR REAL. Tournaments
              -- Phase 4 minted `tournament_entry` and `tournament_prize` and did not add them here, so
              -- this method claimed them: on the first live paid entry it flipped the buy-in to
              -- 'completed' at 18:45:21, ran none of its own branches (neither type is a prize or a
              -- fee), logged its generic line, and moved on. `TournamentMoneyService.ReconcileAsync`
              -- looks for `status = 'confirming'` and therefore never saw the row again — so the entry
              -- stayed `confirming` forever, no `game_ledger` row was written, and the 10 TRX sat in
              -- the game wallet with nothing recording that it was owed. The same race would have
              -- swallowed every prize, host fee and refund CONFIRMATION too, notifications included.
              --
              -- 🎯 The rule this keeps breaking is already written above: a money path gets exactly one
              -- owner. **A new tx_type belongs in this list in the same commit that starts writing it**
              -- — see `ReconcilerOwnershipTests`, which now fails if one does not.
              --
              -- ✅ AND THE ESCROW TRIO, ADDED BY MARKETPLACE M3 IN THE SAME COMMIT THAT MINTED THE
              -- LABELS — i.e. before a single row of any of these types can exist. Their owner is
              -- `MarketplaceEscrowService.ReconcileAsync`, which does work this method knows nothing
              -- about: stamping an escrow `held` when its funding lands, closing it when the seller is
              -- paid, and paying the platform fee only after the seller's leg confirms. Claimed here,
              -- an escrow would sit in `funding` for ever while its coin had already moved — the exact
              -- shape of the 2026-08-01 tournament incident, on a bigger pot.
              --
              -- ✅ AND P1'S TWO, on the same terms: `escrow_refund` is one buyer's share of a pot that
              -- never found a winner, and the escrow closes only when EVERY such row has landed —
              -- follow-up this method has no concept of. `escrow_postage` reimburses a seller whose
              -- parcel came back. Both are owned by the same marketplace reconciler as the trio above.
              -- ✅ AND A1'S ONE. `auction_capture` moves coin OUT of a winning bidder's wallet into
              -- the auction escrow — the only leg on this platform that does. It is the marketplace
              -- reconciler's, and it is excluded here in the SAME commit that minted the label, before
              -- A4 writes the first one.
              and t.type not in ('game_stake'::tx_type, 'game_payout'::tx_type,
                                 'tournament_entry'::tx_type, 'tournament_prize'::tx_type,
                                 'escrow_fund'::tx_type, 'escrow_release'::tx_type,
                                 'escrow_compensation'::tx_type,
                                 'escrow_refund'::tx_type, 'escrow_postage'::tx_type,
                                 'auction_capture'::tx_type)
            order by t.created_at asc
            limit 200
            """;

    public async Task<object> ReconcileConfirmingPayoutsAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var rows = (await conn.QueryAsync<ConfirmingTx>(
            new CommandDefinition(ConfirmingPayoutsSql, cancellationToken: ct))).ToList();
        if (rows.Count == 0) return new { checked_count = 0, confirmed = 0, reverted = 0, still_pending = 0 };

        int confirmed = 0, reverted = 0, stillPending = 0, unknown = 0, orphaned = 0;
        foreach (var tx in rows)
        {
            try
            {
                var outcome = await wallet.GetTransactionOutcomeAsync(tx.TxHash!, tx.Network, ct);
                if (outcome is null)
                {
                    // No answer — the wallet service or the chain is unreachable. That is NOT a verdict, so
                    // nothing is decided here: acting on it could clear a live transfer's hash, and calling
                    // it Pending would start the stuck clock on a healthy payout.
                    //
                    // But it still gets escalated on age, because "we can never ask" is itself a way for a
                    // payout to be stranded forever — and a silent one. The realistic cause is not a blip:
                    // it is the wallet service running a build without /tx-outcome (the .NET and Go deploys
                    // are separate steps), which 404s every single time. Without this, shipping them out of
                    // order would leave every prize unpaid and unmentioned.
                    unknown++;
                    await EscalateIfStuckAsync(tx, "the wallet service or chain could not be reached for a verdict", ct);
                    continue;
                }

                switch (outcome)
                {
                    case TxOutcome.Success when tx.TxType == "ticket_purchase":
                        // Ticket confirming-lifecycle: the buyer's payment settled → activate the batch,
                        // credit the pool, and fire the side effects the handler used to run at broadcast.
                        // DR1: if the lottery sealed/drew/refunded meanwhile, this holds the orphan for a human.
                        if (await FinalizeConfirmedTicketPurchaseAsync(conn, tx, ct) == "orphaned") orphaned++;
                        else confirmed++;
                        break;
                    case TxOutcome.Success:
                        await FinalizeConfirmedPayoutAsync(conn, tx, ct);
                        confirmed++;
                        break;
                    case TxOutcome.Reverted when tx.TxType == "ticket_purchase":
                        // The buyer's transfer reverted — the coin never left their wallet, so free the batch
                        // and charge nobody (release_reverted_ also gives back the held tickets_sold slots).
                        await ReleaseRevertedTicketPurchaseAsync(conn, tx, ct);
                        reverted++;
                        break;
                    case TxOutcome.Reverted:
                        await ReleaseRevertedPayoutAsync(conn, tx, ct);
                        reverted++;
                        break;
                    default:
                        stillPending++;
                        await EscalateIfStuckAsync(tx, "it has not appeared on-chain", ct);
                        break;
                }
            }
            catch (Exception e)
            {
                // One bad row must never stop the rest — the others are money too.
                logger.LogError("Reconcile failed for tx {Id} ({Hash}): {Message}", tx.Id, tx.TxHash, e.Message);
            }
        }

        // Logged whenever there was anything to do — including a tick that resolved NOTHING. A silent
        // reconciler and a broken one look identical in the logs otherwise, and "no prize is ever marked
        // paid" is not a state to have to infer.
        logger.LogInformation("Payout reconcile: {Confirmed} confirmed, {Reverted} reverted, {Pending} still unconfirmed, {Unknown} unanswered, {Orphaned} orphaned (of {Total})",
            confirmed, reverted, stillPending, unknown, orphaned, rows.Count);
        return new { checked_count = rows.Count, confirmed, reverted, still_pending = stillPending, unknown, orphaned };
    }

    // The chain confirmed it: the money moved. Stamp the winner + their claim, THEN retire the ledger row.
    //
    // Order matters, and it is the opposite of the obvious one. The 'confirming' row IS the work item: it
    // is the only thing that brings us back here. So it must be retired LAST, once the work it represents
    // is actually done — otherwise a failure between "completed" and "paid_at = now()" would drop the row
    // out of the reconciler's query forever and strand the winner reading unpaid on money that did move.
    // That is the same bug as the one this whole method exists to fix, one level down. Every step before
    // the flip is guarded to be a no-op on re-run, so a retried tick costs nothing.
    private async Task FinalizeConfirmedPayoutAsync(NpgsqlConnection conn, ConfirmingTx tx, CancellationToken ct)
    {
        var lid = tx.LotteryId?.ToString();

        if (lid is not null && tx.TxType == "prize")
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update lottery_winners set paid_at = now() where tx_hash = @tx and lottery_id = @lid::uuid and paid_at is null",
                new { tx = tx.TxHash, lid }, cancellationToken: ct));
            // A prize paid at draw time has no claim row; one paid through the retry/self-claim path does.
            await conn.ExecuteAsync(new CommandDefinition(
                "update prize_claims set status = 'claimed', claimed_at = now() where lottery_id = @lid::uuid and tx_hash = @tx and status <> 'claimed'",
                new { lid, tx = tx.TxHash }, cancellationToken: ct));
        }
        else if (lid is not null && tx.TxType is "platform_fee" or "creator_fee")
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update fee_claims set status = 'paid', tx_hash = coalesce(tx_hash, @tx), updated_at = now() where lottery_id = @lid::uuid and fee_type = @ft and status <> 'paid'",
                new { lid, ft = tx.TxType, tx = tx.TxHash }, cancellationToken: ct));
        }

        // The commit point. Guarded on 'confirming' so a concurrent tick can't double-count it, and so the
        // one-shot side effects below happen exactly once: whoever wins this update owns them.
        var moved = await conn.ExecuteAsync(new CommandDefinition(
            "update transactions set status = 'completed'::tx_status, confirmed_at = now() where id = @id and status = 'confirming'::tx_status",
            new { id = tx.Id }, cancellationToken: ct));
        if (moved == 0) return;

        // The creator hears "earnings arrived" HERE, because this is the moment it becomes true — and it is
        // after the commit precisely because it is the one step that cannot be undone or repeated safely.
        // (A crash in this gap loses a notification, not money; the alternative was telling the creator
        // twice on every retried tick.)
        if (tx.TxType == "creator_fee" && lid is not null && tx.UserId is not null)
            await notifications.NotifyCreatorEarningsAsync(tx.UserId.Value.ToString(), tx.LotteryTitle ?? "your lottery",
                lid, tx.Amount / 1e6, tx.Currency ?? "TRX", ct);

        logger.LogInformation("Payout confirmed on-chain: {Type} {Hash} ({Amount} {Cur})", tx.TxType, tx.TxHash, tx.Amount / 1e6, tx.Currency);
    }

    // The chain says it FAILED: the money did not move, and this hash never will. Undo the in-flight
    // markers so a retry can build a NEW transfer, and make sure something is actually going to retry.
    //
    // Same ordering rule as FinalizeConfirmedPayoutAsync — re-owe the money FIRST, retire the 'confirming'
    // row LAST — with one extra twist: tx_hash is what identifies the winner row, so it can only be cleared
    // after the claim that replaces it exists. Clearing first and then failing would leave a winner with no
    // hash, no paid_at and no claim: silently owed nothing.
    private async Task ReleaseRevertedPayoutAsync(NpgsqlConnection conn, ConfirmingTx tx, CancellationToken ct)
    {
        logger.LogError("Payout REVERTED on-chain — funds did NOT move: {Type} {Hash} ({Amount} {Cur})", tx.TxType, tx.TxHash, tx.Amount / 1e6, tx.Currency);

        var lid = tx.LotteryId?.ToString();

        if (lid is not null && tx.TxType == "prize")
        {
            // Read the winner BEFORE clearing: tx_hash is how we identify the row, and prize_amount is the
            // GROSS prize. tx.Amount is the NET actually sent (gross − fee reserve), so re-owing that would
            // quietly shrink the prize on every revert. A null here means a previous tick already did this
            // work and only the status flip below is left.
            var winner = await conn.QuerySingleOrDefaultAsync<(Guid Id, long PrizeAmount)?>(new CommandDefinition(
                "select id, prize_amount from lottery_winners where tx_hash = @tx and lottery_id = @lid::uuid",
                new { tx = tx.TxHash, lid }, cancellationToken: ct));

            if (winner is not null)
            {
                // Park the debt first: a pending claim is what the winner's claim button, the admin retry
                // and the sweep's reservation all read as "this money is still owed".
                if (tx.UserId is not null)
                {
                    await UpsertPrizeClaimAsync(conn, lid, tx.UserId.Value.ToString(),
                        winner.Value.Id, winner.Value.PrizeAmount, ct);
                    // …and drop the dead transfer's traces, which the shared upsert leaves behind. A
                    // 'pending' claim still carrying the hash of a transfer that failed reads as if it paid.
                    await conn.ExecuteAsync(new CommandDefinition(
                        "update prize_claims set tx_hash = null, claimed_at = null where lottery_id = @lid::uuid and user_id = @uid::uuid and tx_hash = @tx",
                        new { lid, uid = tx.UserId.Value.ToString(), tx = tx.TxHash }, cancellationToken: ct));
                }

                // Only now clear the markers. BOTH of them: tx_hash alone would leave PayRecipientAsync
                // reading "in flight forever"; payout_attempted_at alone would leave it reading
                // "needs_reconcile" and refusing to retry. We have the chain's word that nothing moved, so
                // the winner is simply unpaid again.
                await conn.ExecuteAsync(new CommandDefinition(
                    "update lottery_winners set tx_hash = null, paid_at = null, payout_attempted_at = null where id = @wid",
                    new { wid = winner.Value.Id }, cancellationToken: ct));
            }
        }
        else if (lid is not null && tx.TxType is "platform_fee" or "creator_fee")
        {
            // Back to a pending fee_claim → the 60s drain re-pays it with a new transfer. The gate in
            // PayRecipientAsync ignores 'failed' rows, so the retry is not blocked by this corpse.
            // Idempotent per (lottery, fee_type), so a retried tick just bumps the attempt counter.
            //
            // Re-owe the GROSS fee. transactions.amount is the NET that went on the wire (gross − reserve),
            // but RecordUnpaidFeeAsync's amount is what PayRecipientAsync will subtract the reserve from
            // again — so passing the net would silently shave one reserve off the fee on every revert, and
            // eventually shrink it under the reserve entirely (→ permanently unpayable). Same trap the
            // prize branch above avoids by reading prize_amount instead of the ledger amount.
            var grossFee = tx.Amount + ChainGas.For(tx.Network ?? "").NativeFeeReserveSmallest;
            await RecordUnpaidFeeAsync(conn, lid, tx.LotteryTitle ?? "", tx.TxType,
                (tx.UserId ?? Guid.Parse(SystemUserId)).ToString(), grossFee, tx.Network ?? "", tx.Currency ?? "",
                $"on-chain transfer {tx.TxHash} reverted", ct);
        }

        // The commit point — last, and guarded, exactly as in FinalizeConfirmedPayoutAsync.
        var moved = await conn.ExecuteAsync(new CommandDefinition(
            "update transactions set status = 'failed'::tx_status, confirmed_at = null where id = @id and status = 'confirming'::tx_status",
            new { id = tx.Id }, cancellationToken: ct));
        if (moved == 0) return;

        if (tx.TxType == "prize")
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "payout", Title = "Prize transfer reverted on-chain",
                Detail = $"The prize transfer {tx.TxHash} for \"{tx.LotteryTitle}\" was mined but FAILED, so the coin never left the lottery wallet. The winner has been returned to a pending claim and will be paid by a new transfer — no money was lost, and nothing was paid twice.",
                Data = new { lottery_id = lid, tx_hash = tx.TxHash, amount = tx.Amount },
                DedupKey = $"payout_reverted_{tx.TxHash}", Source = "reconcile",
            }, ct);
    }

    // ── ticket confirming-lifecycle (Phase 4) ──────────────────────────────────
    //
    // The reconciler branch for a broadcast-but-unconfirmed TICKET purchase, mirroring the payout branch
    // above. It is the ONLY writer that turns a 'confirming' ticket into a real, counted one — the handler
    // (Phase 5) only ever records the purchase as SENT. Inert until Phase 5 creates the first confirming
    // ticket_purchase row.

    // Chain says the buyer's payment landed. Flip the batch active + credit the pool via
    // finalize_confirmed_ticket_purchase (exactly-once, guarded), then fire the side effects the handler used
    // to run at broadcast. Returns "orphaned" when DR1 fires (lottery no longer active), else "finalized".
    private async Task<string> FinalizeConfirmedTicketPurchaseAsync(NpgsqlConnection conn, ConfirmingTx tx, CancellationToken ct)
    {
        var result = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select finalize_confirmed_ticket_purchase(@id::uuid)", new { id = tx.Id.ToString() }, cancellationToken: ct));

        switch (result)
        {
            case "finalized":
                // The commit happened on THIS tick → fire the one-shot side effects exactly once. Each is
                // best-effort: the purchase is already real, so a failed notify/point-award must never undo it
                // or block the others (mirrors the old handler's guarded extras).
                await FireTicketConfirmationSideEffectsAsync(conn, tx, ct);
                logger.LogInformation("Ticket purchase confirmed on-chain: {Hash} ({Amount} {Cur})", tx.TxHash, tx.Amount / 1e6, tx.Currency);
                return "finalized";

            case "already_finalized":
                // A concurrent tick won the finalize and already fired the side effects — nothing to do.
                return "finalized";

            case not null when result.StartsWith("lottery_not_active", StringComparison.Ordinal):
                // DR1: the lottery sealed/drew/refunded while this purchase was confirming. The buyer's coin
                // DID move into the lottery wallet, but there is no draw entry to give them — crediting it now
                // would inflate a settled pool. Hold it and raise a human: the money is safe in the lottery
                // wallet, and both re-crediting it and refunding it wrong are worse than waiting.
                await AlertOrphanedTicketAsync(tx, result, ct);
                return "orphaned";

            default:
                logger.LogWarning("finalize_confirmed_ticket_purchase({Id}) returned '{Result}' — left for next tick", tx.Id, result ?? "null");
                return "noop";
        }
    }

    // The confirmation side effects that used to live in TicketPaymentHandler at broadcast. They fire HERE
    // now, once, at the moment the purchase becomes real. All best-effort + isolated. (Referral attribution
    // is NOT here — referral_entries is cosmetic, never read by the draw, so Phase 5's handler still marks it
    // at record time where it has the referral_code, rather than plumbing the code through the confirming tx.)
    private async Task FireTicketConfirmationSideEffectsAsync(NpgsqlConnection conn, ConfirmingTx tx, CancellationToken ct)
    {
        var lotteryId = tx.LotteryId?.ToString();
        if (lotteryId is null || tx.UserId is null) return;

        // One read for everything the side effects need (the tickets are 'active' now, linked by transaction_id).
        //
        // OwnerId comes from the TICKETS, never from tx.UserId. On a gift those are two different people —
        // tx.UserId is whoever paid — and everything below that belongs to the ticket rather than to the
        // payment (the points, the "you were given a ticket" message) has to follow the ticket.
        var info = await conn.QuerySingleOrDefaultAsync<(Guid CreatorId, string Type, long TotalCollected, long? TargetAmount, string Symbol, int Decimals, string? Note, int Qty, int? LastNum, Guid? OwnerId, Guid? PurchasedBy)?>(new CommandDefinition(
            """
            select l.creator_id as CreatorId, l.type::text as Type, l.total_collected as TotalCollected,
                   l.target_amount as TargetAmount, coalesce(c.native_symbol, l.token) as Symbol,
                   coalesce(c.native_decimals, 6) as Decimals, t.note as Note,
                   (select count(*) from lottery_tickets where transaction_id = t.id)::int as Qty,
                   (select max(ticket_number) from lottery_tickets where transaction_id = t.id) as LastNum,
                   (select user_id from lottery_tickets where transaction_id = t.id order by ticket_number limit 1) as OwnerId,
                   (select purchased_by from lottery_tickets where transaction_id = t.id order by ticket_number limit 1) as PurchasedBy
            from transactions t join lotteries l on l.id = t.lottery_id
            left join chains c on c.code = t.network
            where t.id = @id::uuid
            """, new { id = tx.Id.ToString() }, cancellationToken: ct));
        if (info is null) return;
        var scale = Math.Pow(10, info.Value.Decimals);
        var qty = Math.Max(info.Value.Qty, 1);
        // Fall back to the payer only when the batch is gone (a revert raced this tick) — never as the
        // normal path, or a gift would quietly award the gifter.
        var ownerId = (info.Value.OwnerId ?? tx.UserId.Value).ToString();
        var isGift = info.Value.PurchasedBy is not null;

        // +10 loyalty points PER ticket (more tickets → more merit-pool weight at draw). To the HOLDER: the
        // points are draw weight, and giving them to a gifter would buy a stranger an edge in every future
        // lottery on the strength of a ticket they cannot win with.
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "select award_points_for_ticket(@uid::uuid, @lid::uuid, @pts)",
                new { uid = ownerId, lid = lotteryId, pts = 10 * qty }, cancellationToken: ct));
        }
        catch (Exception e) { logger.LogWarning("award_points for ticket tx {Id} failed: {Message}", tx.Id, e.Message); }

        // Target-based seal: this purchase's now-credited amount may have reached the funding target. SealAsync
        // is idempotent (no-op unless still active), so it races the 60s scheduler harmlessly.
        try
        {
            if (info.Value.Type == "target_based" && info.Value.TargetAmount is > 0
                && info.Value.TotalCollected >= info.Value.TargetAmount.Value)
            {
                await SealAsync(lotteryId, ct);
                logger.LogInformation("target reached for {Id} at confirmation — sealed", lotteryId);
            }
        }
        catch (Exception e) { logger.LogWarning("target-hit seal for {Id} failed (scheduler will retry): {Message}", lotteryId, e.Message); }

        // Creator "🎟️ New Ticket Sold".
        try
        {
            await notifications.NotifyTicketSoldAsync(info.Value.CreatorId.ToString(), tx.LotteryTitle ?? "your lottery",
                lotteryId, info.Value.LastNum ?? 0, info.Value.TotalCollected / scale, info.Value.Symbol, ct);
        }
        catch (Exception e) { logger.LogWarning("creator ticket-sold notify for tx {Id} failed: {Message}", tx.Id, e.Message); }

        // Who the two parties are by name, for the two messages below. Best-effort: a missing handle just
        // makes a message read a little blander, and must never cost anyone their notification.
        string? payerName = null, ownerName = null;
        if (isGift)
        {
            try
            {
                var names = await conn.QueryAsync<(Guid Id, string Username)>(new CommandDefinition(
                    "select id, username from users where id = any(@ids::uuid[])",
                    new { ids = new[] { tx.UserId.Value.ToString(), ownerId } }, cancellationToken: ct));
                foreach (var (id, username) in names)
                {
                    if (id.ToString() == ownerId) ownerName = username;
                    else payerName = username;
                }
            }
            catch (Exception e) { logger.LogWarning("gift name lookup for tx {Id} failed: {Message}", tx.Id, e.Message); }
        }

        // Buyer "🎫 Ticket Purchased" — DR3: notify_on_transaction fires only on INSERT-when-completed, so it
        // never sees the confirming→completed UPDATE. Send it here, matching the trigger's content (body = the
        // batch note; same data shape) so the buyer's notification is identical to the old immediate flow.
        // On a gift it goes to the PAYER, because it is a receipt for coin that left their wallet — and it
        // says who it was for, so a debit never appears without an explanation attached.
        try
        {
            var body = info.Value.Note ?? $"You purchased {qty} lottery ticket(s).";
            if (isGift)
                body = ownerName is not null
                    ? $"{body} — bought for @{ownerName}."
                    : $"{body} — bought as a gift.";
            await notifications.SendAsync(new NotificationService.Payload(
                UserId: tx.UserId.Value.ToString(),
                Type: "ticket_purchased",
                Title: isGift ? "🎁 Gift Sent" : "🎫 Ticket Purchased",
                Body: body,
                DataJson: JsonSerializer.Serialize(new
                {
                    amount = tx.Amount / scale, symbol = info.Value.Symbol, tx_hash = tx.TxHash ?? "",
                    transaction_id = tx.Id.ToString(),
                    lottery_id = lotteryId,
                    gifted_to = isGift ? ownerId : null,
                    gifted_to_username = isGift ? ownerName : null,
                })), ct);
        }
        catch (Exception e) { logger.LogWarning("buyer purchase notify for tx {Id} failed: {Message}", tx.Id, e.Message); }

        // Recipient "🎁 A ticket is yours" — the ONLY thing that tells someone a lottery entry has appeared
        // in their account that they never bought. Its own type, not a flavour of ticket_purchased: that
        // type means "you spent coin, here is your receipt", and putting a purchase the recipient never made
        // in front of them is the one thing a money notification must not do.
        if (isGift)
        {
            try
            {
                var from = payerName is not null ? $"@{payerName}" : "Someone";
                await notifications.SendAsync(new NotificationService.Payload(
                    UserId: ownerId,
                    Type: "ticket_gifted",
                    Title: "🎁 A ticket is yours",
                    Body: qty > 1
                        ? $"{from} bought you {qty} tickets for \"{tx.LotteryTitle ?? "a lottery"}\". They are in your account and the chance to win is yours."
                        : $"{from} bought you a ticket for \"{tx.LotteryTitle ?? "a lottery"}\". It is in your account and the chance to win is yours.",
                    DataJson: JsonSerializer.Serialize(new
                    {
                        lottery_id = lotteryId,
                        ticket_count = qty,
                        symbol = info.Value.Symbol,
                        tx_hash = tx.TxHash ?? "",
                        gifted_by = tx.UserId.Value.ToString(),
                        gifted_by_username = payerName,
                    })), ct);
            }
            catch (Exception e) { logger.LogWarning("gift notify for tx {Id} failed: {Message}", tx.Id, e.Message); }
        }
    }

    // Chain says the buyer's transfer reverted: the coin never left their custodial wallet. Delete the
    // confirming batch, give back the held slots (DR2, inside the fn), and fail the ledger row — charging
    // nobody. Then a best-effort "didn't go through" nudge so the buyer isn't left staring at a vanished ticket.
    private async Task ReleaseRevertedTicketPurchaseAsync(NpgsqlConnection conn, ConfirmingTx tx, CancellationToken ct)
    {
        var result = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select release_reverted_ticket_purchase(@id::uuid)", new { id = tx.Id.ToString() }, cancellationToken: ct));
        logger.LogWarning("Ticket purchase REVERTED on-chain — buyer not charged: {Hash} → {Result}", tx.TxHash, result ?? "null");

        if (tx.UserId is null) return;
        try
        {
            await notifications.SendAsync(new NotificationService.Payload(
                UserId: tx.UserId.Value.ToString(),
                Type: "ticket_purchased",
                Title: "⚠️ Purchase didn't go through",
                Body: $"Your ticket purchase for \"{tx.LotteryTitle}\" didn't confirm on-chain, so you were not charged. Please try again.",
                DataJson: JsonSerializer.Serialize(new { lottery_id = tx.LotteryId, tx_hash = tx.TxHash ?? "", reverted = true })), ct);
        }
        catch (Exception e) { logger.LogWarning("reverted-purchase notify for tx {Id} failed: {Message}", tx.Id, e.Message); }
    }

    // DR1 alert — an orphaned confirming purchase (paid into a lottery that has since closed). Dedup per tx so
    // it is one alert, not one per 60s tick. The money is safe in the lottery wallet until a human resolves it.
    private async Task AlertOrphanedTicketAsync(ConfirmingTx tx, string result, CancellationToken ct)
    {
        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "payment", Title = "Ticket paid into a closed lottery",
            Detail = $"A ticket purchase ({tx.TxHash}) for \"{tx.LotteryTitle}\" confirmed on-chain AFTER the lottery left 'active' ({result}). The buyer's coin is in the lottery wallet but there is no draw entry for them, so it was NOT credited to the pool. Refund the buyer their {tx.Amount / 1e6} {tx.Currency} from the lottery wallet, then free the batch with release_reverted_ticket_purchase('{tx.Id}'). Left as 'confirming' — the money is safe in the lottery wallet until then.",
            Data = new { lottery_id = tx.LotteryId, tx_hash = tx.TxHash, tx_id = tx.Id, amount = tx.Amount, reason = result },
            DedupKey = $"ticket_orphaned_{tx.TxHash}", Source = "reconcile",
        }, ct);
    }

    // A payout still unresolved long after the chain could plausibly have settled it is either dropped,
    // wedged, or unaskable. We cannot prove which from the hash, and guessing costs a double-pay — so raise
    // it to a human instead. Dedup-keyed per tx, so this is one alert, not one per tick.
    //
    // NOTE this is the ONLY thing watching a broadcast-but-unconfirmed payout. The DB-side "prizes awaiting
    // payout" alert cannot see one: it looks for `paid_at IS NULL AND coalesce(tx_hash,'') = ''`, and a
    // confirming payout has a hash by definition.
    private async Task EscalateIfStuckAsync(ConfirmingTx tx, string why, CancellationToken ct)
    {
        var age = DateTimeOffset.UtcNow - new DateTimeOffset(DateTime.SpecifyKind(tx.CreatedAt, DateTimeKind.Utc));
        if (age < StuckPayoutThreshold) return;

        var mins = (int)age.TotalMinutes;
        var isTicket = tx.TxType == "ticket_purchase";
        // A stuck ticket purchase reads the opposite of a stuck payout: the money is coming IN (buyer → lottery
        // wallet), and the safe undo is to free the batch, not to reissue a transfer. So it gets its own text.
        var detail = isTicket
            ? $"The ticket purchase {tx.TxHash} for \"{tx.LotteryTitle}\" is still unconfirmed after {mins} minutes — {why}. The buyer's ticket is held 'processing': their coin left their wallet but has not settled into the lottery wallet, and finalizing a transfer that never landed would inflate the pool, so it is left for a human. Check the wallet service is serving GET /api/v1/tx-outcome/<hash>, then look the hash up on-chain. If it landed, the reconciler finalizes it next tick. If it does not exist, free the batch (the buyer keeps their coin, the held slots come back) with release_reverted_ticket_purchase('{tx.Id}')."
            : $"The {tx.TxType.Replace('_', ' ')} transfer {tx.TxHash} for \"{tx.LotteryTitle}\" is still unconfirmed after {mins} minutes — {why}. It cannot be resolved automatically: re-sending a transfer that DID land would pay twice, so it is left for a human rather than guessed at. No money is lost meanwhile — the coin is still in the lottery wallet. "
              + $"First check the wallet service is up and serving GET /api/v1/tx-outcome/<hash> (if it is running an older build, EVERY payout will sit here — deploy it and they resolve themselves). "
              + $"Otherwise look the hash up on-chain. If it exists, nothing to do. If it does not exist, release it for a fresh transfer by setting transactions.status='failed' for tx {tx.TxHash}, and then — for a prize — clearing tx_hash, paid_at and payout_attempted_at on the matching lottery_winners row and setting its prize_claims row back to status='pending' (tx_hash=null); for a fee, setting its fee_claims row back to status='pending'. The automatic retries take it from there.";

        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = isTicket ? "payment" : "payout",
            Title = isTicket ? "Ticket purchase still unconfirmed" : "Payout still unconfirmed",
            Detail = detail,
            Data = new { lottery_id = tx.LotteryId, tx_hash = tx.TxHash, tx_type = tx.TxType, amount = tx.Amount, age_minutes = mins, reason = why },
            DedupKey = $"{(isTicket ? "ticket_stuck" : "payout_stuck")}_{tx.TxHash}", Source = "reconcile",
        }, ct);
    }

    // Generous on purpose: TRON blocks are ~3s and finality is ~19 blocks (~1 min), so anything past this
    // is not "slow", it is wrong. Erring long only delays an alert; erring short cries wolf on every draw.
    private static readonly TimeSpan StuckPayoutThreshold = TimeSpan.FromMinutes(30);

    // LotteryId is nullable because transactions.lottery_id is: deposits, withdrawals and network fees carry
    // no lottery. Nothing marks those 'confirming' today, but typing it non-null would make the day someone
    // does a NullReferenceException inside a swallowed timer tick — i.e. reconciliation stops for EVERY
    // payout, silently. The chain-truth half works fine without a lottery; only the lottery-specific
    // finalization needs one.
    //
    // CreatedAt is DateTime, NOT DateTimeOffset: Npgsql returns a `timestamptz` as System.DateTime and
    // Dapper's positional-record constructor matching is strict, so DateTimeOffset throws
    // InvalidOperationException on materialization — see the same note on CommentService.CommentRow. It
    // would throw on the very first confirming row, outside the per-row try/catch, and IntervalService
    // would swallow it: no payout would EVER be marked paid. Npgsql returns Kind=Utc, so the age
    // arithmetic against DateTimeOffset.UtcNow is still correct.
    private sealed record ConfirmingTx(Guid Id, string? TxHash, string TxType, Guid? UserId, Guid? LotteryId,
        string? Network, long Amount, string? Currency, DateTime CreatedAt, string? LotteryTitle);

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

    // ══════════════════════════════════════════════════════════════════════════════════════════════
    // ── MARKETPLACE P1: THE RE-DRAW ──
    // ══════════════════════════════════════════════════════════════════════════════════════════════
    //
    // Ramin's ruling of 2026-08-18, in code. A product-prize winner who never gives a shipping address
    // forfeits, and the draw RUNS AGAIN without them — so the prize reaches a real participant, the
    // creator sells what they listed, and nobody is enriched by somebody else's silence.
    //
    // 🚨 THE LOAD-BEARING PART, and it is not the sampling: **each round carries its OWN commitment and
    // its OWN beacon block, and publishes who was excluded.** This platform's entire claim is a draw a
    // stranger can check; re-using round 0's seed would mean the second outcome was already determined
    // when the first was published, and "we drew again, trust us" is exactly the sentence the
    // commitment scheme exists to make unnecessary.
    //
    // Same two phases as a first draw, for the same reason — a commitment is only worth anything if it
    // is published BEFORE the entropy it will be combined with exists:
    //   SealRedrawAsync   → freeze the reduced line, publish SHA256(server_seed), pick a FUTURE block
    //   RevealRedrawAsync → that block is now final; master seed = SHA256(seed | hash | line hash)
    //
    // What is deliberately NOT re-run: the pot. It is already in the escrow wallet and does not move —
    // only `escrows.beneficiary_id` changes. A re-draw picks a new person to owe, not new money.

    /// <summary>
    /// Freeze a re-draw round: rebuild the line without anybody who has forfeited, hash it, publish a
    /// commitment and commit to a future beacon block. Idempotent — a round that is not
    /// <c>pending</c> is skipped.
    /// </summary>
    public async Task<object> SealRedrawAsync(Guid redrawId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var r = await conn.QuerySingleOrDefaultAsync<RedrawRow?>(new CommandDefinition(
            """
            select rd.id as Id, rd.lottery_id as LotteryId, rd.escrow_id as EscrowId, rd.round as Round,
                   rd.status as Status, rd.excluded_user_id as ExcludedUserId,
                   rd.server_seed as ServerSeed, rd.participants_hash as ParticipantsHash,
                   rd.beacon_network as BeaconNetwork, rd.beacon_block_height as BeaconBlockHeight,
                   rd.beacon_block_hash as BeaconBlockHash, rd.master_seed as MasterSeed,
                   rd.draw_settings_snapshot::text as SettingsSnapshotJson,
                   l.network as Network, l.title as Title, l.winners_config::text as WinnersConfigJson
              from lottery_redraws rd join lotteries l on l.id = rd.lottery_id
             where rd.id = @id
            """, new { id = redrawId }, cancellationToken: ct));
        if (r is null) throw new NotFoundException("Re-draw not found");
        if (r.Status != "pending") return new { redraw_id = redrawId, skipped = r.Status };

        // The eligible line = the ORIGINAL frozen entries minus every user any round has excluded.
        //
        // Frozen, not re-read from `lottery_tickets`: the participant set was fixed at seal and must
        // not be able to grow afterwards. Somebody who did not buy a ticket before the lottery closed
        // cannot become eligible because the first winner went quiet.
        //
        // The exclusion is by USER, not by ticket. A holder of five tickets who forfeits forfeits all
        // five — otherwise the same person could be drawn again from their own remaining tickets, which
        // is precisely the outcome this rule exists to prevent.
        var entries = (await conn.QueryAsync<(Guid TicketId, Guid UserId, int Points, string? Code)>(new CommandDefinition(
            """
            select e.ticket_id, e.user_id, e.points, e.ticket_code
              from lottery_draw_entries e
             where e.lottery_id = @lid
               and e.user_id not in (select excluded_user_id from lottery_redraws where escrow_id = @eid)
             order by e.seq
            """, new { lid = r.LotteryId, eid = r.EscrowId }, cancellationToken: ct)))
            .Select(t => new DrawEntry(t.TicketId.ToString(), t.Code ?? "", t.UserId.ToString(), t.Points))
            .ToList();

        if (entries.Count == 0)
        {
            // Everybody eligible has already forfeited. The cap was never reached, but there is nothing
            // to reach it with — so the pot goes back to the buyers, which is the same terminal answer.
            var payers = await conn.ExecuteScalarAsync<int>(new CommandDefinition(
                "select public.escrow_redraw_exhausted(@id)", new { id = redrawId }, cancellationToken: ct));
            logger.LogWarning("Re-draw {Id} (round {Round}) has no eligible tickets left — refunding {N} buyer(s)",
                redrawId, r.Round, payers);
            return new { redraw_id = redrawId, status = "exhausted", refund_payers = payers };
        }

        // The SNAPSHOTTED knobs of round 0, not the live ones. An admin retuning the boost between
        // rounds must not change the weights halfway through one lottery — the buyers committed once.
        var lotterySnapshot = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select draw_settings_snapshot::text from lotteries where id = @id", new { id = r.LotteryId }, cancellationToken: ct));
        var settings = string.IsNullOrEmpty(lotterySnapshot)
            ? await LoadDrawSettingsAsync(conn, ct)
            : DrawSettings.FromJson(lotterySnapshot);

        // One winner, because there is one parcel. The terms are hashed into the line (canonical v2)
        // so that restating what a place pays, after the fact, is detectable.
        var terms = DrawTerms.FromJson(1, r.WinnersConfigJson);
        var (line, participantsHash, _) = ProvablyFairDraw.ComputeLine(entries, settings, terms);

        var network = r.Network ?? "";
        var head = await beacon.GetHeadNumberAsync(network, ct);
        if (head is null)
            throw new BadRequestException($"Beacon head unavailable on '{network}' — the re-draw seal will retry");

        var serverSeed = DrawCrypto.NewServerSeedHex();
        var commitment = DrawCrypto.Commit(serverSeed);
        var countdown = settings.CountdownSeconds;
        var snapshot = JsonSerializer.Serialize(new
        {
            points_boost_max = settings.BoostMaxMilli / 1000.0,
            points_half_boost = settings.HalfBoostPoints,
            user_weight_cap_percent = settings.UserWeightCapPercent,
            countdown_seconds = countdown,
            canonical_version = ProvablyFairDraw.CanonicalVersion,
        });

        await using (var tx = await conn.BeginTransactionAsync(ct))
        {
            // pending → sealed in the same predicate that writes the commitment, so two sweeper passes
            // racing means the loser writes nothing rather than publishing a second commitment for a
            // round that already has one.
            var flipped = await conn.ExecuteAsync(new CommandDefinition(
                """
                update lottery_redraws set
                  status = 'sealed', sealed_at = now(),
                  draw_scheduled_at = now() + make_interval(secs => @cd),
                  server_seed = @seed, draw_commitment = @commit, participants_hash = @ph,
                  beacon_network = @net, beacon_block_height = @h,
                  draw_settings_snapshot = @snap::jsonb, entries_count = @n
                where id = @id and status = 'pending'
                """,
                new
                {
                    id = redrawId, cd = countdown, seed = serverSeed, commit = commitment, ph = participantsHash,
                    net = network, h = head.Value + BeaconOffsetBlocks, snap = snapshot, n = line.Count,
                }, tx, cancellationToken: ct));
            if (flipped == 0) { await tx.RollbackAsync(ct); return new { redraw_id = redrawId, skipped = "not_pending" }; }

            foreach (var t in line)
            {
                await conn.ExecuteAsync(new CommandDefinition(
                    """
                    insert into lottery_redraw_entries (redraw_id, ticket_id, user_id, ticket_code, points, weight, seq)
                    values (@rid, @tid::uuid, @uid::uuid, @code, @points, @weight::numeric, @seq)
                    on conflict (redraw_id, ticket_id) do nothing
                    """,
                    new { rid = redrawId, tid = t.TicketId, uid = t.UserId, code = t.TicketCode, points = t.Points, weight = t.Weight.ToString(), seq = t.Seq },
                    tx, cancellationToken: ct));
            }
            await tx.CommitAsync(ct);
        }

        logger.LogInformation("=== Re-draw sealed: \"{Title}\" round {Round} — {N} entries, reveal in {Cd}s (beacon #{H} on {Net}) ===",
            r.Title, r.Round, line.Count, countdown, head.Value + BeaconOffsetBlocks, network);

        return new
        {
            redraw_id = redrawId, round = r.Round, status = "sealed", entries = line.Count,
            commitment, participants_hash = participantsHash,
            beacon = new { network, block_height = head.Value + BeaconOffsetBlocks },
            countdown_seconds = countdown,
        };
    }

    /// <summary>
    /// Run a sealed re-draw's reveal: resolve the committed beacon block, derive the master seed,
    /// sample one winner from the round's own frozen line, and hand the result to
    /// <c>escrow_apply_redraw()</c> — which moves the beneficiary and opens the new fulfilment in one
    /// transaction. Idempotent, and safe to call before the block is final (it says so and retries).
    /// </summary>
    public async Task<object> RevealRedrawAsync(Guid redrawId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var r = await conn.QuerySingleOrDefaultAsync<RedrawRow?>(new CommandDefinition(
            """
            select rd.id as Id, rd.lottery_id as LotteryId, rd.escrow_id as EscrowId, rd.round as Round,
                   rd.status as Status, rd.excluded_user_id as ExcludedUserId,
                   rd.server_seed as ServerSeed, rd.participants_hash as ParticipantsHash,
                   rd.beacon_network as BeaconNetwork, rd.beacon_block_height as BeaconBlockHeight,
                   rd.beacon_block_hash as BeaconBlockHash, rd.master_seed as MasterSeed,
                   rd.draw_settings_snapshot::text as SettingsSnapshotJson,
                   l.network as Network, l.title as Title, l.winners_config::text as WinnersConfigJson
              from lottery_redraws rd join lotteries l on l.id = rd.lottery_id
             where rd.id = @id
            """, new { id = redrawId }, cancellationToken: ct));
        if (r is null) throw new NotFoundException("Re-draw not found");
        if (r.Status != "sealed") return new { redraw_id = redrawId, skipped = r.Status };

        // The committed block, now that it exists. Not final yet → say so and come back; the countdown
        // is far longer than TRON finality, so this is a transient answer rather than a fault.
        var blockHash = r.BeaconBlockHash;
        if (string.IsNullOrEmpty(blockHash))
        {
            if (string.IsNullOrEmpty(r.BeaconNetwork) || r.BeaconBlockHeight is null)
                throw new BadRequestException("Re-draw is missing its beacon — cannot reveal");
            blockHash = await beacon.GetBlockHashAsync(r.BeaconNetwork, r.BeaconBlockHeight.Value, ct);
            if (string.IsNullOrEmpty(blockHash))
                return new { redraw_id = redrawId, skipped = "beacon block not final yet" };
            await conn.ExecuteAsync(new CommandDefinition(
                "update lottery_redraws set beacon_block_hash = @h where id = @id and beacon_block_hash is null",
                new { id = redrawId, h = blockHash }, cancellationToken: ct));
        }

        if (string.IsNullOrEmpty(r.ServerSeed) || string.IsNullOrEmpty(r.ParticipantsHash))
            throw new BadRequestException("Re-draw is missing its seal secret — cannot reveal");
        var masterSeed = r.MasterSeed;
        if (string.IsNullOrEmpty(masterSeed))
            masterSeed = DrawCrypto.MasterSeed(r.ServerSeed, blockHash, r.ParticipantsHash);

        var lineRows = await conn.QueryAsync<(int Seq, Guid TicketId, string? Code, Guid UserId, int Points, string Weight)>(new CommandDefinition(
            "select seq, ticket_id, ticket_code, user_id, points, weight::text as weight from lottery_redraw_entries where redraw_id = @id order by seq",
            new { id = redrawId }, cancellationToken: ct));
        var line = lineRows
            .Select(x => new WeightedTicket(x.Seq, x.TicketId.ToString(), x.Code ?? "", x.UserId.ToString(), x.Points, BigInteger.Parse(x.Weight)))
            .ToList();
        if (line.Count == 0)
        {
            var payers = await conn.ExecuteScalarAsync<int>(new CommandDefinition(
                "select public.escrow_redraw_exhausted(@id)", new { id = redrawId }, cancellationToken: ct));
            return new { redraw_id = redrawId, status = "exhausted", refund_payers = payers };
        }

        var winner = ProvablyFairDraw.Sample(line, 1, masterSeed).Single();

        // One call, one transaction: the round closes, the pot's beneficiary changes, and the new
        // fulfilment starts its clock. Splitting them would leave a window in which an escrowed pot
        // belongs to nobody — and `escrow_apply_redraw` re-asserts the exclusions before it writes, so
        // a line built wrong is refused here rather than discovered as a re-drawn forfeiter.
        var fulfilmentId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
            "select public.escrow_apply_redraw(@rid, @uid::uuid, @tid::uuid, @seed, @hash)",
            new { rid = redrawId, uid = winner.UserId, tid = winner.TicketId, seed = masterSeed, hash = blockHash },
            cancellationToken: ct));

        logger.LogInformation("=== Re-draw REVEALED: \"{Title}\" round {Round} → new winner {Uid} (fulfilment {Fid}) ===",
            r.Title, r.Round, winner.UserId, fulfilmentId);

        // The lottery's public pages now say something different — a new winner, an extra round on the
        // verify page. Fire-and-forget, exactly as the first draw does.
        _ = indexNow.SubmitAsync([$"/verify/{r.LotteryId}", $"/lottery/{r.LotteryId}"]);

        return new
        {
            redraw_id = redrawId, round = r.Round, status = "drawn",
            winner_user_id = winner.UserId, winner_ticket_id = winner.TicketId,
            excluded_user_id = r.ExcludedUserId, master_seed = masterSeed,
            beacon = new { network = r.BeaconNetwork, block_height = r.BeaconBlockHeight, block_hash = blockHash },
            fulfilment_id = fulfilmentId, entries = line.Count,
        };
    }

    private sealed record RedrawRow(
        Guid Id, Guid LotteryId, Guid EscrowId, int Round, string Status, Guid ExcludedUserId,
        string? ServerSeed, string? ParticipantsHash, string? BeaconNetwork, long? BeaconBlockHeight,
        string? BeaconBlockHash, string? MasterSeed, string? SettingsSnapshotJson,
        string? Network, string Title, string? WinnersConfigJson);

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
                   beacon_block_height as BeaconBlockHeight, beacon_block_hash as BeaconBlockHash,
                   type::text as Type, product_id as ProductId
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

        // ══════════════════════════════════════════════════════════════════════════════════════════
        // ── MARKETPLACE P1: THE FORK. A product lottery pays NOBODY here. ──
        // ══════════════════════════════════════════════════════════════════════════════════════════
        //
        // Everything above this line is identical for all three lottery types, and that is the point:
        // the seal, the beacon, the master seed, the sampling and the persisted winner row are the
        // same engine and the same canonical bytes, so `/verify/{id}` and `draw-verify.ts` do not know
        // a product lottery from a cash one. What differs is only what the money does next.
        //
        // Instead of three transfers out (prize, platform fee, creator fee) there is ONE, into a
        // dedicated escrow wallet, and an `escrows` row saying who is owed what out of it. Nobody is
        // paid until a parcel arrives — which is the entire promise of the marketplace, and the reason
        // the creator's 90% is called a fee and not a payout.
        //
        // Note what is NOT done here: the fulfilment is not opened. `MarketplaceEscrowService` opens it
        // when the funding transfer CONFIRMS, because a winner asked for their address against a pot
        // that then failed to move would be promised a product paid for by nothing.
        if (lottery.Type == "product_prize")
        {
            var escrowOutcome = await FundProductEscrowAsync(conn, lotteryId, lottery,
                lotteryWalletId, lotteryWalletAddress, drawResult, ct);

            await conn.ExecuteAsync(new CommandDefinition(
                "update lotteries set status = 'completed'::lottery_status, drawn_at = now(), updated_at = now() where id = @id::uuid",
                new { id = lotteryId }, cancellationToken: ct));

            // Everyone who did not win is told, exactly as on the cash path.
            var productTicketUsers = (await conn.QueryAsync<Guid>(new CommandDefinition(
                "select distinct user_id from lottery_tickets where lottery_id = @id::uuid and status = 'active'",
                new { id = lotteryId }, cancellationToken: ct))).Select(u => u.ToString()).ToList();
            var productWinnerIds = drawResult.Winners.Select(w => w.UserId).ToHashSet();
            await notifications.InsertLotteryClosedBulkAsync(
                productTicketUsers.Where(uid => !productWinnerIds.Contains(uid)).ToList(), lottery.Title, lotteryId, ct);

            logger.LogInformation("=== Product lottery {Id} COMPLETED — pot escrowed, delivery starts ===", lotteryId);
            _ = indexNow.SubmitAsync([$"/verify/{lotteryId}", $"/lottery/{lotteryId}"]);

            return new
            {
                lottery_id = lotteryId,
                title = lottery.Title,
                master_seed = drawResult.Seed,
                commitment = drawResult.PoolAHash,
                participants_hash = drawResult.PoolBHash,
                beacon = new { network = lottery.BeaconNetwork, block_height = lottery.BeaconBlockHeight, block_hash = blockHash },
                total_participants = participants.Count,
                winners = drawResult.Winners.Select(w => new Dictionary<string, object?>
                {
                    ["place"] = w.Place, ["pool"] = w.Pool, ["prize_usdt"] = 0.0, ["status"] = "escrowed",
                }).ToList(),
                escrow = escrowOutcome,
                totals = new
                {
                    collected_usdt = totalSun / 1e6,
                    prize_pool_usdt = 0.0,
                    platform_fee_usdt = platformFeeSun / 1e6,
                    creator_fee_usdt = creatorFeeSun / 1e6,
                },
            };
        }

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

                // Points + the "you won" notification fire on BROADCAST, not on confirmation. That is
                // deliberate: winning is settled by the draw, not by the chain — the transfer is the
                // consequence. Holding the news back until the reconciler confirms would leave a winner
                // staring at nothing for a minute for no reason, and if the transfer does revert the retry
                // pays the same person the same prize. Only paid_at waits for proof.
                if (result.Status == "confirming")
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
                // No "earnings arrived" notification here: at this point the fee has only been BROADCAST.
                // ReconcileConfirmingPayoutsAsync sends it when the chain confirms the transfer, so the
                // creator is never told about money that then failed to move.
                await PayFeeWithRetryAsync(conn, new PayOpts(
                    UserId: lottery.CreatorId.ToString(), WalletId: cw.Value.Id.ToString(), WalletAddress: cw.Value.DepositAddress,
                    PrizeSun: creatorFeeSun, TxType: "creator_fee",
                    Note: $"Creator fee ({lottery.CreatorFeePercent}%) — {lottery.Title}",
                    LotteryId: lotteryId, LotteryWalletId: lotteryWalletId, LotteryWalletAddress: lotteryWalletAddress,
                    Network: lottery.Network, Token: lottery.Token),
                    "creator_fee", lottery.CreatorId.ToString(), lottery.Title, ct);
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
        // Only ACTIVE (confirmed) tickets are real participants: a 'reserved' ticket was never paid, and a
        // 'confirming' one (ticket confirming-lifecycle) is a purchase still settling on-chain — neither is
        // owed a "you didn't win" notice, and the winners were themselves drawn from the frozen active line.
        // `distinct` because a multi-ticket buyer holds several rows and must be told once, not once per ticket.
        var allTicketUsers = (await conn.QueryAsync<Guid>(new CommandDefinition(
            "select distinct user_id from lottery_tickets where lottery_id = @id::uuid and status = 'active'", new { id = lotteryId }, cancellationToken: ct)))
            .Select(u => u.ToString()).ToList();
        var nonWinners = allTicketUsers.Where(uid => !winnerUserIds.Contains(uid)).ToList();
        await notifications.InsertLotteryClosedBulkAsync(nonWinners, lottery.Title, lotteryId, ct);

        logger.LogInformation("=== Lottery {Id} COMPLETED ===", lotteryId);

        // A completed draw creates a permanent public /verify/{id} proof page and changes /lottery/{id} —
        // ping IndexNow so engines pick them up fast. Fire-and-forget: never awaited, never affects the draw.
        _ = indexNow.SubmitAsync([$"/verify/{lotteryId}", $"/lottery/{lotteryId}"]);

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

    /// <summary>
    /// Marketplace P1 — move a product lottery's pot from its own wallet into the escrow wallet, and
    /// record who is owed what out of it. The one transfer a product draw makes.
    ///
    /// <para><b>🩸 Claim-row-first, for the reason that cost a doubled platform fee on 2026-07-22.</b>
    /// The <c>escrows</c> row and its <c>transactions</c> row are both written BEFORE anything is
    /// broadcast, and the escrow's <c>fund_transaction_id</c> is the gate a retry reads. A gate written
    /// after the side effect cannot guard the side effect: if the row fails to write we have sent
    /// nothing, and if it is written nothing sends a second time.</para>
    ///
    /// <para><b>Why <c>amount_sun</c> is the pot MINUS one fee-reserve, and not the pot.</b> Every
    /// outgoing native transfer withholds <c>NativeFeeReserveSmallest</c> from the amount so the sending
    /// wallet can pay its own burn, so the escrow wallet physically receives (pot − reserve). Recording
    /// the full pot would make <c>escrows.amount_sun</c> a number the wallet has never held, and
    /// <c>escrow_settlement_audit()</c>'s rule — the completed legs sum to the pot — would fail on every
    /// single escrow. Booking what actually arrives also makes the settlement arithmetic solvent: the
    /// two out-legs each withhold a reserve of their own, so the wallet spends (amount − 2·reserve +
    /// two burns) out of (amount), and a burn is about half a reserve. The same margin holds for an
    /// N-way refund, where it is N reserves against N burns.</para>
    ///
    /// <para>Returns a small object for the draw's response; it never throws for a missing escrow
    /// wallet. An unfunded escrow sits at <c>funding</c>, which <c>escrow_settlement_audit()</c> reports
    /// after two hours and the alert bus escalates — the money is still in the lottery wallet and the
    /// draw itself is complete and correct.</para>
    /// </summary>
    private async Task<object> FundProductEscrowAsync(
        NpgsqlConnection conn, string lotteryId, LotteryRow lottery,
        string lotteryWalletId, string lotteryWalletAddress, DrawResult drawResult, CancellationToken ct)
    {
        var winner = drawResult.Winners.FirstOrDefault();
        if (winner is null) throw new BadRequestException("A product lottery drew no winner — refusing to escrow");
        if (lottery.ProductId is null) throw new BadRequestException("A product lottery has no product — refusing to escrow");

        var reserve = ChainGas.For(lottery.Network).NativeFeeReserveSmallest;
        var potSun = lottery.TotalCollected;

        // A pot that cannot pay for its own settlement is not an escrow, it is a trap: the coin would
        // arrive and then be unmovable. Three reserves is the floor — funding, then two out-legs.
        // Unreachable in practice (it means a product lottery sold under ~1.5 TRX of tickets in total)
        // and stated out loud rather than discovered as a stuck escrow weeks later.
        if (potSun <= reserve * 3)
        {
            logger.LogError("Product lottery {Id}: pot {Pot} is too small to escrow on {Net} (reserve {R})",
                lotteryId, potSun, lottery.Network, reserve);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "escrow", Title = "A product lottery's pot is too small to escrow",
                Detail = $"Lottery {lotteryId} collected {potSun} sun, which cannot cover the three network "
                       + $"burns its escrow settlement needs on {lottery.Network}. Nothing was sent; the pot is "
                       + "still in the lottery wallet and needs a manual decision.",
                Data = new { lottery_id = lotteryId, pot_sun = potSun, reserve },
                DedupKey = $"escrow_pot_too_small_{lotteryId}", Source = "draw",
            }, ct);
            return new { status = "skipped", reason = "pot too small to escrow" };
        }

        var amountSun = potSun - reserve;                              // what the escrow wallet will hold
        var platformFeeSun = amountSun * lottery.PlatformFeePercent / 100;
        var sellerShareSun = amountSun - platformFeeSun;               // the remainder, so the two sum EXACTLY

        // ── the escrow row, first. UNIQUE(lottery_id) makes this the idempotency anchor for a
        //    re-entered draw (crash recovery / force-reveal): the second attempt reads back the first
        //    attempt's row rather than escrowing the same pot twice.
        var escrowId = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            """
            insert into escrows (source_kind, lottery_id, product_id, seller_id, beneficiary_id, network,
                                 amount_sun, seller_share_sun, platform_fee_sun, status)
            values ('lottery', @lid::uuid, @pid::uuid, @seller::uuid, @winner::uuid, @net,
                    @amount, @seller_share, @platform_fee, 'funding')
            on conflict (lottery_id) where lottery_id is not null do nothing
            returning id
            """,
            new
            {
                lid = lotteryId, pid = lottery.ProductId, seller = lottery.CreatorId, winner = winner.UserId,
                net = lottery.Network, amount = amountSun, seller_share = sellerShareSun, platform_fee = platformFeeSun,
            }, cancellationToken: ct));

        if (escrowId is null)
        {
            var existing = await conn.QuerySingleOrDefaultAsync<(Guid Id, string Status, Guid? FundTx)?>(new CommandDefinition(
                "select id, status, fund_transaction_id from escrows where lottery_id = @lid::uuid",
                new { lid = lotteryId }, cancellationToken: ct));
            if (existing is null) throw new BadRequestException("Escrow insert conflicted but no escrow exists");
            // Already funded (or funding) → the reconciler owns it. Re-sending here is exactly the
            // double-spend the claim row exists to prevent.
            if (existing.Value.FundTx is not null || existing.Value.Status != "funding")
            {
                logger.LogInformation("Product lottery {Id}: escrow {Eid} already {Status} — leaving it alone",
                    lotteryId, existing.Value.Id, existing.Value.Status);
                return new { escrow_id = existing.Value.Id, status = existing.Value.Status, skipped = "already funded" };
            }
            escrowId = existing.Value.Id;
        }

        // ── the escrow wallet on THIS lottery's network. Absent → nothing is sent; the escrow stays at
        //    `funding` and the audit reports it. Deliberately not fatal: the draw happened, the winner
        //    is real, and the pot is safe where it is.
        var escrowWallet = await GetActiveWalletAsync("lottery_escrow_wallet", lottery.Network, ct);
        if (escrowWallet is null)
        {
            logger.LogError("Product lottery {Id}: no active lottery_escrow_wallet on {Net} — the pot stays put",
                lotteryId, lottery.Network);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "escrow", Title = "No escrow wallet on this network",
                Detail = $"Lottery {lotteryId} drew a winner but there is no active `lottery_escrow_wallet` on "
                       + $"{lottery.Network}, so its pot could not be escrowed and no delivery can start. "
                       + "Generate one in /admin/finance and the funding will be retried.",
                Data = new { lottery_id = lotteryId, escrow_id = escrowId, network = lottery.Network },
                DedupKey = $"escrow_wallet_missing_{lottery.Network}", Source = "draw",
            }, ct);
            return new { escrow_id = escrowId, status = "funding", reason = "no escrow wallet on this network" };
        }

        // ── the ledger row, written BEFORE the transfer and claimed onto the escrow in the same
        //    transaction. This pair is the gate: after it, nothing can send this pot again.
        Guid fundTxId;
        await using (var dbTx = await conn.BeginTransactionAsync(ct))
        {
            fundTxId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                insert into transactions (user_id, wallet_id, type, status, amount, currency, network,
                                          from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
                values (@uid::uuid, @wid::uuid, 'escrow_fund'::tx_type, 'pending'::tx_status, @amount, @currency,
                        @network, @from, @to, null, @lid::uuid, @note, null)
                returning id
                """,
                new
                {
                    uid = SystemUserId, wid = escrowWallet.Value.WalletId, amount = amountSun,
                    currency = lottery.Token, network = lottery.Network,
                    from = lotteryWalletAddress, to = escrowWallet.Value.Address, lid = lotteryId,
                    note = $"Escrow funding — {lottery.Title}",
                }, dbTx, cancellationToken: ct));

            var claimed = await conn.ExecuteAsync(new CommandDefinition(
                "update escrows set fund_transaction_id = @tx where id = @id and fund_transaction_id is null and status = 'funding'",
                new { id = escrowId, tx = fundTxId }, dbTx, cancellationToken: ct));
            if (claimed == 0)
            {
                await dbTx.RollbackAsync(ct);
                logger.LogWarning("Product lottery {Id}: escrow {Eid} was claimed by a concurrent draw — not sending", lotteryId, escrowId);
                return new { escrow_id = escrowId, status = "funding", skipped = "claimed elsewhere" };
            }
            await dbTx.CommitAsync(ct);
        }

        // ── send it. Same shape as every other payout: net of the reserve, accept_unconfirmed so a lost
        //    reply still yields a hash the reconciler can resolve.
        string? txHash;
        try
        {
            txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
            {
                from_wallet_id = lotteryWalletId,
                from_wallet_address = lotteryWalletAddress,
                to_address = escrowWallet.Value.Address,
                amount_smallest = amountSun.ToString(CultureInfo.InvariantCulture),
                network = lottery.Network,
                accept_unconfirmed = true,
            }, ct);
        }
        catch (BadRequestException)
        {
            // The wallet service ANSWERED and refused: nothing was signed and nothing moved, so the claim
            // is released and the next tick of the draw/retry path can build a NEW transfer.
            await conn.ExecuteAsync(new CommandDefinition(
                """
                update transactions set status = 'failed'::tx_status where id = @tx and status = 'pending'::tx_status;
                update escrows set fund_transaction_id = null where id = @id and fund_transaction_id = @tx;
                """,
                new { tx = fundTxId, id = escrowId }, cancellationToken: ct));
            throw;
        }
        // Any other failure — a timeout, a dropped connection — means we did NOT hear back, which is not
        // the same as "it did not happen". The row stays `pending` with no hash and needs a human. Leaving
        // a pot unmoved is recoverable; moving it twice is not.

        await conn.ExecuteAsync(new CommandDefinition(
            "update transactions set status = 'confirming'::tx_status, tx_hash = @h where id = @id and status = 'pending'::tx_status",
            new { id = fundTxId, h = txHash }, cancellationToken: ct));

        logger.LogInformation("Product lottery {Id}: escrowed {Amount} sun → {Addr} (tx {Hash}); fulfilment opens on confirmation",
            lotteryId, amountSun, escrowWallet.Value.Address, txHash);

        return new
        {
            escrow_id = escrowId,
            status = "funding",
            amount_sun = amountSun,
            seller_share_sun = sellerShareSun,
            platform_fee_sun = platformFeeSun,
            tx_hash = txHash,
        };
    }

    // ── one recipient payout (prize / platform_fee / creator_fee) ──
    //
    // A payout is recorded in TWO steps, never one: broadcast → 'confirming', then the reconciler stamps it
    // paid once the chain confirms it. This method only ever performs the first step. See
    // ReconcileConfirmingPayoutsAsync for why "TronGrid accepted the broadcast" is not the same fact as
    // "the winner has the money".
    private async Task<PayResult> PayRecipientAsync(NpgsqlConnection conn, PayOpts o, CancellationToken ct)
    {
        // Idempotency gate — never pay the same thing twice on a retry. Three distinct states, and the
        // difference between them is the difference between paying a winner twice and never at all:
        //   paid_at set                  → CONFIRMED on-chain. Terminal, done.
        //   tx_hash set, paid_at null    → in flight. Healthy — the reconciler owns it. Do not touch.
        //   payout_attempted_at, no hash → we sent something and lost the hash. Never re-pay; reconcile.
        if (o.TxType == "prize" && o.WinnerPlace is not null)
        {
            var ex = await conn.QuerySingleOrDefaultAsync<(string? TxHash, DateTimeOffset? PaidAt, DateTimeOffset? PayoutAttemptedAt)?>(new CommandDefinition(
                "select tx_hash, paid_at, payout_attempted_at from lottery_winners where lottery_id = @lid::uuid and place = @place",
                new { lid = o.LotteryId, place = o.WinnerPlace }, cancellationToken: ct));
            if (ex?.PaidAt is not null) return new PayResult("already_paid", TxHash: ex.Value.TxHash);
            if (ex?.TxHash is { Length: > 0 })
            {
                // Broadcast, not yet confirmed. This is the NORMAL in-flight state, not an emergency: the
                // reconciler is polling this exact hash. Re-sending here is precisely the double-pay the
                // confirming state exists to prevent.
                logger.LogInformation("Winner #{Place} payout already in flight (tx {Tx}) — leaving it to the reconciler", o.WinnerPlace, ex.Value.TxHash);
                return new PayResult("already_confirming", TxHash: ex.Value.TxHash);
            }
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

            // Does someone else already own this prize? A live prize_claims row means the claim path (the
            // winner's own button, or the admin retry) is responsible for it, and that path guards itself
            // with an atomic pending→claiming flip that THIS method cannot participate in. Two payers, one
            // prize, no shared lock → pay it twice.
            //
            // Reachable because a claim can outlive the clean winner row it was created from: the
            // reconciler parks a claim and clears the markers when a transfer reverts, and
            // RecordUnpaidWinnerAsync parks one when a payout could not even be attempted. Either way a
            // re-entered draw (crash recovery / force-reveal) would find a pristine-looking winner and send
            // a second transfer. So: a claim exists ⇒ hands off, it is the claim path's money to move.
            var claimStatus = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select status from prize_claims where lottery_id = @lid::uuid and user_id = @uid::uuid",
                new { lid = o.LotteryId, uid = o.UserId }, cancellationToken: ct));
            if (claimStatus is "pending" or "claiming" or "claimed")
            {
                logger.LogWarning("Winner #{Place} has a {Status} prize claim — NOT paying from the draw; the claim path owns it", o.WinnerPlace, claimStatus);
                return new PayResult("needs_reconcile", Reason: $"prize claim is {claimStatus}");
            }
        }
        else if (o.TxType != "prize")
        {
            // A fee's at-most-once guarantee is its ledger row. 'failed' is EXCLUDED on purpose: the
            // reconciler marks a reverted transfer failed precisely so it can be re-paid with a NEW
            // transaction — counting that corpse as "already paid" would strand the fee forever.
            var feeTx = await conn.QuerySingleOrDefaultAsync<(string? TxHash, string Status)?>(new CommandDefinition(
                "select tx_hash, status::text as Status from transactions where lottery_id = @lid::uuid and type = @type::tx_type and status <> 'failed'::tx_status limit 1",
                new { lid = o.LotteryId, type = o.TxType }, cancellationToken: ct));
            if (feeTx is not null)
            {
                // A row with NO hash is the "we sent something and never learned the outcome" state — see
                // the pre-transfer insert below. It is NOT a success and must never be re-sent: it needs a
                // human to resolve it against the chain. Saying so out loud, because the previous shape of
                // this branch would have reported it as healthily in-flight.
                if (string.IsNullOrEmpty(feeTx.Value.TxHash))
                {
                    logger.LogError("{Type} for lottery {Lid} has a claimed row with no tx hash — NOT re-sending; needs reconcile", o.TxType, o.LotteryId);
                    await alerts.RaiseAsync(new RaiseAlert
                    {
                        Level = "crit", Category = "payout", Title = "Fee transfer outcome unknown",
                        Detail = $"The {o.TxType} for lottery {o.LotteryId} has a ledger row with no transaction hash: a transfer was attempted and we never learned whether it landed. It will NOT be re-sent automatically — re-sending a transfer that may have moved is how a fee gets paid twice. Check the lottery wallet on-chain and resolve it by hand.",
                        Data = new { lottery_id = o.LotteryId, fee_type = o.TxType, amount_sun = o.PrizeSun },
                        DedupKey = $"fee_unresolved_{o.LotteryId}_{o.TxType}", Source = "draw",
                    }, ct);
                    return new PayResult("needs_reconcile", Reason: "a prior attempt's outcome is unknown");
                }
                return new PayResult(feeTx.Value.Status == "completed" ? "already_paid" : "already_confirming", TxHash: feeTx.Value.TxHash);
            }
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

        // 🩸 A FEE'S LEDGER ROW IS NOW WRITTEN *BEFORE* THE TRANSFER, AND IT IS THE GATE.
        //
        // It used to be written after, and that ordering paid a platform fee TWICE on 2026-07-22. The
        // sequence was: broadcast succeeds → the coin moves → the `transactions` insert throws (its
        // user_id FK pointed at a system-user row a data migration had removed) → PayFeeWithRetryAsync
        // catches, waits, and retries → the idempotency gate above looks for a row → the row that would
        // have stopped it is the exact row that failed to write → it broadcasts again.
        //
        // The lesson generalises past that one FK: **a gate that reads a row written after the side
        // effect cannot guard the side effect.** Any post-broadcast failure — a constraint, a dropped
        // connection, a process kill — re-sends real money. Writing first inverts every one of those:
        // if the row cannot be written, nothing is sent; if it is written, nothing sends it twice.
        //
        // The prize path has always had this protection under a different name (`payout_attempted_at`,
        // stamped just above). This closes the same hole for fees, and deliberately mirrors
        // GameEscrowService.CollectAsync, which documents the identical pattern for stake collection.
        Guid? feeRowId = null;
        if (o.TxType != "prize")
        {
            feeRowId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                insert into transactions (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
                values (@uid::uuid, @wid::uuid, @type::tx_type, 'pending'::tx_status, @amount, @currency, @network, @from, @to, null, @lid::uuid, @note, null)
                returning id
                """,
                new { uid = o.UserId, wid = o.WalletId, type = o.TxType, amount = sendAmount, currency = o.Token, network = o.Network, from = o.LotteryWalletAddress, to = o.WalletAddress, lid = o.LotteryId, note = o.Note },
                cancellationToken: ct));
        }

        // Send the NATIVE prize/fee, NET of the fee-reserve. amount_smallest is the native smallest-unit
        // integer as a string (overflow-safe); the Go native endpoint parses it as a big integer.
        string? txHash;
        try
        {
            txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
            {
                from_wallet_id = o.LotteryWalletId,
                from_wallet_address = o.LotteryWalletAddress,
                to_address = o.WalletAddress,
                amount_smallest = sendAmount.ToString(CultureInfo.InvariantCulture),
                network = o.Network,
                // Opt in to Go's "the broadcast reply was lost, but here is the hash" answer (202). Safe to ask
                // for ONLY because everything below records the hash as unconfirmed and the reconciler resolves
                // it — the flag is off by default precisely so the flows that book their side effect on a 2xx
                // (ticket purchase, refunds, plans) never receive it.
                accept_unconfirmed = true,
            }, ct);
        }
        catch (BadRequestException) when (feeRowId is not null)
        {
            // The wallet service ANSWERED and refused (non-2xx, no hash): nothing was signed and nothing
            // moved, so releasing the claim is safe — and necessary, or one refusal would block this fee
            // forever. 'failed' is exactly what the gate above skips, so the retry builds a NEW transfer.
            await conn.ExecuteAsync(new CommandDefinition(
                "update transactions set status = 'failed'::tx_status where id = @id and status = 'pending'::tx_status",
                new { id = feeRowId }, cancellationToken: ct));
            throw;
        }
        catch when (feeRowId is not null)
        {
            // Anything else — a timeout, a dropped connection — means we did NOT hear back, which is not
            // the same as "it did not happen". The row stays `pending` with no hash: the gate reads that
            // as "needs a human" and refuses to re-send. Leaving money unmoved is recoverable; sending it
            // twice is not.
            throw;
        }

        // ── record it as SENT, not as PAID ──
        // We are here because the node accepted the broadcast. That is not the same fact as "the money
        // arrived": the transfer can still revert in its block, or be dropped and never mined at all.
        // Stamping paid_at now is what made a dropped payout indistinguishable from a delivered one — the
        // winner was booked as paid, the idempotency gate locked them out forever, and the coin was still
        // sitting in the lottery wallet. So the hash is recorded WITHOUT paid_at, and
        // ReconcileConfirmingPayoutsAsync stamps that only once the chain confirms it.
        if (o.TxType == "prize")
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into lottery_winners (lottery_id, user_id, ticket_id, place, prize_amount, prize_percent, tx_hash, paid_at, draw_pool, draw_seed)
                values (@lid::uuid, @uid::uuid, @tid::uuid, @place, @prize, @percent, @tx, null, @pool, @seed)
                on conflict (lottery_id, place) do update set
                  user_id = excluded.user_id, ticket_id = excluded.ticket_id, prize_amount = excluded.prize_amount,
                  prize_percent = excluded.prize_percent, tx_hash = excluded.tx_hash, paid_at = null,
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
        //
        // 'confirming' + confirmed_at null: the row exists (so nothing re-sends it) but claims nothing about
        // delivery. Accounting only counts 'completed', so an unconfirmed payout is no longer booked as
        // revenue/cost before it has provably moved.
        //
        // A fee's row already exists — it was written before the transfer as the gate — so this stamps the
        // hash onto it. A prize's row is inserted here as before.
        if (feeRowId is not null)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update transactions set status = 'confirming'::tx_status, tx_hash = @tx where id = @id and status = 'pending'::tx_status",
                new { id = feeRowId, tx = txHash }, cancellationToken: ct));
        }
        else
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into transactions (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
                values (@uid::uuid, @wid::uuid, @type::tx_type, 'confirming'::tx_status, @amount, @currency, @network, @from, @to, @tx, @lid::uuid, @note, null)
                """,
                new { uid = o.UserId, wid = o.WalletId, type = o.TxType, amount = sendAmount, currency = o.Token, network = o.Network, from = o.LotteryWalletAddress, to = o.WalletAddress, tx = txHash, lid = o.LotteryId, note = o.Note },
                cancellationToken: ct));
        }

        // Pace successive on-chain transfers from the lottery wallet. (No separate network-fee row: a native
        // transfer burns its gas from the very coin being sent, so — unlike a token transfer whose TRX gas
        // was isolable by a recipient balance diff — the gas cost is implicit in the lottery wallet's funded
        // buffer and cannot be attributed to the recipient.)
        await Task.Delay(2000, ct);

        return new PayResult("confirming", TxHash: txHash, TrxFee: feeReserve / 1e6);
    }

    // Drain the lottery wallet's residual (the unused per-transfer gas reserve) to the platform-fee treasury
    // after payouts, so a completed lottery strands no funds. SAFE by construction:
    //   • idempotent — at most one 'sweep' tx per lottery;
    //   • NEVER sweeps money still owed — every unsettled prize_claims AND fee_claims row is reserved out;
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

        // Money still owed out of THIS wallet is reserved, never swept. Two things were wrong here:
        //
        //  • fee_claims were invisible — only prize_claims were reserved. A fee whose transfer failed leaves a
        //    retrying claim behind, and the sweep would hand the money it is owed to the platform treasury
        //    while the retry loop chases it every 60s forever. The PLATFORM's own fee landing in the platform
        //    treasury is an accounting no-op; the CREATOR's fee is someone else's money.
        //  • only 'pending' counted. P0.5b/P0.6 turned 'claiming' into a long-lived state — it now means "a
        //    transfer is in flight, waiting on the chain's verdict" where it used to be near-instant. A
        //    'claiming' row is money still owed.
        //
        // So the predicate is inverted: reserve everything NOT settled, instead of enumerating the unpaid
        // states. Settled means the chain confirmed the money moved — FinalizeConfirmedPayoutAsync writes both
        // labels on a TxOutcome.Success, and the fee retry's 'already_paid' branch (RetryPendingFeePayoutsAsync)
        // only writes 'paid' behind a transactions.status='completed' gate that the reconciler alone sets. So
        // "not settled" is the honest reading, and any status added later (or a NULL, which prize_claims.status
        // still permits) reserves by default instead of being swept by omission. The asymmetry is deliberate:
        // over-reserving leaves dust behind, under-reserving pays the treasury with someone else's money.
        var reservedClaimsSun = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            """
            select (coalesce((select sum(prize_amount) from prize_claims
                              where lottery_id = @lid::uuid and status is distinct from 'claimed'), 0)
                  + coalesce((select sum(amount) from fee_claims
                              where lottery_id = @lid::uuid and status is distinct from 'paid'), 0))::bigint
            """,
            new { lid = lotteryId }, cancellationToken: ct));

        var bal = await wallet.GetTreasuryBalanceOrNullAsync(lotteryWalletAddress, network, ct);
        if (bal is null) { logger.LogWarning("Residual sweep for {Id}: balance unavailable — skipping", lotteryId); return; }
        var balanceSun = (long)Math.Round(bal.Trx * 1_000_000);

        // Sweepable = balance − money still owed (prize + fee claims) − this sweep's own gas buffer.
        var sweepable = balanceSun - reservedClaimsSun - feeReserve;
        if (sweepable <= feeReserve)
        {
            logger.LogInformation("Residual sweep for {Id}: nothing to sweep (balance {B}, reserved {R})", lotteryId, balanceSun, reservedClaimsSun);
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

        // 'confirming' like every other payout: a swept residual that reverts must not read as money that
        // reached the treasury. The reconciler resolves it. (The sweep's own idempotency gate above counts
        // ANY sweep row including a failed one — deliberately: a lottery gets one sweep attempt, and gas
        // dust left behind is not worth a retry that re-reads a balance the reconciler may be mid-way
        // through resolving.)
        await conn.ExecuteAsync(new CommandDefinition(
            """
            insert into transactions (user_id, wallet_id, type, status, amount, currency, network, from_address, to_address, tx_hash, lottery_id, note, confirmed_at)
            values (@uid::uuid, @wid::uuid, 'sweep'::tx_type, 'confirming'::tx_status, @amount, @currency, @network, @from, @to, @tx, @lid::uuid, @note, null)
            """,
            new { uid = SystemUserId, wid = pfWalletId, amount = sweepable, currency = token, network, from = lotteryWalletAddress, to = feeWalletAddress, tx = txHash, lid = lotteryId, note = "Residual gas-reserve swept to platform treasury" },
            cancellationToken: ct));

        logger.LogInformation("Residual sweep sent for {Id}: {Native} {Token} → platform treasury (confirming)", lotteryId, sweepable / 1e6, token);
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
    // ~0. Each attempt re-runs PayRecipientAsync's idempotency gate (an existing non-failed fee tx ⇒
    // already_paid / already_confirming), so a retry never books a fee twice. On exhaustion the fee is
    // recorded as a pending fee_claim (drained later by RetryPendingFeePayoutsAsync) rather than
    // logged-and-forgotten. Returns true iff the fee is on-chain or on its way — a 'confirming' fee that
    // later reverts is picked back up by the reconciler, not by this loop.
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
                return true; // confirming / already_paid / already_confirming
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
        string? BeaconNetwork, long? BeaconBlockHeight, string? BeaconBlockHash,
        // Marketplace P1 — the two fields that fork the payout. `Type` is read as text because the
        // branch is a string compare in one place, and `ProductId` is NULL on every other type.
        string Type, Guid? ProductId);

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
