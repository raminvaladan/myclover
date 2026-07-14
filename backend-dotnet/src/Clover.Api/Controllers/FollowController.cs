using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/follow/* — port of NestJS <c>FollowController</c>. follow/unfollow are JWT-authed;
/// profile/search/followers/following are public with <b>optional</b> auth (a valid bearer token is
/// decoded to personalize <c>is_following</c>/<c>is_self</c>, an absent/invalid one is ignored) —
/// the same contract as NestJS's <c>@Public()</c> guard.
/// </summary>
[ApiController]
[Route("follow")]
public sealed class FollowController(FollowService follow) : ControllerBase
{
    // POST /follow/:userId — follow (200, not 201).
    [HttpPost("{userId}")]
    public async Task<IActionResult> Follow(string userId, CancellationToken ct)
    {
        await follow.FollowAsync(User.RequireUserId(), Validate.Uuid(userId), ct);
        return Ok(new { success = true, message = "با موفقیت دنبال شد" });
    }

    // DELETE /follow/:userId — unfollow (200).
    [HttpDelete("{userId}")]
    public async Task<IActionResult> Unfollow(string userId, CancellationToken ct)
    {
        await follow.UnfollowAsync(User.RequireUserId(), Validate.Uuid(userId), ct);
        return Ok(new { success = true, message = "با موفقیت unfollow شد" });
    }

    // GET /follow/profile/:username — public profile + creator's hosted lotteries (all non-draft).
    [HttpGet("profile/{username}")]
    [AllowAnonymous]
    public async Task<IActionResult> GetProfile(string username, CancellationToken ct)
        => RawJson.Ok(await follow.GetProfileJsonAsync(username, User.UserId(), ct));

    // GET /follow/search?q=&limit= — username search (limit capped at 30).
    [HttpGet("search")]
    [AllowAnonymous]
    public async Task<IActionResult> Search([FromQuery(Name = "q")] string? q, [FromQuery] int limit = 10, CancellationToken ct = default)
        => RawJson.Ok(await follow.SearchUsersJsonAsync(q ?? string.Empty, User.UserId(), Math.Min(limit, 30), ct));

    // GET /follow/:userId/followers — paginated (limit capped at 50).
    [HttpGet("{userId}/followers")]
    [AllowAnonymous]
    public async Task<IActionResult> GetFollowers(string userId, [FromQuery] int page = 1, [FromQuery] int limit = 20, CancellationToken ct = default)
        => RawJson.Ok(await follow.GetFollowersJsonAsync(Validate.Uuid(userId), page, Math.Min(limit, 50), ct));

    // GET /follow/:userId/following — paginated (limit capped at 50).
    [HttpGet("{userId}/following")]
    [AllowAnonymous]
    public async Task<IActionResult> GetFollowing(string userId, [FromQuery] int page = 1, [FromQuery] int limit = 20, CancellationToken ct = default)
        => RawJson.Ok(await follow.GetFollowingJsonAsync(Validate.Uuid(userId), page, Math.Min(limit, 50), ct));
}
