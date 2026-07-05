using System.Threading.RateLimiting;
using Clover.Api.Auth;
using Clover.Core.Config;
using Microsoft.AspNetCore.RateLimiting;

namespace Clover.Api.Infrastructure;

/// <summary>Named rate-limit policies applied to sensitive endpoints via <c>[EnableRateLimiting]</c>.</summary>
public static class RateLimitPolicies
{
    public const string Register = "auth-register";
    public const string Login = "auth-login";
    public const string Forgot = "auth-forgot";
    public const string BuyTicket = "buy-ticket";
}

/// <summary>
/// Rate limiting for Clover.Api (pre-launch hardening — restores what the NestJS <c>@nestjs/throttler</c>
/// enforced before the .NET cutover; auth + buyTicket were left unthrottled after it).
///
/// Uses ASP.NET's built-in <see cref="RateLimiter"/> with in-process fixed-window buckets — correct for
/// the current single-instance (PM2 fork ×1) api. A <c>GlobalLimiter</c> caps every endpoint per
/// authenticated user (or per client IP when anonymous); the sensitive routes stack a tighter named
/// bucket on top. Rejections return the NestJS <c>ThrottlerException</c> 429 body the clients expect.
///
/// SCALE NOTE: buckets are per-process. If the api is ever scaled past one instance, back these with the
/// shared Garnet (<c>clover-redis</c> :6379) via <c>CloverOptions.RedisUrl</c> so limits are enforced
/// across instances (mirror the NestJS ResilientThrottlerStorage — Redis must never be a SPOF, keep the
/// in-memory path as the graceful fallback). Today, in-process == correct.
/// </summary>
public static class RateLimitingExtensions
{
    public static IServiceCollection AddCloverRateLimiting(this IServiceCollection services, CloverOptions clover)
    {
        var t = clover.Throttle;
        var window = TimeSpan.FromMilliseconds(t.TtlMs <= 0 ? 60_000 : t.TtlMs);

        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;

            // Global bucket: one per authenticated user, or per client IP when anonymous. Applies to
            // every endpoint; the per-endpoint policies below add a second (tighter) bucket on top.
            options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(ctx =>
                Bucket($"global:{ClientKey(ctx, t)}", t.Limit, window));

            AddNamed(options, RateLimitPolicies.Register, t.Register, window, byUser: false, t);
            AddNamed(options, RateLimitPolicies.Login, t.Login, window, byUser: false, t);
            AddNamed(options, RateLimitPolicies.Forgot, t.Forgot, window, byUser: false, t);
            AddNamed(options, RateLimitPolicies.BuyTicket, t.BuyTicket, window, byUser: true, t);

            // NestJS ThrottlerException 429 body shape + Retry-After (seconds).
            options.OnRejected = async (context, ct) =>
            {
                var res = context.HttpContext.Response;
                if (context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
                    res.Headers["Retry-After"] = ((int)Math.Ceiling(retryAfter.TotalSeconds)).ToString();
                res.StatusCode = StatusCodes.Status429TooManyRequests;
                res.ContentType = "application/json";
                await res.WriteAsync(
                    "{\"statusCode\":429,\"message\":\"ThrottlerException: Too Many Requests\",\"error\":\"Too Many Requests\"}",
                    ct);
            };
        });

        return services;
    }

    private static void AddNamed(RateLimiterOptions options, string name, int permit, TimeSpan window, bool byUser, CloverOptions.ThrottleOptions t)
        => options.AddPolicy(name, ctx => Bucket($"{name}:{(byUser ? UserKey(ctx) : IpKey(ctx, t))}", permit, window));

    private static RateLimitPartition<string> Bucket(string key, int permit, TimeSpan window)
        => RateLimitPartition.GetFixedWindowLimiter(key, _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = Math.Max(1, permit),
            Window = window,
            QueueLimit = 0, // no queue — over-limit requests are rejected immediately (429), not delayed.
            AutoReplenishment = true,
        });

    /// <summary>Authenticated → the user is the natural bucket; anonymous → the client IP.</summary>
    private static string ClientKey(HttpContext ctx, CloverOptions.ThrottleOptions t)
    {
        var uid = ctx.User.UserId();
        return !string.IsNullOrEmpty(uid) ? $"u:{uid}" : IpKey(ctx, t);
    }

    private static string UserKey(HttpContext ctx)
    {
        var uid = ctx.User.UserId();
        return !string.IsNullOrEmpty(uid) ? $"u:{uid}" : $"ip:{ctx.Connection.RemoteIpAddress}";
    }

    private static string IpKey(HttpContext ctx, CloverOptions.ThrottleOptions t)
    {
        if (t.TrustForwardedFor)
        {
            var xff = ctx.Request.Headers["X-Forwarded-For"].FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(xff))
                return $"ip:{xff.Split(',')[0].Trim()}";
        }
        return $"ip:{ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown"}";
    }
}
