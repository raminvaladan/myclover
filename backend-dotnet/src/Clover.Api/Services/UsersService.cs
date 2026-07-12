using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>UsersService</c> — the shared user-row surface (no controller of its own; the
/// <c>auth</c> module is its only live caller). <see cref="FindByIdAsync"/> returns a typed record
/// (callers reshape); <see cref="GetMeJsonAsync"/> ships JSON built in Postgres so timestamps stay
/// byte-parity with the PostgREST original the shipped clients parse. The user row is created by the
/// <c>handle_new_auth_user</c> trigger (role='user', generated referral_code); <see cref="CreateAsync"/>
/// upserts to record <c>referred_by</c> without colliding with that trigger.
/// </summary>
public sealed class UsersService(Db db)
{
    // UPSERT the user row. The `on_auth_user_created` trigger (handle_new_auth_user) already inserts the
    // row (role='user', generated username/referral_code/country) the moment GoTrue creates the auth user,
    // so a bare INSERT collides on users_pkey. `on conflict (id) do update` records referred_by — the one
    // field the trigger can't know — and stays a no-op on role/status. role/status enums need the
    // ::user_role / ::user_status casts. A failure is a plain 500 (matching NestJS `throw new Error(…)`).
    public async Task CreateAsync(CreateUserData data, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into users (id, email, username, referred_by, role, status)
                values (@Id::uuid, @Email, @Username, @ReferredBy::uuid, 'user'::user_role, 'active'::user_status)
                on conflict (id) do update set referred_by = excluded.referred_by
                """,
                new { data.Id, data.Email, data.Username, data.ReferredBy }, cancellationToken: ct));
        }
        catch (PostgresException e)
        {
            throw new Exception($"Create user failed: {e.MessageText}");
        }
    }

    // findById → typed record (login reshapes it into { id, email, username, role }). Missing → 404,
    // exactly like the NestJS NotFoundException. role cast to text so Npgsql returns the label string.
    public async Task<AuthUser> FindByIdAsync(string id, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var user = await conn.QuerySingleOrDefaultAsync<AuthUser?>(new CommandDefinition(
            "select id, email, username, role::text as role from users where id = @id::uuid",
            new { id }, cancellationToken: ct));
        if (user is null)
            throw new NotFoundException("کاربر یافت نشد");
        return user;
    }

    // getMe → JSON built in Postgres in the exact NestJS key order (status dropped). Missing → 404.
    public async Task<string> GetMeJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.QuerySingleOrDefaultAsync<string>(new CommandDefinition(
            """
            select json_build_object(
              'id', id,
              'email', email,
              'username', username,
              'role', role,
              'referral_code', referral_code,
              'social_platform', social_platform,
              'social_handle', social_handle,
              'social_followers', social_followers,
              'creator_verified_at', creator_verified_at,
              'created_at', created_at
            )::text
            from users where id = @userId::uuid
            """,
            new { userId }, cancellationToken: ct));
        if (json is null)
            throw new NotFoundException("کاربر یافت نشد");
        return json;
    }

    // true if the username is already taken (HEAD count in NestJS).
    public async Task<bool> ExistsByUsernameAsync(string username, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var count = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            "select count(*) from users where username = @username",
            new { username }, cancellationToken: ct));
        return count > 0;
    }

    // Resolve a referral code to a user id, or null when unknown (NestJS: .single() error → null).
    public async Task<string?> FindIdByReferralCodeAsync(string code, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var id = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "select id from users where referral_code = @code",
            new { code }, cancellationToken: ct));
        return id?.ToString();
    }
}

/// <summary>Payload for creating a user row (id comes from GoTrue; referredBy resolved from a code).</summary>
public sealed record CreateUserData(string Id, string Email, string Username, string? ReferredBy);

/// <summary>The subset of a user row the auth flows reshape (login → { id, email, username, role }).</summary>
public sealed record AuthUser(Guid Id, string Email, string Username, string Role);
