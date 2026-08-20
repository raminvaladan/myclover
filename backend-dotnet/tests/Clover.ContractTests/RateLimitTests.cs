using System.Net;
using Clover.Api.Infrastructure;
using Clover.Core.Config;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.ContractTests;

/// <summary>
/// In-process verification of the pre-launch rate limiter. Spins up a minimal TestServer that calls the
/// REAL <see cref="RateLimitingExtensions.AddCloverRateLimiting"/> + a test endpoint carrying the actual
/// policy, and asserts the (limit+1)th request is rejected with the NestJS 429 body. No DB/network.
/// </summary>
public class RateLimitTests
{
    private static async Task<WebApplication> StartAsync(CloverOptions clover, Action<WebApplication> map)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddRouting();
        builder.Services.AddCloverRateLimiting(clover);

        var app = builder.Build();
        app.UseRouting();
        app.UseRateLimiter();
        map(app);
        await app.StartAsync();
        return app;
    }

    [Fact]
    public async Task Login_bucket_returns_429_after_the_limit()
    {
        var clover = new CloverOptions();
        clover.Throttle.Login = 3;
        clover.Throttle.Limit = 1000; // keep the global bucket from interfering with the login bucket

        await using var app = await StartAsync(clover, a =>
            a.MapPost("/login", () => Results.Ok()).RequireRateLimiting(RateLimitPolicies.Login));
        var client = app.GetTestClient();

        // The first 3 pass, the 4th is throttled.
        for (var i = 0; i < 3; i++)
            Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/login", null)).StatusCode);

        var rejected = await client.PostAsync("/login", null);
        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);

        var body = await rejected.Content.ReadAsStringAsync();
        Assert.Contains("\"statusCode\":429", body);
        Assert.Contains("Too Many Requests", body);
        Assert.True(rejected.Headers.Contains("Retry-After"));
    }

    [Fact]
    public async Task Global_bucket_throttles_endpoints_without_a_named_policy()
    {
        var clover = new CloverOptions();
        clover.Throttle.Limit = 2; // global default

        await using var app = await StartAsync(clover, a => a.MapGet("/x", () => Results.Ok()));
        var client = app.GetTestClient();

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/x")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/x")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.GetAsync("/x")).StatusCode);
    }

    [Fact]
    public async Task Register_and_forgot_buckets_use_their_own_limits()
    {
        var clover = new CloverOptions();
        clover.Throttle.Register = 2;
        clover.Throttle.Forgot = 1;
        clover.Throttle.Limit = 1000;

        await using var app = await StartAsync(clover, a =>
        {
            a.MapPost("/register", () => Results.Ok()).RequireRateLimiting(RateLimitPolicies.Register);
            a.MapPost("/forgot", () => Results.Ok()).RequireRateLimiting(RateLimitPolicies.Forgot);
        });
        var client = app.GetTestClient();

        // Independent buckets: register allows 2, forgot allows 1.
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/register", null)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/register", null)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.PostAsync("/register", null)).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/forgot", null)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.PostAsync("/forgot", null)).StatusCode);
    }

    /* ═══════════════════════════ Marketplace A6 ═══════════════════════════ */

    [Fact]
    public async Task Auction_buckets_are_independent_of_each_other()
    {
        var clover = new CloverOptions();
        clover.Throttle.AuctionBid = 2;
        clover.Throttle.AuctionQuote = 3;
        clover.Throttle.AuctionWrite = 1;
        clover.Throttle.Limit = 1000; // keep the global bucket out of this measurement

        await using var app = await StartAsync(clover, a =>
        {
            a.MapPost("/bid", () => Results.Ok()).RequireRateLimiting(RateLimitPolicies.AuctionBid);
            a.MapGet("/afford", () => Results.Ok()).RequireRateLimiting(RateLimitPolicies.AuctionQuote);
            a.MapPost("/buy-now", () => Results.Ok()).RequireRateLimiting(RateLimitPolicies.AuctionWrite);
        });
        var client = app.GetTestClient();

        // Spending the whole bid bucket must not cost the bidder their buy-now or their quote — the
        // three routes are different acts and a shared bucket would let a proxy war eat the ability
        // to take the instant price.
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/bid", null)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/bid", null)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.PostAsync("/bid", null)).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/afford")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/buy-now", null)).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.PostAsync("/buy-now", null)).StatusCode);
    }

    /// <summary>
    /// 🩸 The regression test for what A6 found on PRODUCTION: every anonymous caller on the platform
    /// shared one bucket, because the api binds loopback behind nginx and the limiter keyed on
    /// <c>Connection.RemoteIpAddress</c>. <c>auth-login</c> was not ten attempts per attacker, it was
    /// ten logins a minute for the entire internet.
    ///
    /// The proof on the box was four <c>forgot-password</c> requests carrying four different client
    /// addresses, the fourth of which came back 429. This is that experiment, in-process.
    /// </summary>
    [Fact]
    public async Task Different_clients_do_not_share_an_anonymous_bucket()
    {
        var clover = new CloverOptions();
        clover.Throttle.Forgot = 1;
        clover.Throttle.Limit = 1000;

        await using var app = await StartAsync(clover, a =>
            a.MapPost("/forgot", () => Results.Ok()).RequireRateLimiting(RateLimitPolicies.Forgot));
        var client = app.GetTestClient();

        // Four different clients, one permit each. Under the old keying every one of these was
        // `ip:127.0.0.1` (TestServer has no remote address at all) and the second would have been 429.
        foreach (var ip in new[] { "203.0.113.1", "203.0.113.2", "203.0.113.3", "203.0.113.4" })
        {
            var req = new HttpRequestMessage(HttpMethod.Post, "/forgot");
            req.Headers.Add("X-Real-IP", ip);
            Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(req)).StatusCode);
        }

        // …and the SAME client is still limited. Without this half, a keying bug that gave every
        // request a unique bucket would pass the loop above and rate-limit nobody.
        var again = new HttpRequestMessage(HttpMethod.Post, "/forgot");
        again.Headers.Add("X-Real-IP", "203.0.113.1");
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.SendAsync(again)).StatusCode);
    }

    /// <summary>
    /// ⚠️ The header the limiter trusts must be the one nginx OVERWRITES (<c>X-Real-IP</c>), not the
    /// one it APPENDS to (<c>X-Forwarded-For</c>). Keying on the leftmost XFF hop would hand an
    /// attacker a fresh bucket per request just by varying a header they control.
    /// </summary>
    [Fact]
    public async Task A_spoofed_forwarded_for_cannot_buy_a_fresh_bucket()
    {
        var clover = new CloverOptions();
        clover.Throttle.Forgot = 1;
        clover.Throttle.Limit = 1000;
        // Production's posture: trust X-Real-IP, do not fall back to XFF.
        Assert.Equal("X-Real-IP", clover.Throttle.RealIpHeader);
        Assert.False(clover.Throttle.TrustForwardedFor);

        await using var app = await StartAsync(clover, a =>
            a.MapPost("/forgot", () => Results.Ok()).RequireRateLimiting(RateLimitPolicies.Forgot));
        var client = app.GetTestClient();

        // One real client (nginx's X-Real-IP is constant) waving different X-Forwarded-For values.
        var first = new HttpRequestMessage(HttpMethod.Post, "/forgot");
        first.Headers.Add("X-Real-IP", "198.51.100.7");
        first.Headers.Add("X-Forwarded-For", "1.1.1.1");
        Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(first)).StatusCode);

        var spoofed = new HttpRequestMessage(HttpMethod.Post, "/forgot");
        spoofed.Headers.Add("X-Real-IP", "198.51.100.7");
        spoofed.Headers.Add("X-Forwarded-For", "2.2.2.2"); // a different lie
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.SendAsync(spoofed)).StatusCode);
    }

    /// <summary>
    /// The global ceiling has to clear the board's own endgame poll, or watching an auction end spends
    /// the budget the bid needs. 2 s polling ⇒ 30 requests a minute per open auction.
    /// </summary>
    [Fact]
    public async Task Global_ceiling_clears_three_simultaneous_endgame_polls()
    {
        const int PollsPerMinutePerAuction = 60_000 / 2_000; // ENDGAME_MS in auctions-client.ts
        var defaults = new CloverOptions().Throttle;

        Assert.Equal(30, PollsPerMinutePerAuction);
        Assert.True(defaults.Limit >= PollsPerMinutePerAuction * 3 + defaults.AuctionBid + defaults.AuctionQuote,
            $"global {defaults.Limit} must cover three endgame polls (90) plus a full bid ({defaults.AuctionBid}) "
            + $"and quote ({defaults.AuctionQuote}) budget — otherwise the bid 429s in the endgame");
    }
}
