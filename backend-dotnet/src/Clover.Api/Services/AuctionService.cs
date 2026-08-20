using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The auction hold engine's .NET half. Marketplace A1, given its HTTP face by A2.
///
/// <para><b>Thin on purpose.</b> Every decision that touches money lives in SQL — <c>claim_auction_bid</c>,
/// <c>retract_bid</c>, <c>auction_close_due</c> — because that is where the row locks are, and a
/// decision made outside the lock it depends on is a decision made on stale facts. This class reads
/// chain balances (a network call, deliberately outside the transaction), calls the function, and
/// turns its answer into notifications. It computes nothing.</para>
///
/// <para><b>A1 shipped this with no caller for <see cref="PlaceBidAsync"/> and said so</b> — the same
/// call M3 made shipping its sweeper before P1: the engine and its clock go in first, so the surface
/// built on top has something already proven underneath it. <b>A2 is that surface.</b>
/// <see cref="BidAsync"/> and <see cref="RetractForUserAsync"/> are what <c>AuctionsController</c>
/// calls; they do the switch, the wallet lookup and the chain read, and only then hand the decision to
/// the locked SQL underneath.</para>
///
/// <para><b>🩸 The order inside <see cref="BidAsync"/> is the load-bearing part.</b> Switch, wallet,
/// balance — all of it before <see cref="PlaceBidAsync"/> opens the auction's row lock. An auction's
/// final seconds are when every bidder in the world contends for that one row, and a lock held across
/// an HTTP hop to the wallet service is how that becomes a stall instead of an auction.</para>
/// </summary>
public sealed class AuctionService(Db db, WalletServiceClient wallet, ILogger<AuctionService> log)
{
    /// <summary>
    /// Notify one member. Routed through <c>fulfilment_notify()</c> — the SECURITY DEFINER function
    /// M3 already uses — rather than a second INSERT into <c>notifications</c> from C#. One door: the
    /// enum cast, the column list and the grant posture live in one place, and a label added to
    /// <c>notification_type</c> works everywhere the moment it exists.
    ///
    /// Always best-effort. A notification that throws must never fail the money decision that
    /// preceded it: by the time this runs, the hold has already been released or taken.
    /// </summary>
    private async Task NotifyAsync(NpgsqlConnection conn, Guid user, string type, string title, string body,
                                   object data, CancellationToken ct)
    {
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "select public.fulfilment_notify(@u::uuid, @t, @ti, @b, @d::jsonb)",
                new { u = user, t = type, ti = title, b = body,
                      d = System.Text.Json.JsonSerializer.Serialize(data) },
                cancellationToken: ct));
        }
        catch (Exception e)
        {
            log.LogWarning(e, "Auction notification ({Type}) to {User} failed — the money decision stands", type, user);
        }
    }

    /// <summary>What <c>claim_auction_bid</c> answers. `outcome` is a token, never a sentence.</summary>
    public sealed record BidResult(string Outcome, Guid? BidId, long BidSun, long AvailableSun, Guid? OutbidUser)
    {
        public bool Ok => Outcome == "ok";
    }

    private sealed record CloseRow(Guid ResAuctionId, string ResVerdict, Guid? ResWinner, long ResAmountSun);

    /// <summary>
    /// Place or raise a bid.
    ///
    /// <para>🩸 <paramref name="chainBalanceSun"/> is read by the CALLER, outside any transaction, and
    /// passed in — the <c>claim_game_stakes</c> shape. Reading a chain balance is a network round trip;
    /// doing it inside the auction's row lock would hold that lock for the length of an RPC, and an
    /// auction ending is precisely when every bidder in the world is contending for it.</para>
    ///
    /// <para><paramref name="maxSun"/> is what the bidder AUTHORISES, not what the board will show.
    /// The hold covers the authorisation, because that is what the platform may be asked to capture.</para>
    /// </summary>
    public async Task<BidResult> PlaceBidAsync(
        Guid auctionId, Guid bidderId, long maxSun, long chainBalanceSun, long feeBufferSun = 0,
        CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        // Aliased column by column. 🩸 An unaliased snake_case column arrives as a silent 0 or null
        // through Dapper, and this is a money path — the trap `dapper-record-datetimeoffset-trap`
        // exists for. `outbid_user` becoming null would mean the outbid bidder is never told.
        var r = await conn.QuerySingleAsync<BidResult>(new CommandDefinition(
            """
            select outcome as Outcome, bid_id as BidId, bid_sun as BidSun,
                   available_sun as AvailableSun, outbid_user as OutbidUser
              from public.claim_auction_bid(@aid::uuid, @uid::uuid, @max, @chain, @fee)
            """,
            new { aid = auctionId, uid = bidderId, max = maxSun, chain = chainBalanceSun, fee = feeBufferSun },
            cancellationToken: ct));

        // The notification is sent AFTER the transaction that released their hold has committed — the
        // Dapper call above is its own transaction. Telling somebody their coin is free while the
        // release could still roll back is how a member checks a balance that has not moved yet.
        if (r.Ok && r.OutbidUser is { } outbid)
        {
            await NotifyAsync(conn, outbid, "auction_outbid",
                "You have been outbid",
                "Someone has bid higher. The coin you had reserved is free again.",
                new { auction_id = auctionId }, ct);
        }

        return r;
    }

    /// <summary>Withdraw a live bid. Refused inside the anti-snipe window — see <c>retract_bid</c>.</summary>
    public async Task<string> RetractAsync(Guid auctionId, Guid bidderId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            "select outcome from public.retract_bid(@aid::uuid, @uid::uuid)",
            new { aid = auctionId, uid = bidderId }, cancellationToken: ct)) ?? "unknown";
    }

    /// <summary>
    /// Close every auction whose clock has run out, and tell the people it happened to.
    ///
    /// <para>🩸 A SOLD auction keeps its winner's hold. It is released only when A4's capture confirms
    /// on-chain — the loser-side asymmetry <c>GameEscrowService</c> already uses, and the reason a
    /// winner cannot empty their wallet between the last bid and the transfer.</para>
    /// </summary>
    public async Task<object> CloseDueAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var rows = (await conn.QueryAsync<CloseRow>(new CommandDefinition(
            """
            select res_auction_id as ResAuctionId, res_verdict as ResVerdict,
                   res_winner as ResWinner, res_amount_sun as ResAmountSun
              from public.auction_close_due()
            """, cancellationToken: ct))).AsList();

        if (rows.Count == 0) return new { closed = 0 };

        foreach (var row in rows)
        {
            log.LogInformation("Auction {Auction}: {Verdict} (winner {Winner}, {Amount} sun)",
                row.ResAuctionId, row.ResVerdict, row.ResWinner, row.ResAmountSun);

            if (row.ResVerdict == "sold" && row.ResWinner is { } winner)
            {
                await NotifyAsync(conn, winner, "auction_won",
                    "You won the auction",
                    "The item is yours. We will ask the seller to ship it once payment settles.",
                    new { auction_id = row.ResAuctionId, amount_sun = row.ResAmountSun }, ct);
            }
            else if (row.ResVerdict == "unsold_reserve_not_met" && row.ResWinner is { } topBidder)
            {
                // Their money is already back — `auction_close_due` released every hold before this
                // line ran. Saying so is the point: a bidder who was top of the board and got nothing
                // will otherwise go looking for their coin.
                await NotifyAsync(conn, topBidder, "auction_ended",
                    "The reserve was not met",
                    "This auction ended below its reserve price, so it did not sell. Everything you had reserved is free again.",
                    new { auction_id = row.ResAuctionId }, ct);
            }
        }

        return new { closed = rows.Count, sold = rows.Count(r => r.ResVerdict == "sold") };
    }

    /* ═══════════════════════════ A2 — the HTTP-facing half ═══════════════════════════ */

    /// <summary>
    /// Is the auction surface open to this caller? Marketplace A2.
    ///
    /// <para><b>Fail-closed, and asked FIRST.</b> Rule 5 of this initiative: a FEATURE gets a switch,
    /// an OBLIGATION must not. Bidding and retracting are features, so both go through here and both
    /// answer <b>404 while dark</b> — not 403, and not 401. A dark endpoint must be indistinguishable
    /// from one that does not exist, and a 401 on an unauthenticated probe would confirm the path is
    /// real. Note the deliberate asymmetry with <see cref="CloseDueAsync"/>, which reads no switch at
    /// all: closing an auction somebody has already bid on is owed, and an operator toggling a flag
    /// must not be able to strand a reserved coin.</para>
    ///
    /// <para><b>Admins bypass it</b> — the same shape <c>TournamentService</c> uses. It is what makes a
    /// dark surface testable on production before it is opened, which is the whole point of shipping
    /// one dark. A missing key, a malformed value or a database that will not answer all resolve to
    /// CLOSED.</para>
    ///
    /// <para>🩸 <b>This is why the write routes carry <c>[AllowAnonymous]</c> and resolve their caller
    /// by hand.</b> The API's <c>FallbackPolicy</c> requires an authenticated user and runs in
    /// middleware, before any action code. Left to it, a dark route would be answered by SESSION
    /// rather than by SWITCH — 401 to a stranger, 404 to a member — so "is this feature on" would be
    /// readable off the difference. Asked here first, dark is <b>404 to everybody</b>, and 401 keeps
    /// its real meaning: the surface is open and the caller is not signed in. See
    /// <c>AuctionsController</c> for what this does and does not buy.</para>
    /// </summary>
    private static async Task AssertSurfaceOpenAsync(NpgsqlConnection conn, string? userId, CancellationToken ct)
    {
        var open = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            """
            select coalesce((select u.role::text = 'admin' from public.users u where u.id = @uid::uuid), false)
                or coalesce(((select s.value from public.platform_settings s
                               where s.key = 'marketplace_settings') ->> 'auctions_enabled')::boolean, false)
            """,
            new { uid = userId }, cancellationToken: ct));

        if (!open) throw new NotFoundException();
    }

    /// <summary>What the bid path needs to know before it may take a lock. Aliased column by column.</summary>
    private sealed class BidContext
    {
        public string Network { get; init; } = "";
        public string Status { get; init; } = "";
        public string? Address { get; init; }

        /// <summary>
        /// Marketplace A5. The auction's SNAPSHOTTED commission, read here so
        /// <see cref="BuyNowAsync"/> can compute this auction's own settlement floor before it takes
        /// the row lock. 🩸 The snapshot, never <c>fee_settings</c>: an older listing may carry a
        /// percentage today's console has never shown, and the floor is a function of it.
        /// </summary>
        public int Commission { get; init; }
    }

    /// <summary>
    /// The auction's network, and this member's wallet on it.
    ///
    /// <para>🩸 The AUCTION's network, never the platform's currently-active one. An auction is a
    /// snapshot of the terms it was listed under — the same reason its commission and its anti-snipe
    /// window are snapshots — so the wallet backing a bid has to be the bidder's wallet on THAT chain.
    /// Reading <c>active_network_dbvalue()</c> here would mean an operator switching networks silently
    /// re-pointed every live auction's holds at a different chain.</para>
    /// </summary>
    private static async Task<BidContext> LoadBidContextAsync(
        NpgsqlConnection conn, Guid auctionId, Guid bidderId, CancellationToken ct)
        => await conn.QuerySingleOrDefaultAsync<BidContext>(new CommandDefinition(
            """
            select a.network::text     as Network,
                   a.status            as Status,
                   a.commission_percent as Commission,
                   w.deposit_address   as Address
              from public.auctions a
              left join public.wallets w on w.user_id = @uid::uuid
                                        and w.network = a.network::text
                                        and w.is_active
             where a.id = @aid::uuid
            """,
            new { aid = auctionId, uid = bidderId }, cancellationToken: ct))
           ?? throw new NotFoundException();

    /// <summary>
    /// 🩸 STRICT. A wallet service that cannot answer must not read as a zero balance: that would turn
    /// an outage into "you cannot afford this", which is a lie about somebody's own money — and on an
    /// auction ending in ninety seconds it is a lie they have no time to disprove.
    /// </summary>
    private async Task<long> ReadChainSunAsync(string address, string network, CancellationToken ct)
    {
        var balance = await wallet.GetTreasuryBalanceStrictAsync(address, network, ct);
        return (long)Math.Round(balance.Trx * 1_000_000d, MidpointRounding.ToZero);
    }

    /// <summary>
    /// Place or raise a bid, from an HTTP caller. Marketplace A2 — this is the method the route calls.
    ///
    /// <para>Everything expensive happens BEFORE <see cref="PlaceBidAsync"/> takes the auction's row
    /// lock: the switch, the wallet lookup and the chain balance read, which is an HTTP hop to the Go
    /// wallet service. That ordering is the whole reason <see cref="PlaceBidAsync"/> takes the balance
    /// as a parameter instead of reading it — and an auction's final seconds, when every bidder in the
    /// world is contending for one row, is exactly when a lock held across a network call would
    /// hurt.</para>
    ///
    /// <para><b>The balance read is STRICT.</b> A wallet service that cannot answer must not read as a
    /// zero balance: that would turn an outage into "you cannot afford this", which is a lie about the
    /// bidder's own money — and on an auction ending in ninety seconds it is a lie they have no time to
    /// disprove. <c>GetTreasuryBalanceStrictAsync</c> throws instead.</para>
    ///
    /// <para>🩸 <paramref name="maxSun"/> is what the bidder AUTHORISES. The hold covers it, not the
    /// board price. The UI has to say so; this method simply passes it through.</para>
    /// </summary>
    public async Task<BidResult> BidAsync(Guid auctionId, string? userId, long maxSun, CancellationToken ct = default)
    {
        // 🩸🩸 A6: THE CONNECTION IS GIVEN BACK BEFORE THE CHAIN READ, AND THAT BRACE IS THE FIX.
        //
        // A2 was careful that no auction ROW LOCK is held across the wallet-service hop, and that is
        // still true — the lock is taken inside `PlaceBidAsync`, on its own connection. But holding
        // no lock is not the same as holding nothing: this method used to keep a POOLED CONNECTION
        // open across `ReadChainSunAsync` and then call `PlaceBidAsync`, which opens a SECOND one
        // while the first was still in scope. Two connections per bid, at peak, out of a pool of
        // ten (`Maximum Pool Size=10`, production) — so FIVE concurrent bidders exhausted it and the
        // sixth blocked for up to the 15 s connection timeout.
        //
        // 🎯 That is precisely the failure §3l.1 says this ordering exists to prevent — "a stall
        // caused by the wallet service" — arriving through the pool instead of through the lock. An
        // auction's last minutes are when every bidder in the world is on this path at once, so the
        // scarce resource has to be released before the slow call, not merely un-locked.
        Guid bidder;
        BidContext ctx;
        await using (var conn = await db.OpenAsync(ct))
        {
            // Switch, THEN session. Reversing these two lines is the whole leak — see AssertSurfaceOpenAsync.
            await AssertSurfaceOpenAsync(conn, userId, ct);
            bidder = RequireUser(userId);

            if (maxSun <= 0) throw new BadRequestException("A bid has to be an amount.");

            ctx = await LoadBidContextAsync(conn, auctionId, bidder, ct);
        }

        if (ctx.Address is null)
            throw new BadRequestException("You need a wallet on this network before you can bid.");

        // Holding NOTHING across this hop — no lock, and now no pooled connection either.
        var chainSun = await ReadChainSunAsync(ctx.Address, ctx.Network, ct);

        // The same reserve every other spend path withholds. A bidder whose whole wallet is authorised
        // down to the last sun cannot pay the burn on the capture that follows — so it is required up
        // front, exactly as a staked match requires it of both players.
        var feeBuffer = ChainGas.For(ctx.Network).NativeFeeReserveSmallest;

        return await PlaceBidAsync(auctionId, bidder, maxSun, chainSun, feeBuffer, ct);
    }

    /// <summary>What a bidder may authorise here, right now. Marketplace A2.</summary>
    public sealed record Affordability(
        long AvailableSun, long HoldSun, long ChainSun, long FeeBufferSun, string Network);

    /// <summary>
    /// How much of this member's wallet is theirs to authorise against this auction.
    ///
    /// <para><b>A separate call on purpose, and deliberately NOT part of the board.</b> It reads the
    /// chain over HTTP, and the board is polled every few seconds by every spectator on the page —
    /// folding this into it would put a wallet-service round trip on the hot path of a surface whose
    /// whole job is to show a number ticking down. The bid box asks once when it opens, and again
    /// after a bid lands.</para>
    ///
    /// <para>🩸 It ADDS BACK this bidder's own live hold, exactly as <c>claim_auction_bid</c> does.
    /// They are REPLACING that hold, not stacking a second one on top of it. Without this, a serious
    /// bidder who has already authorised most of their wallet would be shown a figure saying they
    /// cannot raise their own bid — which is the most common thing a serious bidder does.</para>
    ///
    /// <para>Advisory, like every pre-check on this platform: the decision is <c>claim_auction_bid</c>
    /// under the row lock, and its <c>insufficient</c> answer carries the authoritative figure. This
    /// exists so a bidder is told before they commit rather than refused after.</para>
    /// </summary>
    public async Task<Affordability> AffordabilityAsync(Guid auctionId, string? userId, CancellationToken ct = default)
    {
        // 🩸 A6, and this route matters most for it: it calls the wallet service over HTTP on EVERY
        // request, so a connection held across that hop is a pool slot rented for the length of
        // somebody else's network. Same shape as `BidAsync` — hand the connection back, make the
        // slow call holding nothing, then take a fresh one for the arithmetic. Cheap here because
        // nothing spans the two: every Dapper call below is its own transaction either way.
        Guid uid;
        BidContext ctx;
        await using (var c0 = await db.OpenAsync(ct))
        {
            await AssertSurfaceOpenAsync(c0, userId, ct);
            uid = RequireUser(userId);
            ctx = await LoadBidContextAsync(c0, auctionId, uid, ct);
        }

        if (ctx.Address is null)
            throw new BadRequestException("You need a wallet on this network before you can bid.");

        var chainSun = await ReadChainSunAsync(ctx.Address, ctx.Network, ct);

        await using var conn = await db.OpenAsync(ct);
        var parts = await SpendableBalance.PartsAsync(conn, uid.ToString(), ctx.Network, chainSun, ct);
        var feeBuffer = ChainGas.For(ctx.Network).NativeFeeReserveSmallest;

        var ownHold = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            """
            select coalesce(sum(l.amount_sun), 0)::bigint
              from public.auction_ledger l
             where l.auction_id = @aid::uuid and l.user_id = @uid::uuid
               and l.kind = 'bid_hold' and l.released_at is null
            """,
            new { aid = auctionId, uid }, cancellationToken: ct));

        return new Affordability(
            AvailableSun: Math.Max(parts.Available - feeBuffer + ownHold, 0),
            HoldSun: ownHold,
            ChainSun: chainSun,
            FeeBufferSun: feeBuffer,
            Network: ctx.Network);
    }

    /// <summary>Withdraw a live bid, from an HTTP caller. The switch, then <see cref="RetractAsync"/>.</summary>
    public async Task<string> RetractForUserAsync(Guid auctionId, string? userId, CancellationToken ct = default)
    {
        Guid bidder;
        await using (var conn = await db.OpenAsync(ct))
        {
            await AssertSurfaceOpenAsync(conn, userId, ct);
            bidder = RequireUser(userId);
        }
        return await RetractAsync(auctionId, bidder, ct);
    }

    /* ═══════════════════════════ A4 — answering a second-chance offer ═══════════════════════════ */

    /// <summary>What a second-chance answer comes back as. `Outcome` is a token, never a sentence.</summary>
    public sealed record SecondChanceResult(string Outcome, long AmountSun, long AvailableSun);

    /// <summary>
    /// Accept or decline the item after the auction's winner could not pay. Marketplace A4.
    ///
    /// <para><b>🩸 Accepting is a MONEY action, and that is the whole difference between this and every
    /// other second-chance system.</b> A1 established that only the TOP bidder ever holds funds, so
    /// this member's coin was never reserved — they were outbid and got it back the same second. The
    /// offer is therefore a request for money they are free to have spent in the meantime, and the
    /// balance question is asked here for the first time. It may well be no.</para>
    ///
    /// <para>The ordering is <see cref="BidAsync"/>'s, for <see cref="BidAsync"/>'s reason: switch,
    /// session, wallet, chain balance — every expensive thing — BEFORE
    /// <c>auction_second_chance_respond</c> takes the auction's row lock. The chain read is an HTTP
    /// hop to the Go wallet service and holding a row lock across it is how a lock becomes a stall.</para>
    ///
    /// <para><b>The balance read is STRICT</b>, and here that matters more than it does on a bid: a
    /// wallet service that cannot answer must not read as zero, because "you cannot afford this" would
    /// consume nothing but would send somebody away from an offer that expires.</para>
    ///
    /// <para>A DECLINE deliberately does not read a balance at all. Saying no costs nothing and must
    /// not be blocked by a wallet service having a bad minute.</para>
    /// </summary>
    public async Task<SecondChanceResult> RespondToSecondChanceAsync(
        Guid auctionId, string? userId, bool? accept, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        // Switch, THEN session — the ordering that makes a dark route 404 for everybody.
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var user = RequireUser(userId);

        // 🩸 A6: `bool?` so the ROUTE's body can be nullable — model binding runs ahead of every line
        // here, so a required body answered 400 on a dark surface while a well-formed one answered
        // 404. Refused HERE instead, which is after the switch has spoken. And refused rather than
        // defaulted: silently reading a missing answer as "declined" would throw away somebody's
        // claim on an item because a request lost its body.
        if (accept is null)
            throw new BadRequestException("Say whether you are taking the item.");

        long chainSun = 0, feeBuffer = 0;
        if (accept.Value)
        {
            var ctx = await LoadBidContextAsync(conn, auctionId, user, ct);
            if (ctx.Address is null)
                throw new BadRequestException("You need a wallet on this network before you can take the item.");

            chainSun = await ReadChainSunAsync(ctx.Address, ctx.Network, ct);
            // The same reserve every other spend path withholds: the wallet has to be able to pay the
            // burn on the capture that follows, exactly as it would have on a bid.
            feeBuffer = ChainGas.For(ctx.Network).NativeFeeReserveSmallest;
        }

        var row = await conn.QuerySingleAsync<SecondChanceResult>(new CommandDefinition(
            """
            select res_outcome as Outcome, res_amount_sun as AmountSun, res_available_sun as AvailableSun
              from public.auction_second_chance_respond(@aid::uuid, @uid::uuid, @accept, @chain, @fee, 180)
            """,
            new { aid = auctionId, uid = user, accept = accept.Value, chain = chainSun, fee = feeBuffer },
            cancellationToken: ct));

        log.LogInformation("Auction {Auction}: second chance answered by {User} — {Outcome}",
            auctionId, user, row.Outcome);
        return row;
    }

    /* ═══════════════════════════ A5 — Buy-It-Now ═══════════════════════════ */

    /// <summary>What <c>auction_buy_now</c> answered. `Outcome` is a token, never a sentence.</summary>
    public sealed record BuyNowResult(string Outcome, long AmountSun, long AvailableSun, Guid? OutbidUser)
    {
        public bool Ok => Outcome == "ok";
    }

    /// <summary>
    /// Buy the item outright, ending the auction now. Marketplace A5.
    ///
    /// <para><b>🩸 A Buy-It-Now is a CAPTURE, not a bid, and this method deliberately contains no money
    /// code.</b> The tempting shape is "a bid that happens to equal the asking price", routed through
    /// <see cref="PlaceBidAsync"/>. It is the wrong one: a bid reserves money and waits for a clock,
    /// while a Buy-It-Now ends the auction and owes payment immediately — so routing it through the
    /// bidding path would create a SECOND way to close an auction, and closing is where every
    /// invariant in A1 and A4 lives.</para>
    ///
    /// <para>Instead <c>auction_buy_now()</c> is <c>auction_second_chance_respond</c>'s accept arm
    /// generalised: it takes a hold, marks a bid <c>won</c>, sets <c>settling</c> and STOPS. A4's
    /// <see cref="AuctionSettlementService"/> collects on the next ten-second tick, because its one
    /// condition is "a capture is owed while the claimant's own bid still says <c>won</c>". Every A4
    /// guarantee — the claim column, the three-outcome discipline, the escrow born <c>held</c>,
    /// <c>fulfilment_open()</c>, the second-chance cascade — is inherited unchanged.</para>
    ///
    /// <para>The ordering is <see cref="BidAsync"/>'s, for <see cref="BidAsync"/>'s reason: switch,
    /// session, wallet, chain balance — every expensive thing — BEFORE the row lock. The balance read
    /// is STRICT: a wallet service that cannot answer must not read as zero, because "you cannot
    /// afford this" is a lie about somebody's own money.</para>
    ///
    /// <para>🧮 <b>The settlement floor is computed HERE and passed in.</b> It is a C# calculation over
    /// the auction's own snapshotted commission (<c>commission_percent</c>, loaded by
    /// <see cref="LoadBidContextAsync"/>), and SQL cannot call it. An item bought instantly for two
    /// TRX produces an escrow whose 10% commission leg can never clear its network fee reserve — an
    /// escrow that can never be closed, with a buyer's coin inside it.</para>
    /// </summary>
    public async Task<BuyNowResult> BuyNowAsync(Guid auctionId, string? userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        // Switch, THEN session — the ordering that makes a dark route 404 for everybody.
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var buyer = RequireUser(userId);

        var ctx = await LoadBidContextAsync(conn, auctionId, buyer, ct);
        if (ctx.Address is null)
            throw new BadRequestException("You need a wallet on this network before you can buy this.");

        var chainSun = await ReadChainSunAsync(ctx.Address, ctx.Network, ct);
        var feeBuffer = ChainGas.For(ctx.Network).NativeFeeReserveSmallest;
        var floorSun = AuctionSettlementService.MinimumHammerSun(ctx.Network, ctx.Commission);

        // 🩸 Aliased column by column. An unaliased snake_case column arrives as a silent 0 or null
        // through Dapper, and this is a money path — `outbid_user` reading null would mean the person
        // whose coin was just freed is never told.
        var r = await conn.QuerySingleAsync<BuyNowResult>(new CommandDefinition(
            """
            select res_outcome as Outcome, res_amount_sun as AmountSun,
                   res_available_sun as AvailableSun, res_outbid_user as OutbidUser
              from public.auction_buy_now(@aid::uuid, @uid::uuid, @chain, @fee, @floor, 180)
            """,
            new { aid = auctionId, uid = buyer, chain = chainSun, fee = feeBuffer, floor = floorSun },
            cancellationToken: ct));

        // Sent after the transaction that released their hold has committed — the Dapper call above is
        // its own transaction. Telling somebody their coin is free while the release could still roll
        // back is how a member checks a balance that has not moved yet.
        if (r.Ok && r.OutbidUser is { } outbid)
        {
            await NotifyAsync(conn, outbid, "auction_outbid",
                "The item was bought outright",
                "Someone took the seller's Buy-It-Now price, so the auction has ended. The coin you had "
                + "reserved is free again.",
                new { auction_id = auctionId }, ct);
        }

        log.LogInformation("Auction {Auction}: buy-it-now by {User} — {Outcome}", auctionId, buyer, r.Outcome);
        return r;
    }

    /* ═══════════════════════════ A5 — public Q&A ═══════════════════════════ */

    /// <summary>What a Q&amp;A write answered. A token, never a sentence.</summary>
    public sealed record QuestionResult(string Outcome, Guid? QuestionId);

    /// <summary>
    /// Ask the seller about a listing. Marketplace A5.
    ///
    /// <para><b>🩸 Moderated by the EXISTING rails, not by a second copy of them.</b>
    /// <see cref="CommentModeration"/> reads <c>platform_settings.comment_moderation</c> — the same row
    /// an operator edits in the admin panel, the same rules the lottery comment path enforces — and it
    /// is a literal port of <c>lib/admin/comment-moderation.ts</c>. A second answer to "what may a
    /// stranger post" would be a second thing to keep in step, and the first one to go stale.</para>
    ///
    /// <para><b>🩸 The question is PRIVATE until the seller answers it.</b> That is the product
    /// decision, and it does three jobs: the seller controls what appears on their listing, an
    /// unanswered question cannot publish anything on somebody else's page, and spam nobody answers is
    /// seen by nobody. The asker is never named to anybody but an operator — see
    /// <see cref="AuctionBoardService"/> for why naming them would undo A2's bidder anonymity.</para>
    /// </summary>
    public async Task<QuestionResult> AskQuestionAsync(
        Guid auctionId, string? userId, string body, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var asker = RequireUser(userId);

        var text = (body ?? "").Trim();
        if (text.Length == 0) throw new BadRequestException("Write your question first.");
        if (text.Length > 500) throw new BadRequestException("A question can be at most 500 characters.");

        var rules = await ModerationRulesAsync(conn, ct);
        if (CommentModeration.FindFirstViolation(text, rules) is { } v)
            throw new BadRequestException(CommentModeration.UserFriendlyMessage(v.Kind));

        return await conn.QuerySingleAsync<QuestionResult>(new CommandDefinition(
            """
            select res_outcome as Outcome, res_question_id as QuestionId
              from public.auction_question_ask(@aid::uuid, @uid::uuid, @body)
            """,
            new { aid = auctionId, uid = asker, body = text }, cancellationToken: ct));
    }

    /// <summary>
    /// The seller answers — and THAT is what publishes the question and the answer, as a pair.
    /// Marketplace A5. Moderated by the same rails as the question: a seller's answer is public text
    /// on an indexed page exactly as the question is.
    /// </summary>
    public async Task<string> AnswerQuestionAsync(
        Guid questionId, string? userId, string body, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var seller = RequireUser(userId);

        var text = (body ?? "").Trim();
        if (text.Length == 0) throw new BadRequestException("Write your answer first.");
        if (text.Length > 1000) throw new BadRequestException("An answer can be at most 1000 characters.");

        var rules = await ModerationRulesAsync(conn, ct);
        if (CommentModeration.FindFirstViolation(text, rules) is { } v)
            throw new BadRequestException(CommentModeration.UserFriendlyMessage(v.Kind));

        return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            "select public.auction_question_answer(@qid::uuid, @uid::uuid, @body)",
            new { qid = questionId, uid = seller, body = text }, cancellationToken: ct)) ?? "unknown";
    }

    /// <summary>The seller declines to answer. The question stays private for ever. Marketplace A5.</summary>
    public async Task<string> DismissQuestionAsync(Guid questionId, string? userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var seller = RequireUser(userId);

        return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            "select public.auction_question_dismiss(@qid::uuid, @uid::uuid)",
            new { qid = questionId, uid = seller }, cancellationToken: ct)) ?? "unknown";
    }

    /// <summary>
    /// The operator's configured comment rules, read fresh.
    ///
    /// <para>Deliberately NOT cached the way <c>CommentService</c> caches them for sixty seconds. A
    /// question is written once in a while, not once a second, so the read costs nothing worth saving —
    /// and an operator who has just added a blocked word should see it take effect on the next
    /// question rather than on the next minute.</para>
    /// </summary>
    private static async Task<CommentModeration.ModerationRules> ModerationRulesAsync(
        NpgsqlConnection conn, CancellationToken ct)
        => CommentModeration.NormalizeRules(await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
               "select value from public.platform_settings where key = 'comment_moderation'",
               cancellationToken: ct)));

    /* ═══════════════════════════ A5 — saved searches ═══════════════════════════ */

    /// <summary>What a member saved. The query as PARTS, never as a URL — see the migration.</summary>
    public sealed record SavedSearch(Guid Id, string Label, string? Q, string? CategorySlug, string Sort,
                                     DateTimeOffset CreatedAt);

    /// <summary>At most this many per member. A bookmark list, not a storage product.</summary>
    private const int MaxSavedSearches = 20;

    /// <summary>This member's saved searches, newest first. Marketplace A5.</summary>
    public async Task<IReadOnlyList<SavedSearch>> ListSavedSearchesAsync(string? userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var uid = RequireUser(userId);

        return (await conn.QueryAsync<SavedSearch>(new CommandDefinition(
            """
            select s.id as Id, s.label as Label, s.q as Q, s.category_slug as CategorySlug,
                   s.sort as Sort, s.created_at as CreatedAt
              from public.auction_saved_searches s
             where s.user_id = @uid::uuid
             order by s.created_at desc
            """, new { uid }, cancellationToken: ct))).AsList();
    }

    /// <summary>
    /// Save a search. Marketplace A5.
    ///
    /// <para>Idempotent by the QUERY, not by the label: <c>auction_saved_searches_one_per_query</c> is
    /// UNIQUE over the normalised parts, so pressing "save" twice on the same list updates the label
    /// rather than growing a second identical row. The empty string is normalised to NULL before it
    /// reaches the index, so a saved "" and a saved NULL cannot become two rows that render the
    /// same.</para>
    ///
    /// <para>🩸 <paramref name="sort"/> is resolved against a closed set here as well as in the CHECK.
    /// It arrives from a client, and an unrecognised value becomes the default rather than a 400 — the
    /// same posture the list endpoint takes, for the same reason.</para>
    /// </summary>
    public async Task<Guid> SaveSearchAsync(
        string? userId, string label, string? q, string? categorySlug, string? sort, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var uid = RequireUser(userId);

        var name = (label ?? "").Trim();
        if (name.Length == 0) throw new BadRequestException("Give the search a name.");
        if (name.Length > 80) name = name[..80];

        var query = string.IsNullOrWhiteSpace(q) ? null : q.Trim();
        if (query is { Length: > 120 }) query = query[..120];
        var cat = string.IsNullOrWhiteSpace(categorySlug) ? null : categorySlug.Trim();

        var order = sort?.Trim().ToLowerInvariant() switch
        {
            "new" or "newest" => "new",
            "price" or "price_low" => "price",
            "price_high" => "price_high",
            _ => "ending",
        };

        var count = await conn.ExecuteScalarAsync<int>(new CommandDefinition(
            "select count(*)::int from public.auction_saved_searches where user_id = @uid::uuid",
            new { uid }, cancellationToken: ct));
        // Checked BEFORE the upsert, and the upsert's ON CONFLICT means re-saving an existing search
        // at the cap still works — a member at twenty searches can still rename one.
        if (count >= MaxSavedSearches && !await SearchExistsAsync(conn, uid, query, cat, order, ct))
            throw new ConflictException($"You can keep at most {MaxSavedSearches} saved searches. Delete one first.");

        return await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
            """
            insert into public.auction_saved_searches (user_id, label, q, category_slug, sort)
            values (@uid::uuid, @label, @q, @cat, @sort)
            on conflict (user_id, coalesce(q, ''), coalesce(category_slug, ''), sort)
              do update set label = excluded.label
            returning id
            """,
            new { uid, label = name, q = query, cat, sort = order }, cancellationToken: ct));
    }

    private static async Task<bool> SearchExistsAsync(
        NpgsqlConnection conn, Guid uid, string? q, string? cat, string sort, CancellationToken ct)
        => await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            """
            select exists (
              select 1 from public.auction_saved_searches s
               where s.user_id = @uid::uuid
                 and coalesce(s.q, '') = coalesce(@q, '')
                 and coalesce(s.category_slug, '') = coalesce(@cat, '')
                 and s.sort = @sort)
            """, new { uid, q, cat, sort }, cancellationToken: ct));

    /// <summary>Forget a saved search. Scoped to its owner, so an id from somewhere else deletes nothing.</summary>
    public async Task DeleteSavedSearchAsync(Guid id, string? userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var uid = RequireUser(userId);

        var n = await conn.ExecuteAsync(new CommandDefinition(
            "delete from public.auction_saved_searches where id = @id::uuid and user_id = @uid::uuid",
            new { id, uid }, cancellationToken: ct));
        if (n == 0) throw new NotFoundException();
    }

    /// <summary>
    /// The caller's own id, or 401 — asked only AFTER the surface has been found open, so that a dark
    /// route cannot be told apart from one that does not exist. A malformed claim is refused as 400
    /// rather than allowed to become a cast error inside a money function, the call
    /// <c>GameMatchService</c> makes for the same reason.
    /// </summary>
    private static Guid RequireUser(string? userId)
    {
        if (string.IsNullOrWhiteSpace(userId)) throw new UnauthorizedException();
        return Guid.TryParse(userId, out var id) ? id : throw new BadRequestException("Not a valid account id.");
    }

    /* ═══════════════════════════ A3 — listing an auction ═══════════════════════════ */

    /// <summary>What a seller sends to open an auction. Every amount is in sun.</summary>
    public sealed record CreateAuctionInput(
        Guid ProductId,
        long StartPriceSun,
        long? ReservePriceSun,
        long BidIncrementSun,
        int DurationHours,
        DateTimeOffset? StartsAt,
        /// <summary>Marketplace A5. NULL = no instant purchase, which is the default and the norm.</summary>
        long? BuyNowPriceSun = null);

    /// <summary>The terms an auction is SNAPSHOTTED with. Read once, at creation, and never again.</summary>
    private sealed class AuctionTerms
    {
        public int CommissionPercent { get; init; }
        public int AntiSnipeSeconds { get; init; }
        public int MaxDays { get; init; }
        public string Network { get; init; } = "";
    }

    /// <summary>
    /// Open an auction over a product this seller already owns. Marketplace A3.
    ///
    /// <para><b>Two calls, not one.</b> The product is created first, through M2's existing
    /// <c>/api/products</c> — its validator, its coverage rules, its six-photo gallery. This method
    /// takes an existing DRAFT and puts terms on it. Rebuilding product validation here would be a
    /// second answer to "what is a sellable object", and M2 already answered it.</para>
    ///
    /// <para><b>🩸 Hosting is a creator privilege, and an auction is hosting.</b> The same gate
    /// <c>/create</c> applies to a lottery: <c>role in (creator, admin)</c>. The platform's answer to
    /// "who may offer goods to strangers for money" is already "a verified creator", and answering it
    /// differently here would make it two answers. It is also the reversible direction — opening this
    /// to every member later is a settings change, while un-listing strangers' auctions after the fact
    /// is not.</para>
    ///
    /// <para><b>🩸 Everything that can drift is SNAPSHOTTED here.</b> The commission comes from F1's
    /// fee console and the anti-snipe window from `marketplace_settings`, and both are copied onto the
    /// row. Rule 3 of this initiative: a seller and every bidder agreed to the rules the listing showed
    /// them, and an operator turning a knob must not retroactively change how a running auction ends.</para>
    /// </summary>
    public async Task<Guid> CreateAsync(string? userId, string jwtRole, CreateAuctionInput input,
                                        CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);   // 404 while dark — for everybody
        var seller = RequireUser(userId);                 // 401 once it is open

        // 403 here is correct and is NOT the leak the switch guards against: by this line the surface
        // is open and the caller is identified, so "you are signed in and may not sell" is the true
        // answer rather than a hint about an unreleased feature.
        if (jwtRole is not ("creator" or "admin"))
        {
            var role = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select role::text from public.users where id = @uid::uuid",
                new { uid = seller }, cancellationToken: ct));
            if (role is not ("creator" or "admin"))
                throw new ForbiddenException("Only verified creators can list an auction.");
        }

        var terms = await conn.QuerySingleAsync<AuctionTerms>(new CommandDefinition(
            """
            select coalesce(((select s.value from public.platform_settings s where s.key = 'fee_settings')
                              #>> '{auction,commission_percent}')::int, 10)          as CommissionPercent,
                   coalesce(((select s.value from public.platform_settings s where s.key = 'marketplace_settings')
                              ->> 'auction_anti_snipe_secs')::int, 300)              as AntiSnipeSeconds,
                   coalesce(((select s.value from public.platform_settings s where s.key = 'marketplace_settings')
                              ->> 'auction_max_days')::int, 14)                      as MaxDays,
                   public.active_network_dbvalue()                                   as Network
            """, cancellationToken: ct));

        ValidateTerms(input, terms);

        // The product must be the caller's, and a DRAFT. Once an auction points at it, its terms are
        // what a bidder was shown — the same reason `requireDraft` exists on the product routes.
        var product = await conn.QuerySingleOrDefaultAsync<(Guid Id, Guid Seller, string Status, Guid? Category, int Images)>(
            new CommandDefinition(
            """
            select p.id, p.seller_id, p.status, p.category_id,
                   (select count(*) from public.product_images i where i.product_id = p.id)::int
              from public.products p
             where p.id = @pid::uuid
            """, new { pid = input.ProductId }, cancellationToken: ct));

        // 404 rather than 403 for somebody else's product — 403 would confirm the id is real and turn
        // this into an oracle for enumerating other sellers' products. M2 makes the same call.
        if (product.Id == Guid.Empty || product.Seller != seller) throw new NotFoundException();
        if (product.Status != "draft") throw new ConflictException("That item is already listed.");
        if (product.Category is null) throw new BadRequestException("Pick a category for the item first.");
        if (product.Images == 0) throw new BadRequestException("Add at least one photo of the item first.");

        var startsAt = input.StartsAt ?? DateTimeOffset.UtcNow;
        var endsAt = startsAt.AddHours(input.DurationHours);

        await using var tx = await conn.BeginTransactionAsync(ct);

        var id = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
            """
            insert into public.auctions
              (product_id, seller_id, network, status,
               start_price_sun, reserve_price_sun, bid_increment_sun, buy_now_price_sun,
               starts_at, ends_at, anti_snipe_seconds, commission_percent)
            values
              (@pid::uuid, @sid::uuid, @net,
               case when @starts > now() then 'scheduled' else 'live' end,
               @start, @reserve, @inc, @buyNow,
               @starts, @ends, @snipe, @commission)
            returning id
            """,
            new
            {
                pid = input.ProductId, sid = seller, net = terms.Network,
                start = input.StartPriceSun, reserve = input.ReservePriceSun, inc = input.BidIncrementSun,
                buyNow = input.BuyNowPriceSun,
                starts = startsAt, ends = endsAt,
                snipe = terms.AntiSnipeSeconds, commission = terms.CommissionPercent,
            }, tx, cancellationToken: ct));

        // 🩸 `listed` in the SAME transaction as the auction. The product's own delete guard
        // (`products_block_delete_when_live`) keys on this status, so a product that stayed `draft`
        // while an auction pointed at it would be deletable out from under a live listing.
        await conn.ExecuteAsync(new CommandDefinition(
            "update public.products set status = 'listed', updated_at = now() where id = @pid::uuid",
            new { pid = input.ProductId }, tx, cancellationToken: ct));

        await tx.CommitAsync(ct);

        log.LogInformation("Auction {Auction} listed by {Seller} ({Start} sun, ends {Ends})",
            id, seller, input.StartPriceSun, endsAt);
        return id;
    }

    /// <summary>
    /// The seller's terms, checked before anything is written.
    ///
    /// <para>The database re-asserts most of this (`auctions_prices_positive`, `auctions_reserve_sane`,
    /// `auctions_window_sane`), and that is the guarantee. This exists so a seller gets a sentence they
    /// can act on instead of a constraint name — and so the ceiling on duration, which is a SETTING and
    /// therefore not expressible as a CHECK, is enforced at all.</para>
    /// </summary>
    private static void ValidateTerms(CreateAuctionInput i, AuctionTerms t)
    {
        if (i.StartPriceSun <= 0) throw new BadRequestException("Set an opening price.");
        if (i.BidIncrementSun <= 0) throw new BadRequestException("Set a bid increment.");

        // 🩸 Marketplace A4 — an auction that cannot pay for its own settlement must be refused HERE,
        // before anybody bids on it. Both escrow payout legs withhold a network fee reserve, so a
        // hammer price whose 10% commission is smaller than that reserve produces an escrow that can
        // never be closed and a buyer's coin that can never be released. Caught at capture as well,
        // but by then a seller has waited out a whole auction and a winner has been named — and the
        // only honest thing left to do is give the item back.
        var floorSun = AuctionSettlementService.MinimumHammerSun(t.Network, t.CommissionPercent);
        if (i.StartPriceSun < floorSun)
            throw new BadRequestException(
                $"The opening price is too low to settle: it has to be at least {floorSun / 1_000_000m:0.######} "
                + "so the payout to you and the platform's commission can both cover their network fee.");
        if (i.ReservePriceSun is { } r && r < i.StartPriceSun)
            throw new BadRequestException("A reserve cannot be below the opening price.");

        // 🩸 Marketplace A5 — the Buy-It-Now price. `auctions_buy_now_sane` re-asserts both floors as
        // a CHECK and THAT is the guarantee; these exist so a seller gets a sentence they can act on
        // instead of a constraint name.
        if (i.BuyNowPriceSun is { } bn)
        {
            if (bn < i.StartPriceSun)
                throw new BadRequestException("A Buy-It-Now price cannot be below the opening price.");
            // A Buy-It-Now under the reserve would make the reserve meaningless: the item would sell
            // instantly at a price the seller had just said they would not accept.
            if (i.ReservePriceSun is { } res && bn < res)
                throw new BadRequestException("A Buy-It-Now price cannot be below the reserve.");
            // The floor binds the instant price exactly as it binds the opening one — an item bought
            // outright for dust produces an escrow that can never be paid out.
            if (bn < floorSun)
                throw new BadRequestException(
                    $"The Buy-It-Now price is too low to settle: it has to be at least {floorSun / 1_000_000m:0.######} "
                    + "so the payout to you and the platform's commission can both cover their network fee.");
        }
        if (i.DurationHours < 1)
            throw new BadRequestException("An auction has to run for at least an hour.");
        if (i.DurationHours > t.MaxDays * 24)
            throw new BadRequestException($"An auction can run for at most {t.MaxDays} days.");
        // A scheduled start is allowed; a start in the PAST is not, because `ends_at` is derived from
        // it and a backdated start would silently shorten the auction the seller thought they set.
        if (i.StartsAt is { } s && s < DateTimeOffset.UtcNow.AddMinutes(-5))
            throw new BadRequestException("A start time cannot be in the past.");
    }

    /* ═══════════════════════════ A3 — the watchlist ═══════════════════════════ */

    /// <summary>
    /// Watch or unwatch an auction. Marketplace A3.
    ///
    /// <para>A bookmark and nothing more: it reserves no coin, obliges nobody, and is idempotent in
    /// both directions — <c>ON CONFLICT DO NOTHING</c> going in, a plain DELETE coming out. A member
    /// pressing the button twice on a flaky connection must not be an error, and must not produce two
    /// rows: the primary key is the pair, so it cannot.</para>
    ///
    /// <para>The auction must be visible to this caller before it can be watched — same switch, same
    /// draft rule — so a watch cannot be used to confirm that a hidden auction exists.</para>
    /// </summary>
    public async Task<int> WatchAsync(Guid auctionId, string? userId, bool watching, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var uid = RequireUser(userId);

        var visible = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            """
            select exists (
              select 1 from public.auctions a
               where a.id = @aid::uuid
                 and (a.status <> 'draft' or a.seller_id = @uid::uuid)
            )
            """, new { aid = auctionId, uid }, cancellationToken: ct));
        if (!visible) throw new NotFoundException();

        if (watching)
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into public.auction_watchers (auction_id, user_id)
                values (@aid::uuid, @uid::uuid)
                on conflict do nothing
                """, new { aid = auctionId, uid }, cancellationToken: ct));
        }
        else
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "delete from public.auction_watchers where auction_id = @aid::uuid and user_id = @uid::uuid",
                new { aid = auctionId, uid }, cancellationToken: ct));
        }

        return await conn.ExecuteScalarAsync<int>(new CommandDefinition(
            "select count(*)::int from public.auction_watchers where auction_id = @aid::uuid",
            new { aid = auctionId }, cancellationToken: ct));
    }
}
