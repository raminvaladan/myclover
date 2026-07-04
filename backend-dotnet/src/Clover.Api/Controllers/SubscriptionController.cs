using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/subscription/* — port of NestJS <c>SubscriptionController</c>. All JWT-authed (global
/// fallback policy). status/purchase-status/history ship JSON built in Postgres (byte-parity);
/// purchase-pro reserves + enqueues the Pro payment and returns { status:'processing' } (200) — the
/// on-chain settlement runs on the queue (NestJS worker until the worker batch lands).
/// </summary>
[ApiController]
[Route("subscription")]
public sealed class SubscriptionController(SubscriptionService subscriptions) : ControllerBase
{
    // GET /subscription/status
    [HttpGet("status")]
    public async Task<IActionResult> GetStatus(CancellationToken ct)
        => RawJson.Ok(await subscriptions.GetStatusJsonAsync(User.RequireUserId(), ct));

    // POST /subscription/purchase-pro (200)
    [HttpPost("purchase-pro")]
    public async Task<IActionResult> PurchasePro(CancellationToken ct)
        => Ok(await subscriptions.PurchaseProAsync(User.RequireUserId(), ct));

    // GET /subscription/purchase-status/:id — poll a "processing" Pro purchase.
    [HttpGet("purchase-status/{id}")]
    public async Task<IActionResult> GetPurchaseStatus(string id, CancellationToken ct)
        => RawJson.Ok(await subscriptions.GetPurchaseStatusJsonAsync(User.RequireUserId(), id, ct));

    // GET /subscription/history
    [HttpGet("history")]
    public async Task<IActionResult> GetHistory(CancellationToken ct)
        => RawJson.Ok(await subscriptions.GetHistoryJsonAsync(User.RequireUserId(), ct));
}
