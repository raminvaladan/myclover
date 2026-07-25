using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/admin/finance/* — admin treasury endpoints (port of NestJS <c>AdminFinanceController</c>).
/// Every route is gated by <see cref="AdminAccessService.EnsureAdminAsync"/> AND the
/// <c>finance.settings</c> capability: CapabilityGuard closes the direct-API bypass so an approval-level
/// finance admin can't move funds straight from the API — those requests must go through the approval
/// queue and run under an approver's session. Guards run BEFORE DTO validation (matching the NestJS
/// guard → pipe → handler order), so a non-capable admin gets 403 rather than a body-validation 400.
///
/// There is no withdraw route: money leaves the treasury only via <c>sweep</c>, to the cold address
/// registered in <c>platform_settings</c> for that role. An admin session — even a fully compromised
/// one — therefore cannot name its own payout destination in a single request.
///
/// Wire body keys are camelCase (role/label/id/amountUsdt) — the global camelCase JSON policy binds
/// them to the PascalCase DTO properties, matching what the webapp engine sends.
/// </summary>
[ApiController]
[Route("admin/finance")]
public sealed class AdminFinanceController(AdminAccessService access, AdminFinanceService svc) : ControllerBase
{
    private const string Capability = "finance.settings";

    // AdminGuard → CapabilityGuard('finance.settings'), in that order (JwtAuthGuard = auth-by-default).
    private async Task GateAsync(CancellationToken ct)
    {
        await access.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        await access.EnsureCapabilityAsync(User.UserId(), Capability, ct);
    }

    // POST /api/v1/admin/finance/wallets/generate
    [HttpPost("wallets/generate")]
    public async Task<IActionResult> Generate([FromBody] GenerateWalletDto? dto, CancellationToken ct)
    {
        await GateAsync(ct);
        var d = dto ?? new GenerateWalletDto();
        ValidateGenerate(d);
        return Ok(await svc.GenerateWalletAsync(d.Role!, d.Label, User.RequireUserId(), ct));
    }

    // POST /api/v1/admin/finance/wallets/set-active
    [HttpPost("wallets/set-active")]
    public async Task<IActionResult> SetActive([FromBody] SetActiveWalletDto? dto, CancellationToken ct)
    {
        await GateAsync(ct);
        var d = dto ?? new SetActiveWalletDto();
        ValidateIdRole(d.Id, d.Role);
        return Ok(await svc.SetActiveWalletAsync(d.Id!, d.Role!, ct));
    }

    // POST /api/v1/admin/finance/wallets/delete
    [HttpPost("wallets/delete")]
    public async Task<IActionResult> Delete([FromBody] DeleteWalletDto? dto, CancellationToken ct)
    {
        await GateAsync(ct);
        var d = dto ?? new DeleteWalletDto();
        ValidateIdRole(d.Id, d.Role);
        return Ok(await svc.DeleteWalletAsync(d.Id!, d.Role!, ct));
    }

    // POST /api/v1/admin/finance/sweep — the ONLY money-out route. Sends the named treasury wallet's
    // balance (minus its reserve + a native burn headroom) to the cold address SAVED IN SETTINGS for that
    // role; the destination can never be supplied by the request. Empty body {} = sweep the platform-fee
    // wallet in full, which is the shape queued approval requests created before Pro sweeping existed use.
    [HttpPost("sweep")]
    public async Task<IActionResult> Sweep([FromBody] SweepDto? dto, CancellationToken ct)
    {
        await GateAsync(ct);
        var d = dto ?? new SweepDto();
        ValidateSweep(d);
        return Ok(await svc.SweepAsync(d.Role ?? "platform_fee", d.AmountUsdt, ct));
    }

    // ── DTO validation: mirror class-validator messages (property → decorator order) ──

    /// <summary>
    /// Roles that may be SWEPT to cold storage. Deliberately NOT the same set as the manageable roles
    /// below: <c>games_escrow</c> holds stakes in transit — coin the platform owes a winner it has not
    /// paid yet — so a sweep of it could carry away somebody else's money between the two settlement
    /// legs. Its accrued rake is real revenue and will get a sweep of its own once the finance panel can
    /// tell the rake apart from the float (games Phase 7). Until then it is not sweepable at all, which
    /// is the safe direction.
    /// </summary>
    private static void ValidateRole(string? role, List<string> errors)
    {
        if (role is not ("platform_fee" or "pro"))
            errors.Add("role must be one of the following values: platform_fee, pro");
    }

    /// <summary>Roles an admin may generate, retire or activate. Includes the games escrow wallet.</summary>
    private static void ValidateManageableRole(string? role, List<string> errors)
    {
        if (role is not ("platform_fee" or "pro" or GameEscrowService.EscrowRole))
            errors.Add($"role must be one of the following values: platform_fee, pro, {GameEscrowService.EscrowRole}");
    }

    private static void ValidateGenerate(GenerateWalletDto dto)
    {
        var errors = new List<string>();
        ValidateManageableRole(dto.Role, errors);
        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    private static void ValidateIdRole(string? id, string? role)
    {
        var errors = new List<string>();
        if (id is null || !Guid.TryParse(id, out _)) errors.Add("id must be a UUID");
        ValidateManageableRole(role, errors);
        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    private static void ValidateSweep(SweepDto dto)
    {
        var errors = new List<string>();
        // role is optional (absent ⇒ platform_fee, the pre-Pro-sweep shape); amountUsdt is optional and,
        // when present, must be ≥ 0.000001 (@IsOptional @IsNumber @Min).
        if (dto.Role is not null) ValidateRole(dto.Role, errors);
        if (dto.AmountUsdt is < 0.000001)
            errors.Add("amountUsdt must not be less than 0.000001");
        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }
}

/// <summary>POST /admin/finance/wallets/generate body — { role: 'platform_fee'|'gas', label? }.</summary>
public sealed class GenerateWalletDto
{
    public string? Role { get; set; }
    public string? Label { get; set; }
}

/// <summary>POST /admin/finance/wallets/set-active body — { id: uuid, role }.</summary>
public sealed class SetActiveWalletDto
{
    public string? Id { get; set; }
    public string? Role { get; set; }
}

/// <summary>POST /admin/finance/wallets/delete body — { id: uuid, role }.</summary>
public sealed class DeleteWalletDto
{
    public string? Id { get; set; }
    public string? Role { get; set; }
}

/// <summary>POST /admin/finance/sweep body — { role?: 'platform_fee'|'pro', amountUsdt? }. Omit role for
/// platform_fee; omit amountUsdt to sweep balance − reserve. There is no destination field by design —
/// the cold address comes from platform_settings.</summary>
public sealed class SweepDto
{
    public string? Role { get; set; }
    public double? AmountUsdt { get; set; }
}
