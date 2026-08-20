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

    /* ═══════════════════════ Marketplace A6 ═══════════════════════ */

    /// <summary>
    /// <c>POST /auctions/{id}/bid</c> — per authenticated user.
    ///
    /// <para><b>The number is justified against the 300 s anti-snipe window, because refusing a
    /// genuine last-second bid does the same harm sniping does.</b> 20/min is 100 permitted bids
    /// inside a full anti-snipe window; a bidder raising a maximum has to read the board, pick a
    /// number and submit it, so a sustained one-every-three-seconds is already past deliberate
    /// bidding, and the endgame bidder who matters places a handful. What it actually buys is a 3×
    /// cut in the row-lock contention ONE account can aim at a single <c>auctions</c> row — and the
    /// cheap abuse is a flood of REFUSED bids (<c>too_low</c>), which take the same lock and do the
    /// same work as accepted ones while costing the attacker no authorisation at all.</para>
    /// </summary>
    public const string AuctionBid = "auction-bid";

    /// <summary>
    /// <c>GET /auctions/{id}/affordability</c> — per authenticated user.
    ///
    /// <para><b>🩸 This, not <c>bid</c>, is the route that most needed a bucket.</b> It reads the
    /// chain over HTTP on EVERY call, so it is the cheapest way to make this platform hammer the Go
    /// wallet service on somebody else's behalf; <c>bid</c> at least takes a lock and does real
    /// work. Legitimate use is one call when the bid box opens plus one after each bid lands, so it
    /// sits just above <see cref="AuctionBid"/>: 20 bids plus five openings.</para>
    /// </summary>
    public const string AuctionQuote = "auction-quote";

    /// <summary>
    /// The auction writes that are not a bid — buy-now, retract, a second-chance answer, a question,
    /// an answer, a listing, a saved search. Per authenticated user, and <see cref="BuyTicket"/>'s
    /// shape: none of these is a thing a person does twice in six seconds, and the Q&amp;A pair runs
    /// text moderation on every call.
    /// </summary>
    public const string AuctionWrite = "auction-write";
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

            // A6. All three are byUser: an auction write needs a session, so the IP fallback below is
            // only ever reached by a caller the action is about to refuse anyway.
            AddNamed(options, RateLimitPolicies.AuctionBid, t.AuctionBid, window, byUser: true, t);
            AddNamed(options, RateLimitPolicies.AuctionQuote, t.AuctionQuote, window, byUser: true, t);
            AddNamed(options, RateLimitPolicies.AuctionWrite, t.AuctionWrite, window, byUser: true, t);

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
        => options.AddPolicy(name, ctx => Bucket($"{name}:{(byUser ? UserKey(ctx, t) : IpKey(ctx, t))}", permit, window));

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

    private static string UserKey(HttpContext ctx, CloverOptions.ThrottleOptions t)
    {
        var uid = ctx.User.UserId();
        return !string.IsNullOrEmpty(uid) ? $"u:{uid}" : IpKey(ctx, t);
    }

    /// <summary>
    /// Which client this request belongs to, when there is no session to key on.
    ///
    /// <para><b>🩸🩸 A6 found this returning the SAME key for every anonymous caller on the platform,
    /// and proved it on production.</b> The api binds <c>127.0.0.1:5080</c> and nginx proxies to it,
    /// so <c>Connection.RemoteIpAddress</c> is the LOOPBACK address on every single request. With
    /// <c>TrustForwardedFor</c> false (its default, and what production runs) this method answered
    /// <c>ip:127.0.0.1</c> to everyone — so <c>auth-login</c> was not "10 attempts per attacker per
    /// minute", it was <b>ten logins per minute for the entire internet</b>, <c>auth-register</c> five,
    /// <c>auth-forgot</c> three, and the global bucket sixty. Nobody had noticed because the box has
    /// never carried enough anonymous traffic to reach any of them (0 rejections in the whole nginx
    /// log history) — the first burst of real visitors would have been the discovery.</para>
    ///
    /// <para><b>Proven, not reasoned:</b> four <c>POST /auth/forgot-password</c> requests carrying four
    /// DIFFERENT <c>X-Forwarded-For</c> values, and the fourth came back 429. Separate clients, one
    /// bucket.</para>
    ///
    /// <para><b>🎯 <c>X-Real-IP</c> is the header to trust here, and the reason is specific.</b> nginx
    /// sets it with <c>proxy_set_header X-Real-IP $remote_addr</c>, which OVERWRITES whatever the
    /// caller sent — so it cannot be spoofed from outside. <c>X-Forwarded-For</c> is the opposite
    /// trap: nginx uses <c>$proxy_add_x_forwarded_for</c>, which APPENDS, so the leftmost hop is
    /// whatever the client put there and reading <c>Split(',')[0]</c> hands an attacker a fresh bucket
    /// per request. And because <c>set_real_ip_from</c> covers the Cloudflare ranges with
    /// <c>real_ip_header CF-Connecting-IP</c>, nginx's <c>$remote_addr</c> is already the true visitor
    /// rather than Cloudflare's edge.</para>
    ///
    /// <para>⚠️ The trust boundary this assumes, stated: only nginx can reach the api at all (it binds
    /// loopback, and ufw allows 80/443 from Cloudflare only). A header is trustworthy exactly as far
    /// as that holds. Set <see cref="CloverOptions.ThrottleOptions.RealIpHeader"/> to empty to fall
    /// back to the connection address if the api is ever exposed directly.</para>
    /// </summary>
    private static string IpKey(HttpContext ctx, CloverOptions.ThrottleOptions t)
    {
        if (!string.IsNullOrWhiteSpace(t.RealIpHeader))
        {
            var real = ctx.Request.Headers[t.RealIpHeader].FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(real))
                return $"ip:{real.Trim()}";
        }

        // Kept for a deployment that fronts the api with something that only speaks XFF. 🩸 The
        // RIGHTMOST hop is the one the trusted proxy appended; the leftmost is the client's own.
        if (t.TrustForwardedFor)
        {
            var xff = ctx.Request.Headers["X-Forwarded-For"].FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(xff))
            {
                var hops = xff.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                if (hops.Length > 0) return $"ip:{hops[^1]}";
            }
        }

        return $"ip:{ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown"}";
    }
}
