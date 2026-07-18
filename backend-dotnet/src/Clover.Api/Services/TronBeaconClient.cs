using System.Net.Http.Json;
using System.Text.Json;

namespace Clover.Api.Services;

/// <summary>
/// Reads the TRON public-randomness beacon for the provably-fair draw: the hash (<c>blockID</c>) of a
/// specific block on the lottery's TRON network. At seal we commit to a FUTURE block height (unknowable
/// then); at reveal we fetch that block's hash — the unpredictable, publicly-verifiable entropy that (with
/// the committed server seed) seeds the draw. Mirrors the endpoints the Go wallet service already uses
/// (<c>/wallet/getnowblock</c>, <c>/wallet/getblockbynum</c>); anyone can re-check the hash on TronScan.
///
/// Only TRON is wired (the only live family). Non-TRON networks return null → the caller retries/skips.
/// Every failure returns null so the draw path degrades to a retry rather than throwing to a client.
/// </summary>
public sealed class TronBeaconClient(HttpClient http, ILogger<TronBeaconClient> logger)
{
    /// <summary>Current head block number on the network (used at seal to pick a future height). Null if unavailable.</summary>
    public async Task<long?> GetHeadNumberAsync(string? network, CancellationToken ct = default)
    {
        var node = NodeUrl(network);
        if (node is null) return null;
        var block = await PostBlockAsync($"{node}/wallet/getnowblock", new { }, ct);
        return block?.Number;
    }

    /// <summary>The block hash (blockID) at <paramref name="number"/>. Null if the block isn't produced yet
    /// or on any error (caller retries). Verifies the returned block IS the requested height.</summary>
    public async Task<string?> GetBlockHashAsync(string? network, long number, CancellationToken ct = default)
    {
        var node = NodeUrl(network);
        if (node is null) return null;
        var block = await PostBlockAsync($"{node}/wallet/getblockbynum", new { num = number }, ct);
        return block is { Number: var n, BlockId: { Length: > 0 } id } && n == number ? id : null;
    }

    private async Task<TronBlock?> PostBlockAsync(string url, object body, CancellationToken ct)
    {
        try
        {
            using var resp = await http.PostAsync(url, JsonContent.Create(body), ct);
            if (!resp.IsSuccessStatusCode) return null;
            var doc = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
            if (doc.ValueKind != JsonValueKind.Object || !doc.TryGetProperty("blockID", out var idEl)) return null;
            var id = idEl.GetString();
            long num = 0;
            if (doc.TryGetProperty("block_header", out var h) && h.ValueKind == JsonValueKind.Object
                && h.TryGetProperty("raw_data", out var raw) && raw.ValueKind == JsonValueKind.Object
                && raw.TryGetProperty("number", out var nEl) && nEl.ValueKind == JsonValueKind.Number)
                nEl.TryGetInt64(out num);
            return string.IsNullOrEmpty(id) ? null : new TronBlock(id, num);
        }
        catch (Exception e)
        {
            logger.LogWarning("beacon {Url} failed: {Message}", url, e.Message);
            return null;
        }
    }

    /// <summary>TRON full-node HTTP endpoint for a <c>chains.code</c> network. Non-TRON → null (dormant here).</summary>
    private static string? NodeUrl(string? network)
    {
        var n = (network ?? "").Trim().ToLowerInvariant();
        if (!n.StartsWith("tron")) return null;              // only TRON is live
        if (n.Contains("mainnet")) return "https://api.trongrid.io";
        if (n.Contains("shasta")) return "https://api.shasta.trongrid.io";
        if (n.Contains("nile")) return "https://nile.trongrid.io";
        // Unknown TRON network → fail CLOSED (null ⇒ caller retries/skips) instead of silently
        // reading a TESTNET (nile) block for what could be a mainnet draw — a provably-fair
        // integrity hazard. tron_mainnet / tron_nile (the only live codes) are unchanged above.
        return null;
    }

    private sealed record TronBlock(string BlockId, long Number);
}
