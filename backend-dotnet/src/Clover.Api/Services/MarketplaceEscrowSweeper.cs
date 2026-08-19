namespace Clover.Api.Services;

/// <summary>
/// The thing that makes a marketplace deadline mean something. Marketplace M3.
///
/// <para><b>A sweeper, not a queue job, and it is the same argument the games sweepers make.</b> "This
/// fulfilment's clock has run out" is a fact about rows in the database, so the component that acts on
/// it should READ that fact rather than depend on a message having been published at the right moment
/// days earlier. A queue entry can be lost by the very crash that makes the deadline interesting; a
/// query cannot. It also means the recovery story and the happy path are the same code, which is the
/// only way the recovery story is ever actually tested.</para>
///
/// <para><b>🩸 And it is why the deadlines are safe to promise at all.</b> The codebase's own rule is
/// that a hold nothing releases is indistinguishable from taking the money
/// (<c>GameRecoverySweeper.cs</c>). An escrow is that hold, on a bigger pot and a longer clock: without
/// something that reliably expires it, "the creator is paid after confirmed delivery" would mean
/// "money sits for ever if the winner stops answering". This is that something.</para>
///
/// <para>Seven things happen on a tick, in this order, and the order is the whole design — each step
/// can create work for the next, so one pass carries an event all the way from "the clock ran out" to
/// "the coin has been sent" instead of advancing it one stage per minute:</para>
/// <list type="number">
/// <item><b>Reconcile</b> the legs already in flight, so an escrow whose funding confirmed a moment ago
/// opens its fulfilment on THIS tick rather than the next.</item>
/// <item><b>Lapse</b> (A4) the second-chance offers nobody answered, so an item whose winner could not
/// pay keeps moving down the book instead of waiting on somebody who has stopped reading.</item>
/// <item><b>Remind</b> (P1b) — day 1/3/6, before the deadline that would cost somebody their prize.
/// A forfeit REFUSES to run on a winner whose reminders are missing, so this step is a precondition
/// of the next one rather than a courtesy beside it.</item>
/// <item><b>Expire</b> the deadlines that have passed.</item>
/// <item><b>Re-draw</b> (P1) — an address deadline that just expired forfeits its winner and parks the
/// escrow at <c>awaiting_redraw</c>; this opens, seals and reveals the rounds that follow.</item>
/// <item><b>Settle</b> (P1) — send every transfer that any decision above has made owed.</item>
/// <item><b>Audit</b>, periodically — ask the database whether any escrow fails to add up. Every
/// invariant is asserted at write time, so this can only find what did NOT go through the machine.</item>
/// </list>
///
/// <para>It runs in the API process alongside the games sweepers because <c>clover-api</c> is a single
/// PM2 <c>fork</c>. If that ever becomes several instances, two sweepers would race and lose
/// harmlessly: every transition is a conditional write under the row's own lock, so the second one
/// finds the row already moved and does nothing.</para>
///
/// <para><b>Until P1 exists there is nothing to sweep</b> — no product lottery means no escrow — and
/// every tick will find zero rows. That is the correct amount of work for a machine with nothing in
/// it, and it is why this ships now rather than later: the clock has to be running BEFORE the first
/// real escrow, not added after somebody's money is already sitting in one.</para>
/// </summary>
public sealed class MarketplaceEscrowSweeper(
    IServiceScopeFactory scopes,
    ILogger<MarketplaceEscrowSweeper> log) : BackgroundService
{
    /// <summary>
    /// One minute. The deadlines here are measured in DAYS, so this is not a race — but a minute keeps
    /// the alert checks honest: <c>marketplace_run_alert_checks()</c> raises a crit on anything still
    /// overdue after an hour, and that threshold is only meaningful if the sweep is much faster than it.
    /// </summary>
    private static readonly TimeSpan Tick = TimeSpan.FromMinutes(1);

    /// <summary>How often the invariant is re-asked. Cheap, but it is a full scan of open escrows.</summary>
    private static readonly TimeSpan AuditEvery = TimeSpan.FromMinutes(15);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // The first audit runs at startup, not fifteen minutes in: "the process restarted mid-payout"
        // is precisely the scenario worth checking, and a delayed first pass is the one that would
        // miss it.
        var nextAudit = DateTimeOffset.UtcNow;

        using var timer = new PeriodicTimer(Tick);
        while (await SafeWaitAsync(timer, stoppingToken))
        {
            try
            {
                using var scope = scopes.CreateScope();
                var escrow = scope.ServiceProvider.GetRequiredService<MarketplaceEscrowService>();
                var draws = scope.ServiceProvider.GetRequiredService<DrawService>();

                await escrow.ReconcileAsync(stoppingToken);
                // Marketplace A4. A second-chance offer is a DEADLINE, measured in hours, so it lives
                // here with every other deadline on the platform rather than on the auction sweeper's
                // ten-second clock — nothing about an offer nobody has answered gets more urgent by
                // being checked six times a minute. Lapsing one cascades the item to the next
                // underbidder; if they accept, the auction sweeper captures within ten seconds.
                await scope.ServiceProvider.GetRequiredService<AuctionSettlementService>()
                    .ExpireSecondChancesAsync(stoppingToken);
                // Marketplace P1b. BEFORE the deadlines, and the order is the whole point: a forfeit
                // refuses to run on somebody whose promised reminders are missing, so sending them
                // first is what lets a deadline that has genuinely elapsed resolve on this tick
                // rather than deferring once and waiting for the next.
                await escrow.SendRemindersAsync(stoppingToken);
                await escrow.ExpireDeadlinesAsync(stoppingToken);
                // Marketplace P1. After the deadlines, because an address deadline that just expired
                // parks its escrow at `awaiting_redraw` and this is what picks it up — on the same tick
                // rather than a minute later.
                await escrow.DriveRedrawsAsync(draws, stoppingToken);
                // And last, because every step above can DECIDE that coin is owed: a fulfilment that
                // auto-confirmed, an arbiter's verdict landing, a re-draw running out. Settling at the
                // end of the tick means a decision made at its start is paid out within the same minute.
                await escrow.SettleAsync(stoppingToken);

                if (DateTimeOffset.UtcNow >= nextAudit)
                {
                    nextAudit = DateTimeOffset.UtcNow + AuditEvery;
                    await escrow.AuditAsync(stoppingToken);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception e)
            {
                // A tick that throws must not kill the sweeper: the next tick is a fresh attempt, and a
                // dead sweeper is exactly the failure this whole design is meant to survive.
                log.LogError(e, "Marketplace escrow sweeper: tick failed");
            }
        }
    }

    private static async Task<bool> SafeWaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }
}
