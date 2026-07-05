using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/auth/* — port of NestJS <c>AuthController</c>. Public routes (register/login/refresh/
/// forgot/reset) are <c>[AllowAnonymous]</c>; logout/me require a valid JWT (global fallback policy).
/// Body validation reproduces the class-validator messages the NestJS ValidationPipe emitted (as a
/// message array); HTTP status codes match the NestJS decorators (register → 201, the rest → 200).
/// </summary>
[ApiController]
[Route("auth")]
public sealed partial class AuthController(AuthService auth) : ControllerBase
{
    [AllowAnonymous]
    [EnableRateLimiting(RateLimitPolicies.Register)]
    [HttpPost("register")]
    public async Task<IActionResult> Register([FromBody] RegisterDto dto, CancellationToken ct)
    {
        ValidateRegister(dto);
        return StatusCode(201, await auth.RegisterAsync(dto, ct));
    }

    [AllowAnonymous]
    [EnableRateLimiting(RateLimitPolicies.Login)]
    [HttpPost("login")]
    public async Task<IActionResult> Login([FromBody] LoginDto dto, CancellationToken ct)
    {
        ValidateLogin(dto);
        return Ok(await auth.LoginAsync(dto, ct));
    }

    [AllowAnonymous]
    [HttpPost("refresh")]
    public async Task<IActionResult> Refresh([FromBody] RefreshTokenDto dto, CancellationToken ct)
    {
        if (dto.RefreshToken is null) throw new ValidationException("refresh_token must be a string");
        return Ok(await auth.RefreshTokenAsync(dto, ct));
    }

    [AllowAnonymous]
    [EnableRateLimiting(RateLimitPolicies.Forgot)]
    [HttpPost("forgot-password")]
    public async Task<IActionResult> ForgotPassword([FromBody] ForgotPasswordDto dto, CancellationToken ct)
    {
        if (!IsEmail(dto.Email)) throw new ValidationException("email must be an email");
        return Ok(await auth.ForgotPasswordAsync(dto.Email!, ct));
    }

    [AllowAnonymous]
    [HttpPost("reset-password")]
    public async Task<IActionResult> ResetPassword(
        [FromBody] ResetPasswordDto dto,
        [FromHeader(Name = "x-reset-token")] string? token,
        CancellationToken ct)
    {
        ValidateReset(dto);
        // The x-reset-token header value is used verbatim as the user id (existing NestJS behaviour).
        return Ok(await auth.ResetPasswordAsync(token!, dto.Password!, ct));
    }

    [HttpPost("logout")]
    public async Task<IActionResult> Logout([FromHeader(Name = "Authorization")] string? authorization, CancellationToken ct)
    {
        var token = authorization?.Replace("Bearer ", "");
        return Ok(await auth.LogoutAsync(token ?? "", ct));
    }

    [HttpGet("me")]
    public async Task<IActionResult> Me(CancellationToken ct)
        => RawJson.Ok(await auth.GetMeJsonAsync(User.RequireUserId(), ct));

    // ── Validation: mirror class-validator constraints + messages, in property → decorator order ──
    // (A missing/non-string field fails every string constraint, so all its messages are emitted —
    //  same as class-validator running each validator independently. See CommentController precedent.)
    private static void ValidateRegister(RegisterDto dto)
    {
        var errors = new List<string>();

        if (!IsEmail(dto.Email)) errors.Add("ایمیل معتبر وارد کنید");

        if (dto.Password is null)
        {
            errors.Add("password must be a string");
            errors.Add("رمز عبور حداقل ۸ کاراکتر باشد");
            errors.Add("رمز عبور حداکثر ۶۴ کاراکتر باشد");
            errors.Add("رمز عبور باید شامل حرف بزرگ، کوچک، عدد و کاراکتر خاص باشد");
        }
        else
        {
            if (dto.Password.Length < 8) errors.Add("رمز عبور حداقل ۸ کاراکتر باشد");
            if (dto.Password.Length > 64) errors.Add("رمز عبور حداکثر ۶۴ کاراکتر باشد");
            if (!PasswordComplexity().IsMatch(dto.Password)) errors.Add("رمز عبور باید شامل حرف بزرگ، کوچک، عدد و کاراکتر خاص باشد");
        }

        if (dto.Username is null)
        {
            errors.Add("username must be a string");
            errors.Add("نام کاربری حداقل ۳ کاراکتر");
            errors.Add("نام کاربری حداکثر ۳۰ کاراکتر");
            errors.Add("نام کاربری فقط حروف، عدد و _ مجاز است");
        }
        else
        {
            if (dto.Username.Length < 3) errors.Add("نام کاربری حداقل ۳ کاراکتر");
            if (dto.Username.Length > 30) errors.Add("نام کاربری حداکثر ۳۰ کاراکتر");
            if (!UsernamePattern().IsMatch(dto.Username)) errors.Add("نام کاربری فقط حروف، عدد و _ مجاز است");
        }

        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    private static void ValidateLogin(LoginDto dto)
    {
        var errors = new List<string>();
        if (!IsEmail(dto.Email)) errors.Add("ایمیل معتبر وارد کنید");
        if (dto.Password is null)
        {
            errors.Add("password must be a string");
            errors.Add("password must be longer than or equal to 1 characters");
        }
        else if (dto.Password.Length < 1)
        {
            errors.Add("password must be longer than or equal to 1 characters");
        }
        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    private static void ValidateReset(ResetPasswordDto dto)
    {
        var errors = new List<string>();
        if (dto.Password is null)
        {
            errors.Add("password must be a string");
            errors.Add("password must be longer than or equal to 8 characters");
            errors.Add("رمز عبور باید شامل حرف بزرگ، کوچک، عدد و کاراکتر خاص باشد");
        }
        else
        {
            if (dto.Password.Length < 8) errors.Add("password must be longer than or equal to 8 characters");
            if (!PasswordComplexity().IsMatch(dto.Password)) errors.Add("رمز عبور باید شامل حرف بزرگ، کوچک، عدد و کاراکتر خاص باشد");
        }
        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    // class-validator @IsEmail (validator.js) is stricter than this, but this accepts the same
    // well-formed addresses; edge-case parity is covered by Ramin's E2E, not unit divergence here.
    private static bool IsEmail(string? value)
        => !string.IsNullOrEmpty(value) && EmailPattern().IsMatch(value);

    [GeneratedRegex(@"^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])")]
    private static partial Regex PasswordComplexity();

    [GeneratedRegex(@"^[a-zA-Z0-9_]+$")]
    private static partial Regex UsernamePattern();

    [GeneratedRegex(@"^[^\s@]+@[^\s@]+\.[^\s@]+$")]
    private static partial Regex EmailPattern();
}

// ── DTOs (snake_case wire keys where they differ from camelCase) ──────────────
public sealed class RegisterDto
{
    public string? Email { get; set; }
    public string? Password { get; set; }
    public string? Username { get; set; }

    [JsonPropertyName("referral_code")]
    public string? ReferralCode { get; set; }
}

public sealed class LoginDto
{
    public string? Email { get; set; }
    public string? Password { get; set; }
}

public sealed class RefreshTokenDto
{
    [JsonPropertyName("refresh_token")]
    public string? RefreshToken { get; set; }
}

public sealed class ForgotPasswordDto
{
    public string? Email { get; set; }
}

public sealed class ResetPasswordDto
{
    public string? Password { get; set; }
}
