namespace Clover.Api.Services;

/// <summary>
/// The thing that makes an auction's clock mean something. Marketplace A1.
///
/// <para><b>A sweeper, not a scheduled job.</b> "This auction's clock has run out" is a fact about
/// rows, so the component that acts on it READS that fact rather than depending on a message having
/// been published at the right moment days earlier. Same argument <c>MarketplaceEscrowSweeper</c>
/// makes, and the same one the games sweepers made before it.</para>
///
/// <para><b>🩸 Why it ticks every TEN SECONDS and not every minute.</b> Every other sweeper on this
/// platform measures its deadlines in days, so a minute is nowhere near the resolution that matters.
/// An auction is different: the last ten seconds are the whole event. A minute of latency would mean
/// bids landing after the advertised end, an item selling to somebody who was not winning when the
/// clock hit zero, and — because the anti-snipe extension is applied at BID time — a window in which
/// the row still says <c>live</c> while every bidder's screen says it is over.</para>
///
/// <para><b>🩸 The anti-snipe extension is NOT here, deliberately, and the plan's phase table says it
/// is.</b> An extension has to be part of the same transaction that accepts the late bid, under the
/// auction's own row lock — <c>claim_auction_bid</c> does it. A sweeper acts after the fact: by the
/// time it sees an auction whose <c>ends_at</c> has passed, the snipe has already worked. What this
/// sweeper does is close auctions whose (possibly extended) clock has genuinely run out.</para>
///
/// <para><b>Until A2/A3 there is nothing to sweep</b> — <c>auctions_enabled</c> is false and no code
/// path creates a row — so every tick finds zero auctions. That is the correct amount of work for a
/// machine with nothing in it, and it is why this ships in A1 rather than with the UI: the clock has
/// to be running BEFORE the first real bid, not added after somebody's coin is already reserved.</para>
///
/// <para>It runs in the API process alongside the other sweepers because <c>clover-api</c> is a single
/// PM2 <c>fork</c>. If that ever becomes several instances they share the work rather than racing:
/// <c>auction_close_due()</c> selects <c>FOR UPDATE SKIP LOCKED</c>, so a second instance picks up the
/// auctions the first has not taken instead of blocking behind them.</para>
/// </summary>
public sealed class AuctionSweeper(
    IServiceScopeFactory scopes,
    ILogger<AuctionSweeper> log) : BackgroundService
{
    /// <summary>
    /// Ten seconds. The bound on "how long after the advertised end can an auction still be live",
    /// and therefore the bound on how wrong the countdown on somebody's screen can be.
    /// </summary>
    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(10);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(Tick);
        while (await SafeWaitAsync(timer, stoppingToken))
        {
            try
            {
                using var scope = scopes.CreateScope();
                var auctions = scope.ServiceProvider.GetRequiredService<AuctionService>();
                await auctions.CloseDueAsync(stoppingToken);

                // Marketplace A4, and the order is deliberate: an auction that closed a moment ago has
                // its capture attempted on THIS tick rather than ten seconds later. A winner watching
                // the clock hit zero should see their payment taken while they are still on the page,
                // not after they have gone to look for it.
                //
                // 🩸 It is a SEPARATE service, not another method on AuctionService, because the two
                // answer to different rules. `AuctionService` is the member-facing half and everything
                // on it asks `auctions_enabled` first; the capture reads no switch at all, because
                // collecting a payment somebody authorised is an obligation and an operator must not
                // be able to strand it by flipping a flag. Keeping them apart is what stops a later
                // hand from "consistently" adding a switch check to a money path that must not have one.
                var settlement = scope.ServiceProvider.GetRequiredService<AuctionSettlementService>();
                await settlement.CaptureDueAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception e)
            {
                // A tick that throws must not kill the sweeper: the next tick is a fresh attempt, and a
                // dead sweeper is exactly the failure this whole design exists to survive — an auction
                // that never closes is a hold that nothing releases, which is indistinguishable from
                // taking the money.
                log.LogError(e, "Auction sweeper: tick failed");
            }
        }
    }

    private static async Task<bool> SafeWaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }
}
