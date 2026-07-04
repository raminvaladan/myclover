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
/// Wire body keys are camelCase (role/label/id/amountUsdt/toAddress/amountTrx) — the global camelCase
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

    // POST /api/v1/admin/finance/gas-topup — money (TRX out).
    [HttpPost("gas-topup")]
    public async Task<IActionResult> GasTopup([FromBody] GasTopupDto? dto, CancellationToken ct)
    {
        await GateAsync(ct);
        var d = dto ?? new GasTopupDto();
        ValidateGasTopup(d);
        return Ok(await svc.GasTopupAsync(d.ToAddress!, d.AmountTrx!.Value, ct));
    }

    // ── DTO validation: mirror class-validator messages (property → decorator order) ──

    private static void ValidateRole(string? role, List<string> errors)
    {
        if (role is not ("platform_fee" or "gas"))
            errors.Add("role must be one of the following values: platform_fee, gas");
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

    private static void ValidateGasTopup(GasTopupDto dto)
    {
        var errors = new List<string>();
        if (dto.ToAddress is null)
        {
            errors.Add("toAddress must be a string");
            errors.Add("toAddress should not be empty");
        }
        else if (dto.ToAddress.Length == 0)
        {
            errors.Add("toAddress should not be empty");
        }
        if (dto.AmountTrx is null)
        {
            errors.Add("amountTrx must be a number conforming to the specified constraints");
            errors.Add("amountTrx must not be less than 1");
        }
        else if (dto.AmountTrx < 1)
        {
            errors.Add("amountTrx must not be less than 1");
        }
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

/// <summary>POST /admin/finance/gas-topup body — { toAddress, amountTrx }.</summary>
public sealed class GasTopupDto
{
    public string? ToAddress { get; set; }
    public double? AmountTrx { get; set; }
}
