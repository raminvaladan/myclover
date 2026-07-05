using Clover.Api.Controllers;
using Clover.Api.Infrastructure;
using Clover.Core.Config;
using Microsoft.Extensions.Options;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>AuthService</c>. Registration/login/refresh/reset/logout go through the Supabase
/// GoTrue REST API (<see cref="GoTrueClient"/>) instead of supabase-js; the identity contract (the JWTs
/// clients receive) is unchanged. On register a user row is created and a TRON wallet is provisioned
/// best-effort in the Go service. Error statuses/messages mirror the NestJS exceptions exactly.
/// </summary>
public sealed class AuthService(
    GoTrueClient goTrue,
    UsersService users,
    WalletServiceClient wallet,
    IOptions<CloverOptions> options,
    ILogger<AuthService> logger)
{
    private readonly CloverOptions _cfg = options.Value;

    // POST /auth/register → 201 { message, user:{ id, email, username } }.
    public async Task<object> RegisterAsync(RegisterDto dto, CancellationToken ct = default)
    {
        if (await users.ExistsByUsernameAsync(dto.Username!, ct))
            throw new ConflictException("این نام کاربری قبلاً ثبت شده");

        var created = await goTrue.AdminCreateUserAsync(dto.Email!, dto.Password!, dto.Username!, ct);
        if (created.UserId is null)
        {
            // NestJS: only the substring "already registered" maps to 409; everything else is a raw 400.
            if (created.Error is not null && created.Error.Contains("already registered"))
                throw new ConflictException("این ایمیل قبلاً ثبت شده");
            logger.LogError("Supabase createUser error: {Error}", created.Error);
            throw new BadRequestException(created.Error ?? "Registration failed");
        }

        var userId = created.UserId;

        var referredById = string.IsNullOrEmpty(dto.ReferralCode)
            ? null
            : await users.FindIdByReferralCodeAsync(dto.ReferralCode!, ct);

        await users.CreateAsync(new CreateUserData(userId, dto.Email!, dto.Username!, referredById), ct);

        try
        {
            await wallet.CreateWalletAsync(userId, null, ct);
        }
        catch (Exception err)
        {
            logger.LogWarning("Wallet creation deferred for {UserId}: {Message}", userId, err.Message);
        }

        return new
        {
            message = "ثبت نام موفق",
            user = new { id = userId, email = dto.Email, username = dto.Username },
        };
    }

    // POST /auth/login → 200 { access_token, refresh_token, expires_at, user:{ id, email, username, role } }.
    public async Task<object> LoginAsync(LoginDto dto, CancellationToken ct = default)
    {
        var session = await goTrue.SignInAsync(dto.Email!, dto.Password!, ct);
        if (session is null)
            throw new UnauthorizedException("ایمیل یا رمز عبور اشتباه است");

        var user = await users.FindByIdAsync(session.UserId, ct);

        return new
        {
            access_token = session.AccessToken,
            refresh_token = session.RefreshToken,
            expires_at = session.ExpiresAt,
            user = new { id = user.Id, email = user.Email, username = user.Username, role = user.Role },
        };
    }

    // POST /auth/refresh → 200 { access_token, refresh_token, expires_at }.
    public async Task<object> RefreshTokenAsync(RefreshTokenDto dto, CancellationToken ct = default)
    {
        var session = await goTrue.RefreshAsync(dto.RefreshToken!, ct);
        if (session is null)
            throw new UnauthorizedException("Refresh token نامعتبر است");

        return new
        {
            access_token = session.AccessToken,
            refresh_token = session.RefreshToken,
            expires_at = session.ExpiresAt,
        };
    }

    // POST /auth/forgot-password → 200 { message }. Always the same message (no account enumeration).
    public async Task<object> ForgotPasswordAsync(string email, CancellationToken ct = default)
    {
        await goTrue.RecoverAsync(email, $"{_cfg.FrontendUrl.TrimEnd('/')}/reset-password", ct);
        return new { message = "اگر ایمیل شما در سیستم باشد، لینک بازیابی ارسال شد" };
    }

    // POST /auth/reset-password → 200 { message }. The x-reset-token header IS the user id (verbatim,
    // matching the existing NestJS behaviour); an invalid/expired token → GoTrue error → 400.
    public async Task<object> ResetPasswordAsync(string userId, string newPassword, CancellationToken ct = default)
    {
        var ok = await goTrue.AdminUpdatePasswordAsync(userId, newPassword, ct);
        if (!ok)
            throw new BadRequestException("لینک بازیابی نامعتبر یا منقضی شده");
        return new { message = "رمز عبور با موفقیت تغییر کرد" };
    }

    // GET /auth/me → 200 the profile JSON (built in Postgres for timestamp parity).
    public Task<string> GetMeJsonAsync(string userId, CancellationToken ct = default)
        => users.GetMeJsonAsync(userId, ct);

    // POST /auth/logout → 200 { message }. GoTrue sign-out is best-effort.
    public async Task<object> LogoutAsync(string accessToken, CancellationToken ct = default)
    {
        await goTrue.SignOutAsync(accessToken, ct);
        return new { message = "خروج موفق" };
    }
}
