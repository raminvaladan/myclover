using System.Collections.Concurrent;
using System.Text.Json;
using Clover.Api.Infrastructure;

namespace Clover.Api.Services;

/// <summary>
/// USD → native-coin price oracle for the native-coin-only settlement model. Lottery ticket prices are
/// DEFINED in USD (micro-USD in <c>lotteries.ticket_price</c>); at purchase time the buyer pays the
/// equivalent amount of the chain's NATIVE coin at the live rate. This service resolves "how many USD is
/// one unit of the native coin" so callers can compute the native amount.
///
/// Source: CoinGecko public simple-price API (no key). Rates are cached in-process for a short TTL to keep
/// the purchase hot path fast and to avoid hammering the API. FAIL-CLOSED: on any oracle failure (network,
/// non-2xx, parse, unknown symbol, non-positive price) the call THROWS <see cref="BadRequestException"/> —
/// the buy/whatever must be rejected with a clear error rather than settle at a wrong/guessed rate.
///
/// NOTE (money): a purchase converts at the moment's rate, so the native amount varies per buyer as the
/// price moves — that is intended. The draw/prize is decided by the COUNT of native coins collected in the
/// pool (total_collected), not their USD value, so all downstream accounting stays in native units.
/// </summary>
public sealed class PriceOracleService(HttpClient http, ILogger<PriceOracleService> logger)
{
    // native symbol (upper) → CoinGecko coin id. POL uses the post-migration MATIC id.
    private static readonly IReadOnlyDictionary<string, string> CoinGeckoId = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        ["TRX"] = "tron",
        ["BNB"] = "binancecoin",
        ["ETH"] = "ethereum",
        ["POL"] = "matic-network",
        ["SOL"] = "solana",
    };

    private static readonly TimeSpan CacheTtl = TimeSpan.FromSeconds(60);
    private readonly ConcurrentDictionary<string, (decimal Usd, DateTimeOffset At)> _cache = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// USD price of one unit of <paramref name="nativeSymbol"/> (e.g. TRX → 0.13). Cached ~60s.
    /// THROWS <see cref="BadRequestException"/> on any failure (fail-closed — never returns a stale-beyond-TTL
    /// or guessed rate).
    /// </summary>
    public async Task<decimal> GetUsdPerNativeAsync(string nativeSymbol, CancellationToken ct = default)
    {
        var sym = (nativeSymbol ?? "").Trim().ToUpperInvariant();
        if (sym.Length == 0) throw new BadRequestException("Price oracle: missing native symbol");
        if (!CoinGeckoId.TryGetValue(sym, out var id))
            throw new BadRequestException($"Price oracle: unsupported coin '{sym}'");

        if (_cache.TryGetValue(sym, out var hit) && (DateTimeOffset.UtcNow - hit.At) < CacheTtl)
            return hit.Usd;

        decimal usd;
        try
        {
            using var resp = await http.GetAsync($"api/v3/simple/price?ids={id}&vs_currencies=usd", ct);
            resp.EnsureSuccessStatusCode();
            await using var stream = await resp.Content.ReadAsStreamAsync(ct);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
            usd = doc.RootElement.GetProperty(id).GetProperty("usd").GetDecimal();
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            logger.LogError("Price oracle failed for {Symbol} ({Id}): {Message}", sym, id, e.Message);
            throw new BadRequestException($"Price oracle unavailable for {sym} — try again shortly.");
        }

        if (usd <= 0m)
            throw new BadRequestException($"Price oracle returned a non-positive price for {sym}.");

        _cache[sym] = (usd, DateTimeOffset.UtcNow);
        return usd;
    }

    /// <summary>
    /// Convert a USD amount to the native coin's SMALLEST unit (e.g. sun/wei/lamports) at the live rate,
    /// using the chain's <paramref name="nativeDecimals"/>. Returns a <see cref="System.Numerics.BigInteger"/>
    /// so 18-decimal chains don't overflow. THROWS (fail-closed) if the oracle is unavailable.
    /// </summary>
    public async Task<System.Numerics.BigInteger> UsdToNativeSmallestAsync(decimal usdAmount, string nativeSymbol, int nativeDecimals, CancellationToken ct = default)
    {
        if (usdAmount <= 0m) throw new BadRequestException("Amount must be positive");
        var usdPerNative = await GetUsdPerNativeAsync(nativeSymbol, ct);
        // native (human) = usd / (usd per native); smallest = native * 10^decimals, rounded to nearest.
        var nativeHuman = usdAmount / usdPerNative;
        var scaled = nativeHuman * Pow10(nativeDecimals);
        return (System.Numerics.BigInteger)decimal.Round(scaled, 0, MidpointRounding.AwayFromZero);
    }

    // 10^n as a decimal (n is a small chain-decimals value: 6/9/18). decimal holds up to ~28-29 digits, so
    // 10^18 is fine; the final rounded value is returned as BigInteger to be safe for large native amounts.
    private static decimal Pow10(int n)
    {
        decimal r = 1m;
        for (var i = 0; i < n; i++) r *= 10m;
        return r;
    }
}
