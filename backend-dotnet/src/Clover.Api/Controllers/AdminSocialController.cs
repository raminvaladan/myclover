using Clover.Api.Auth;
using Clover.Api.Services;
using Clover.Api.Telegram;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/admin/social/* — the founding-creator directory's Telegram side.
///
/// <para>The directory's CRUD is NOT here. Adding or editing a channel is an ordinary database write and
/// lives where every other admin write lives — the webapp's service-role layer, with its audit row and
/// its approval gate. What lives here is the part that needs the bot token: composing the post and
/// sending it. The split keeps exactly one process holding the credential.</para>
/// </summary>
[ApiController]
[Route("admin/social")]
public sealed class AdminSocialController(
    AdminAccessService access,
    SocialDirectoryService directory,
    TelegramUpdateService updates,
    ILogger<AdminSocialController> logger) : ControllerBase
{
    /// <summary>
    /// GET /api/v1/admin/social/groups — the groups the bot has been added to, and whether the update
    /// poller is switched on.
    ///
    /// <para>The list is discovered rather than typed in: the poller records every chat whose membership
    /// changes, so the panel can offer a group by name instead of asking an admin to find a negative
    /// thirteen-digit chat id somewhere.</para>
    /// </summary>
    [HttpGet("groups")]
    public async Task<IActionResult> Groups(CancellationToken ct)
    {
        await access.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        var (enabled, offset) = await updates.GetStateAsync(ct);
        return Ok(new
        {
            pollingEnabled = enabled,
            offset,
            groups = await updates.ListGroupsAsync(ct),
        });
    }

    /// <summary>
    /// GET /api/v1/admin/social/directory — the schedule, the channels, the per-country counts, and the
    /// post exactly as it would go out right now.
    ///
    /// <para>The preview comes from the same composer the scheduler uses, so what the admin reads here is
    /// what subscribers will read. It publishes nothing.</para>
    /// </summary>
    [HttpGet("directory")]
    public async Task<IActionResult> Directory(CancellationToken ct)
    {
        await access.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        return Ok(await directory.GetSnapshotAsync(ct));
    }

    /// <summary>
    /// POST /api/v1/admin/social/directory/post — publish the roundup immediately and reset the timer.
    ///
    /// <para>Gated on <c>broadcast.telegram</c> like every other send: this reaches the same subscribers
    /// as a hand-written post and cannot be unsent. Telegram's own refusal comes back as 200 with
    /// <c>ok:false</c> so the admin sees its wording.</para>
    /// </summary>
    [HttpPost("directory/post")]
    public async Task<IActionResult> PostNow(CancellationToken ct)
    {
        await access.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        await access.EnsureCapabilityAsync(User.UserId(), "broadcast.telegram", ct);

        var result = await directory.PublishAsync(User.UserId(), ct);
        if (result.Ok)
            logger.LogInformation("Directory roundup published on demand by {UserId}", User.UserId());
        return Ok(result);
    }
}
