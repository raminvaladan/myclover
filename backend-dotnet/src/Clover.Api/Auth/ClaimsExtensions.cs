using System.Security.Claims;

namespace Clover.Api.Auth;

/// <summary>Custom claim types derived from the Supabase JWT's user_metadata.</summary>
public static class CloverClaims
{
    public const string Role = "clover:role";
    public const string Username = "clover:username";
}

/// <summary>
/// Reads the request identity the same way NestJS's <c>@CurrentUser()</c> did:
/// id = sub, role = user_metadata.role || 'user', username = user_metadata.username.
/// </summary>
public static class ClaimsExtensions
{
    public static string? UserId(this ClaimsPrincipal user)
        => user.FindFirst("sub")?.Value ?? user.Identity?.Name;

    public static string Role(this ClaimsPrincipal user)
        => user.FindFirst(CloverClaims.Role)?.Value ?? "user";

    public static string? Username(this ClaimsPrincipal user)
        => user.FindFirst(CloverClaims.Username)?.Value;

    public static string? Email(this ClaimsPrincipal user)
        => user.FindFirst("email")?.Value;

    /// <summary>The authenticated user id, or throws 401-equivalent when absent.</summary>
    public static string RequireUserId(this ClaimsPrincipal user)
        => user.UserId() ?? throw new UnauthorizedAccessException("Missing user id (sub) claim.");
}
