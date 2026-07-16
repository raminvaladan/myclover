using System.Net.Http.Json;
using System.Text.Json;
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
    /// <summary>
    /// Builds the optional <c>?network=&amp;token=</c> query for the multi-chain balance endpoints. Empty
    /// network → the Go service's bound/default network; empty token → the network's default stablecoin.
    /// For TRON-only operation both are omitted, so the request URL is byte-identical to before.
    /// </summary>
    private static string BalanceQuery(string? network, string? token)
    {
        var parts = new List<string>(2);
        if (!string.IsNullOrWhiteSpace(network)) parts.Add("network=" + Uri.EscapeDataString(network));
        if (!string.IsNullOrWhiteSpace(token)) parts.Add("token=" + Uri.EscapeDataString(token));
        return parts.Count == 0 ? "" : "?" + string.Join("&", parts);
    }

    /// <summary>
    /// SLIP-0044 coin type for a network's key derivation, resolved by family from the <c>chains.code</c>
    /// prefix (mirrors <see cref="ChainGas.For"/>): TRON=195, Solana=501, everything else (EVM: ETH/BNB/
    /// Base/Arbitrum/Polygon)=60. When the Go chain registry is wired the adapter derives with its own
    /// family coin type and this value is ignored; sending the correct one still protects the
    /// registry-not-wired fallback (deriving ETH under coin type 195 would put funds on an UNRECOVERABLE
    /// key). Empty network → TRON (the bound/default network).
    /// </summary>
    private static int CoinTypeFor(string? network)
    {
        var net = (network ?? "").Trim().ToLowerInvariant();
        if (net.Length == 0 || net.StartsWith("tron")) return 195;
        if (net.StartsWith("solana")) return 501;
        return 60; // EVM
    }

    /// <summary>Go: GET /api/v1/wallets/address/{address}/balance. Returns null on ANY failure.</summary>
    public async Task<GoBalance?> GetAddressBalanceAsync(string address, string userId, string? network = null, string? token = null, CancellationToken ct = default)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"api/v1/wallets/address/{address}/balance{BalanceQuery(network, token)}");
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
    public async Task CreateWalletAsync(string userId, string? network, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "api/v1/wallets")
        {
            // network: "" → the Go service uses its bound (active) network. Non-empty must match it.
            Content = JsonContent.Create(new { coin_type = CoinTypeFor(network), network = network ?? "" }),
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
    public async Task<GoLotteryWallet> CreateLotteryWalletAsync(string lotteryId, string? network, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "api/v1/wallets")
        {
            // Mint the per-lottery deposit wallet on the lottery's settlement network.
            Content = JsonContent.Create(new { coin_type = CoinTypeFor(network), network = network ?? "" }),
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
    public async Task<GoBalanceCheck> CheckBalanceAsync(string walletAddress, double requiredUsdt, string? network = null, string? token = null, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "api/v1/transfer/check-balance")
        {
            // network/token empty → Go uses its bound network + default stablecoin (TRON-identical).
            Content = JsonContent.Create(new { wallet_address = walletAddress, required_usdt = requiredUsdt, network = network ?? "", token = token ?? "" }),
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

    // ── Treasury / admin-finance (internal calls; NO X-User-ID except platform-wallet mint) ──────────

    /// <summary>
    /// Go: GET address/{address}/balance (internal). Degrades to {usdt:0, trx:0} on ANY failure —
    /// mirrors AdminFinanceService.walletBalance, used only where a transient outage looking like zero
    /// is safe (sweep availability). Use <see cref="GetTreasuryBalanceStrictAsync"/> to gate deletes.
    /// </summary>
    public async Task<GoTreasuryBalance> GetTreasuryBalanceAsync(string address, string? network = null, CancellationToken ct = default)
    {
        try
        {
            using var resp = await http.GetAsync($"api/v1/wallets/address/{address}/balance{BalanceQuery(network, null)}", ct);
            if (!resp.IsSuccessStatusCode) return GoTreasuryBalance.Zero;
            return await resp.Content.ReadFromJsonAsync<GoTreasuryBalance>(ct) ?? GoTreasuryBalance.Zero;
        }
        catch (Exception)
        {
            return GoTreasuryBalance.Zero;
        }
    }

    /// <summary>
    /// Like <see cref="GetTreasuryBalanceAsync"/> but returns null when the chain/wallet service can't be
    /// reached (any non-2xx or transport failure), so a transient outage never looks like a genuine zero
    /// balance (false "gas low"). Mirrors the NestJS <c>walletBalanceOrNull</c> — used by the treasury
    /// automations (alerting/auto-sweep).
    /// </summary>
    public async Task<GoTreasuryBalance?> GetTreasuryBalanceOrNullAsync(string address, string? network = null, CancellationToken ct = default)
    {
        try
        {
            using var resp = await http.GetAsync($"api/v1/wallets/address/{address}/balance{BalanceQuery(network, null)}", ct);
            if (!resp.IsSuccessStatusCode) return null;
            return await resp.Content.ReadFromJsonAsync<GoTreasuryBalance>(ct);
        }
        catch (Exception)
        {
            return null;
        }
    }

    /// <summary>
    /// Like <see cref="GetTreasuryBalanceAsync"/> but THROWS <see cref="BadRequestException"/> when the
    /// chain can't be reached — so a delete is never allowed against an unverifiable (maybe-funded)
    /// wallet. Mirrors the NestJS <c>walletBalanceStrict</c> (distinct unreachable vs error messages).
    /// </summary>
    public async Task<GoTreasuryBalance> GetTreasuryBalanceStrictAsync(string address, string? network = null, CancellationToken ct = default)
    {
        HttpResponseMessage resp;
        try
        {
            resp = await http.GetAsync($"api/v1/wallets/address/{address}/balance{BalanceQuery(network, null)}", ct);
        }
        catch (Exception)
        {
            throw new BadRequestException("Cannot verify wallet balance (wallet service unreachable). Try again when it is online.");
        }
        using (resp)
        {
            if (!resp.IsSuccessStatusCode)
                throw new BadRequestException("Cannot verify wallet balance (wallet service error). Try again shortly.");
            return await resp.Content.ReadFromJsonAsync<GoTreasuryBalance>(ct) ?? GoTreasuryBalance.Zero;
        }
    }

    /// <summary>
    /// Go: GET /api/v1/tx-outcome/{hash} — the CHAIN's verdict on a broadcast transaction, not merely its
    /// depth. Returns <see cref="TxOutcome.Success"/> (in a block, deep enough, no failure reported),
    /// <see cref="TxOutcome.Reverted"/> (in a block and failed — the money did NOT move and this hash never
    /// will), <see cref="TxOutcome.Pending"/> (not final yet, or dropped — the chain cannot tell those
    /// apart from a hash alone), or <b>null</b> when the wallet service / chain could not be reached.
    /// <para>
    /// null and Pending are NOT interchangeable. null means "we did not get an answer"; Pending means the
    /// chain answered "not yet". A caller that reads an outage as Pending will eventually escalate a
    /// perfectly healthy payout — so the reconciler must skip on null and only act on a real verdict.
    /// </para>
    /// </summary>
    public async Task<TxOutcome?> GetTransactionOutcomeAsync(string txHash, string? network = null, CancellationToken ct = default)
    {
        try
        {
            var query = string.IsNullOrWhiteSpace(network) ? "" : "?network=" + Uri.EscapeDataString(network);
            using var resp = await http.GetAsync($"api/v1/tx-outcome/{Uri.EscapeDataString(txHash)}{query}", ct);
            if (!resp.IsSuccessStatusCode) return null; // incl. the 503 Go returns when the chain is unreachable
            var body = await resp.Content.ReadFromJsonAsync<GoTxOutcome>(ct);
            return body?.Outcome switch
            {
                "success" => TxOutcome.Success,
                "reverted" => TxOutcome.Reverted,
                "pending" => TxOutcome.Pending,
                _ => null, // unknown/absent verdict — treat as "no answer", never as a guess
            };
        }
        catch (Exception)
        {
            return null;
        }
    }

    /// <summary>
    /// Go: POST /api/v1/{endpoint} (internal treasury transfer, e.g. <c>/transfer/trx</c>,
    /// <c>/transfer/usdt</c>). THROWS <see cref="BadRequestException"/> (<c>Wallet service: …</c>) on
    /// non-2xx (body text, or the status code when the body is empty). Returns the tx_hash (null when the
    /// body isn't JSON) — mirroring the NestJS <c>walletPost</c> (draw + admin path) whose callers only
    /// read <c>.tx_hash</c>.
    /// <para>
    /// A <b>202</b> is a success status here, and deliberately so: it is Go's "the broadcast reply was
    /// lost, but here is the hash". Under the confirming→reconcile lifecycle that needs no special
    /// handling — 200 and 202 both mean "hash exists, outcome not yet known", and the reconciler resolves
    /// either one against the chain. A definite rejection still arrives as a non-2xx with no hash.
    /// </para>
    /// </summary>
    public async Task<string?> TreasuryPostAsync(string endpoint, object body, CancellationToken ct = default)
    {
        using var resp = await http.PostAsync($"api/v1{endpoint}", JsonContent.Create(body), ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new BadRequestException($"Wallet service: {(string.IsNullOrEmpty(text) ? ((int)resp.StatusCode).ToString() : text)}");
        try { return JsonSerializer.Deserialize<GoTxResult>(text)?.TxHash; } catch { return null; }
    }

    /// <summary>
    /// Go: POST /api/v1/{endpoint} (internal transfer for the worker's payment HANDLERS, e.g.
    /// <c>/transfer/trx</c>, <c>/transfer/usdt</c>). Identical to <see cref="TreasuryPostAsync"/> except
    /// the error prefix is <c>Wallet service error: …</c> — matching the NestJS <c>walletCall</c> used by
    /// processTicketPayment / processSubscriptionPayment (the ticket/subscription flows use a different
    /// prefix than the draw/admin <c>walletPost</c>). Returns tx_hash (null when absent).
    /// <para>
    /// THROWS <see cref="WalletAmbiguousException"/> — not <see cref="BadRequestException"/> — when the
    /// wallet service says the broadcast outcome is unknown. That distinction is the whole point: a caller
    /// that undoes its reservation on failure (releasing tickets, releasing a claim) must NOT undo on
    /// "we did not hear back", because the coin may well have moved. Catch the specific type; catching
    /// only the general one means treating maybe-sent as definitely-not-sent, which is the bug.
    /// </para>
    /// </summary>
    public async Task<string?> WalletCallAsync(string endpoint, object body, CancellationToken ct = default)
    {
        HttpResponseMessage resp;
        try
        {
            resp = await http.PostAsync($"api/v1{endpoint}", JsonContent.Create(body), ct);
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            // We never got an answer at all — a client timeout, a connection reset, the wallet service
            // restarting mid-call. This is the MOST ambiguous outcome there is, not the least: the request
            // may have arrived, been signed and broadcast, and only the reply lost. The worker's timeout is
            // 60s precisely because transfers are slow, so blowing through it is the case this was built
            // for — and the old code let it fall through to "pre-payment failure", which releases the
            // buyer's tickets while their coin is in flight.
            //
            // No hash: the wallet service never told us one. The caller must hold, not undo, and a human
            // checks the sender's address on-chain.
            throw new WalletAmbiguousException(
                $"Wallet service: no answer ({e.Message}) — the transfer may or may not have been sent", txHash: null);
        }

        using (resp)
        {
            var text = await resp.Content.ReadAsStringAsync(ct);
            if (!resp.IsSuccessStatusCode)
            {
                var amb = TryReadAmbiguous(text);
                if (amb is not null)
                    throw new WalletAmbiguousException($"Wallet service: transfer outcome unknown (tx {amb}) — it may or may not have been sent", amb);
                throw new BadRequestException($"Wallet service error: {text}");
            }
            try { return JsonSerializer.Deserialize<GoTxResult>(text)?.TxHash; } catch { return null; }
        }
    }

    /// <summary>
    /// Reads Go's <c>{"ambiguous": true, "tx_hash": "…"}</c> marker off a non-2xx body. Returns the hash
    /// when the wallet service is telling us it does not know whether the transfer landed, else null.
    /// </summary>
    private static string? TryReadAmbiguous(string body)
    {
        if (string.IsNullOrEmpty(body)) return null;
        try
        {
            var parsed = JsonSerializer.Deserialize<GoTransferError>(body);
            return parsed?.Ambiguous == true && !string.IsNullOrEmpty(parsed.TxHash) ? parsed.TxHash : null;
        }
        catch { return null; } // not JSON (proxy error page, empty body) → not a verdict we can trust
    }

    /// <summary>
    /// Go: POST /api/v1/wallets with X-User-ID=<c>platform-{role}</c> + X-Entity-Type=<c>lottery</c> —
    /// mint a new platform-owned (user_id NULL) treasury wallet. THROWS <see cref="BadRequestException"/>
    /// (<c>Wallet service: …</c>) on non-2xx, or <c>Wallet service returned no wallet</c> when the
    /// id/deposit_address are missing. Mirrors the raw fetch in NestJS <c>generateWallet</c>.
    /// </summary>
    public async Task<GoLotteryWallet> GeneratePlatformWalletAsync(string role, string? network, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "api/v1/wallets")
        {
            Content = JsonContent.Create(new { coin_type = CoinTypeFor(network), network = network ?? "" }),
        };
        req.Headers.TryAddWithoutValidation("X-User-ID", $"platform-{role}");
        req.Headers.TryAddWithoutValidation("X-Entity-Type", "lottery");
        using var resp = await http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new BadRequestException($"Wallet service: {(string.IsNullOrEmpty(text) ? ((int)resp.StatusCode).ToString() : text)}");

        GoLotteryWallet? wallet;
        try { wallet = JsonSerializer.Deserialize<GoLotteryWallet>(text); } catch { wallet = null; }
        if (wallet is null || string.IsNullOrEmpty(wallet.Id) || string.IsNullOrEmpty(wallet.DepositAddress))
            throw new BadRequestException("Wallet service returned no wallet");
        return wallet;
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

/// <summary>Treasury balance (usdt/trx as plain numbers), consumed by the admin-finance service.</summary>
public sealed class GoTreasuryBalance
{
    [JsonPropertyName("usdt_balance")] public double Usdt { get; set; }
    [JsonPropertyName("trx_balance")] public double Trx { get; set; }
    public static GoTreasuryBalance Zero => new();
}

/// <summary>Subset of a Go transfer response — only the on-chain tx hash is consumed.</summary>
public sealed class GoTxResult
{
    [JsonPropertyName("tx_hash")] public string? TxHash { get; set; }
}

/// <summary>The Go /tx-outcome/{hash} response.</summary>
public sealed class GoTxOutcome
{
    [JsonPropertyName("tx_hash")] public string? TxHash { get; set; }
    [JsonPropertyName("outcome")] public string? Outcome { get; set; }
}

/// <summary>A Go transfer error body. <c>ambiguous</c> means the broadcast reply was lost.</summary>
public sealed class GoTransferError
{
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("ambiguous")] public bool? Ambiguous { get; set; }
    [JsonPropertyName("tx_hash")] public string? TxHash { get; set; }
}

/// <summary>
/// A transfer whose outcome we do not know: the coin MAY have moved. Thrown by
/// <see cref="WalletServiceClient.WalletCallAsync"/> in the two cases where "it failed" would be a lie —
/// the wallet service telling us the broadcast reply was lost, or us never hearing back from the wallet
/// service at all.
/// <para>
/// This is deliberately NOT a <see cref="BadRequestException"/>. Every caller of
/// <c>WalletCallAsync</c> undoes its reservation when a transfer fails — the ticket handler DELETES the
/// buyer's reserved tickets — and undoing on a transfer that actually landed is how a buyer loses their
/// tickets *and* their coin, with no ledger row and no refund path. On this exception: hold the
/// reservation, never re-send, and raise it to a human.
/// </para>
/// </summary>
public sealed class WalletAmbiguousException(string message, string? txHash) : Exception(message)
{
    /// <summary>
    /// The transfer's hash, when the wallet service got far enough to know it (it is fixed at signing, so
    /// it is always valid to look up on-chain). <b>Null</b> means we never got an answer at all — there is
    /// no hash to check, and resolving it means looking at the sender's address on-chain instead.
    /// </summary>
    public string? TxHash { get; } = txHash;
}

/// <summary>
/// The chain's verdict on a broadcast transaction (mirrors Go's <c>service.TxOutcome</c>). Depth alone is
/// not a verdict: a transaction can sit in a block and still have moved nothing.
/// </summary>
public enum TxOutcome
{
    /// <summary>Not in a block yet. It may still land, or it may have been dropped — a hash alone cannot
    /// tell those apart, so the caller must keep checking and never assume either way.</summary>
    Pending,
    /// <summary>In a block, buried deep enough, and the chain reports no failure. The money moved.</summary>
    Success,
    /// <summary>In a block, and the chain says it failed. The money did NOT move and this hash never will —
    /// terminal, so a retry needs a NEW transaction.</summary>
    Reverted,
}
