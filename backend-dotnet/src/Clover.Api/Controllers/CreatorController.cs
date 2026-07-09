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
public sealed class CreatorController(CreatorAccessService creator) : ControllerBase
{
    // GET /creator/access — hub bootstrap: creator status + live intake/application config + my latest application.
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
