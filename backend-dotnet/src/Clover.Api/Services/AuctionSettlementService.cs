using System.Globalization;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The leg that collects a winning bidder's payment. Marketplace A4.
///
/// <para><b>This is the only place on the platform where coin leaves a MEMBER's wallet on the
/// platform's own initiative and lands in a platform wallet.</b> Everything else either moves the
/// platform's money (draws, payouts, sweeps) or is a member spending on a request they just made
/// (a ticket, a buy-in). Here the member authorised the spend days ago, went away, and the clock
/// decided. That asymmetry is why the hold engine underneath it (A1) exists at all, and it is why
/// every rule below is about proving the money is really there before anything is signed.</para>
///
/// <para><b>🩸 The three-way outcome discipline, which is the whole file.</b> A transfer request has
/// three answers, not two, and conflating the last two is how one auction takes money from two
/// people:</para>
/// <list type="bullet">
/// <item><b>It worked</b> → a hash. The row goes <c>confirming</c> and
/// <see cref="MarketplaceEscrowService"/> owns it from there.</item>
/// <item><b>It was REFUSED</b> — the wallet service answered and said no. Nothing was signed, so the
/// claim is released, the row is failed, and the auction cascades to its next bidder.</item>
/// <item><b>We do not know</b> — a timeout, a dropped connection, an ambiguous broadcast. The coin
/// MAY have moved. The claim STAYS, the row keeps its null hash, and a person resolves it. Leaving a
/// capture unmade is recoverable; making it twice is not.</item>
/// </list>
///
/// <para><b>Why the claim lives on the auction and not on an escrow row.</b> P1's product lottery
/// writes its escrow first, because the pot it escrows is already the platform's and the only
/// question is which wallet holds it. A capture can be refused outright, so an escrow written before
/// the answer would be a promise about money nobody has — and it would name a beneficiary that a
/// second-chance offer then has to rewrite. <c>auctions.capture_transaction_id</c> is the gate
/// instead (the <c>game_matches.collect_tx_id</c> shape), and the escrow is born <c>held</c> at
/// confirmation, in <c>auction_capture_confirmed()</c>.</para>
///
/// <para><b>It reads no feature switch, and must keep not reading one.</b> Rule 5 of this initiative:
/// a FEATURE gets a fail-closed switch, an OBLIGATION must not. Somebody has bid, the clock has run
/// out and their coin is reserved — an operator flipping <c>auctions_enabled</c> off must not be able
/// to strand it. Only the member-facing surface sits behind the switch.</para>
/// </summary>
public sealed class AuctionSettlementService(
    Db db, WalletServiceClient wallet, AlertsService alerts, ILogger<AuctionSettlementService> log)
{
    /// <summary>One auction that still owes its capture, as <c>auction_settle_due()</c> reports it.</summary>
    private sealed class DueRow
    {
        public Guid ResAuctionId { get; init; }
        public Guid ResWinnerId { get; init; }
        public long ResAmountSun { get; init; }
        public string ResNetwork { get; init; } = "";
        public Guid ResProductId { get; init; }
        public Guid ResSellerId { get; init; }
        public int ResCommission { get; init; }
        public int ResAttempts { get; init; }
    }

    /* ═══════════════════════ the capture ═══════════════════════ */

    /// <summary>
    /// Collect every winning bid that has been decided and not yet taken.
    ///
    /// <para>A sweep rather than a call at the moment of closing, for the reason every sweeper on this
    /// platform gives: the decision (<c>auction_close_due</c>) is made in SQL under a row lock and
    /// cannot send a transfer, and a crash between the decision and the transfer would otherwise have
    /// no owner. Reading "who owes money and has nothing in flight" out of the rows makes the recovery
    /// path and the happy path the same code — which is the only way the recovery path is ever
    /// actually tested.</para>
    /// </summary>
    public async Task<object> CaptureDueAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var due = (await conn.QueryAsync<DueRow>(new CommandDefinition(
            """
            select res_auction_id as ResAuctionId, res_winner_id as ResWinnerId,
                   res_amount_sun as ResAmountSun, res_network as ResNetwork,
                   res_product_id as ResProductId, res_seller_id as ResSellerId,
                   res_commission as ResCommission, res_attempts as ResAttempts
              from public.auction_settle_due()
            """, cancellationToken: ct))).AsList();

        if (due.Count == 0) return new { captured = 0 };

        int sent = 0, refused = 0, skipped = 0;
        foreach (var row in due)
        {
            try
            {
                var outcome = await CaptureOneAsync(conn, row, ct);
                switch (outcome)
                {
                    case CaptureOutcome.Sent: sent++; break;
                    case CaptureOutcome.Refused: refused++; break;
                    default: skipped++; break;
                }
            }
            catch (Exception e)
            {
                skipped++;
                log.LogError(e, "Auction {Auction}: the capture could not be attempted", row.ResAuctionId);
            }
        }

        if (sent > 0 || refused > 0)
            log.LogInformation("Auction captures: {S} broadcast, {R} refused, {K} skipped (of {T})",
                sent, refused, skipped, due.Count);

        return new { considered = due.Count, sent, refused, skipped };
    }

    private enum CaptureOutcome { Sent, Refused, Skipped }

    /// <summary>What the capture needs before it may claim anything. Aliased column by column.</summary>
    private sealed class CaptureWallets
    {
        public Guid FromWalletId { get; init; }
        public string FromAddress { get; init; } = "";
        public Guid ToWalletId { get; init; }
        public string ToAddress { get; init; } = "";
        public string? Currency { get; init; }
    }

    private async Task<CaptureOutcome> CaptureOneAsync(NpgsqlConnection conn, DueRow row, CancellationToken ct)
    {
        var reserve = ChainGas.For(row.ResNetwork).NativeFeeReserveSmallest;
        var maxAttempts = await SettingIntAsync(conn, "auction_capture_max_attempts", 3, ct);

        // ── 1. has this been tried enough times ────────────────────────────────────────────────
        // A capture that is refused deterministically — a wallet that has been drained, a member who
        // deleted their wallet on this chain — would otherwise be retried every ten seconds for ever,
        // and each retry is a round trip to the wallet service. NOT a strike: after this many failures
        // the platform no longer knows whose fault it was, and a strike is a permanent statement about
        // somebody's conduct.
        if (row.ResAttempts >= maxAttempts)
        {
            log.LogWarning("Auction {Auction}: {N} capture attempts have failed — offering it on",
                row.ResAuctionId, row.ResAttempts);
            await FailAsync(conn, row.ResAuctionId,
                $"the capture was attempted {row.ResAttempts} times and never completed", strike: false, ct);
            return CaptureOutcome.Refused;
        }

        // ── 2. can this sale actually pay for its own settlement ───────────────────────────────
        // 🧮 The escrow pays out in TWO legs — the seller's share and the platform's commission — and
        // `SendLegAsync` withholds one fee reserve from EACH. A leg at or below the reserve is refused
        // there and the escrow can never close: `escrow_settlement_audit()` would report it stuck
        // mid-payout for ever, with a member's coin inside it.
        //
        // 🩸 So this is checked BEFORE the money is taken, not after. It is the answer this initiative
        // owed on dust (§7): a fee smaller than the cost of sending it is refused at the door rather
        // than discovered as a stranded escrow. An auction meets it far sooner than a lottery does,
        // because a cheap item is a perfectly normal auction.
        var fee = row.ResAmountSun * row.ResCommission / 100;
        var sellerShare = row.ResAmountSun - fee;
        if (sellerShare <= reserve || (fee > 0 && fee <= reserve))
        {
            log.LogError("Auction {Auction}: a hammer price of {Amt} sun cannot settle on {Net} (seller {S}, fee {F}, reserve {R})",
                row.ResAuctionId, row.ResAmountSun, row.ResNetwork, sellerShare, fee, reserve);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "warn", Category = "escrow", Title = "An auction sold for less than its settlement costs",
                Detail = $"Auction {row.ResAuctionId} closed at {row.ResAmountSun} sun on {row.ResNetwork}. Its two "
                       + $"payout legs would be {sellerShare} and {fee} sun against a {reserve} sun fee reserve, so "
                       + "the escrow could never be paid out. Nothing was taken from the winner and the item has "
                       + "been offered on. The listing minimum for this network needs raising.",
                Data = new
                {
                    auction_id = row.ResAuctionId, amount_sun = row.ResAmountSun, seller_share_sun = sellerShare,
                    platform_fee_sun = fee, reserve, network = row.ResNetwork,
                },
                DedupKey = $"auction_below_settlement_floor_{row.ResAuctionId}", Source = "marketplace",
            }, ct);
            // strike: false — this is the platform's arithmetic, not the bidder's conduct.
            await FailAsync(conn, row.ResAuctionId, "the sale price cannot cover its own settlement", strike: false, ct);
            return CaptureOutcome.Refused;
        }

        // ── 3. both ends of the transfer ───────────────────────────────────────────────────────
        // The winner's wallet on the AUCTION's network, never the platform's currently-active one: an
        // auction is a snapshot of the terms it was listed under, and an operator switching networks
        // must not silently re-point a capture at a different chain.
        var wallets = await conn.QuerySingleOrDefaultAsync<CaptureWallets>(new CommandDefinition(
            """
            select w.id              as FromWalletId,
                   w.deposit_address as FromAddress,
                   pw.wallet_id      as ToWalletId,
                   pw.address        as ToAddress,
                   ch.native_symbol  as Currency
              from public.wallets w
              cross join lateral (
                select p.wallet_id, p.address from public.platform_wallets p
                 where p.role = 'auction_escrow_wallet' and p.network = @net and p.is_active limit 1
              ) pw
              left join public.chains ch on ch.code = @net
             where w.user_id = @uid::uuid and w.network = @net and w.is_active
             limit 1
            """, new { uid = row.ResWinnerId, net = row.ResNetwork }, cancellationToken: ct));

        if (wallets is null)
        {
            // Two very different causes, and they are separated because one is the member's and one is
            // ours. Asked as a second query only on the unhappy path, so the happy path stays one read.
            var escrowExists = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
                "select exists(select 1 from public.platform_wallets where role = 'auction_escrow_wallet' and network = @net and is_active)",
                new { net = row.ResNetwork }, cancellationToken: ct));

            if (!escrowExists)
            {
                // OURS. Nothing is failed and nothing is offered on: the winner did everything right,
                // their hold stands, and the next tick will try again once a wallet exists.
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "crit", Category = "escrow", Title = "No auction escrow wallet on this network",
                    Detail = $"Auction {row.ResAuctionId} sold on {row.ResNetwork} but there is no active "
                           + "`auction_escrow_wallet` there, so the winner's payment cannot be collected. "
                           + "Generate one in /admin/finance and the capture will be retried automatically.",
                    Data = new { auction_id = row.ResAuctionId, network = row.ResNetwork },
                    DedupKey = $"auction_escrow_wallet_missing_{row.ResNetwork}", Source = "marketplace",
                }, ct);
                return CaptureOutcome.Skipped;
            }

            // THEIRS. They bid from a wallet on this chain and it is no longer there.
            log.LogWarning("Auction {Auction}: the winner has no active wallet on {Net}", row.ResAuctionId, row.ResNetwork);
            await FailAsync(conn, row.ResAuctionId, "the winner has no active wallet on this network", strike: true, ct);
            return CaptureOutcome.Refused;
        }

        // ── 4. claim first, then send ──────────────────────────────────────────────────────────
        // 🩸 The gate, and the reason it is a conditional UPDATE rather than the SELECT that got us
        // here: two overlapping ticks, or two API instances, must not both broadcast. After this
        // commits, `auction_settle_due()` no longer returns this row and nothing can send it again.
        Guid txId;
        await using (var dbTx = await conn.BeginTransactionAsync(ct))
        {
            txId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                insert into public.transactions
                  (user_id, wallet_id, type, status, amount, currency, network,
                   from_address, to_address, tx_hash, note, confirmed_at)
                values
                  (@uid::uuid, @wid, 'auction_capture'::tx_type, 'pending'::tx_status, @amount, @currency, @net,
                   @from, @to, null, @note, null)
                returning id
                """,
                new
                {
                    uid = row.ResWinnerId, wid = wallets.FromWalletId, amount = row.ResAmountSun,
                    currency = wallets.Currency, net = row.ResNetwork,
                    from = wallets.FromAddress, to = wallets.ToAddress,
                    note = "Auction won — winning bid captured into escrow",
                }, dbTx, cancellationToken: ct));

            var claimed = await conn.ExecuteAsync(new CommandDefinition(
                """
                update public.auctions
                   set capture_transaction_id = @tx,
                       capture_attempts = capture_attempts + 1,
                       updated_at = now()
                 where id = @aid
                   and capture_transaction_id is null
                   and status = 'settling'
                   and winner_id = @uid::uuid
                """,
                new { tx = txId, aid = row.ResAuctionId, uid = row.ResWinnerId }, dbTx, cancellationToken: ct));

            if (claimed == 0)
            {
                await dbTx.RollbackAsync(ct);
                log.LogInformation("Auction {Auction}: the capture was claimed by another pass", row.ResAuctionId);
                return CaptureOutcome.Skipped;
            }
            await dbTx.CommitAsync(ct);
        }

        // ── 5. the transfer ────────────────────────────────────────────────────────────────────
        // 🩸 `WalletCallAsync`, not `TreasuryPostAsync`: this signs with a MEMBER's key, and it is the
        // call that raises `WalletAmbiguousException` when the broadcast reply is lost. The whole
        // three-way discipline below depends on that distinction being available.
        //
        // The FULL hammer price is sent, and the winner's own wallet pays the burn out of the fee
        // reserve `claim_auction_bid` made them keep back. That is why `escrows.amount_sun` for an
        // auction is the hammer price exactly, where a product lottery's is the pot minus a reserve:
        // there, the sending wallet's whole balance IS the pot.
        string? txHash;
        try
        {
            txHash = await wallet.WalletCallAsync("/transfer/trx", new
            {
                from_wallet_id = wallets.FromWalletId.ToString(),
                from_wallet_address = wallets.FromAddress,
                to_address = wallets.ToAddress,
                amount_smallest = row.ResAmountSun.ToString(CultureInfo.InvariantCulture),
                network = row.ResNetwork,
                accept_unconfirmed = true,
            }, ct);
        }
        catch (WalletAmbiguousException amb) when (amb.TxHash is not null)
        {
            // It MAY have landed, and we have a hash to ask about. Treat it exactly as a broadcast:
            // the reconciler will get a definite answer from the chain, which is the only place one
            // exists.
            log.LogWarning("Auction {Auction}: ambiguous capture broadcast with a known hash {Hash}",
                row.ResAuctionId, amb.TxHash);
            txHash = amb.TxHash;
        }
        catch (BadRequestException e)
        {
            // ANSWERED and refused. Nothing was signed, so nothing moved — the one condition under
            // which the hold may be released and the item re-offered.
            log.LogWarning(e, "Auction {Auction}: the wallet service refused the capture", row.ResAuctionId);
            await conn.ExecuteAsync(new CommandDefinition(
                "update public.transactions set status = 'failed'::tx_status where id = @tx and status = 'pending'::tx_status",
                new { tx = txId }, cancellationToken: ct));
            // strike: true — the wallet service refuses a transfer because the wallet cannot make it,
            // and the bidder guaranteed that it could when they authorised the bid.
            await FailAsync(conn, row.ResAuctionId, "the winner's wallet refused the payment", strike: true, ct);
            return CaptureOutcome.Refused;
        }
        catch (Exception e)
        {
            // 🚨 UNKNOWN. Not a refusal — we never heard back, so the coin may be in flight. The claim
            // STAYS, the row keeps its null hash, and a person resolves it against the chain. Anything
            // else here (clearing the claim so the next tick retries) is how a member pays twice.
            log.LogError(e, "Auction {Auction}: the capture's outcome is UNKNOWN — holding, not retrying", row.ResAuctionId);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "escrow", Title = "An auction capture's outcome is unknown",
                Detail = $"Auction {row.ResAuctionId} tried to capture {row.ResAmountSun} sun from the winner's "
                       + $"wallet on {row.ResNetwork} and never heard back. Transaction {txId} is `pending` with no "
                       + "hash: the coin may or may not have moved, and it must be resolved against the chain by "
                       + "hand. Nothing will be retried automatically.",
                Data = new { auction_id = row.ResAuctionId, transaction_id = txId, amount_sun = row.ResAmountSun },
                DedupKey = $"auction_capture_unknown_{row.ResAuctionId}", Source = "marketplace",
            }, ct);
            return CaptureOutcome.Skipped;
        }

        if (string.IsNullOrEmpty(txHash))
        {
            // A 2xx with no hash is the same epistemic state as a timeout: we cannot ask the chain
            // about a transfer we cannot name. Same treatment, for the same reason.
            log.LogError("Auction {Auction}: the capture returned no hash — holding", row.ResAuctionId);
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "escrow", Title = "An auction capture returned no transaction hash",
                Detail = $"Auction {row.ResAuctionId}'s capture was accepted by the wallet service but came back "
                       + $"with no hash, so it cannot be reconciled. Transaction {txId} needs resolving by hand.",
                Data = new { auction_id = row.ResAuctionId, transaction_id = txId },
                DedupKey = $"auction_capture_nohash_{row.ResAuctionId}", Source = "marketplace",
            }, ct);
            return CaptureOutcome.Skipped;
        }

        await conn.ExecuteAsync(new CommandDefinition(
            "update public.transactions set status = 'confirming'::tx_status, tx_hash = @h where id = @id and status = 'pending'::tx_status",
            new { id = txId, h = txHash }, cancellationToken: ct));

        log.LogInformation("Auction {Auction}: capturing {Amount} sun from the winner → {Addr} (tx {Hash}); the escrow opens on confirmation",
            row.ResAuctionId, row.ResAmountSun, wallets.ToAddress, txHash);

        return CaptureOutcome.Sent;
    }

    /// <summary>
    /// The capture provably did not happen. Releases the hold, marks the bid lost, optionally strikes,
    /// and offers the item to the next underbidder.
    ///
    /// <para><b>Never called on an unknown outcome.</b> Every call site above has proof that nothing
    /// moved — the wallet service answering "no", the chain reporting a revert, or an arithmetic
    /// refusal made before anything was sent. That precondition is the difference between a working
    /// second chance and an auction that sells one object to two people.</para>
    /// </summary>
    private async Task FailAsync(NpgsqlConnection conn, Guid auctionId, string reason, bool strike, CancellationToken ct)
    {
        var outcome = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            "select public.auction_capture_failed(@aid, @reason, @strike)",
            new { aid = auctionId, reason, strike }, cancellationToken: ct));
        log.LogInformation("Auction {Auction}: capture failed ({Reason}) — {Outcome}", auctionId, reason, outcome);
    }

    /* ═══════════════════════ the second chance's clock ═══════════════════════ */

    /// <summary>
    /// Lapse every second-chance offer nobody answered, and move the item down the book.
    ///
    /// <para>An offer with no expiry would leave the seller's item, the seller's patience and — on the
    /// bidder above them — a strike already taken, all waiting on somebody who has stopped reading
    /// their notifications. The deadline is stamped onto the offer row at the moment it is made, so an
    /// operator editing <c>auction_second_chance_hours</c> cannot shorten one somebody is already
    /// living under.</para>
    /// </summary>
    public async Task<int> ExpireSecondChancesAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var n = await conn.ExecuteScalarAsync<int>(new CommandDefinition(
            "select public.auction_second_chance_expire()", cancellationToken: ct));
        if (n > 0) log.LogInformation("Auction second chances: {N} offer(s) lapsed and moved on", n);
        return n;
    }

    /* ═══════════════════════ the settlement floor ═══════════════════════ */

    /// <summary>
    /// The least an auction may sell for and still be settleable on this chain.
    ///
    /// <para><b>🧮 Why an auction needs a floor and a lottery did not.</b> An escrow pays out in two
    /// legs — the seller's share and the platform's commission — and each withholds one network fee
    /// reserve from the amount it sends. A leg at or below that reserve can never be broadcast, so the
    /// escrow can never close and a member's coin sits in it for ever. A product lottery meets this
    /// only in the absurd (a pot under ~1.5 TRX in total ticket sales); an auction meets it routinely,
    /// because a cheap item is a perfectly normal auction and 10% of a cheap item is dust.</para>
    ///
    /// <para>On TRON with a 10% commission and a 0.5 TRX reserve this is about <b>5 TRX</b>: the
    /// binding constraint is almost always the COMMISSION leg, not the seller's, because it is the
    /// small one. Enforced twice — here at listing, so a seller is told before anyone bids, and again
    /// at capture, because <c>commission_percent</c> is snapshotted per auction and an older listing
    /// may carry a percentage this calculation never saw.</para>
    ///
    /// <para>Conservative by construction: the seller's bound uses <c>amount × (100−c)/100</c>, which
    /// is a lower bound on what integer division actually leaves them, so a price that passes here
    /// cannot fail the real arithmetic later.</para>
    /// </summary>
    public static long MinimumHammerSun(string? network, int commissionPercent)
    {
        var reserve = ChainGas.For(network).NativeFeeReserveSmallest;
        var need = reserve + 1;                                    // each leg must EXCEED the reserve

        // ceil(need × 100 / c) — the smallest hammer price whose commission clears the reserve.
        var minForFee = commissionPercent > 0
            ? (need * 100 + commissionPercent - 1) / commissionPercent
            : 0;
        var minForSeller = commissionPercent < 100
            ? (need * 100 + (100 - commissionPercent) - 1) / (100 - commissionPercent)
            : 0;

        return Math.Max(minForFee, minForSeller);
    }

    private static async Task<int> SettingIntAsync(NpgsqlConnection conn, string key, int fallback, CancellationToken ct)
        => await conn.ExecuteScalarAsync<int?>(new CommandDefinition(
               "select public.marketplace_settings_int(@k, @d)",
               new { k = key, d = fallback }, cancellationToken: ct)) ?? fallback;
}
