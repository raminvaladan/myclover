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
}
