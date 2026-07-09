using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// GET /api/v1/subscription/status — the caller's creator lottery-quota status (JWT-authed). Under the
/// Creator Access policy the old USDT "Pro" purchase/history endpoints were removed; the quota now
/// derives from the creator's active creator_subscriptions plan. Kept at this route for webapp back-compat.
/// </summary>
[ApiController]
[Route("subscription")]
public sealed class SubscriptionController(SubscriptionService subscriptions) : ControllerBase
{
    // GET /subscription/status
    [HttpGet("status")]
    public async Task<IActionResult> GetStatus(CancellationToken ct)
        => RawJson.Ok(await subscriptions.GetStatusJsonAsync(User.RequireUserId(), ct));
}
