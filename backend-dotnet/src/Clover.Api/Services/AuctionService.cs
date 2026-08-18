using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// The auction hold engine's thin .NET half. Marketplace A1.
///
/// <para><b>Thin on purpose.</b> Every decision that touches money lives in SQL — <c>claim_auction_bid</c>,
/// <c>retract_bid</c>, <c>auction_close_due</c> — because that is where the row locks are, and a
/// decision made outside the lock it depends on is a decision made on stale facts. This class reads
/// chain balances (a network call, deliberately outside the transaction), calls the function, and
/// turns its answer into notifications. It computes nothing.</para>
///
/// <para><b>🩸 Until A2/A3 there is no caller for <see cref="PlaceBidAsync"/>.</b> That is not dead
/// code, it is the same call M3 made shipping its sweeper before P1: the engine and its clock go in
/// first so the surface built on top has something already proven underneath it. What ships live today
/// is <see cref="CloseDueAsync"/>, running every minute against zero auctions.</para>
/// </summary>
public sealed class AuctionService(Db db, ILogger<AuctionService> log)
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
}
