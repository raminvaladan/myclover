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
    public static IServiceCollection AddSupabaseJwtAuth(this IServiceCollection services, CloverOptions clover)
    {
        services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
            .AddJwtBearer(options =>
            {
                // OIDC discovery gives JwtBearer automatic JWKS fetch + key rotation + caching
                // (replaces the manual jwks-rsa cache in the NestJS strategy).
                options.Authority = clover.SupabaseAuthAuthority;      // https://<ref>.supabase.co/auth/v1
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
