using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Clover.Api.Telegram;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/admin/telegram/* — publishing to the public MY CLOVER channel (@mycloverwin).
///
/// <para>This lives in the API rather than in the webapp's service-role data layer for the reason the rest
/// of the admin panel does not: it is not a database write. The bot token is a backend credential, and the
/// same client will be called from the worker's draw/tournament hooks in a later phase — putting it behind
/// one authenticated endpoint means there is exactly one place that holds the token and one place that can
/// post, whoever the caller turns out to be.</para>
///
/// <para><b>Access split.</b> <see cref="Status"/> is a read of a public channel's health and is open to any
/// platform admin — it exists so an operator can confirm the connection is alive without publishing
/// anything. <see cref="Post"/> puts a message in front of every subscriber and needs the explicit
/// <c>broadcast.telegram</c> grant. An approval-level admin is denied here by design: the webapp queues
/// their request and it re-enters this endpoint later under the APPROVER's session, who holds
/// <c>allow</c> (same shape as the lottery-lifecycle routes).</para>
/// </summary>
[ApiController]
[Route("admin/telegram")]
public sealed class AdminTelegramController(
    AdminAccessService access,
    TelegramClient telegram,
    ILogger<AdminTelegramController> logger) : ControllerBase
{
    /// <summary>
    /// GET /api/v1/admin/telegram/status — is the channel connection alive, and what is on the other side?
    ///
    /// <para>A pure read: getMe + getChat + getChatMemberCount + getChatMember. It publishes nothing. The
    /// channel has thousands of real subscribers, so "send a test post and look" is not available as a
    /// health check here, and this endpoint is the answer to that need.</para>
    /// </summary>
    [HttpGet("status")]
    public async Task<IActionResult> Status(CancellationToken ct)
    {
        await access.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        return Ok(await telegram.ProbeAsync(ct));
    }

    /// <summary>
    /// POST /api/v1/admin/telegram/post — publish one post to the channel.
    ///
    /// <para>Returns 200 with <c>{ ok:false, error }</c> when Telegram itself refuses, rather than mapping
    /// it to a 4xx: the request was well-formed and authorised, the downstream said no, and the admin needs
    /// Telegram's wording ("not enough rights", "wrong file identifier") to fix it. Only OUR validation
    /// failures — an empty body, an over-long caption — are 400s.</para>
    /// </summary>
    [HttpPost("post")]
    public async Task<IActionResult> Post([FromBody] TelegramPostRequest body, CancellationToken ct)
    {
        await access.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        await access.EnsureCapabilityAsync(User.UserId(), "broadcast.telegram", ct);

        var text = (body.Text ?? "").Trim();
        var image = string.IsNullOrWhiteSpace(body.ImageUrl) ? null : body.ImageUrl.Trim();

        // A photo post carries its text as a caption, and Telegram's caption budget is a quarter of a text
        // post's. Checking here — before the network call — is what turns "400 Bad Request" into a sentence
        // the author can act on while their draft is still in the box.
        var limit = image is null ? TelegramText.MessageLimit : TelegramText.CaptionLimit;
        var visible = TelegramText.VisibleLength(text);
        if (image is null && visible == 0) throw new BadRequestException("The post is empty.");
        if (visible > limit)
            throw new BadRequestException($"Too long — {visible} characters, Telegram allows {limit} on {(image is null ? "a text post" : "a photo caption")}.");

        var result = image is null
            ? await telegram.SendMessageAsync(text, body.LinkPreview, body.Silent, body.ButtonText, body.ButtonUrl, ct)
            : await telegram.SendPhotoAsync(image, text, body.Silent, body.ButtonText, body.ButtonUrl, ct);

        // Who published to a 5k-subscriber channel is worth having in the log even though the webapp also
        // writes an audit row — the two records are written by different processes and one can outlive the other.
        if (result.Ok)
            logger.LogInformation("Telegram post published by {UserId}: message {MessageId}", User.UserId(), result.MessageId);

        return Ok(result);
    }

    /// <summary>
    /// Body of <see cref="Post"/>. The API's global JSON options reject unmapped members, so this shape is
    /// a contract with the webapp composer rather than a suggestion.
    /// </summary>
    public sealed class TelegramPostRequest
    {
        /// <summary>Author text. Becomes the message body, or the caption when <see cref="ImageUrl"/> is set.</summary>
        public string? Text { get; set; }

        /// <summary>Optional public image URL. Telegram fetches it itself, so it must resolve from the internet.</summary>
        public string? ImageUrl { get; set; }

        /// <summary>Render a preview card for the first link in the text. Ignored on a photo post.</summary>
        public bool LinkPreview { get; set; } = true;

        /// <summary>Deliver without a notification sound.</summary>
        public bool Silent { get; set; }

        /// <summary>Optional inline button label.</summary>
        public string? ButtonText { get; set; }

        /// <summary>Optional inline button target (http/https).</summary>
        public string? ButtonUrl { get; set; }
    }
}
