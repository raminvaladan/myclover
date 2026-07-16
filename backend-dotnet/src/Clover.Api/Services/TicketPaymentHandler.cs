using System.Globalization;
using System.Numerics;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>LotteryService.processTicketPayment</c> — the queue handler that performs a
/// buyer's on-chain payment for a batch of RESERVED tickets, then finalizes it. Idempotent + at-least-once
/// safe:
///  • ticket gone / not 'reserved' → released or never existed, done.
///  • payment_attempted_at already set (still reserved) → a prior attempt may have transferred; do NOT
///    re-pay (leave for reconcile).
///  • pre-payment failure → release the slot (nothing moved).
///  • post-payment finalize failure → never release (funds moved); retry finalize, and a later retry
///    hits the marker gate so it can't double-pay.
///
/// <para>
/// <b>One atomic claim decides whether this buyer is charged.</b> The gate is not the SELECT near the top
/// — that only produces a good log line. It is the conditional UPDATE just before the transfer, which
/// wins the batch under a row lock or charges nothing. A read-then-act gate cannot be a gate here:
/// QueueConsumer runs up to 4 jobs fire-and-forget, so a double-clicked Pay really does race itself.
/// </para>
/// <para>
/// <b>Not yet confirming-aware.</b> Unlike the payout paths, this handler still books its side effect —
/// ticket valid, <c>total_collected</c> credited — on a plain 2xx, so it is deliberately NOT opted in to
/// the wallet service's 202 ("outcome unknown, here is the hash"): a 202 here would mint a valid ticket
/// and inflate the prize pool with coin that may not exist. It handles the ambiguous case the only safe
/// way available to it — hold and alert (see the <see cref="WalletAmbiguousException"/> catch). Giving
/// the purchase a real confirming lifecycle is its own phase, and a product decision: it means a ticket
/// appears a minute after payment rather than instantly.
/// </para>
/// <para>
/// <b>A held batch does not heal.</b> Post-claim, every failure path leaves the tickets reserved with the
/// marker set and every redelivery returns at the marker gate — deliberate (it is what stops a second
/// charge) but terminal, so the ambiguous case alerts rather than retrying quietly.
/// </para>
/// </summary>
public sealed class TicketPaymentHandler(
    Db db,
    WalletServiceClient wallet,
    NotificationService notifications,
    PriceOracleService oracle,
    DrawService draws,
    AlertsService alerts,
    ILogger<TicketPaymentHandler> logger) : IJobHandler
{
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

        // ── Read-only pre-check: only to log WHY we are skipping, never to decide it ──
        // The decision is the atomic claim below. This SELECT cannot make it: between reading and acting,
        // a concurrent job can do the same, and both then charge the buyer.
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

        // ── The atomic claim: win the right to charge this buyer, or touch nothing ──
        //
        // FIRST, before any slow work. This one statement replaces a SELECT-then-UPDATE that a
        // double-clicked Pay walked straight through: two jobs both read `payment_attempted_at is null`,
        // both passed, both transferred, and the buyer paid twice. The second charge then vanished —
        // finalize_lottery_tickets is idempotent, so it returned the first job's transaction and never
        // wrote a ledger row for the second, leaving that coin in the lottery wallet with nothing pointing
        // at it. The jobs really do run together: QueueConsumer dispatches up to 4 fire-and-forget.
        //
        // It must come before the oracle and balance calls, not after, and that ordering IS the safety
        // property — not a micro-optimisation. `ReleaseAsync` DELETES reserved rows with no owner check, so
        // any release performed before claiming can destroy a batch another job has already claimed and
        // PAID for (its finalize then dies on TICKET_NOT_FOUND: buyer charged, zero tickets, no ledger
        // row). And the losing twin's most likely path is exactly that: the winner's transfer drains the
        // wallet, so the loser's balance re-check comes back "insufficient" and releases. Claiming first
        // makes every later release, by construction, a release of rows this job owns.
        //
        // `FOR UPDATE` is what makes it a decision rather than a guess: a second job blocks on the locked
        // rows, then re-evaluates the predicate against the committed row (READ COMMITTED EvalPlanQual) —
        // sees the marker set, matches nothing, claims nothing. Ordering by id matches
        // finalize_lottery_tickets' lock order, so the two can never deadlock each other.
        //
        // The lottery-status check rides along (#13): the old gate only ever read lottery_tickets, so a
        // payment could settle into a lottery already refunded (buyer's coin stranded, never refunded) or
        // sealed (buyer pays full price for zero chance, and their money inflates the frozen winners'
        // pool). Nothing re-checked between reserve and settle, and settle can be minutes later. Note the
        // EXISTS row is not itself locked, so a seal committing in the milliseconds between the check and
        // our commit can still slip through; that residual window is ~ms against the old one of minutes.
        List<Guid> claimed;
        await using (var claimTx = await conn.BeginTransactionAsync(ct))
        {
            claimed = (await conn.QueryAsync<Guid>(new CommandDefinition(
                """
                with locked as (
                  select t.id from lottery_tickets t
                  where t.id = any(@ids::uuid[])
                    and t.status = 'reserved'
                    and t.payment_attempted_at is null
                    and exists (select 1 from lotteries l where l.id = t.lottery_id and l.status = 'active'::lottery_status)
                  order by t.id
                  for update
                )
                update lottery_tickets set payment_attempted_at = now()
                where id in (select id from locked)
                returning id
                """,
                new { ids = ticketIds.ToArray() }, transaction: claimTx, cancellationToken: ct))).ToList();

            if (claimed.Count != quantity)
            {
                // All-or-nothing: one on-chain transfer settles the whole batch, so a partial claim must not
                // charge for it. Roll back so this job owns nothing at all.
                await claimTx.RollbackAsync(ct);
                await OnClaimLostAsync(conn, lotteryId, ticketIds, firstTicketId, quantity, claimed.Count, ct);
                return;
            }
            await claimTx.CommitAsync(ct);
        }
        // From here the batch is OURS: releasing it is safe, and the committed marker means a crash in the
        // transfer↔finalize gap is caught on retry (the pre-check reads the marker → reconcile, never a
        // second charge).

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
            // The gas wallet is retired (Phase 6): the buyer pays their OWN purchase transfer's network fee
            // out of their own balance, so they must hold the batch total PLUS a small native fee reserve for
            // the burn — otherwise the one transfer can't settle. Mirrors the payout/refund fee-from-amount
            // reserve and the withdrawal fee buffer. No external gas subsidy is sent anymore.
            var feeReserveHuman = chainGas.NativeFeeReserveSmallest / nativeScale;

            // Re-check balance at execution (native — it may have changed since reserve). Safe to release
            // here: we hold the claim, so these rows are ours and no other job can be paying for them.
            var balance = await wallet.CheckBalanceAsync(userWalletAddress, totalNativeHuman + feeReserveHuman, net, nativeSymbol, ct);
            if (!balance.HasEnoughUsdt)
            {
                await ReleaseAsync(conn, ticketIds, ct);
                logger.LogWarning("ticket_payment: {Id} (×{Qty}) insufficient funds at execution — released", firstTicketId, quantity);
                return;
            }
            var balanceBeforePurchase = (long)Math.Round((balance.UsdtBalance ?? 0) * nativeScale, MidpointRounding.AwayFromZero);

            // ── ONE native transfer of quantity × per-ticket price → the lottery wallet ──
            //
            // Its OWN try, because the question that decides whether releasing is safe is not "did this
            // succeed?" but "did we ever start the transfer?". Everything above is provably before any
            // coin moved. From the moment this request leaves, ANY failure — including our own shutdown —
            // means the wallet service may have signed and broadcast it, so undoing the reservation would
            // take the buyer's tickets along with their coin.
            string? txHash;
            try
            {
                txHash = await wallet.WalletCallAsync("/transfer/trx", new
                {
                    from_wallet_id = userWalletId, from_wallet_address = userWalletAddress,
                    to_address = lotteryWalletAddress,
                    amount_smallest = totalNativeSmallest.ToString(CultureInfo.InvariantCulture), network = net,
                }, ct);
            }
            catch (BadRequestException e)
            {
                // The wallet service ANSWERED with an error. It reports its own uncertainty separately
                // (as WalletAmbiguousException), so an error reply means the transfer was genuinely not
                // broadcast — nothing moved, and the slots can go back.
                await ReleaseAsync(conn, ticketIds, CancellationToken.None);
                logger.LogError("ticket_payment batch {Id} rejected by the wallet service — released: {Message}", firstTicketId, e.Message);
                return;
            }
            catch (Exception e)
            {
                // Everything else the transfer can throw is UNRESOLVED, not failed:
                //  • WalletAmbiguousException — the reply was lost (hash known, or none if we never heard back);
                //  • OperationCanceledException — WE shut down mid-request (a pm2 restart, i.e. every
                //    deploy). The request may already be at the node. This one used to fall through to the
                //    general catch and RELEASE, which is finding #3(b) in the one branch that looks like
                //    routine housekeeping.
                // Hold the reservation either way: the committed marker stops any retry from charging
                // again, and a human resolves it.
                await HoldUnresolvedAsync(e, firstTicketId, ticketIds, lotteryId, lotteryTitle, userId,
                    userWalletAddress, lotteryWalletAddress, quantity);
                return;
            }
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
                    await notifications.NotifyTicketSoldAsync(lot.Value.CreatorId.ToString(), lotteryTitle, lotteryId, lastNumber, lot.Value.TotalCollected / nativeScale, nativeSymbol, ct);
            }
            catch { /* best-effort */ }
            try
            {
                // +10 loyalty points PER ticket (more tickets → more points → more merit-pool weight at draw).
                await conn.ExecuteAsync(new CommandDefinition(
                    "select award_points_for_ticket(@uid::uuid, @lid::uuid, @pts)", new { uid = userId, lid = lotteryId, pts = 10 * quantity }, cancellationToken: ct));
            }
            catch { /* best-effort */ }
            // Target-based: if this purchase reached the funding target, SEAL now (start the live countdown)
            // instead of waiting for the 60s scheduler. Best-effort + idempotent (SealAsync no-ops unless the
            // lottery is still active → at most one seal).
            try
            {
                var tgt = await conn.QuerySingleOrDefaultAsync<(string Type, long TotalCollected, long? TargetAmount)?>(new CommandDefinition(
                    "select type::text as type, total_collected, target_amount from lotteries where id = @id::uuid",
                    new { id = lotteryId }, cancellationToken: ct));
                if (tgt is not null && tgt.Value.Type == "target_based" && tgt.Value.TargetAmount is > 0
                    && tgt.Value.TotalCollected >= tgt.Value.TargetAmount.Value)
                {
                    await draws.SealAsync(lotteryId, ct);
                    logger.LogInformation("target reached for {Id} — sealed (countdown started)", lotteryId);
                }
            }
            catch (Exception e) { logger.LogWarning("target-hit seal failed for {Id} (scheduler will retry): {Message}", lotteryId, e.Message); }
            logger.LogInformation("✓ ticket_payment batch {Id} (×{Qty}) tx {Tx}", firstTicketId, quantity, txHash);
        }
        catch (Exception e)
        {
            if (!paid)
            {
                // Reached only from BEFORE the transfer's own try — the oracle or the balance re-check.
                // Nothing has been sent, so the slots go back. CancellationToken.None on purpose: on
                // shutdown the release still matters, and handing a cancelled token to Npgsql makes
                // whether the DELETE lands a coin toss.
                await ReleaseAsync(conn, ticketIds, CancellationToken.None);
                logger.LogError("ticket_payment batch {Id} failed before the transfer — released: {Message}", firstTicketId, e.Message);
            }
            throw; // retry (post-payment is reconcile-safe via the marker gate)
        }
    }

    // The transfer left and we do not know what became of it: the reply was lost, or we shut down
    // mid-request. Hold everything — the tickets stay reserved with the marker set, so every retry reads
    // "already attempted" and refuses to charge again. Nothing is lost, but nothing resolves itself
    // either (this batch has no confirming lifecycle — see the class note), so it is an alert, not a
    // self-heal. Never releases: releasing a transfer that landed takes the buyer's coin AND their
    // tickets, with no ledger row and no refund path.
    private async Task HoldUnresolvedAsync(Exception e, string firstTicketId, IReadOnlyList<string> ticketIds,
        string lotteryId, string lotteryTitle, string userId, string userWalletAddress,
        string lotteryWalletAddress, int quantity)
    {
        var txHash = (e as WalletAmbiguousException)?.TxHash;
        logger.LogError("ticket_payment batch {Id} — transfer outcome UNKNOWN (tx {Tx}); NOT releasing, NOT re-charging: {Message}",
            firstTicketId, txHash ?? "unknown", e.Message);

        var howToCheck = txHash is not null
            ? $"Check {txHash} on-chain: if it landed, finalize the batch by hand; if it does not exist, clear payment_attempted_at on those tickets to let the buyer retry."
            : $"There is no hash to check — we never got one back. Look at the buyer's wallet {userWalletAddress} on-chain for an outgoing transfer to {lotteryWalletAddress}: if there is one, finalize the batch by hand; if not, clear payment_attempted_at on those tickets to let the buyer retry.";

        // CancellationToken.None: this fires on shutdown, which is exactly when it must not be dropped.
        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "crit", Category = "payment", Title = "Ticket payment outcome unknown",
            Detail = $"A purchase of {quantity} ticket(s) for \"{lotteryTitle}\" could not be resolved — the buyer's coin may or may not have reached the lottery wallet. The tickets are held (reserved, not released) and will not be charged again. {howToCheck}",
            Data = new { lottery_id = lotteryId, user_id = userId, ticket_ids = ticketIds, tx_hash = txHash, quantity, reason = e.Message },
            DedupKey = $"ticket_payment_unknown_{firstTicketId}", Source = "payment",
        }, CancellationToken.None);
    }

    // We did not win the batch. Two very different reasons land here and they need opposite handling —
    // and the claim alone cannot tell them apart, because both simply fail its predicate.
    //
    //  • Another job owns these tickets → do nothing. It is mid-payment; touching its rows is how the
    //    winner's finalize ends up on a deleted ticket.
    //  • The lottery is no longer active → nobody can ever pay for them, so the reservation is dead. This
    //    is a routine path, not an edge case: this very handler seals a target-based lottery the moment a
    //    purchase fills it, which strands every purchase still in flight beside it. Leaving those rows
    //    would hold slots forever and keep tickets_sold permanently inflated.
    //
    // Even then, only the UNCLAIMED rows are released: a batch can overlap a job that claimed before the
    // seal and is mid-transfer right now, and deleting its row would charge that buyer for nothing.
    private async Task OnClaimLostAsync(NpgsqlConnection conn, string lotteryId, IReadOnlyList<string> ticketIds,
        string firstTicketId, int quantity, int won, CancellationToken ct)
    {
        var lotteryStatus = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select status::text from lotteries where id = @id::uuid", new { id = lotteryId }, cancellationToken: ct));

        if (lotteryStatus == "active")
        {
            logger.LogWarning("ticket_payment: {Id} (×{Qty}) claimed only {Won} — another job owns this batch. NOT charging, NOT releasing.",
                firstTicketId, quantity, won);
            return;
        }

        // Two steps, not one CTE: a non-data-modifying CTE is only executed if something references it, so
        // folding the release into a `with … select count(*)` reports rows it never actually deleted.
        // (Mirrors ReleaseReservedTicketsAsync, which already does it this way.)
        var dead = (await conn.QueryAsync<Guid>(new CommandDefinition(
            "select id from lottery_tickets where id = any(@ids::uuid[]) and status = 'reserved' and payment_attempted_at is null",
            new { ids = ticketIds.ToArray() }, cancellationToken: ct))).ToArray();
        if (dead.Length > 0) await ReleaseAsync(conn, dead.Select(d => d.ToString()).ToList(), ct);

        logger.LogWarning("ticket_payment: {Id} (×{Qty}) not charged — lottery is {Status}, not active; released {Released} unclaimed reservation(s)",
            firstTicketId, quantity, lotteryStatus ?? "gone", dead.Length);
    }

    // Give the slots back. ONLY call this for tickets this job holds the claim on (or that are provably
    // unclaimed): release_lottery_tickets DELETEs every 'reserved' row it is handed, with no owner check,
    // so releasing someone else's in-flight batch destroys tickets they have already paid for.
    //
    // Still best-effort, but no longer silent. Since the claim now commits its marker BEFORE this can run,
    // a release that quietly fails leaves the rows reserved *and* marked — so the retry's gate reads
    // "already attempted" and the reservation is stuck for good. No money is at risk, but it needs to be
    // findable rather than swallowed.
    private async Task ReleaseAsync(NpgsqlConnection conn, IReadOnlyList<string> ticketIds, CancellationToken ct)
    {
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "select release_lottery_tickets(@ids::uuid[])", new { ids = ticketIds.ToArray() }, cancellationToken: ct));
        }
        catch (Exception e)
        {
            logger.LogError("ticket_payment: could not release {Count} reservation(s) ({First}…) — they stay reserved and marked, so the buyer cannot retry them: {Message}",
                ticketIds.Count, ticketIds.Count > 0 ? ticketIds[0] : "-", e.Message);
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
