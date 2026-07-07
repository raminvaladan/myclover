using System.Globalization;
using System.Text.Json;
using Clover.Api.Controllers;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of the WRITE/money surface of NestJS <c>LotteryService</c> — creator draft CRUD
/// (step1/step2/publish/cancel) and the queue-driven ticket purchase. Only the request/enqueue side is
/// ported; the on-chain ticket-payment handler (<c>processTicketPayment</c>) is WORKER code, deferred
/// to the last batch — until then the still-running NestJS worker drains the shared pgmq queue, so the
/// enqueued <c>ticket_payment</c> job matches the NestJS envelope. Draw (<c>DrawService.executeDraw</c>)
/// and the admin routes (need AdminGuard/CapabilityGuard) stay proxied to NestJS for now.
/// Row responses are built with <c>row_to_json</c> (json, table column order = PostgREST select()).
/// </summary>
public sealed class LotteryWriteService(
    Db db,
    WalletServiceClient wallet,
    QueueClient queue,
    SubscriptionService subscriptions,
    NotificationService notifications,
    PriceOracleService oracle)
{
    // POST /lottery/creator/step1 (201) → the created draft lottery row.
    public async Task<string> CreateStep1JsonAsync(string creatorId, CreateLotteryStep1Dto dto, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        // Resolve + validate the creator's (network, token) choice against the chains/tokens
        // registry BEFORE the insert. Omitted → active network + USDT (pre-multichain behavior).
        var (network, token) = await ResolveNetworkTokenAsync(conn, dto.Network, dto.Token, ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with ins as (
                  insert into lotteries (
                    creator_id, title, description, cover_image, category_id, tags,
                    status, draft_step, type, ticket_price, winner_count, winners_config,
                    platform_fee_percent, creator_fee_percent, winners_percent, referral_boost_percent,
                    network, token
                  ) values (
                    @creatorId::uuid, @title, @description, @coverImage, @categoryId::uuid,
                    array(select json_array_elements_text(@tagsJson::json))::text[],
                    'draft'::lottery_status, 1, 'time_based'::lottery_type, 0, 1, '[]'::jsonb,
                    10, 10, 80, 10,
                    @network, @token
                  )
                  returning *
                )
                select row_to_json(ins)::text from ins
                """,
                new
                {
                    creatorId,
                    title = dto.Title,
                    description = dto.Description,
                    coverImage = dto.CoverImage,
                    categoryId = dto.CategoryId,
                    tagsJson = JsonSerializer.Serialize(dto.Tags ?? []),
                    network,
                    token,
                }, cancellationToken: ct)) ?? "null";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    private sealed record NetTok(string Network, string ActiveNetwork, bool ChainFound, string? Family, bool ChainActive, string? Token);

    /// <summary>
    /// Resolve + validate a creator-supplied network against the chains registry and stamp the lottery
    /// with that network's NATIVE settlement coin (native-coin-only: there is no token choice — each chain
    /// settles in exactly its own native coin, e.g. TRON→TRX). Blank network → the platform's active
    /// network; <paramref name="reqToken"/> is ignored (kept only for signature stability). Throws
    /// <see cref="BadRequestException"/> when the choice can't be settled on right now. TRON is
    /// single-network by construction (the Go service binds exactly one of nile/mainnet =
    /// active_network_dbvalue()), so a TRON chain that isn't the active one is rejected up front —
    /// otherwise the publish-time mint would fail. EVM/Solana are gated purely by chains.is_active here
    /// (their Go adapter/RPC is the final gate at publish).
    /// </summary>
    private static async Task<(string network, string token)> ResolveNetworkTokenAsync(
        NpgsqlConnection conn, string? reqNetwork, string? reqToken, CancellationToken ct)
    {
        var r = await conn.QuerySingleAsync<NetTok>(new CommandDefinition(
            """
            with req as (
              select coalesce(nullif(@network, ''), active_network_dbvalue()) as network
            ),
            ch as (
              select c.code, c.family, c.is_active
              from chains c, req
              where c.code = req.network
            ),
            tok as (
              -- native-coin-only: the single native settlement coin for this chain
              select t.symbol
              from tokens t, req
              where t.chain_code = req.network
                and t.is_active and t.is_native
              limit 1
            )
            select
              (select network from req)                     as network,
              active_network_dbvalue()                      as activenetwork,
              ((select count(*) from ch) > 0)               as chainfound,
              (select family from ch)                       as family,
              coalesce((select is_active from ch), false)   as chainactive,
              (select symbol from tok)                      as token
            """,
            new { network = reqNetwork }, cancellationToken: ct));

        if (!r.ChainFound) throw new BadRequestException($"Unsupported network '{r.Network}'.");
        if (!r.ChainActive) throw new BadRequestException($"Network '{r.Network}' is not currently available.");
        // TRON: only the platform's active network is mintable right now.
        if (r.Family == "tron" && !string.Equals(r.Network, r.ActiveNetwork, StringComparison.Ordinal))
            throw new BadRequestException($"Network '{r.Network}' is not currently available.");
        if (string.IsNullOrEmpty(r.Token))
            throw new BadRequestException($"No native settlement coin is configured on network '{r.Network}'.");
        return (r.Network, r.Token);
    }

    // PATCH /lottery/creator/:id/step2 → the updated lottery row. Owner-only; validates + normalizes
    // winners_config (must have exactly winner_count entries summing to 100%).
    public async Task<string> CreateStep2JsonAsync(string creatorId, string lotteryId, CreateLotteryConfigDto dto, CancellationToken ct = default)
    {
        await AssertOwnerAsync(creatorId, lotteryId, ct);
        var winnersConfigJson = ValidateAndNormalizeWinnersConfig(dto.WinnersConfig ?? [], dto.WinnerCount ?? 0);

        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with upd as (
                  update lotteries set
                    type = 'time_based'::lottery_type,
                    ticket_price = @ticketPrice,
                    max_tickets = @maxTickets,
                    winner_count = @winnerCount,
                    winners_config = @winnersConfig::jsonb,
                    ends_at = @endsAt::timestamptz,
                    draft_step = 2,
                    updated_at = now()
                  where id = @lotteryId::uuid
                  returning *
                )
                select row_to_json(upd)::text from upd
                """,
                new
                {
                    lotteryId,
                    ticketPrice = dto.TicketPrice,
                    maxTickets = dto.MaxTickets,
                    winnerCount = dto.WinnerCount,
                    winnersConfig = winnersConfigJson,
                    endsAt = dto.EndsAt,
                }, cancellationToken: ct)) ?? "null";
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
    }

    // POST /lottery/creator/:id/publish (200) → the now-active lottery row (idempotent).
    public async Task<string> PublishJsonAsync(string creatorId, string lotteryId, CancellationToken ct = default)
    {
        var lottery = await AssertOwnerAsync(creatorId, lotteryId, ct);

        // Idempotency (R5): already live with a wallet → return it, don't mint a second wallet or
        // re-charge the monthly Pro quota.
        if (lottery.Status == "active" && lottery.WalletId is not null && !string.IsNullOrEmpty(lottery.WalletAddress))
            return lottery.Json;

        // Subscription / monthly-limit gate (free users capped).
        await subscriptions.EnsureCanCreateLotteryAsync(creatorId, ct);

        if (lottery.DraftStep < 2) throw new BadRequestException("Complete all steps before publishing");
        if (lottery.TicketPrice <= 0) throw new BadRequestException("Ticket price must be set");
        if (lottery.EndsAt is null) throw new BadRequestException("End date must be set");
        if (lottery.EndsAt.Value <= DateTimeOffset.UtcNow) throw new BadRequestException("End date must be in the future");

        // Mint the per-lottery deposit wallet on the lottery's settlement network
        // (throws "Failed to create lottery wallet: …" on failure).
        var minted = await wallet.CreateLotteryWalletAsync(lotteryId, lottery.Network, ct);

        // Go live, but only if this is still the first publish (status='draft'). A truly-concurrent
        // double-submit mints once each, but only the first draft→active transition wins, so the live
        // lottery's wallet is never overwritten/orphaned.
        string? activated;
        await using (var conn = await db.OpenAsync(ct))
        {
            try
            {
                activated = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                    """
                    with upd as (
                      update lotteries set
                        status = 'active'::lottery_status,
                        starts_at = now(),
                        lottery_wallet_address = @walletAddress,
                        lottery_wallet_id = @walletId::uuid,
                        updated_at = now()
                      where id = @lotteryId::uuid and status = 'draft'::lottery_status
                      returning *
                    )
                    select row_to_json(upd)::text from upd
                    """,
                    new { lotteryId, walletAddress = minted.DepositAddress, walletId = minted.Id },
                    cancellationToken: ct));
            }
            catch (PostgresException e)
            {
                throw new BadRequestException(e.MessageText);
            }
        }

        if (activated is null)
        {
            // Lost the publish race — keep the live row + its wallet; the fresh mint holds no funds
            // (no tickets yet), a harmless orphan.
            await using var conn = await db.OpenAsync(ct);
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                "select row_to_json(l)::text from lotteries l where l.id = @lotteryId::uuid",
                new { lotteryId }, cancellationToken: ct)) ?? "null";
        }

        // Best-effort creator notification (never blocks the response).
        await notifications.SendAsync(new NotificationService.Payload(
            UserId: creatorId,
            Type: "lottery_ticket_sold",
            Title: "🎉 Lottery Published!",
            Body: $"Your lottery \"{lottery.Title}\" is now live and accepting tickets.",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId })), ct);

        return activated;
    }

    // POST /lottery/creator/:id/cancel (200) → { message }. Owner-only; only draft or empty-active.
    public async Task<object> CancelLotteryAsync(string creatorId, string lotteryId, CancellationToken ct = default)
    {
        var lottery = await AssertOwnerAsync(creatorId, lotteryId, ct);
        if (lottery.Status is not ("draft" or "active"))
            throw new BadRequestException("Cannot cancel a lottery in this state");

        await using var conn = await db.OpenAsync(ct);
        if (lottery.Status == "active")
        {
            var count = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
                "select count(*) from lottery_tickets where lottery_id = @lotteryId::uuid",
                new { lotteryId }, cancellationToken: ct));
            if (count > 0)
                throw new BadRequestException("Cannot cancel: this lottery already has participants and will be drawn at its end time.");
        }

        await conn.ExecuteAsync(new CommandDefinition(
            "update lotteries set status = 'cancelled'::lottery_status, updated_at = now() where id = @lotteryId::uuid",
            new { lotteryId }, cancellationToken: ct));
        return new { message = "Lottery cancelled" };
    }

    // POST /lottery/:id/tickets (201) → { status:'processing', ticket, tickets, quantity, lottery_wallet, message }.
    // Conventional-lottery model: a user may buy MANY tickets at once (raising their odds). Atomic BATCH
    // reserve (money-safe) → fast wallet/balance pre-check → enqueue ONE on-chain payment for the whole batch.
    // On any pre-payment failure every reserved slot is released (nothing moved on-chain).
    public async Task<object> BuyTicketAsync(string userId, string lotteryId, string? referralCode, int quantity, CancellationToken ct = default)
    {
        var qty = Math.Clamp(quantity <= 0 ? 1 : quantity, 1, 100);

        // 1) Atomic batch reserve — claims `qty` unique slots + 16-digit codes, or RAISEs (mapped to a 400).
        List<(Guid TicketId, int TicketNumber, string TicketCode, long TicketPrice, string LotteryTitle, string LotteryWalletAddress, Guid LotteryWalletId)> reserved;
        try
        {
            await using var conn = await db.OpenAsync(ct);
            reserved = (await conn.QueryAsync<(Guid, int, string, long, string, string, Guid)>(new CommandDefinition(
                """
                select ticket_id, ticket_number, ticket_code, ticket_price, lottery_title, lottery_wallet_address, lottery_wallet_id
                from reserve_lottery_tickets(@lid::uuid, @uid::uuid, @qty)
                """,
                new { lid = lotteryId, uid = userId, qty }, cancellationToken: ct))).ToList();
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(MapReserveError(e.MessageText));
        }
        if (reserved.Count == 0)
            throw new BadRequestException("Could not reserve a ticket — please try again");

        var ticketIds = reserved.Select(r => r.TicketId).ToArray();
        var ticketPriceSun = reserved[0].TicketPrice;          // identical for every ticket in the batch
        var lotteryTitle = reserved[0].LotteryTitle;
        var lotteryWalletAddress = reserved[0].LotteryWalletAddress;
        // ticket_price is micro-USD (USDT≈USD, 6dp) reused as the USD price; the buyer pays the live-rate
        // NATIVE equivalent at purchase (native-coin-only). The BATCH costs qty × the per-ticket price.
        var perTicketUsd = ticketPriceSun / 1_000_000m;

        try
        {
            // 2) Fast in-request pre-checks (instant common failures; the slow on-chain work is queued).
            (Guid Id, string DepositAddress)? userWallet;
            string lotteryNetwork;
            string nativeSymbol;
            int nativeDecimals;
            await using (var conn = await db.OpenAsync(ct))
            {
                // The lottery's settlement network + that chain's NATIVE coin/decimals — carried through to
                // the on-chain payment so it routes to the right chain and prices in the right coin. Resolved
                // FIRST because the buyer's wallet is looked up ON this network (below).
                var nt = await conn.QuerySingleOrDefaultAsync<(string Network, string Symbol, int Decimals)?>(new CommandDefinition(
                    """
                    select l.network, coalesce(c.native_symbol, l.token), coalesce(c.native_decimals, 6)
                    from lotteries l left join chains c on c.code = l.network
                    where l.id = @lid::uuid
                    """, new { lid = lotteryId }, cancellationToken: ct));
                lotteryNetwork = nt?.Network ?? "";
                nativeSymbol = nt?.Symbol ?? "";
                nativeDecimals = nt?.Decimals ?? 6;

                // The buyer pays from their wallet ON THE LOTTERY'S NETWORK. Since multi-chain, each user
                // holds one wallet PER network (wallets is UNIQUE(user_id, network)); an unscoped lookup
                // returns multiple rows for anyone who eager-minted wallets on several chains, and
                // QuerySingleOrDefault would THROW ("Sequence contains more than one element" → 500). Scope
                // to the settlement network → at most one row, and it's the correct-chain wallet.
                userWallet = await conn.QuerySingleOrDefaultAsync<(Guid, string)?>(new CommandDefinition(
                    "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
                    new { uid = userId, net = lotteryNetwork }, cancellationToken: ct));
            }
            if (userWallet is null)
                throw new BadRequestException("User wallet not found");
            var (userWalletId, userWalletAddress) = userWallet.Value;

            // Live USD→native conversion for a fast "insufficient funds" pre-check on the BATCH total. The
            // authoritative amount is recomputed at settlement time in the worker (the rate may drift a little
            // in between — that is expected). Fail-closed: an oracle outage rejects the buy with a clear error.
            var perTicketNativeSmallest = await oracle.UsdToNativeSmallestAsync(perTicketUsd, nativeSymbol, nativeDecimals, ct);
            var totalNativeSmallest = perTicketNativeSmallest * qty;
            var requiredNative = (double)totalNativeSmallest / Math.Pow(10, nativeDecimals);

            var balance = await wallet.CheckBalanceAsync(userWalletAddress, requiredNative, lotteryNetwork, nativeSymbol, ct);
            if (!balance.HasEnoughUsdt)
            {
                var have = (balance.UsdtBalance ?? 0d).ToString("F4", CultureInfo.InvariantCulture);
                var need = requiredNative.ToString("F4", CultureInfo.InvariantCulture);
                throw new BadRequestException($"Insufficient {nativeSymbol}: you have {have}, need {need} {nativeSymbol}");
            }

            // 3) Enqueue ONE on-chain payment for the whole batch and return immediately.
            await queue.EnqueueAsync(new
            {
                type = "ticket_payment",
                ticket_ids = ticketIds.Select(id => id.ToString()).ToArray(),
                quantity = qty,
                user_id = userId,
                lottery_id = lotteryId,
                ticket_number = reserved[0].TicketNumber,   // first — anchors logs/notifications
                ticket_price_sun = ticketPriceSun,          // PER-TICKET micro-USD (worker multiplies by qty)
                lottery_title = lotteryTitle,
                lottery_wallet_address = lotteryWalletAddress,
                user_wallet_id = userWalletId.ToString(),
                user_wallet_address = userWalletAddress,
                referral_code = referralCode,
                network = lotteryNetwork,
                token = nativeSymbol,
            }, 0, ct);

            return new
            {
                status = "processing",
                ticket = new { id = reserved[0].TicketId.ToString(), ticket_number = reserved[0].TicketNumber, ticket_code = reserved[0].TicketCode },
                tickets = reserved.Select(r => new { id = r.TicketId.ToString(), ticket_number = r.TicketNumber, ticket_code = r.TicketCode }).ToArray(),
                quantity = qty,
                lottery_wallet = lotteryWalletAddress,
                message = "Payment is being confirmed on-chain. Your ticket activates once it settles.",
            };
        }
        catch (Exception)
        {
            // Pre-payment failure → free the whole reserved batch (nothing moved on-chain).
            try
            {
                await using var conn = await db.OpenAsync(ct);
                await conn.ExecuteAsync(new CommandDefinition(
                    "select release_lottery_tickets(@ids)", new { ids = ticketIds }, cancellationToken: ct));
            }
            catch { /* best-effort */ }
            throw;
        }
    }

    // GET /lottery/:id/quote — live USD→native quote for the ticket price (native-coin-only display). Public
    // + read-only; the oracle caches ~60s so repeatedly opening the confirm dialog is cheap. Uses the SAME
    // conversion the buy path runs at purchase, so the "you'll pay ≈ X TRX" the user sees matches the charge
    // (the rate may drift slightly between the quote and settlement — that is expected and disclosed).
    public async Task<object> QuoteTicketAsync(string lotteryId, int quantity, CancellationToken ct = default)
    {
        if (!Guid.TryParse(lotteryId, out _)) throw new NotFoundException("Lottery not found");
        var qty = Math.Clamp(quantity <= 0 ? 1 : quantity, 1, 100);

        long priceMicroUsd; string nativeSymbol; int nativeDecimals; string network;
        await using (var conn = await db.OpenAsync(ct))
        {
            var row = await conn.QuerySingleOrDefaultAsync<(long Price, string Network, string Symbol, int Decimals)?>(new CommandDefinition(
                """
                select l.ticket_price, l.network, coalesce(c.native_symbol, l.token), coalesce(c.native_decimals, 6)
                from lotteries l left join chains c on c.code = l.network
                where l.id = @lid::uuid
                """, new { lid = lotteryId }, cancellationToken: ct));
            if (row is null) throw new NotFoundException("Lottery not found");
            (priceMicroUsd, network, nativeSymbol, nativeDecimals) = row.Value;
        }

        // ticket_price is micro-USD (6dp), reused as the USD price. Convert at the live rate (fail-closed:
        // an oracle outage throws BadRequestException → 400, and the dialog falls back to a generic line).
        var priceUsd = priceMicroUsd / 1_000_000m;
        var usdPerNative = await oracle.GetUsdPerNativeAsync(nativeSymbol, ct);
        var perTicketSmallest = await oracle.UsdToNativeSmallestAsync(priceUsd, nativeSymbol, nativeDecimals, ct);
        var perTicketNative = (double)perTicketSmallest / Math.Pow(10, nativeDecimals);

        return new
        {
            // Per-ticket fields keep their original keys (existing single-buy dialog reads these unchanged).
            ticket_price_usd = priceUsd,
            native_amount = perTicketNative,
            native_symbol = nativeSymbol,
            usd_per_native = usdPerNative,
            network,
            // Batch totals for the quantity picker (Phase 2 buy popup).
            quantity = qty,
            total_price_usd = priceUsd * qty,
            total_native_amount = perTicketNative * qty,
        };
    }

    // POST /lottery/admin/:id/cancel (200) → { message }. Admin-gated in the controller
    // (AdminGuard + CapabilityGuard('lotteries.lifecycle')). Unlike the creator cancel, this can cancel a
    // lottery in ANY non-terminal state as long as it has zero participants — with no refund engine,
    // cancelling one with participants would strand their funds, so that path is blocked (force the draw
    // instead). The on-chain draw route (admin/:id/draw) stays proxied to NestJS (worker batch).
    public async Task<object> AdminCancelLotteryAsync(string lotteryId, CancellationToken ct = default)
    {
        // NestJS: .select('status').eq('id', lotteryId).single(); a bad/missing id → data null → 404.
        if (!Guid.TryParse(lotteryId, out _)) throw new NotFoundException("Lottery not found");

        await using var conn = await db.OpenAsync(ct);
        var status = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select status::text from lotteries where id = @lotteryId::uuid", new { lotteryId }, cancellationToken: ct));
        if (status is null) throw new NotFoundException("Lottery not found");
        if (status is "completed" or "cancelled" or "refunded" or "drawing")
            throw new BadRequestException($"Cannot cancel a lottery that is {status}");

        var count = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            "select count(*) from lottery_tickets where lottery_id = @lotteryId::uuid", new { lotteryId }, cancellationToken: ct));
        if (count > 0)
            throw new BadRequestException("This lottery has participants — force the draw instead (no refund engine, cancelling would strand their funds).");

        await conn.ExecuteAsync(new CommandDefinition(
            "update lotteries set status = 'cancelled'::lottery_status, updated_at = now() where id = @lotteryId::uuid",
            new { lotteryId }, cancellationToken: ct));
        return new { message = "Lottery cancelled" };
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    // assertOwner: the lottery must exist AND belong to the creator, else 403 (NestJS: .single() error
    // → data null → ForbiddenException). Bad uuid → 403 too. Returns the full row JSON + the fields
    // publish/cancel need. status is cast to text so Npgsql returns the enum label.
    private async Task<(string Json, string Status, Guid? WalletId, string? WalletAddress, int DraftStep, long TicketPrice, DateTimeOffset? EndsAt, string Title, string Network)>
        AssertOwnerAsync(string creatorId, string lotteryId, CancellationToken ct)
    {
        if (!Guid.TryParse(lotteryId, out _))
            throw new ForbiddenException("Lottery not found or access denied");

        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<(string, string, Guid?, string?, int, long, DateTimeOffset?, string, string)?>(new CommandDefinition(
            """
            select row_to_json(l)::text, l.status::text, l.lottery_wallet_id, l.lottery_wallet_address,
                   coalesce(l.draft_step, 1), l.ticket_price, l.ends_at, l.title, l.network
            from lotteries l
            where l.id = @lid::uuid and l.creator_id = @cid::uuid
            """,
            new { lid = lotteryId, cid = creatorId }, cancellationToken: ct));
        if (row is null)
            throw new ForbiddenException("Lottery not found or access denied");
        return row.Value;
    }

    // Normalize winners_config (round place/percent; default place=index+1, percent=0) then require
    // exactly winner_count entries summing to 100. Returns the normalized array as a JSON string.
    private static string ValidateAndNormalizeWinnersConfig(IReadOnlyList<WinnerConfigDto> config, int winnerCount)
    {
        var normalized = config.Select((c, i) => new
        {
            place = c.Place.HasValue ? (int)Math.Round(c.Place.Value, MidpointRounding.AwayFromZero) : i + 1,
            percent = c.Percent.HasValue ? (int)Math.Round(c.Percent.Value, MidpointRounding.AwayFromZero) : 0,
        }).ToList();

        if (normalized.Count != winnerCount)
            throw new BadRequestException($"winners_config must have exactly {winnerCount} entries");

        var totalPercent = normalized.Sum(c => c.percent);
        if (totalPercent != 100)
            throw new BadRequestException($"Winner percentages must sum to 100 (got {totalPercent})");

        return JsonSerializer.Serialize(normalized);
    }

    // Map a reserve_lottery_tickets RAISE token to a friendly message.
    private static string MapReserveError(string message)
    {
        var m = message ?? "";
        if (m.Contains("LOTTERY_NOT_FOUND") || m.Contains("LOTTERY_NOT_ACTIVE")) return "Lottery not found or not active";
        if (m.Contains("OWN_LOTTERY")) return "You cannot buy tickets for your own lottery";
        if (m.Contains("LOTTERY_ENDED")) return "Lottery has ended";
        if (m.Contains("WALLET_NOT_READY")) return "Lottery wallet not set up yet. Please try again shortly.";
        if (m.Contains("INVALID_QUANTITY")) return "Please choose a valid number of tickets";
        if (m.Contains("QUANTITY_TOO_HIGH")) return "You can buy at most 100 tickets at once";
        if (m.Contains("NOT_ENOUGH_LEFT"))
        {
            // token is "NOT_ENOUGH_LEFT:<remaining>"
            var i = m.IndexOf("NOT_ENOUGH_LEFT:", StringComparison.Ordinal);
            var rem = i >= 0 ? new string(m[(i + "NOT_ENOUGH_LEFT:".Length)..].TakeWhile(char.IsDigit).ToArray()) : "";
            return string.IsNullOrEmpty(rem)
                ? "Not enough tickets left — reduce the quantity"
                : $"Only {rem} ticket(s) left — reduce the quantity";
        }
        if (m.Contains("SOLD_OUT")) return "Lottery is sold out";
        // legacy singular-reserve tokens (kept for safety; the batch function no longer raises these)
        if (m.Contains("ALREADY_OWNED")) return "You have already purchased a ticket for this lottery";
        if (m.Contains("PURCHASE_IN_PROGRESS")) return "A purchase for this lottery is already in progress — please wait a moment.";
        return "Could not reserve a ticket — please try again";
    }
}
