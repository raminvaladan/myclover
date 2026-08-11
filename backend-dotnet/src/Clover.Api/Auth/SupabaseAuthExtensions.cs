using System.Security.Claims;
using System.Text.Json;
using Clover.Core.Config;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.Tokens;

namespace Clover.Api.Auth;

/// <summary>
/// Supabase GoTrue JWT validation — the exact identity contract the NestJS backend uses today,
/// so shipped webapp + mobile clients need ZERO change. Verifies against the Supabase JWKS
/// (ES256/RS256) via OIDC discovery at {SupabaseUrl}/auth/v1/.well-known/openid-configuration.
/// Mirrors backend/src/auth/strategies/jwt.strategy.ts: sub → user id, role/username from user_metadata.
/// </summary>
public static class SupabaseAuthExtensions
{
    /// <summary>
    /// Where the realtime hubs live. Under <c>/api/v1</c> because the box routes that prefix to this
    /// process and everything else to Next.js — a hub anywhere else would be answered by the web tier.
    /// Stated once here and used by <c>Program.cs</c>'s <c>MapHub</c>, so the auth exception and the
    /// endpoint cannot drift apart and silently leave the socket unauthenticated.
    /// </summary>
    public const string HubPathPrefix = "/api/v1/hubs";

    public static IServiceCollection AddSupabaseJwtAuth(this IServiceCollection services, CloverOptions clover)
    {
        services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
            .AddJwtBearer(options =>
            {
                // OIDC discovery gives JwtBearer automatic JWKS fetch + key rotation + caching
                // (replaces the manual jwks-rsa cache in the NestJS strategy).
                options.Authority = clover.SupabaseAuthAuthority;      // https://db.myclover.win/auth/v1 (self-hosted)
                options.RequireHttpsMetadata = true;

                // Keep raw JWT claim names ("sub" stays "sub", not remapped to nameidentifier).
                options.MapInboundClaims = false;

                options.TokenValidationParameters = new TokenValidationParameters
                {
                    ValidateIssuer = true,
                    ValidIssuer = clover.SupabaseAuthAuthority,
                    ValidateAudience = true,
                    ValidAudience = "authenticated",
                    ValidateLifetime = true,                          // ignoreExpiration:false in NestJS
                    ValidAlgorithms = ["ES256", "RS256"],
                    NameClaimType = "sub",
                };

                options.Events = new JwtBearerEvents
                {
                    // ── Games Phase 3: the WebSocket credential swap ──────────────────────────────
                    // A browser cannot put an Authorization header on a WebSocket handshake, so SignalR
                    // passes its token as `?access_token=…`. nginx logs query strings, so passing the real
                    // JWT there would write a one-hour full-account credential into a plaintext file on
                    // every connection. Instead the client carries a HubTicket — a random, minutes-long
                    // stand-in — and it is exchanged for the genuine token here, which then goes through
                    // the ordinary validation below with its signature and expiry intact.
                    //
                    // Scoped to the hub path, and that is the point rather than tidiness: anywhere else a
                    // ticket is not a JWT and fails validation, so this cannot become a second, weaker way
                    // to authenticate the REST API. A real JWT sent on the hub path still works too (the
                    // redeem simply misses), which keeps a non-browser client — a test, a mobile app —
                    // from needing the ticket dance at all.
                    OnMessageReceived = ctx =>
                    {
                        if (!ctx.HttpContext.Request.Path.StartsWithSegments(HubPathPrefix))
                            return Task.CompletedTask;

                        var presented = ctx.Request.Query["access_token"].ToString();
                        if (string.IsNullOrEmpty(presented))
                        {
                            var header = ctx.Request.Headers.Authorization.ToString();
                            if (header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
                                presented = header["Bearer ".Length..].Trim();
                        }
                        if (string.IsNullOrEmpty(presented)) return Task.CompletedTask;

                        var tickets = ctx.HttpContext.RequestServices.GetRequiredService<Games.HubTicketStore>();
                        ctx.Token = tickets.Redeem(presented, DateTimeOffset.UtcNow) ?? presented;
                        return Task.CompletedTask;
                    },

                    // NestJS validate(): role = user_metadata.role || 'user'; username = user_metadata.username.
                    // Supabase puts the *postgres* role ("authenticated") in the top-level "role" claim, so the
                    // APP role must be read from the user_metadata JSON claim — flatten it into clover:* claims.
                    OnTokenValidated = ctx =>
                    {
                        if (ctx.Principal?.Identity is not ClaimsIdentity identity)
                            return Task.CompletedTask;

                        var role = "user";
                        string? username = null;

                        var meta = identity.FindFirst("user_metadata")?.Value;
                        if (!string.IsNullOrEmpty(meta))
                        {
                            try
                            {
                                using var doc = JsonDocument.Parse(meta);
                                if (doc.RootElement.TryGetProperty("role", out var r) && r.ValueKind == JsonValueKind.String)
                                    role = r.GetString() ?? "user";
                                if (doc.RootElement.TryGetProperty("username", out var u) && u.ValueKind == JsonValueKind.String)
                                    username = u.GetString();
                            }
                            catch (JsonException) { /* malformed metadata → defaults */ }
                        }

                        identity.AddClaim(new Claim(CloverClaims.Role, role));
                        if (username is not null)
                            identity.AddClaim(new Claim(CloverClaims.Username, username));

                        return Task.CompletedTask;
                    },
                };
            });

        return services;
    }
}
