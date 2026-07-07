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
/// Wire body keys are camelCase (role/label/id/amountUsdt/toAddress/amount) — the global camelCase
/// JSON policy binds them to the PascalCase DTO properties, matching what the webapp engine sends.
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

    // POST /api/v1/admin/finance/sweep — money (USDT out). Empty body {} = sweep all (balance − reserve).
    [HttpPost("sweep")]
    public async Task<IActionResult> Sweep([FromBody] SweepDto? dto, CancellationToken ct)
    {
        await GateAsync(ct);
        var d = dto ?? new SweepDto();
        ValidateSweep(d);
        return Ok(await svc.SweepAsync(d.AmountUsdt, ct));
    }

    // POST /api/v1/admin/finance/withdraw — money (native out). Moves accrued platform_fee / pro funds to
    // an external owner-controlled address (fee-from-amount; the wallet keeps a native burn headroom).
    [HttpPost("withdraw")]
    public async Task<IActionResult> Withdraw([FromBody] WithdrawDto? dto, CancellationToken ct)
    {
        await GateAsync(ct);
        var d = dto ?? new WithdrawDto();
        ValidateWithdraw(d);
        return Ok(await svc.WithdrawAsync(d.Role!, d.ToAddress!.Trim(), d.Amount!.Value, ct));
    }

    // ── DTO validation: mirror class-validator messages (property → decorator order) ──

    private static void ValidateRole(string? role, List<string> errors)
    {
        if (role is not ("platform_fee" or "pro"))
            errors.Add("role must be one of the following values: platform_fee, pro");
    }

    private static void ValidateGenerate(GenerateWalletDto dto)
    {
        var errors = new List<string>();
        ValidateRole(dto.Role, errors);
        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    private static void ValidateIdRole(string? id, string? role)
    {
        var errors = new List<string>();
        if (id is null || !Guid.TryParse(id, out _)) errors.Add("id must be a UUID");
        ValidateRole(role, errors);
        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    private static void ValidateSweep(SweepDto dto)
    {
        // amountUsdt is optional; when present it must be ≥ 0.000001 (@IsOptional @IsNumber @Min).
        if (dto.AmountUsdt is < 0.000001)
            throw new ValidationException("amountUsdt must not be less than 0.000001");
    }

    private static void ValidateWithdraw(WithdrawDto dto)
    {
        var errors = new List<string>();
        ValidateRole(dto.Role, errors);
        if (dto.ToAddress is null || dto.ToAddress.Trim().Length == 0)
            errors.Add("toAddress should not be empty");
        if (dto.Amount is null)
            errors.Add("amount must be a number conforming to the specified constraints");
        else if (dto.Amount <= 0)
            errors.Add("amount must be greater than 0");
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

/// <summary>POST /admin/finance/sweep body — { amountUsdt? } (omit to sweep balance − reserve).</summary>
public sealed class SweepDto
{
    public double? AmountUsdt { get; set; }
}

/// <summary>POST /admin/finance/withdraw body — { role: 'platform_fee'|'pro', toAddress, amount }.</summary>
public sealed class WithdrawDto
{
    public string? Role { get; set; }
    public string? ToAddress { get; set; }
    public double? Amount { get; set; }
}
