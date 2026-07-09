using System.Globalization;
using System.Security.Cryptography;
using Clover.Api.Controllers;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Creator Access — Path 1 (social-proof application). Under the Creator Access policy a regular user
/// cannot host lotteries; to become a creator they apply with proof of a ≥50k-follower channel that
/// posted a promo carrying their unique code, then an admin reviews it (the approve/reject + role grant
/// lives in the webapp admin registry). This service owns the APPLICANT side: the "Become a Creator"
/// hub bootstrap + start/submit/cancel of an application. Reads build their JSON in Postgres, matching
/// <see cref="SubscriptionService"/>.
/// </summary>
public sealed class CreatorAccessService(Db db, AlertsService alerts)
{
    // Human-friendly, unambiguous code the applicant drops into their promo caption (e.g. "CLVR-7K2M9Q").
    // Crockford-ish base32 (no I/O/0/1) so it survives being read off a screenshot.
    private const string CodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    private static string GenerateCode()
    {
        Span<byte> bytes = stackalloc byte[6];
        RandomNumberGenerator.Fill(bytes);
        var chars = new char[6];
        for (var i = 0; i < 6; i++) chars[i] = CodeAlphabet[bytes[i] % CodeAlphabet.Length];
        return "CLVR-" + new string(chars);
    }

    // GET /creator/access — the "Become a Creator" hub bootstrap: creator status + provenance, the live
    // intake/application config (so the UI shows the follower threshold + code TTL from platform_settings,
    // not a hardcoded copy), and the caller's most-recent application (any status) so the hub can show
    // "draft / submitted / approved / rejected" and offer a fresh start when the last one is closed.
    public async Task<string> GetAccessJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select json_build_object(
              'is_creator', coalesce((select role::text in ('creator','admin') from users where id = @uid::uuid), false),
              'creator_source', (select creator_source from users where id = @uid::uuid),
              'intake', coalesce((select value from platform_settings where key = 'creator_intake'), '{}'::jsonb),
              'config', coalesce((select value from platform_settings where key = 'creator_application'), '{}'::jsonb),
              'application', (
                 select to_jsonb(ca) from creator_applications ca
                 where ca.user_id = @uid::uuid
                 order by ca.created_at desc limit 1),
              -- Path 2 (invitee side): PENDING paid invites waiting for me (free invites grant instantly,
              -- so they never appear here). The hub shows these as an "accept & pay" card.
              'pending_invites', coalesce((
                 select json_agg(json_build_object(
                    'id', ci.id, 'inviter_username', u.username, 'mode', ci.mode,
                    'price_sun', ci.price_sun, 'expires_at', ci.expires_at, 'created_at', ci.created_at
                 ) order by ci.created_at desc)
                 from creator_invitations ci left join users u on u.id = ci.inviter_id
                 where ci.invitee_id = @uid::uuid and ci.status = 'pending'
                   and ci.mode = 'paid' and ci.expires_at > now()), '[]'::json),
              'native_symbol', coalesce((select native_symbol from chains where code = active_network_dbvalue()), 'TRX'),
              'native_decimals', coalesce((select native_decimals from chains where code = active_network_dbvalue()), 6)
            )::text
            """,
            new { uid = userId }, cancellationToken: ct));
        return json ?? """{"is_creator":false,"creator_source":null,"intake":{},"config":{},"application":null}""";
    }

    // POST /creator/application/start — open a draft application and mint the unique code the applicant
    // must post BEFORE they can submit proof. Guards: not already a creator/admin, intake open, and no
    // application already in progress (the partial unique index is the authoritative backstop).
    public async Task<string> StartApplicationJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var role = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select role::text from users where id = @uid::uuid", new { uid = userId }, cancellationToken: ct));
        if (role is "creator" or "admin")
            throw new BadRequestException("You are already a creator.");

        var mode = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select value->>'mode' from platform_settings where key = 'creator_intake'", cancellationToken: ct));
        if (mode is not null && mode != "open")
            throw new BadRequestException("Creator applications are paused right now. Please check back soon.");

        var open = await conn.ExecuteScalarAsync<Guid?>(new CommandDefinition(
            "select id from creator_applications where user_id = @uid::uuid and status in ('draft','submitted') limit 1",
            new { uid = userId }, cancellationToken: ct));
        if (open is not null)
            throw new BadRequestException("You already have an application in progress.");

        var ttlDays = await conn.ExecuteScalarAsync<int?>(new CommandDefinition(
            "select (value->>'code_ttl_days')::int from platform_settings where key = 'creator_application'",
            cancellationToken: ct)) ?? 14;

        // Generate + insert; on the (rare) unique-code collision, regenerate and retry. A collision on the
        // open-per-user partial index instead means a concurrent start won the race → friendly message.
        for (var attempt = 0; attempt < 6; attempt++)
        {
            try
            {
                var created = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                    """
                    with ins as (
                      insert into creator_applications (user_id, status, unique_code, code_expires_at)
                      values (@uid::uuid, 'draft', @code, now() + make_interval(days => @ttl))
                      returning *
                    )
                    select to_jsonb(ins)::text from ins
                    """,
                    new { uid = userId, code = GenerateCode(), ttl = ttlDays }, cancellationToken: ct));
                return created ?? throw new BadRequestException("Could not start the application. Please try again.");
            }
            catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
            {
                if (e.ConstraintName?.Contains("open_per_user", StringComparison.Ordinal) == true)
                    throw new BadRequestException("You already have an application in progress.");
                // unique_code collision → loop and regenerate
            }
        }
        throw new BadRequestException("Could not start the application. Please try again.");
    }

    // POST /creator/application/submit — attach the proof + social details to the open draft and move it
    // into the admin review queue. Validates the follower threshold from config and the required proof
    // fields; the screenshot + post URL are the human-reviewed evidence. Best-effort admin alert on submit.
    public async Task<string> SubmitApplicationJsonAsync(string userId, SubmitCreatorApplicationDto dto, CancellationToken ct = default)
    {
        var platform = dto.SocialPlatform?.Trim() ?? "";
        var handle = dto.SocialHandle?.Trim() ?? "";
        var socialUrl = dto.SocialUrl?.Trim() ?? "";
        var postUrl = dto.PostUrl?.Trim() ?? "";
        var screenshot = dto.ScreenshotUrl?.Trim() ?? "";
        var avgPart = dto.AvgParticipation?.Trim();
        var description = dto.Description?.Trim();
        var followers = dto.FollowerCount ?? 0;

        if (platform.Length == 0) throw new BadRequestException("Choose the platform of your channel.");
        if (socialUrl.Length == 0) throw new BadRequestException("Add the link to your channel or page.");
        if (postUrl.Length == 0) throw new BadRequestException("Add the link to the promo post you published.");
        if (screenshot.Length == 0) throw new BadRequestException("Upload a screenshot of your published post.");
        if (followers <= 0) throw new BadRequestException("Enter your follower count.");
        if (socialUrl.Length > 500 || postUrl.Length > 500) throw new BadRequestException("A link is too long.");
        if (description is { Length: > 2000 }) throw new BadRequestException("Your note is too long (max 2000 characters).");

        await using var conn = await db.OpenAsync(ct);

        var minFollowers = await conn.ExecuteScalarAsync<int?>(new CommandDefinition(
            "select (value->>'min_followers')::int from platform_settings where key = 'creator_intake'",
            cancellationToken: ct)) ?? 50000;
        if (followers < minFollowers)
            throw new BadRequestException(
                $"Your channel needs at least {minFollowers.ToString("N0", CultureInfo.InvariantCulture)} followers to apply.");

        // Confirm there's an open draft whose code hasn't expired (a clear message beats a silent no-op).
        var draft = await conn.QueryFirstOrDefaultAsync<(Guid Id, DateTime CodeExpiresAt)?>(new CommandDefinition(
            "select id, code_expires_at from creator_applications where user_id = @uid::uuid and status = 'draft' limit 1",
            new { uid = userId }, cancellationToken: ct));
        if (draft is null)
            throw new BadRequestException("No application in progress. Start a new application first.");
        if (draft.Value.CodeExpiresAt < DateTime.UtcNow)
            throw new BadRequestException("Your application code has expired. Please start a new application.");

        var updated = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            """
            with upd as (
              update creator_applications set
                status = 'submitted',
                social_platform = @platform,
                social_handle = @handle,
                social_url = @socialUrl,
                follower_count = @followers,
                avg_participation = @avgPart,
                post_url = @postUrl,
                screenshot_url = @screenshot,
                description = @description,
                submitted_at = now(),
                updated_at = now()
              where user_id = @uid::uuid and status = 'draft'
              returning *
            )
            select to_jsonb(upd)::text from upd
            """,
            new
            {
                uid = userId, platform,
                handle = handle.Length == 0 ? null : handle,
                socialUrl, followers,
                avgPart = string.IsNullOrEmpty(avgPart) ? null : avgPart,
                postUrl, screenshot,
                description = string.IsNullOrEmpty(description) ? null : description,
            }, cancellationToken: ct));
        if (updated is null)
            throw new BadRequestException("No application in progress. Start a new application first.");

        // Signal the admin review queue (best-effort; category is free-text — mirrors the alerts feed).
        var who = handle.Length > 0 ? "@" + handle : platform;
        await alerts.RaiseAsync(new RaiseAlert
        {
            Level = "info",
            Category = "creators",
            Title = "New creator application",
            Detail = $"{who} ({followers.ToString("N0", CultureInfo.InvariantCulture)} followers on {platform}) applied to become a creator.",
            Data = new { user_id = userId, platform, followers },
            Source = "creator-access",
        }, ct);

        return updated;
    }

    // POST /creator/application/cancel — withdraw an in-progress (draft or submitted) application so the
    // user can start over. Terminal applications (approved/rejected/cancelled) are left untouched.
    public async Task<string> CancelApplicationJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var affected = await conn.ExecuteAsync(new CommandDefinition(
            """
            update creator_applications set status = 'cancelled', updated_at = now()
            where user_id = @uid::uuid and status in ('draft','submitted')
            """,
            new { uid = userId }, cancellationToken: ct));
        if (affected == 0) throw new BadRequestException("You have no application in progress to cancel.");
        return """{"ok":true}""";
    }
}
