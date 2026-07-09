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
public sealed class CreatorController(CreatorAccessService creator, CreatorInviteService invites, CreatorPlanService plans) : ControllerBase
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

    // ── Path 5: plans (raise the monthly lottery cap by buying a native-TRX plan) ──

    // GET /creator/plans — pricing page bootstrap (catalog + my active plan + any pending + live rate).
    [HttpGet("plans")]
    public async Task<IActionResult> GetPlans(CancellationToken ct)
        => RawJson.Ok(await plans.GetPlansJsonAsync(User.RequireUserId(), ct));

    // POST /creator/plans/purchase — reserve a pending purchase + enqueue the on-chain payment job.
    [HttpPost("plans/purchase")]
    public async Task<IActionResult> PurchasePlan([FromBody] PurchasePlanDto? dto, CancellationToken ct)
        => Ok(await plans.PurchaseJsonAsync(User.RequireUserId(), dto ?? new PurchasePlanDto(), ct));

    // POST /creator/plans/cancel — void a stuck pending purchase so the buyer can retry.
    [HttpPost("plans/cancel")]
    public async Task<IActionResult> CancelPlan(CancellationToken ct)
        => RawJson.Ok(await plans.CancelPendingJsonAsync(User.RequireUserId(), ct));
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

/// <summary>POST /creator/plans/purchase body — buy a creator plan (USD-priced, charged in native TRX).</summary>
public sealed class PurchasePlanDto
{
    /// <summary>Plan code from creator_plans (e.g. "p50", "p200", "p500", "unlimited").</summary>
    [JsonPropertyName("plan_code")] public string? PlanCode { get; set; }
    /// <summary>"monthly" (30 days) or "yearly" (365 days, discounted).</summary>
    [JsonPropertyName("billing_period")] public string? BillingPeriod { get; set; }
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
