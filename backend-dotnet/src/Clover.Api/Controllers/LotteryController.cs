using System.Text.Json.Serialization;
using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Clover.Core.Data;
using Dapper;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/lottery/* — read surface of the NestJS LotteryController. All money/write routes
/// (POST /:id/tickets, creator step1/step2/publish/cancel/draw, admin draw/cancel) are intentionally
/// NOT mapped here so they keep proxying to NestJS via YARP. Attribute routing gives literal segments
/// (categories, me/tickets, ticket/…, creator/…, upgrade-to-creator) precedence over the greedy
/// GET {id}, and POST upgrade-to-creator differs by method — so nothing native shadows a proxied write.
/// </summary>
[ApiController]
[Route("lottery")]
public sealed class LotteryController(Db db, LotteryReadService lottery) : ControllerBase
{
    /// <summary>GET /api/v1/lottery/categories — public (Phase 0). Bare JSON array of active categories.</summary>
    [HttpGet("categories")]
    [AllowAnonymous]
    public async Task<IEnumerable<LotteryCategory>> GetCategories(CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.QueryAsync<LotteryCategory>(
            "select id, name, slug, icon from lottery_categories where is_active = true order by name");
    }

    // GET /lottery — public, filtered/paginated list → { data, total, page, limit }.
    [HttpGet]
    [AllowAnonymous]
    public async Task<IActionResult> GetLotteries(
        [FromQuery] string? status, [FromQuery] string? category,
        [FromQuery] string? page, [FromQuery] string? limit, CancellationToken ct)
    {
        var p = int.TryParse(page, out var pp) ? pp : 1;              // NestJS: page ?? 1
        var l = Math.Min(int.TryParse(limit, out var ll) ? ll : 20, 50); // NestJS: Math.min(limit ?? 20, 50)
        return RawJson.Ok(await lottery.GetLotteriesJsonAsync(
            string.IsNullOrEmpty(status) ? null : status,
            string.IsNullOrEmpty(category) ? null : category, p, l, ct));
    }

    // GET /lottery/:id — public single lottery. Bad/missing id → 404 (never 400).
    [HttpGet("{id}")]
    [AllowAnonymous]
    public async Task<IActionResult> GetLottery(string id, CancellationToken ct)
        => RawJson.Ok(await lottery.GetLotteryJsonAsync(id, ct));

    // GET /lottery/me/tickets — the caller's tickets.
    [HttpGet("me/tickets")]
    public async Task<IActionResult> GetMyTickets(CancellationToken ct)
        => RawJson.Ok(await lottery.GetMyTicketsJsonAsync(User.RequireUserId(), ct));

    // GET /lottery/ticket/:ticketId/status — poll a "processing" purchase.
    [HttpGet("ticket/{ticketId}/status")]
    public async Task<IActionResult> GetTicketStatus(string ticketId, CancellationToken ct)
        => Ok(await lottery.GetTicketStatusAsync(User.RequireUserId(), ticketId, ct));

    // POST /lottery/upgrade-to-creator — idempotent self-promotion (200).
    [HttpPost("upgrade-to-creator")]
    public async Task<IActionResult> UpgradeToCreator([FromBody] UpgradeToCreatorDto? dto, CancellationToken ct)
    {
        dto ??= new UpgradeToCreatorDto();
        if (dto.SocialFollowers is < 0) throw new ValidationException("social_followers must not be less than 0");
        return RawJson.Ok(await lottery.UpgradeToCreatorJsonAsync(
            User.RequireUserId(), dto.SocialPlatform, dto.SocialHandle, dto.SocialFollowers, ct));
    }

    // GET /lottery/creator/my-lotteries — creator-only (JWT + CreatorGuard).
    [HttpGet("creator/my-lotteries")]
    public async Task<IActionResult> GetMyLotteries(CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        return RawJson.Ok(await lottery.GetMyLotteriesJsonAsync(uid, ct));
    }

    // GET /lottery/creator/:id/tickets — creator-only + owns the lottery (assertOwner).
    [HttpGet("creator/{id}/tickets")]
    public async Task<IActionResult> GetLotteryTickets(string id, CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        return RawJson.Ok(await lottery.GetLotteryTicketsJsonAsync(uid, id, ct));
    }
}

/// <summary>Shape returned to clients: { id, name, slug, icon }.</summary>
public sealed record LotteryCategory(Guid Id, string Name, string Slug, string? Icon);

/// <summary>POST /lottery/upgrade-to-creator body — all optional, snake_case wire keys.</summary>
public sealed class UpgradeToCreatorDto
{
    [JsonPropertyName("social_platform")] public string? SocialPlatform { get; set; }
    [JsonPropertyName("social_handle")] public string? SocialHandle { get; set; }
    [JsonPropertyName("social_followers")] public int? SocialFollowers { get; set; }
}
