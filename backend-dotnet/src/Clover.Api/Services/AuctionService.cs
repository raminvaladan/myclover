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
            select a.network::text   as Network,
                   a.status          as Status,
                   w.deposit_address as Address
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
        await using var conn = await db.OpenAsync(ct);
        // Switch, THEN session. Reversing these two lines is the whole leak — see AssertSurfaceOpenAsync.
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var bidder = RequireUser(userId);

        if (maxSun <= 0) throw new BadRequestException("A bid has to be an amount.");

        var ctx = await LoadBidContextAsync(conn, auctionId, bidder, ct);
        if (ctx.Address is null)
            throw new BadRequestException("You need a wallet on this network before you can bid.");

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
        await using var conn = await db.OpenAsync(ct);
        await AssertSurfaceOpenAsync(conn, userId, ct);
        var uid = RequireUser(userId);

        var ctx = await LoadBidContextAsync(conn, auctionId, uid, ct);
        if (ctx.Address is null)
            throw new BadRequestException("You need a wallet on this network before you can bid.");

        var chainSun = await ReadChainSunAsync(ctx.Address, ctx.Network, ct);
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
}
