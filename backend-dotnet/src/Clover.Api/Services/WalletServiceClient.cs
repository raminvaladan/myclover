using System.Net.Http.Json;
using System.Text.Json.Serialization;
using Clover.Api.Infrastructure;

namespace Clover.Api.Services;

/// <summary>
/// Typed outbound client for the Go crypto-wallet-service — the first cross-service call in the port.
/// Base address + the shared <c>X-Internal-Key</c> header are configured at registration
/// (Program.cs); <c>X-User-ID</c> is per-request (user-scoped). Every failure (non-2xx, transport,
/// timeout, parse) returns null so the caller degrades gracefully — mirroring the NestJS bare-fetch
/// try/catch that falls back to zero balances rather than throwing to the client.
/// </summary>
public sealed class WalletServiceClient(HttpClient http)
{
    /// <summary>Go: GET /api/v1/wallets/address/{address}/balance. Returns null on ANY failure.</summary>
    public async Task<GoBalance?> GetAddressBalanceAsync(string address, string userId, CancellationToken ct = default)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"api/v1/wallets/address/{address}/balance");
            req.Headers.TryAddWithoutValidation("X-User-ID", userId);
            using var resp = await http.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode) return null;
            return await resp.Content.ReadFromJsonAsync<GoBalance>(ct);
        }
        catch (Exception)
        {
            // network error / timeout (TaskCanceledException) / JSON parse failure → degrade to zeros.
            return null;
        }
    }

    /// <summary>
    /// Go: POST /api/v1/wallets — provision a TRON (coin_type 195) wallet for a new user on register.
    /// THROWS on any failure so the caller can log-and-continue exactly like the NestJS try/catch that
    /// "defers" wallet creation (register still succeeds; the wallet is created later on demand).
    /// </summary>
    public async Task CreateWalletAsync(string userId, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "api/v1/wallets")
        {
            Content = JsonContent.Create(new { coin_type = 195 }),
        };
        req.Headers.TryAddWithoutValidation("X-User-ID", userId);
        using var resp = await http.SendAsync(req, ct);
        resp.EnsureSuccessStatusCode();
    }

    /// <summary>
    /// Go: POST /api/v1/wallets with X-User-ID=lotteryId + X-Entity-Type=lottery — mint the per-lottery
    /// deposit wallet on publish. THROWS <see cref="BadRequestException"/> on non-2xx with the body text
    /// (<c>Failed to create lottery wallet: …</c>), matching the NestJS inline fetch in publish().
    /// </summary>
    public async Task<GoLotteryWallet> CreateLotteryWalletAsync(string lotteryId, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "api/v1/wallets")
        {
            Content = JsonContent.Create(new { coin_type = 195 }),
        };
        req.Headers.TryAddWithoutValidation("X-User-ID", lotteryId);
        req.Headers.TryAddWithoutValidation("X-Entity-Type", "lottery");
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            string err;
            try { err = await resp.Content.ReadAsStringAsync(ct); } catch { err = "unknown"; }
            throw new BadRequestException($"Failed to create lottery wallet: {err}");
        }
        return await resp.Content.ReadFromJsonAsync<GoLotteryWallet>(ct)
            ?? throw new BadRequestException("Failed to create lottery wallet: empty response");
    }

    /// <summary>
    /// Go: POST /api/v1/transfer/check-balance {wallet_address, required_usdt} — internal (no X-User-ID).
    /// Mirrors the NestJS <c>walletCall</c>: THROWS <see cref="BadRequestException"/> on any non-2xx with
    /// the body text (<c>Wallet service error: …</c>) so the caller surfaces it as a 400, not a degrade.
    /// </summary>
    public async Task<GoBalanceCheck> CheckBalanceAsync(string walletAddress, double requiredUsdt, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "api/v1/transfer/check-balance")
        {
            Content = JsonContent.Create(new { wallet_address = walletAddress, required_usdt = requiredUsdt }),
        };
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var err = await resp.Content.ReadAsStringAsync(ct);
            throw new BadRequestException($"Wallet service error: {err}");
        }
        return await resp.Content.ReadFromJsonAsync<GoBalanceCheck>(ct)
            ?? throw new BadRequestException("Wallet service error: empty response");
    }
}

/// <summary>Subset of the Go balance response we consume (address/trx_sun are ignored, like NestJS).</summary>
public sealed class GoBalance
{
    [JsonPropertyName("usdt_balance")] public double? UsdtBalance { get; set; }
    [JsonPropertyName("trx_balance")] public double? TrxBalance { get; set; }
}

/// <summary>Subset of the Go /transfer/check-balance response (has_enough_usdt + balances).</summary>
public sealed class GoBalanceCheck
{
    [JsonPropertyName("has_enough_usdt")] public bool HasEnoughUsdt { get; set; }
    [JsonPropertyName("usdt_balance")] public double? UsdtBalance { get; set; }
    [JsonPropertyName("trx_balance")] public double? TrxBalance { get; set; }
}

/// <summary>Subset of the Go wallet-create response consumed by publish() (id + deposit_address).</summary>
public sealed class GoLotteryWallet
{
    [JsonPropertyName("id")] public string? Id { get; set; }
    [JsonPropertyName("deposit_address")] public string? DepositAddress { get; set; }
}
