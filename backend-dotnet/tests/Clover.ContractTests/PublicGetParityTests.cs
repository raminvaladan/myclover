using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// Golden contract parity: for each public GET endpoint, the ASP.NET backend (NET_BASE, :5080)
/// must return the SAME status + JSON as the live NestJS backend (NEST_BASE, :3000). This is the
/// strangler safety net — it gates every route flip. Migrated routes are served natively by
/// ASP.NET; un-migrated routes are proxied to NestJS by YARP, so they trivially match until ported
/// (and keep matching after). Run with BOTH backends up:
///   NEST_BASE=http://localhost:3000  NET_BASE=http://localhost:5080  dotnet test
/// </summary>
public class PublicGetParityTests
{
    private static readonly string NestBase = Environment.GetEnvironmentVariable("NEST_BASE") ?? "http://localhost:3000";
    private static readonly string NetBase = Environment.GetEnvironmentVariable("NET_BASE") ?? "http://localhost:5080";
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    public static TheoryData<string> PublicGetEndpoints =>
    [
        "/api/v1/lottery/categories",      // ✅ migrated to ASP.NET (served natively)
        "/api/v1/lottery?limit=5&page=1",  // ✅ migrated — list w/ pagination (key order normalized by Canonicalize)
        "/api/v1/lottery?status=active&limit=3",
        // ✅ lottery detail — bad/missing id must 404 (not 400) on both backends.
        "/api/v1/lottery/11111111-1111-1111-1111-111111111111",
        "/api/v1/lottery/not-a-uuid",
        // ✅ follow (migrated) — public search. Data-independent cases (empty / no-match) are
        // deterministic across both backends; real-data profile/followers parity is covered by the
        // authed harness + Ramin's testnet E2E.
        "/api/v1/follow/search?q=",
        "/api/v1/follow/search?q=zzzznomatchzzzz&limit=5",
    ];

    [Theory]
    [MemberData(nameof(PublicGetEndpoints))]
    public async Task Net_matches_Nest(string path)
    {
        var (nestStatus, nestBody) = await GetAsync(NestBase + path);
        var (netStatus, netBody) = await GetAsync(NetBase + path);

        Assert.Equal(nestStatus, netStatus);
        Assert.Equal(Canonicalize(nestBody), Canonicalize(netBody));
    }

    private static async Task<(int status, string body)> GetAsync(string url)
    {
        using var resp = await Http.GetAsync(url);
        return ((int)resp.StatusCode, await resp.Content.ReadAsStringAsync());
    }

    /// <summary>Canonical JSON: object keys sorted recursively, array order preserved. Non-JSON returned as-is.</summary>
    private static string Canonicalize(string body)
    {
        try
        {
            return Sort(JsonNode.Parse(body))?.ToJsonString() ?? "null";
        }
        catch (JsonException)
        {
            return body;
        }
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
