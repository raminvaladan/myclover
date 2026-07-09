using System.Text.Json.Serialization;
using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/creator/* — the applicant side of Creator Access, Path 1 (social-proof application). All
/// routes are JWT-authed. The "Become a Creator" hub calls <c>GET access</c> to bootstrap, then walks
/// the applicant through start → post the promo with their code → submit proof. Admin review + the role
/// grant live in the webapp admin registry (service-role), NOT here.
/// </summary>
[ApiController]
[Route("creator")]
public sealed class CreatorController(CreatorAccessService creator, CreatorInviteService invites) : ControllerBase
{
    // GET /creator/access — hub bootstrap: creator status + live intake/application config + my latest
    // application + any PENDING paid invites waiting for me (Path 2, invitee side).
    [HttpGet("access")]
    public async Task<IActionResult> GetAccess(CancellationToken ct)
        => RawJson.Ok(await creator.GetAccessJsonAsync(User.RequireUserId(), ct));

    // POST /creator/application/start — mint the unique code + open a draft application.
    [HttpPost("application/start")]
    public async Task<IActionResult> StartApplication(CancellationToken ct)
        => RawJson.Ok(await creator.StartApplicationJsonAsync(User.RequireUserId(), ct));

    // POST /creator/application/submit — attach proof + social details → move into the admin review queue.
    [HttpPost("application/submit")]
    public async Task<IActionResult> SubmitApplication([FromBody] SubmitCreatorApplicationDto? dto, CancellationToken ct)
        => RawJson.Ok(await creator.SubmitApplicationJsonAsync(User.RequireUserId(), dto ?? new SubmitCreatorApplicationDto(), ct));

    // POST /creator/application/cancel — withdraw an in-progress application so the user can start over.
    [HttpPost("application/cancel")]
    public async Task<IActionResult> CancelApplication(CancellationToken ct)
        => RawJson.Ok(await creator.CancelApplicationJsonAsync(User.RequireUserId(), ct));

    // ── Path 2: invitations ──

    // GET /creator/invites/context — inviter UI bootstrap (established? quota + usage + currency + sent list).
    [HttpGet("invites/context")]
    public async Task<IActionResult> GetInviteContext(CancellationToken ct)
        => RawJson.Ok(await invites.GetInviterContextJsonAsync(User.RequireUserId(), ct));

    // POST /creator/invites — send a free (instant grant) or paid (pending invoice) invitation.
    [HttpPost("invites")]
    public async Task<IActionResult> SendInvite([FromBody] SendInviteDto? dto, CancellationToken ct)
        => RawJson.Ok(await invites.SendInviteJsonAsync(User.RequireUserId(), dto ?? new SendInviteDto(), ct));

    // POST /creator/invites/:id/pay — the invitee pays a pending paid invite (enqueues the on-chain job).
    [HttpPost("invites/{id}/pay")]
    public async Task<IActionResult> PayInvite(string id, CancellationToken ct)
        => Ok(await invites.PayInviteJsonAsync(User.RequireUserId(), id, ct));

    // POST /creator/invites/:id/cancel — inviter withdraws, or invitee declines, a pending invite.
    [HttpPost("invites/{id}/cancel")]
    public async Task<IActionResult> CancelInvite(string id, CancellationToken ct)
        => RawJson.Ok(await invites.CancelInviteJsonAsync(User.RequireUserId(), id, ct));
}

/// <summary>POST /creator/invites body — invite an existing user to become a creator (free or paid).</summary>
public sealed class SendInviteDto
{
    [JsonPropertyName("invitee_email")] public string? InviteeEmail { get; set; }
    [JsonPropertyName("invitee_referral_code")] public string? InviteeReferralCode { get; set; }
    /// <summary>"free" (instant grant) or "paid" (native-TRX invoice).</summary>
    [JsonPropertyName("mode")] public string? Mode { get; set; }
    /// <summary>Paid only — the price the invitee pays, in whole native coin (e.g. TRX); converted to sun.</summary>
    [JsonPropertyName("price_trx")] public decimal? PriceTrx { get; set; }
}

/// <summary>POST /creator/application/submit body — social proof for a Path-1 creator application.</summary>
public sealed class SubmitCreatorApplicationDto
{
    [JsonPropertyName("social_platform")] public string? SocialPlatform { get; set; }
    [JsonPropertyName("social_handle")] public string? SocialHandle { get; set; }
    [JsonPropertyName("social_url")] public string? SocialUrl { get; set; }
    [JsonPropertyName("follower_count")] public int? FollowerCount { get; set; }
    [JsonPropertyName("avg_participation")] public string? AvgParticipation { get; set; }
    [JsonPropertyName("post_url")] public string? PostUrl { get; set; }
    [JsonPropertyName("screenshot_url")] public string? ScreenshotUrl { get; set; }
    [JsonPropertyName("description")] public string? Description { get; set; }
}
