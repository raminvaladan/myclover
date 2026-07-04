using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// RBAC guard helpers for admin endpoints — the ASP.NET port of NestJS <c>AdminGuard</c> +
/// <c>CapabilityGuard</c>. Follows the <see cref="LotteryReadService.EnsureCreatorAsync"/> pattern: the
/// helper lives in a service and the controller calls it BEFORE the handler (matching the NestJS
/// guard → handler order). Kept as one shared service so <c>AdminFinanceController</c> and the admin
/// lottery routes reuse a single implementation.
/// </summary>
public sealed class AdminAccessService(Db db)
{
    /// <summary>
    /// AdminGuard replica: allow if the JWT role claim is <c>admin</c>, else fall back to a fresh DB
    /// read (a just-promoted admin may still carry an old role in their token). 403 <c>Admin only</c>
    /// otherwise; 403 <c>Authentication required</c> when there is no user id (defensive — auth-by-default
    /// already 401s an anonymous request before the action runs).
    /// </summary>
    public async Task EnsureAdminAsync(string? userId, string jwtRole, CancellationToken ct = default)
    {
        if (string.IsNullOrEmpty(userId)) throw new ForbiddenException("Authentication required");
        if (jwtRole == "admin") return;

        await using var conn = await db.OpenAsync(ct);
        var role = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select role::text from users where id = @userId::uuid", new { userId }, cancellationToken: ct));
        if (role != "admin") throw new ForbiddenException("Admin only");
    }

    /// <summary>
    /// CapabilityGuard replica — chain AFTER <see cref="EnsureAdminAsync"/>. Reads the caller's
    /// <c>admin_access</c> row: the OWNER (<c>is_owner</c>) always passes; every other admin needs the
    /// named capability set to <c>allow</c>. An <c>approval</c>/<c>block</c>-level admin is denied (403)
    /// on a DIRECT API call — closing the bypass where an approval-level admin could hit an on-chain
    /// endpoint straight from the API (the approval flow instead runs under an approver's session, who
    /// holds <c>allow</c>). No row (maybeSingle null) → denied. The 403 message uses a curly apostrophe
    /// (U+2019), byte-exact with NestJS.
    /// </summary>
    public async Task EnsureCapabilityAsync(string? userId, string capability, CancellationToken ct = default)
    {
        if (string.IsNullOrEmpty(userId)) throw new ForbiddenException("Authentication required");

        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<(bool IsOwner, string? State)?>(new CommandDefinition(
            "select is_owner, permissions ->> @capability as state from admin_access where user_id = @userId::uuid",
            new { userId, capability }, cancellationToken: ct));

        if (row is { IsOwner: true }) return;
        if (row?.State == "allow") return;

        throw new ForbiddenException("You don’t have permission for this action");
    }
}
