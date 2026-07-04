using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Clover.Core.Config;
using Clover.Core.DependencyInjection;
using Microsoft.AspNetCore.Authorization;

var builder = WebApplication.CreateBuilder(args);

// Bind Clover config once for wiring that needs values at startup (auth authority, CORS).
var clover = builder.Configuration.GetSection(CloverOptions.SectionName).Get<CloverOptions>() ?? new CloverOptions();

// ── Core (config + Npgsql data source + Db accessor) ─────────────────────────
builder.Services.AddCloverCore(builder.Configuration);

// ── Ported module services (Phase 1: social cluster) ─────────────────────────
builder.Services.AddScoped<NotificationService>();
builder.Services.AddScoped<BlockService>();
builder.Services.AddScoped<FollowService>();

// ── MVC controllers: /api/v1 prefix + strict JSON parity with NestJS ─────────
builder.Services
    .AddControllers(options => options.Conventions.Add(new GlobalRoutePrefixConvention("api/v1")))
    .AddJsonOptions(o =>
    {
        o.JsonSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        // Reject unknown JSON body fields (NestJS ValidationPipe forbidNonWhitelisted → 400).
        o.JsonSerializerOptions.UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow;
        // Emit non-ASCII (Persian) verbatim like Express/NestJS, not \uXXXX — keeps message strings
        // byte-identical to the shipped clients' expectations (matters for embedded UTF-8 payloads).
        o.JsonSerializerOptions.Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping;
    });

// ── Auth: validate Supabase GoTrue JWTs (unchanged client contract) ──────────
builder.Services.AddSupabaseJwtAuth(clover);
builder.Services.AddAuthorization(options =>
{
    // Auth-by-default (NestJS global JwtAuthGuard). Public routes opt out with [AllowAnonymous].
    options.FallbackPolicy = new AuthorizationPolicyBuilder()
        .RequireAuthenticatedUser()
        .Build();
});

// ── CORS (ALLOWED_ORIGINS; credentials only with an explicit allowlist) ──────
builder.Services.AddCors(o => o.AddDefaultPolicy(policy =>
{
    if (clover.AllowedOrigins.Length > 0)
        policy.WithOrigins(clover.AllowedOrigins).AllowAnyHeader().AllowAnyMethod().AllowCredentials();
    else
        policy.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();
}));

// ── YARP strangler: un-migrated /api/v1/* → live NestJS backend ──────────────
builder.Services.AddReverseProxy().LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"));

var app = builder.Build();

app.UseMiddleware<ExceptionHandlingMiddleware>();
app.UseMiddleware<SecurityHeadersMiddleware>();

app.UseRouting();
app.UseCors();
app.UseAuthentication();
app.UseAuthorization();

// Liveness probe (not under /api/v1; mirrors the Go service /health).
app.MapGet("/health", () => Results.Ok(new { status = "ok", service = "clover-api" })).AllowAnonymous();

// Migrated controllers (specific routes win over the YARP catch-all).
app.MapControllers();

// Everything else under /api/v1/* is proxied to NestJS; upstream enforces its own auth.
app.MapReverseProxy().AllowAnonymous();

app.Run();
