using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Clover.Core.Config;
using Microsoft.Extensions.Options;

namespace Clover.Api.Services;

/// <summary>
/// Typed client for the Supabase GoTrue REST API ({SupabaseUrl}/auth/v1) — the C# stand-in for the
/// supabase-js auth calls the NestJS AuthService made (admin.createUser, signInWithPassword,
/// refreshSession, resetPasswordForEmail, admin.updateUserById, signOut). Keys differ per call
/// (anon for public token/recover/logout, service-role for admin), so headers are set per-request
/// rather than as HttpClient defaults. The base address is configured at registration (Program.cs).
/// </summary>
public sealed class GoTrueClient(HttpClient http, IOptions<CloverOptions> options)
{
    private readonly CloverOptions _cfg = options.Value;
    private static readonly JsonSerializerOptions JsonOpts = new(JsonSerializerDefaults.Web);

    // admin.createUser → POST /admin/users (service-role). Returns the new user id, or an error
    // message the caller inspects (NestJS branches on `.includes('already registered')`).
    public async Task<GoTrueCreateResult> AdminCreateUserAsync(
        string email, string password, string username, CancellationToken ct = default)
    {
        var body = new
        {
            email,
            password,
            email_confirm = true,
            user_metadata = new { username, role = "creator" },
        };
        using var req = BuildRequest(HttpMethod.Post, "admin/users", _cfg.SupabaseServiceRoleKey, bearer: _cfg.SupabaseServiceRoleKey, body);
        using var resp = await http.SendAsync(req, ct);
        var payload = await resp.Content.ReadAsStringAsync(ct);

        if (!resp.IsSuccessStatusCode)
            return new GoTrueCreateResult(null, ExtractError(payload) ?? "Registration failed");

        var id = ReadString(payload, "id");
        return id is null
            ? new GoTrueCreateResult(null, "Registration failed")
            : new GoTrueCreateResult(id, null);
    }

    // signInWithPassword → POST /token?grant_type=password (anon). null on any failure (→ caller 401).
    public async Task<GoTrueSession?> SignInAsync(string email, string password, CancellationToken ct = default)
    {
        using var req = BuildRequest(HttpMethod.Post, "token?grant_type=password", _cfg.SupabaseAnonKey, bearer: null,
            new { email, password });
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode) return null;
        return ParseSession(await resp.Content.ReadAsStringAsync(ct));
    }

    // refreshSession → POST /token?grant_type=refresh_token (anon). null on any failure (→ caller 401).
    public async Task<GoTrueSession?> RefreshAsync(string refreshToken, CancellationToken ct = default)
    {
        using var req = BuildRequest(HttpMethod.Post, "token?grant_type=refresh_token", _cfg.SupabaseAnonKey, bearer: null,
            new { refresh_token = refreshToken });
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode) return null;
        return ParseSession(await resp.Content.ReadAsStringAsync(ct));
    }

    // resetPasswordForEmail → POST /recover?redirect_to=… (anon). Best-effort: NestJS never checks the
    // result and always returns the generic "if your email exists…" message, so failures are swallowed.
    public async Task RecoverAsync(string email, string redirectTo, CancellationToken ct = default)
    {
        try
        {
            var path = $"recover?redirect_to={Uri.EscapeDataString(redirectTo)}";
            using var req = BuildRequest(HttpMethod.Post, path, _cfg.SupabaseAnonKey, bearer: null, new { email });
            using var resp = await http.SendAsync(req, ct);
        }
        catch (Exception) { /* generic response regardless — no enumeration signal */ }
    }

    // admin.updateUserById → PUT /admin/users/{userId} (service-role). false on any failure
    // (→ caller 400 "reset link invalid/expired"). userId is the x-reset-token value, verbatim.
    public async Task<bool> AdminUpdatePasswordAsync(string userId, string newPassword, CancellationToken ct = default)
    {
        var segment = Uri.EscapeDataString(userId ?? "");
        using var req = BuildRequest(HttpMethod.Put, $"admin/users/{segment}", _cfg.SupabaseServiceRoleKey,
            bearer: _cfg.SupabaseServiceRoleKey, new { password = newPassword });
        using var resp = await http.SendAsync(req, ct);
        return resp.IsSuccessStatusCode;
    }

    // signOut → POST /logout (anon apikey + the user's access token). Best-effort like NestJS.
    public async Task SignOutAsync(string accessToken, CancellationToken ct = default)
    {
        try
        {
            using var req = BuildRequest(HttpMethod.Post, "logout", _cfg.SupabaseAnonKey, bearer: accessToken, body: null);
            using var resp = await http.SendAsync(req, ct);
        }
        catch (Exception) { /* logout is fire-and-forget */ }
    }

    // ── helpers ──────────────────────────────────────────────────────────────
    private static HttpRequestMessage BuildRequest(HttpMethod method, string path, string apiKey, string? bearer, object? body)
    {
        var req = new HttpRequestMessage(method, path);
        req.Headers.TryAddWithoutValidation("apikey", apiKey);
        if (bearer is not null)
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        if (body is not null)
            req.Content = new StringContent(JsonSerializer.Serialize(body, JsonOpts), Encoding.UTF8, "application/json");
        return req;
    }

    // GoTrue token responses: { access_token, refresh_token, expires_at, user:{ id } }.
    private static GoTrueSession? ParseSession(string payload)
    {
        try
        {
            using var doc = JsonDocument.Parse(payload);
            var root = doc.RootElement;
            var access = GetString(root, "access_token");
            var refresh = GetString(root, "refresh_token");
            if (access is null || refresh is null) return null;
            long? expiresAt = root.TryGetProperty("expires_at", out var e) && e.ValueKind == JsonValueKind.Number
                ? e.GetInt64() : null;
            string? userId = root.TryGetProperty("user", out var u) && u.ValueKind == JsonValueKind.Object
                ? GetString(u, "id") : null;
            if (userId is null) return null;
            return new GoTrueSession(access, refresh, expiresAt, userId);
        }
        catch (JsonException) { return null; }
    }

    private static string? ReadString(string payload, string prop)
    {
        try
        {
            using var doc = JsonDocument.Parse(payload);
            return GetString(doc.RootElement, prop);
        }
        catch (JsonException) { return null; }
    }

    // GoTrue error bodies vary: newer { code, message, … }, older { msg }, or OAuth { error_description }.
    private static string? ExtractError(string payload)
    {
        try
        {
            using var doc = JsonDocument.Parse(payload);
            var root = doc.RootElement;
            return GetString(root, "message") ?? GetString(root, "msg")
                ?? GetString(root, "error_description") ?? GetString(root, "error");
        }
        catch (JsonException) { return null; }
    }

    private static string? GetString(JsonElement el, string prop)
        => el.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}

/// <summary>A GoTrue session subset: tokens + expiry + the user id (email/username come from our DB).</summary>
public sealed record GoTrueSession(string AccessToken, string RefreshToken, long? ExpiresAt, string UserId);

/// <summary>admin.createUser outcome: the new user id on success, else the GoTrue error message.</summary>
public sealed record GoTrueCreateResult(string? UserId, string? Error);
