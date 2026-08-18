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
    PriceOracleService oracle,
    IndexNowClient indexNow)
{
    /// <summary>The only lifecycle state in which a lottery's terms may still be written. Once it leaves
    /// 'draft' the terms are what people buy against, so step 2 is closed for good.</summary>
    private const string DraftStatus = "draft";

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
                    -- Marketplace F1: the split is SNAPSHOTTED here from the fee console, not hardcoded.
                    -- Read inline so the value written is the one that was live at this instant — a
                    -- read-then-insert could snapshot a number an admin changed in between.
                    --
                    -- coalesce to the historical 10/10/80/10 per FIELD: this is the row that carries a
                    -- lottery's terms for its whole life, and it must never be written from a missing or
                    -- malformed setting. A fee_settings key that has not been seeded yet, or a jsonb that
                    -- lost a field, therefore produces exactly today's behaviour rather than a zero cut
                    -- or a NULL that trips the sum-to-100 CHECK at the creator's expense.
                    coalesce((select (value->'lottery'->>'platform_percent')::int
                                from platform_settings where key = 'fee_settings'), 10),
                    coalesce((select (value->'lottery'->>'creator_percent')::int
                                from platform_settings where key = 'fee_settings'), 10),
                    coalesce((select (value->'lottery'->>'winners_percent')::int
                                from platform_settings where key = 'fee_settings'), 80),
                    coalesce((select (value->'lottery'->>'referral_boost_percent')::int
                                from platform_settings where key = 'fee_settings'), 10),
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

    // PATCH /lottery/creator/:id/step2 → the updated lottery row. Owner-only, DRAFT-only; validates +
    // normalizes winners_config (must have exactly winner_count entries summing to 100%).
    public async Task<string> CreateStep2JsonAsync(string creatorId, string lotteryId, CreateLotteryConfigDto dto, CancellationToken ct = default)
    {
        var lottery = await AssertOwnerAsync(creatorId, lotteryId, ct);

        // Step 2 is a step of the DRAFT wizard, and every column it writes is a term people buy against:
        // winner_count, winners_config, ticket_price, ends_at, type. Ownership alone used to be the whole
        // gate, so a creator could rewrite winner_count 5 → 1 during the sealed countdown, after 200 people
        // had bought tickets against the 5 prizes that were advertised. Validating *what* may be written
        // does not bound *when* it may be written.
        //
        // Checked here for a precise message; re-checked inside the UPDATE's own predicate below, which is
        // what actually closes the race against a concurrent publish.
        if (lottery.Status != DraftStatus)
            throw new BadRequestException($"A lottery can only be configured while it is a draft — this one is '{lottery.Status}'.");

        var winnersConfigJson = ValidateAndNormalizeWinnersConfig(dto.WinnersConfig ?? [], dto.WinnerCount ?? 0);

        await using var conn = await db.OpenAsync(ct);

        // Marketplace P1 — the product a product-prize lottery is promising, checked before anything is
        // written. The schema already refuses a `product_prize` row with no product, but it cannot
        // refuse the WRONG product, and each of these three is a different way to promise something
        // that will not arrive.
        if (dto.Type == "product_prize")
            await AssertProductIsGiveableAsync(conn, creatorId, lotteryId, dto.ProductId!, ct);

        string? updated;
        try
        {
            updated = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                """
                with fees as (
                  select value as v from platform_settings where key = 'fee_settings'
                ),
                upd as (
                  update lotteries set
                    type = @type::lottery_type,
                    ticket_price = @ticketPrice,
                    max_tickets = @maxTickets,
                    winner_count = @winnerCount,
                    winners_config = @winnersConfig::jsonb,
                    ends_at = @endsAt::timestamptz,
                    timezone = @timezone,
                    target_amount = @targetAmount,
                    product_id = @productId::uuid,
                    -- Marketplace P1: the product split is SNAPSHOTTED here, from the same F1 console
                    -- step 1 read the classic one from, with a per-field coalesce for the same reason —
                    -- this row carries a lottery's terms for its whole life and must never be written
                    -- from a missing or malformed setting.
                    --
                    -- `winners_percent = 0` is what makes DrawService's existing formula produce a zero
                    -- prize pool with no special case, and `valid_percents` (the three must total 100)
                    -- is what makes 0/90/10 the only legal product shape.
                    --
                    -- The third arm is the one that is easy to forget: switching a draft BACK from
                    -- product to cash must restore a real prize pool. Recognising "it was a product
                    -- lottery" as winners_percent = 0 keeps every other edit byte-identical to before —
                    -- a cash draft is never re-snapshotted mid-wizard just because it was saved twice.
                    platform_fee_percent = case
                      when @type = 'product_prize' then
                        coalesce(((select v from fees)->'product_lottery'->>'platform_percent')::int, 10)
                      when winners_percent = 0 then
                        coalesce(((select v from fees)->'lottery'->>'platform_percent')::int, 10)
                      else platform_fee_percent end,
                    creator_fee_percent = case
                      when @type = 'product_prize' then
                        coalesce(((select v from fees)->'product_lottery'->>'creator_percent')::int, 90)
                      when winners_percent = 0 then
                        coalesce(((select v from fees)->'lottery'->>'creator_percent')::int, 10)
                      else creator_fee_percent end,
                    winners_percent = case
                      when @type = 'product_prize' then 0
                      when winners_percent = 0 then
                        coalesce(((select v from fees)->'lottery'->>'winners_percent')::int, 80)
                      else winners_percent end,
                    draft_step = 2,
                    updated_at = now()
                  where id = @lotteryId::uuid
                    and creator_id = @creatorId::uuid
                    and status = 'draft'::lottery_status
                  returning *
                )
                select row_to_json(upd)::text from upd
                """,
                new
                {
                    lotteryId,
                    creatorId,
                    type = dto.Type ?? "time_based",
                    ticketPrice = dto.TicketPrice,
                    maxTickets = dto.MaxTickets,
                    winnerCount = dto.WinnerCount,
                    winnersConfig = winnersConfigJson,
                    endsAt = dto.EndsAt,
                    timezone = dto.Timezone,
                    // Only a target-based lottery carries a target; time-based clears it (user may have switched).
                    targetAmount = dto.Type == "target_based" ? dto.TargetAmount : (long?)null,
                    // Likewise the product: switching away from product_prize must CLEAR it, or the
                    // schema's `lotteries_product_shape` would refuse the publish with a constraint name.
                    productId = dto.Type == "product_prize" ? dto.ProductId : null,
                }, cancellationToken: ct));
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }

        // Zero rows means the status moved between the check above and this write — a publish landed
        // mid-edit. Ownership sits in the same predicate so the two conditions can never drift apart, but
        // it cannot be the reason we are here: AssertOwnerAsync proved it a moment ago. (Before this,
        // a no-match silently returned the string "null" with a 200.)
        if (updated is null)
            throw new BadRequestException("This lottery was published while you were editing it — its terms are now fixed.");
        return updated;
    }

    private sealed record GiveableProduct(Guid SellerId, string Status, int LiveElsewhere);

    /// <summary>
    /// Marketplace P1 — may this creator give away this product, in this lottery?
    ///
    /// <para>Three refusals, and each is a different way to advertise a prize that will not arrive.
    /// <b>Not yours</b>: raffling somebody else's listing would escrow a pot against an item its owner
    /// never promised. <b>Archived</b>: the seller has withdrawn it. <b>Already promised</b>: the same
    /// physical object cannot back two escrows — the second winner's parcel does not exist, and the
    /// failure would surface weeks later as a delivery nobody can complete.</para>
    ///
    /// <para>Checked here rather than left to the schema because the schema cannot express any of them:
    /// <c>lotteries_product_shape</c> proves a product-prize lottery HAS a product, never that it has
    /// the right one. The publish-time gate is this method plus the creator's own ownership of the
    /// draft, which <see cref="AssertOwnerAsync"/> has already proved by the time we get here.</para>
    /// </summary>
    private static async Task AssertProductIsGiveableAsync(
        NpgsqlConnection conn, string creatorId, string lotteryId, string productId, CancellationToken ct)
    {
        var p = await conn.QuerySingleOrDefaultAsync<GiveableProduct?>(new CommandDefinition(
            """
            select p.seller_id as SellerId, p.status as Status,
                   (select count(*)::int from lotteries l
                     where l.product_id = p.id
                       and l.id <> @lotteryId::uuid
                       and l.status not in ('cancelled'::lottery_status, 'completed'::lottery_status)
                   ) as LiveElsewhere
              from products p
             where p.id = @productId::uuid
            """,
            new { productId, lotteryId }, cancellationToken: ct));

        if (p is null)
            throw new BadRequestException("That product no longer exists.");
        if (p.SellerId.ToString() != creatorId)
            throw new BadRequestException("You can only give away a product you listed yourself.");
        if (p.Status == "archived")
            throw new BadRequestException("That product has been archived — restore it before giving it away.");
        if (p.LiveElsewhere > 0)
            throw new BadRequestException("That product is already the prize in another lottery.");
    }

    // POST /lottery/creator/:id/publish (200) → the now-active lottery row (idempotent).
    public async Task<string> PublishJsonAsync(string creatorId, string lotteryId, CancellationToken ct = default)
    {
        var lottery = await AssertOwnerAsync(creatorId, lotteryId, ct);

        // Idempotency (R5): already live with a wallet → return it, don't mint a second wallet or
        // re-charge the monthly Pro quota.
        if (lottery.Status == "active" && lottery.WalletId is not null && !string.IsNullOrEmpty(lottery.WalletAddress))
            return lottery.Json;

        // Creator monthly-quota gate (per-plan cap; runs after the CreatorGuard at publish).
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

        // Marketplace P1: a published product lottery is a public promise about that item, so the
        // product leaves `draft`. It is what stops the seller deleting it out from under the buyers —
        // M2's delete guard refuses anything that is not a draft — and what puts it in the indexed
        // category listings. Conditional on the type so a cash lottery can never list a product.
        await using (var conn = await db.OpenAsync(ct))
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                update products set status = 'listed', updated_at = now()
                 where id = (select product_id from lotteries
                              where id = @lotteryId::uuid and type = 'product_prize'::lottery_type)
                   and status = 'draft'
                """,
                new { lotteryId }, cancellationToken: ct));
        }

        // Best-effort creator notification (never blocks the response).
        await notifications.SendAsync(new NotificationService.Payload(
            UserId: creatorId,
            Type: "lottery_ticket_sold",
            Title: "🎉 Lottery Published!",
            Body: $"Your lottery \"{lottery.Title}\" is now live and accepting tickets.",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId })), ct);

        // A newly-published lottery adds a public /lottery/{id} page and changes the /browse list — ping
        // IndexNow so engines recrawl in minutes. Fire-and-forget: never awaited, never affects this response.
        _ = indexNow.SubmitAsync([$"/lottery/{lotteryId}", "/browse"]);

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

    // Everything the on-chain ticket_payment job needs, gathered once by the reserve step.
    //
    // UserId is the PAYER — the wallet, the balance figures and the queue job are all theirs. OwnerId is
    // who ends up HOLDING the tickets, and is the only one of the two with a chance of winning. They are
    // the same person for an ordinary purchase; a gift is exactly the case where they differ.
    private sealed record ReserveContext(
        string UserId, string OwnerId, string LotteryId,
        List<(Guid Id, int Number, string Code)> Tickets,
        long TicketPriceSun, string LotteryTitle, string LotteryWalletAddress,
        string Network, string NativeSymbol, int NativeDecimals,
        Guid UserWalletId, string UserWalletAddress,
        System.Numerics.BigInteger PerTicketNativeSmallest)
    {
        public bool IsGift => !string.Equals(UserId, OwnerId, StringComparison.OrdinalIgnoreCase);
    }

    // Atomic BATCH reserve (money-safe) + fast wallet/balance pre-check. Leaves the tickets in 'reserved'
    // and returns the full context the payment step needs. On ANY pre-payment failure the reserved slots are
    // released (nothing moved on-chain) and the error propagates.
    //
    // <paramref name="recipientId"/> null → an ordinary purchase for oneself. Non-null → a gift: the tickets
    // are written against the recipient and only they can win, while every money field below stays the
    // payer's, because the payer is who is being charged.
    private async Task<ReserveContext> ReserveCoreAsync(string userId, string lotteryId, int quantity, string? recipientId, CancellationToken ct)
    {
        var qty = Math.Clamp(quantity <= 0 ? 1 : quantity, 1, 100);
        // Normalise "a gift to myself" to an ordinary purchase before it reaches the database, where it is a
        // hard error. A client that sends its own id is not making a mistake worth failing a purchase over.
        if (string.Equals(recipientId, userId, StringComparison.OrdinalIgnoreCase)) recipientId = null;
        if (recipientId is not null && !Guid.TryParse(recipientId, out _))
            throw new BadRequestException("That recipient is not valid — search for them again.");
        var ownerId = recipientId ?? userId;

        List<(Guid TicketId, int TicketNumber, string TicketCode, long TicketPrice, string LotteryTitle, string LotteryWalletAddress, Guid LotteryWalletId)> reserved;
        try
        {
            await using var conn = await db.OpenAsync(ct);
            reserved = (await conn.QueryAsync<(Guid, int, string, long, string, string, Guid)>(new CommandDefinition(
                """
                select ticket_id, ticket_number, ticket_code, ticket_price, lottery_title, lottery_wallet_address, lottery_wallet_id
                from reserve_lottery_tickets(@lid::uuid, @uid::uuid, @qty, @payer::uuid)
                """,
                new { lid = lotteryId, uid = ownerId, qty, payer = recipientId is null ? null : userId }, cancellationToken: ct))).ToList();
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(MapReserveError(e.MessageText));
        }
        if (reserved.Count == 0)
            throw new BadRequestException("Could not reserve a ticket — please try again");

        var ticketIds = reserved.Select(r => r.TicketId).ToArray();
        var ticketPriceSun = reserved[0].TicketPrice;          // identical for every ticket in the batch
        var perTicketUsd = ticketPriceSun / 1_000_000m;

        try
        {
            (Guid Id, string DepositAddress)? userWallet;
            string network, symbol; int decimals;
            await using (var conn = await db.OpenAsync(ct))
            {
                // The lottery's settlement network + that chain's NATIVE coin/decimals. The buyer's wallet is
                // looked up ON this network (multi-chain: wallets is UNIQUE(user_id, network) → at most one row).
                var nt = await conn.QuerySingleOrDefaultAsync<(string Network, string Symbol, int Decimals)?>(new CommandDefinition(
                    """
                    select l.network, coalesce(c.native_symbol, l.token), coalesce(c.native_decimals, 6)
                    from lotteries l left join chains c on c.code = l.network
                    where l.id = @lid::uuid
                    """, new { lid = lotteryId }, cancellationToken: ct));
                network = nt?.Network ?? "";
                symbol = nt?.Symbol ?? "";
                decimals = nt?.Decimals ?? 6;

                userWallet = await conn.QuerySingleOrDefaultAsync<(Guid, string)?>(new CommandDefinition(
                    "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
                    new { uid = userId, net = network }, cancellationToken: ct));
            }
            if (userWallet is null)
                throw new BadRequestException("User wallet not found");
            var (userWalletId, userWalletAddress) = userWallet.Value;

            // Live USD→native for a fast "insufficient funds" pre-check on the BATCH total (the worker recomputes
            // authoritatively at settlement). Fail-closed: an oracle outage rejects the reserve with a clear error.
            var perTicketNativeSmallest = await oracle.UsdToNativeSmallestAsync(perTicketUsd, symbol, decimals, ct);
            var totalNativeSmallest = perTicketNativeSmallest * qty;
            var scale = Math.Pow(10, decimals);
            // The gas wallet is retired (Phase 6): the buyer pays their OWN purchase-transfer network fee from
            // their own balance, so require the batch total PLUS a small native fee reserve for the burn (mirrors
            // the payout fee-from-amount reserve + the withdrawal fee buffer). Without it, an exactly-funded buyer
            // would pass this pre-check but the settlement transfer would fail on the fee, silently releasing.
            var feeReserveNative = ChainGas.For(network).NativeFeeReserveSmallest / scale;
            var requiredNative = (double)totalNativeSmallest / scale + feeReserveNative;

            // Marketplace M0: this pre-check used to compare against the raw CHAIN balance, so coin
            // already promised to a live match — or to a pending withdrawal, or frozen by an admin —
            // counted as spendable here even though every other path knew better. The buyer is the
            // PAYER (`userId`), not the ticket's recipient: a gift is paid out of the giver's wallet.
            await using (var balConn = await db.OpenAsync(ct))
            {
                var verdict = await SpendableBalance.AffordAsync(
                    balConn, wallet, userId, network, userWalletAddress, symbol, requiredNative, scale, ct);
                if (!verdict.Ok) throw new BadRequestException(verdict.Message);
            }

            return new ReserveContext(
                userId, ownerId, lotteryId,
                reserved.Select(r => (r.TicketId, r.TicketNumber, r.TicketCode)).ToList(),
                ticketPriceSun, reserved[0].LotteryTitle, reserved[0].LotteryWalletAddress,
                network, symbol, decimals, userWalletId, userWalletAddress, perTicketNativeSmallest);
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

    // Enqueue ONE on-chain payment for a reserved batch and return the "processing" envelope the client polls.
    private async Task<object> EnqueuePaymentAsync(ReserveContext c, string? referralCode, CancellationToken ct)
    {
        await queue.EnqueueAsync(new
        {
            type = "ticket_payment",
            ticket_ids = c.Tickets.Select(t => t.Id.ToString()).ToArray(),
            quantity = c.Tickets.Count,
            user_id = c.UserId,
            lottery_id = c.LotteryId,
            ticket_number = c.Tickets[0].Number,     // first — anchors logs/notifications
            ticket_price_sun = c.TicketPriceSun,      // PER-TICKET micro-USD (worker multiplies by qty)
            lottery_title = c.LotteryTitle,
            lottery_wallet_address = c.LotteryWalletAddress,
            user_wallet_id = c.UserWalletId.ToString(),
            user_wallet_address = c.UserWalletAddress,
            referral_code = referralCode,
            network = c.Network,
            token = c.NativeSymbol,
        }, 0, ct);

        return new
        {
            status = "processing",
            ticket = new { id = c.Tickets[0].Id.ToString(), ticket_number = c.Tickets[0].Number, ticket_code = c.Tickets[0].Code },
            tickets = c.Tickets.Select(t => new { id = t.Id.ToString(), ticket_number = t.Number, ticket_code = t.Code }).ToArray(),
            quantity = c.Tickets.Count,
            lottery_wallet = c.LotteryWalletAddress,
            is_gift = c.IsGift,
            message = c.IsGift
                ? "Payment is being confirmed on-chain. The ticket reaches its new owner once it settles."
                : "Payment is being confirmed on-chain. Your ticket activates once it settles.",
        };
    }

    // POST /lottery/:id/tickets (201) — atomic buy (reserve + pay in one call). Kept for API back-compat
    // (mobile / direct callers). The webapp's 3-step popup uses reserve → pay instead.
    public async Task<object> BuyTicketAsync(string userId, string lotteryId, string? referralCode, int quantity, string? recipientId = null, CancellationToken ct = default)
    {
        var ctx = await ReserveCoreAsync(userId, lotteryId, quantity, recipientId, ct);
        return await EnqueuePaymentAsync(ctx, referralCode, ct);
    }

    // POST /lottery/:id/reserve — STEP 1 of the popup: reserve N tickets (assign their 16-digit numbers) and
    // return a live price quote, WITHOUT paying. The tickets are held 'reserved' until pay or release.
    public async Task<object> ReserveTicketsAsync(string userId, string lotteryId, int quantity, string? recipientId = null, CancellationToken ct = default)
    {
        var c = await ReserveCoreAsync(userId, lotteryId, quantity, recipientId, ct);
        var qty = c.Tickets.Count;
        var perTicketUsd = c.TicketPriceSun / 1_000_000m;
        var perTicketNative = (double)c.PerTicketNativeSmallest / Math.Pow(10, c.NativeDecimals);
        var usdPerNative = await oracle.GetUsdPerNativeAsync(c.NativeSymbol, ct);
        return new
        {
            tickets = c.Tickets.Select(t => new { id = t.Id.ToString(), ticket_number = t.Number, ticket_code = t.Code }).ToArray(),
            quantity = qty,
            lottery_wallet = c.LotteryWalletAddress,
            is_gift = c.IsGift,
            quote = new
            {
                per_ticket_usd = perTicketUsd,
                total_usd = perTicketUsd * qty,
                per_ticket_native = perTicketNative,
                total_native = perTicketNative * qty,
                native_symbol = c.NativeSymbol,
                usd_per_native = usdPerNative,
                network = c.Network,
            },
        };
    }

    // POST /lottery/tickets/pay — STEP 2: pay for a batch of already-reserved tickets. Validates the tickets
    // are the caller's, still 'reserved', and unpaid, then enqueues the on-chain payment.
    public async Task<object> PayReservedTicketsAsync(string userId, IReadOnlyList<string> ticketIds, string? referralCode, CancellationToken ct = default)
    {
        if (ticketIds is null || ticketIds.Count == 0) throw new BadRequestException("No tickets to pay");
        var ids = ticketIds.Where(s => Guid.TryParse(s, out _)).ToArray();
        if (ids.Length == 0) throw new BadRequestException("No valid tickets to pay");

        await using var conn = await db.OpenAsync(ct);
        // "Yours to pay for" is `purchased_by = me` on a gift and `user_id = me` on an ordinary purchase —
        // NEVER just `user_id`, which on a gift is the RECIPIENT. Reserving a gift and then being told at
        // the pay step that the tickets are not yours is precisely the shape this predicate had before.
        var rows = (await conn.QueryAsync<(Guid Id, int Number, string Code, string Status, DateTimeOffset? Attempted, Guid LotteryId, Guid OwnerId, Guid? PurchasedBy)>(new CommandDefinition(
            """
            select id, ticket_number, ticket_code, status::text, payment_attempted_at, lottery_id, user_id, purchased_by
            from lottery_tickets
            where id = any(@ids::uuid[])
              and coalesce(purchased_by, user_id) = @uid::uuid
            """,
            new { ids, uid = userId }, cancellationToken: ct))).ToList();
        if (rows.Count == 0) throw new BadRequestException("Tickets not found");
        if (rows.Count != ids.Length) throw new BadRequestException("Some of those tickets are not yours");
        if (rows.Any(r => r.Status != "reserved" || r.Attempted is not null))
            throw new BadRequestException("These tickets can no longer be paid — please start over");
        var lotteryId = rows[0].LotteryId;
        if (rows.Any(r => r.LotteryId != lotteryId)) throw new BadRequestException("Tickets span multiple lotteries");
        // One payment settles one batch, and a batch has exactly one owner: the ledger row, the receipt and
        // the gift notification all name a single recipient, so a batch that spanned two would have to lie
        // to one of them.
        var ownerId = rows[0].OwnerId;
        if (rows.Any(r => r.OwnerId != ownerId)) throw new BadRequestException("Those tickets belong to different people");

        var lot = await conn.QuerySingleOrDefaultAsync<(long Price, string Title, string? Wallet, string Network, string Symbol, int Decimals)?>(new CommandDefinition(
            """
            select l.ticket_price, l.title, l.lottery_wallet_address, l.network,
                   coalesce(c.native_symbol, l.token), coalesce(c.native_decimals, 6)
            from lotteries l left join chains c on c.code = l.network where l.id = @lid::uuid
            """, new { lid = lotteryId.ToString() }, cancellationToken: ct));
        if (lot is null || string.IsNullOrEmpty(lot.Value.Wallet)) throw new BadRequestException("Lottery is not available");

        var userWallet = await conn.QuerySingleOrDefaultAsync<(Guid, string)?>(new CommandDefinition(
            "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
            new { uid = userId, net = lot.Value.Network }, cancellationToken: ct));
        if (userWallet is null) throw new BadRequestException("User wallet not found");

        var perTicketNativeSmallest = await oracle.UsdToNativeSmallestAsync(lot.Value.Price / 1_000_000m, lot.Value.Symbol, lot.Value.Decimals, ct);
        var ctx = new ReserveContext(
            userId, ownerId.ToString(), lotteryId.ToString(),
            rows.Select(r => (r.Id, r.Number, r.Code)).ToList(),
            lot.Value.Price, lot.Value.Title, lot.Value.Wallet!,
            lot.Value.Network, lot.Value.Symbol, lot.Value.Decimals,
            userWallet.Value.Item1, userWallet.Value.Item2, perTicketNativeSmallest);
        return await EnqueuePaymentAsync(ctx, referralCode, ct);
    }

    /// <summary>
    /// GET /lottery/:id/recipient?q= — resolve who a gift would go to, BEFORE any money moves.
    ///
    /// <para>Accepts a username or a referral code and answers with the one account that matches, so the
    /// buyer confirms a face and a name rather than a string they typed. Scoped to the lottery on purpose:
    /// "they are hosting this one" and "that is you" are the two answers that must arrive here, at the
    /// search box, instead of surfacing as a failed reserve after the buyer has committed to a quantity.</para>
    ///
    /// <para>Exact match only, never a prefix search. Both columns are UNIQUE, so an exact lookup answers
    /// "does this person exist" and nothing else — a LIKE search would turn an authenticated endpoint into
    /// a directory anyone could walk. Usernames are already public (every profile lives at /u/{username})
    /// and a referral code is a thing its owner hands out, so resolving one is not a disclosure; enumerating
    /// the user table would be.</para>
    /// </summary>
    public async Task<object> ResolveRecipientAsync(string callerId, string lotteryId, string? query, CancellationToken ct = default)
    {
        var q = (query ?? "").Trim().TrimStart('@');
        if (q.Length is 0 or > 64) return new { found = false, reason = "not_found" };
        if (!Guid.TryParse(lotteryId, out _)) throw new NotFoundException("Lottery not found");

        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<(Guid Id, string Username, string? DisplayName, string? AvatarUrl)?>(new CommandDefinition(
            """
            select id, username, display_name, avatar_url
            from users
            where lower(username) = lower(@q) or referral_code = @q
            limit 1
            """, new { q }, cancellationToken: ct));
        if (row is null) return new { found = false, reason = "not_found" };

        var (id, username, displayName, avatarUrl) = row.Value;
        if (string.Equals(id.ToString(), callerId, StringComparison.OrdinalIgnoreCase))
            return new { found = false, reason = "self" };

        var lot = await conn.QuerySingleOrDefaultAsync<(Guid CreatorId, Guid? ProductId)?>(new CommandDefinition(
            "select creator_id, product_id from lotteries where id = @lid::uuid", new { lid = lotteryId }, cancellationToken: ct));
        if (lot is null) throw new NotFoundException("Lottery not found");
        var (creatorId, productId) = lot.Value;
        if (creatorId == id) return new { found = false, reason = "host" };
        // The host cannot fund a ticket in their own lottery either, and finding that out here rather than
        // at the reserve keeps the buyer from picking a person before being told the whole path is closed.
        if (string.Equals(creatorId.ToString(), callerId, StringComparison.OrdinalIgnoreCase))
            return new { found = false, reason = "you_are_host" };

        // Marketplace P2 — the gift half of the country gate, answered HERE for the same reason every
        // other refusal above is: this endpoint's whole job is to say no at the search box rather than
        // let a buyer choose a face, pick a quantity and open a wallet dialog for a purchase
        // `reserve_lottery_tickets` was always going to refuse.
        //
        // 🎯 It is the RECIPIENT's country that decides, because only they can win — so this asks about
        // `id`, never about `callerId`. And it asks `product_ships_to()`, the one SQL statement of the
        // coverage rule: re-deriving it here would be a third copy, and the copy most likely to forget
        // that `ships_worldwide` DOMINATES a `ships_to` list that is deliberately never cleared.
        if (productId is not null)
        {
            var reaches = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
                "select product_ships_to(@pid::uuid, (select country from users where id = @uid::uuid))",
                new { pid = productId.Value, uid = id }, cancellationToken: ct));
            if (!reaches) return new { found = false, reason = "country_not_covered" };
        }

        return new
        {
            found = true,
            id = id.ToString(),
            username,
            display_name = displayName,
            avatar_url = avatarUrl,
        };
    }

    // POST /lottery/tickets/release — free reserved-but-unpaid tickets (the popup calls this on cancel/close so
    // an abandoned reservation doesn't hold a slot). Only the caller's still-'reserved', unattempted rows go.
    public async Task<object> ReleaseReservedTicketsAsync(string userId, IReadOnlyList<string> ticketIds, CancellationToken ct = default)
    {
        var ids = (ticketIds ?? []).Where(s => Guid.TryParse(s, out _)).Select(Guid.Parse).ToArray();
        if (ids.Length == 0) return new { released = 0 };
        await using var conn = await db.OpenAsync(ct);
        // Same owner-or-payer predicate as the pay step, and for the same reason: on a gift the closer of
        // the popup is the PAYER, so a `user_id = me` filter would have released nothing and quietly left
        // the abandoned reservation holding a slot (and inflating tickets_sold) until nothing freed it.
        var owned = (await conn.QueryAsync<Guid>(new CommandDefinition(
            "select id from lottery_tickets where id = any(@ids) and coalesce(purchased_by, user_id) = @uid::uuid and status = 'reserved' and payment_attempted_at is null",
            new { ids, uid = userId }, cancellationToken: ct))).ToArray();
        if (owned.Length == 0) return new { released = 0 };
        await conn.ExecuteAsync(new CommandDefinition(
            "select release_lottery_tickets(@ids)", new { ids = owned }, cancellationToken: ct));
        return new { released = owned.Length };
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

    /// <summary>
    /// Ownership gate for callers outside this service, with the same 403 semantics as publish/cancel.
    /// The CreatorGuard only proves the caller is <i>a</i> creator — it says nothing about <i>this</i>
    /// lottery — so any action that mutates someone's lottery needs this on top of it.
    /// </summary>
    public async Task AssertOwnsLotteryAsync(string creatorId, string lotteryId, CancellationToken ct = default)
        => await AssertOwnerAsync(creatorId, lotteryId, ct);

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
        if (config.Count != winnerCount)
            throw new BadRequestException($"winners_config must have exactly {winnerCount} entries");

        // Bound each entry on its own BEFORE anything below trusts it. The three checks that follow are all
        // about the shape of the set (how many, summing to 100, non-increasing) and none of them constrains a
        // single value, so [{1,200},{2,-100}] used to pass all three: it has 2 entries, sums to 100, and is
        // non-increasing because -100 < 200. Place 1 then wins 200% of a pool that only holds 100% — unpayable
        // forever, every admin retry failing, the pot stranded, and it looks exactly like an exit scam.
        //
        // Bound the RAW doubles, not the rounded ints: Place/Percent arrive as doubles, and the (int) cast
        // below destroys the evidence. Out-of-range SATURATES (1e18 and +Infinity both land on int.MaxValue,
        // -Infinity on int.MinValue) and NaN becomes 0 — each a number the caller never sent, and 0 is a
        // perfectly ordinary-looking place/percent. Checking after the cast would be checking the cast's
        // invention. (±Infinity is caught by the ordered comparisons; only NaN makes them all false, which is
        // why IsNaN is tested first and first.)
        foreach (var c in config)
        {
            if (c.Place is { } p && (double.IsNaN(p) || p < 1 || p > winnerCount))
                throw new BadRequestException($"Winner place must be between 1 and {winnerCount}");
            if (c.Percent is { } pct && (double.IsNaN(pct) || pct < 0 || pct > 100))
                throw new BadRequestException("Each winner percentage must be between 0 and 100");
        }

        var normalized = config.Select((c, i) => new
        {
            place = c.Place.HasValue ? (int)Math.Round(c.Place.Value, MidpointRounding.AwayFromZero) : i + 1,
            percent = c.Percent.HasValue ? (int)Math.Round(c.Percent.Value, MidpointRounding.AwayFromZero) : 0,
        }).ToList();

        // One entry per place. lottery_winners is unique(lottery_id, place) and the draw upserts with
        // `on conflict … do update`, so a duplicate place is not an error at draw time — it silently
        // overwrites the first winner's row. [{1,100},{1,0}] passes count, sum and monotonic alike.
        var dupePlace = normalized.GroupBy(c => c.place).FirstOrDefault(g => g.Count() > 1);
        if (dupePlace is not null)
            throw new BadRequestException($"winners_config has more than one entry for place {dupePlace.Key}");

        var totalPercent = normalized.Sum(c => c.percent);
        if (totalPercent != 100)
            throw new BadRequestException($"Winner percentages must sum to 100 (got {totalPercent})");

        // Prize % must be monotonic non-increasing by place: place 1 ≥ place 2 ≥ … ≥ place N (a better place
        // must never win less than a lower one). Check in place order so out-of-order input is still caught.
        var byPlace = normalized.OrderBy(c => c.place).ToList();
        for (var i = 1; i < byPlace.Count; i++)
            if (byPlace[i].percent > byPlace[i - 1].percent)
                throw new BadRequestException(
                    $"Prize percentages must not increase with place — place {byPlace[i].place} ({byPlace[i].percent}%) cannot exceed place {byPlace[i - 1].place} ({byPlace[i - 1].percent}%)");

        return JsonSerializer.Serialize(normalized);
    }

    // Map a reserve_lottery_tickets RAISE token to a friendly message.
    private static string MapReserveError(string message)
    {
        var m = message ?? "";
        if (m.Contains("LOTTERY_NOT_FOUND") || m.Contains("LOTTERY_NOT_ACTIVE")) return "Lottery not found or not active";
        if (m.Contains("SELF_GIFT")) return "That is your own account — choose \"For myself\" instead";
        if (m.Contains("RECIPIENT_IS_HOST")) return "They are hosting this lottery, so they cannot hold a ticket in it";
        if (m.Contains("CREATOR_CANNOT_GIFT")) return "You are hosting this lottery, so you cannot buy tickets in it for anyone";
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
        // Marketplace P2 — the country gate. Two tokens for the same reason OWN_LOTTERY and
        // RECIPIENT_IS_HOST are two: told the wrong one, a buyer goes and checks their own address for
        // nothing while the actual problem is where their FRIEND lives. The token carries the owner's
        // country ("COUNTRY_NOT_COVERED:IR"), or the literal NONE when they have not set one.
        //
        // A buyer should almost never see either of these: the detail page pre-checks coverage and the
        // recipient lookup answers `country_not_covered` before a name is even chosen. These are the
        // messages for the paths that skip the page — a direct API call, or a coverage that changed
        // between page load and purchase.
        // 🩸 RECIPIENT_ FIRST, and it is load-bearing: "COUNTRY_NOT_COVERED" is a SUBSTRING of
        // "RECIPIENT_COUNTRY_NOT_COVERED", so the other order would answer the self-purchase message to
        // every gift — telling a buyer their own country is the problem when it is not.
        if (m.Contains("RECIPIENT_COUNTRY_NOT_COVERED"))
            return $"This prize cannot be shipped to {CountryFromToken(m, "RECIPIENT_COUNTRY_NOT_COVERED:")} — the person you are buying for cannot receive it";
        if (m.Contains("COUNTRY_NOT_COVERED"))
            return $"This prize cannot be shipped to {CountryFromToken(m, "COUNTRY_NOT_COVERED:")}, so tickets are not available in your country";
        // legacy singular-reserve tokens (kept for safety; the batch function no longer raises these)
        if (m.Contains("ALREADY_OWNED")) return "You have already purchased a ticket for this lottery";
        if (m.Contains("PURCHASE_IN_PROGRESS")) return "A purchase for this lottery is already in progress — please wait a moment.";
        return "Could not reserve a ticket — please try again";
    }

    // The ISO country riding on a P2 gate token ("…_NOT_COVERED:IR"). Falls back to "your country" for
    // the sentinel NONE — a member with no country cannot reach a purchase (trg_users_require_country
    // plus the /onboarding hold), so that arm exists only so the sentence still reads if one ever does.
    //
    // 🩸 Take the WHOLE run of capitals and compare it to "NONE", never the first two characters: the
    // two-character prefix of NONE is "NO", which is Norway. Truncating first would have quietly told
    // every Norwegian buyer "your country" instead of naming it — a bug with no error, on a message
    // that only ever appears when somebody is already being refused.
    private static string CountryFromToken(string message, string token)
    {
        var i = message.IndexOf(token, StringComparison.Ordinal);
        if (i < 0) return "your country";
        var run = new string(message[(i + token.Length)..].TakeWhile(char.IsAsciiLetterUpper).ToArray());
        return run.Length == 2 ? run : "your country";
    }
}
