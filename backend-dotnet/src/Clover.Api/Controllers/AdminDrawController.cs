using Clover.Api.Auth;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/admin/draws/* — the Live Glass Draw admin control room's WRITE surface (Phase 6). Every route
/// is gated by <see cref="AdminAccessService.EnsureAdminAsync"/> AND the <c>lotteries.lifecycle</c>
/// capability — the same on-chain draw/payout capability the manual admin draw already uses. CapabilityGuard
/// closes the direct-API bypass: an approval-level admin can't force a reveal or retry a payout straight from
/// the API — those requests go through the approval queue and run under an approver's session (who holds
/// <c>allow</c>). The MONITOR/AUDIT read surface is served straight from Supabase by the webapp admin data
/// layer (service-role), mirroring the finance/lottery admin pages, so there is no read endpoint here.
///
/// Both actions hand off to <see cref="DrawService"/> with <see cref="CancellationToken.None"/> so an admin's
/// client disconnect can never cancel a mid-write reveal / payout; both are idempotent + reconcile-safe.
/// </summary>
[ApiController]
[Route("admin/draws")]
public sealed class AdminDrawController(AdminAccessService access, DrawService draws) : ControllerBase
{
    private const string Capability = "lotteries.lifecycle";

    // AdminGuard → CapabilityGuard('lotteries.lifecycle'), in that order (JwtAuthGuard = auth-by-default).
    private async Task GateAsync(CancellationToken ct)
    {
        await access.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        await access.EnsureCapabilityAsync(User.UserId(), Capability, ct);
    }

    /// <summary>
    /// POST /api/v1/admin/draws/:id/reveal — force the reveal NOW (bypass the countdown) or recover a stuck
    /// <c>drawing</c>. Idempotent: winners are drawn deterministically from the frozen line and already-paid
    /// places are skipped, so this is safe to press more than once.
    /// </summary>
    [HttpPost("{id}/reveal")]
    public async Task<IActionResult> Reveal(string id, CancellationToken ct)
    {
        await GateAsync(ct);
        return Ok(await draws.ForceRevealAsync(id, CancellationToken.None));
    }

    /// <summary>
    /// POST /api/v1/admin/draws/:id/retry-payouts — retry the lottery's PENDING payouts: prize claims
    /// (winners who had no wallet on the lottery's chain at draw time) AND fee claims (a platform/creator
    /// fee whose on-chain transfer failed during the draw). Pays each once the recipient wallet exists /
    /// the wallet service recovers; atomic pending→claiming on both makes it double-pay-safe.
    ///
    /// <para>This is also the ONLY way a <c>stalled</c> fee claim comes back — one that exhausted its
    /// automatic retries and was parked for a human. Reviving it here is safe precisely because it is a
    /// person deciding, having presumably fixed whatever the claim kept failing on; the scheduler passes
    /// <c>reviveStalled: false</c> so the cap can never quietly undo itself.</para>
    /// </summary>
    [HttpPost("{id}/retry-payouts")]
    public async Task<IActionResult> RetryPayouts(string id, CancellationToken ct)
    {
        await GateAsync(ct);
        var prizes = await draws.RetryPendingPayoutsAsync(id, CancellationToken.None);
        var fees = await draws.RetryPendingFeePayoutsAsync(id, CancellationToken.None, reviveStalled: true);
        return Ok(new { prizes, fees });
    }
}
