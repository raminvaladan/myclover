using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Golden parity for JWT-authed GETs. Obtains a real token from the LIVE NestJS login
/// (<c>POST /api/v1/auth/login</c>) then replays each authed GET against BOTH backends with the same
/// bearer, asserting identical status + JSON. Because both backends read the same Supabase DB, these
/// are deterministic. Gates the notification/block/follow route flips.
///
/// Opt-in: set TEST_EMAIL + TEST_PASSWORD (a real test account) alongside NEST_BASE/NET_BASE. Without
/// them the test self-skips so <c>dotnet test</c> stays green in CI/dev where no creds are present:
///   NEST_BASE=http://localhost:3000 NET_BASE=http://localhost:5080 \
///   TEST_EMAIL=... TEST_PASSWORD=... dotnet test
/// </summary>
public class AuthedGetParityTests
{
    private static readonly string NestBase = Environment.GetEnvironmentVariable("NEST_BASE") ?? "http://localhost:3000";
    private static readonly string NetBase = Environment.GetEnvironmentVariable("NET_BASE") ?? "http://localhost:5080";
    private static readonly string? TestEmail = Environment.GetEnvironmentVariable("TEST_EMAIL");
    private static readonly string? TestPassword = Environment.GetEnvironmentVariable("TEST_PASSWORD");
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    [Fact]
    public async Task Authed_gets_match()
    {
        if (string.IsNullOrEmpty(TestEmail) || string.IsNullOrEmpty(TestPassword))
            return; // self-skip: no test credentials provided

        // 1) Get a real bearer token + the caller's own id from the live NestJS backend.
        using var loginResp = await Http.PostAsJsonAsync(
            NestBase + "/api/v1/auth/login", new { email = TestEmail, password = TestPassword });
        Assert.True(loginResp.IsSuccessStatusCode, $"login failed: {(int)loginResp.StatusCode}");

        using var loginDoc = JsonDocument.Parse(await loginResp.Content.ReadAsStringAsync());
        var token = loginDoc.RootElement.GetProperty("access_token").GetString()!;
        var selfId = loginDoc.RootElement.GetProperty("user").GetProperty("id").GetString()!;

        // 2) Endpoints whose response is identical per-user across both backends (same DB).
        string[] paths =
        [
            "/api/v1/notifications",
            "/api/v1/notifications/unread-count",
            "/api/v1/blocks",
            $"/api/v1/blocks/status/{selfId}", // self ⇒ { blocking:false, blocked_by:false }
            // Phase-1 batch 2 (DB-only authed reads — deterministic across both backends):
            "/api/v1/wallets/me",
            "/api/v1/wallets/me/transactions",
            "/api/v1/lottery/me/tickets",
            // NB: /wallets/me/balance is intentionally excluded — it calls the live Go service so its
            // value isn't guaranteed identical between two sequential calls; cover it in Ramin's E2E.
            // Phase-1 batch 3 (auth + message DB-only authed reads):
            "/api/v1/auth/me",
            "/api/v1/messages/conversations",
            "/api/v1/messages/unread/count",
            // NB: GET /messages/:conversationId is excluded here — it needs a known conversation id AND
            // has a mark-as-read side effect (not idempotent across two sequential calls); cover in E2E.
            // NB: /subscription/* is intentionally excluded now — under the Creator Access policy the
            // .NET /subscription/status response was reshaped for the new creator-plan quota (so it no
            // longer matches the parked legacy NestJS shape), and the old Pro purchase/history endpoints
            // were removed entirely.
        ];

        foreach (var path in paths)
        {
            var (nestStatus, nestBody) = await GetAsync(NestBase + path, token);
            var (netStatus, netBody) = await GetAsync(NetBase + path, token);

            Assert.Equal(nestStatus, netStatus);
            Assert.Equal(Canonicalize(nestBody), Canonicalize(netBody));
        }
    }

    private static async Task<(int status, string body)> GetAsync(string url, string token)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var resp = await Http.SendAsync(req);
        return ((int)resp.StatusCode, await resp.Content.ReadAsStringAsync());
    }

    private static string Canonicalize(string body)
    {
        try { return Sort(JsonNode.Parse(body))?.ToJsonString() ?? "null"; }
        catch (JsonException) { return body; }
    }

    private static JsonNode? Sort(JsonNode? node) => node switch
    {
        JsonObject obj => SortObject(obj),
        JsonArray arr => SortArray(arr),
        _ => node?.DeepClone(),
    };

    private static JsonObject SortObject(JsonObject obj)
    {
        var result = new JsonObject();
        foreach (var kv in obj.OrderBy(k => k.Key, StringComparer.Ordinal))
            result[kv.Key] = Sort(kv.Value);
        return result;
    }

    private static JsonArray SortArray(JsonArray arr)
    {
        var result = new JsonArray();
        foreach (var item in arr)
            result.Add(Sort(item));
        return result;
    }
}
