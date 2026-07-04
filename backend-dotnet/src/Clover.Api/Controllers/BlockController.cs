using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/blocks/* — port of NestJS <c>BlockController</c>. All routes JWT-authed. POST/DELETE
/// mirror NestJS's explicit <c>@HttpCode(200)</c> (block/unblock return 200, not 201/204).
/// </summary>
[ApiController]
[Route("blocks")]
public sealed class BlockController(BlockService blocks) : ControllerBase
{
    // GET /blocks — users I've blocked.
    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct)
        => RawJson.Ok(await blocks.ListBlockedJsonAsync(User.RequireUserId(), ct));

    // GET /blocks/status/:userId → { blocking, blocked_by }.
    [HttpGet("status/{userId}")]
    public async Task<IActionResult> Status(string userId, CancellationToken ct)
        => RawJson.Ok(await blocks.GetStatusJsonAsync(User.RequireUserId(), Validate.Uuid(userId), ct));

    // POST /blocks/:userId — block (idempotent) → { success: true, blocked: true }.
    [HttpPost("{userId}")]
    public async Task<IActionResult> Block(string userId, CancellationToken ct)
    {
        await blocks.BlockAsync(User.RequireUserId(), Validate.Uuid(userId), ct);
        return Ok(new { success = true, blocked = true });
    }

    // DELETE /blocks/:userId — unblock → { success: true, blocked: false }.
    [HttpDelete("{userId}")]
    public async Task<IActionResult> Unblock(string userId, CancellationToken ct)
    {
        await blocks.UnblockAsync(User.RequireUserId(), Validate.Uuid(userId), ct);
        return Ok(new { success = true, blocked = false });
    }
}
