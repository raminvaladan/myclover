using System.Globalization;
using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of the REQUEST-PATH surface of NestJS <c>AdminFinanceService</c> — admin-invoked treasury
/// operations: generate / set-active / delete platform wallets, sweep platform fees to cold storage,
/// and manual gas top-ups. All on-chain signing is delegated to the Go wallet service via
/// <see cref="WalletServiceClient"/> (private keys never leave it). Platform-owned wallets live in
/// <c>platform_wallets</c>; their movements are recorded against the system user so they never surface
/// in user-facing feeds. audit_logs are written by the webapp Server Actions (as elsewhere in the admin
/// panel); this service only performs the work + records <c>transactions</c>.
///
/// The treasury automations (<see cref="RunAutomationsAsync"/> + gas/treasury alert checks) are driven
/// by the worker's TreasuryScheduler and use <see cref="AlertsService"/>; auto-sweep is opt-in
/// (<c>auto_sweep_enabled</c>) while alerting is always on.
/// </summary>
public sealed class AdminFinanceService(Db db, WalletServiceClient wallet, AlertsService alerts, ILogger<AdminFinanceService> logger)
{
    private const string SystemUserId = "00000000-0000-0000-0000-000000000001";
    private const long Sun = 1_000_000; // TRON native smallest-unit scale (used by the manual gas top-up)

    // ── generate a new platform-owned wallet, registered active for `role` ─────
    public async Task<object> GenerateWalletAsync(string role, string? label, string adminId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        // Generate on the platform's active network. platform_wallets are scoped by (role, network) — the
        // unique index is on (role, network) WHERE is_active — so each chain owns its own gas /
        // platform_fee wallet. For TRON-only operation this is always tron_nile (unchanged behavior).
        var network = await ActiveNetworkAsync(conn, ct);

        // Minted as a "lottery-type" wallet so Go stores it with user_id = NULL (the system user already
        // owns the gas wallet, and `wallets` is UNIQUE on (user_id, network)). The encrypted seed stays
        // inside the Go service; the platform wallet is tracked by this registry, not by user_id. The
        // network is sent to Go's mint (its resolveNetwork guard requires it to equal the bound network).
        var minted = await wallet.GeneratePlatformWalletAsync(role, network, ct);

        // demote the current active wallet for this (role, network), then register the new one active.
        await conn.ExecuteAsync(new CommandDefinition(
            "update platform_wallets set is_active = false where role = @role and network = @network and is_active = true",
            new { role, network }, cancellationToken: ct));
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into platform_wallets (role, wallet_id, address, label, network, is_active, created_by, notes)
                values (@role, @walletId::uuid, @address, @label, @network, true, @adminId::uuid, @notes)
                """,
                new
                {
                    role,
                    walletId = minted.Id,
                    address = minted.DepositAddress,
                    label = string.IsNullOrWhiteSpace(label)
                        ? (role == "platform_fee" ? "Platform fee wallet" : "Gas wallet")
                        : label.Trim(),
                    network,
                    adminId,
                    notes = $"Generated via admin panel on {DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fff'Z'", CultureInfo.InvariantCulture)}",
                }, cancellationToken: ct));
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }

        logger.LogInformation("Generated {Role} wallet {Address}", role, minted.DepositAddress);
        return new { ok = true, role, address = minted.DepositAddress, walletId = minted.Id };
    }

    // ── switch the active wallet for a role (no new wallet generated) ──────────
    public async Task<object> SetActiveWalletAsync(string id, string role, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var target = await conn.QuerySingleOrDefaultAsync<(Guid Id, string Role, string Network)?>(new CommandDefinition(
            "select id, role, network from platform_wallets where id = @id::uuid", new { id }, cancellationToken: ct));
        if (target is null) throw new BadRequestException("Wallet not found in registry");
        if (target.Value.Role != role) throw new BadRequestException("Role mismatch for that wallet");

        // Demote the currently-active wallet for this (role, network) only, so activating a wallet on one
        // chain never disturbs another chain's active wallet.
        await conn.ExecuteAsync(new CommandDefinition(
            "update platform_wallets set is_active = false where role = @role and network = @network and is_active = true",
            new { role, network = target.Value.Network }, cancellationToken: ct));
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "update platform_wallets set is_active = true where id = @id::uuid", new { id }, cancellationToken: ct));
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
        return new { ok = true };
    }

    // ── delete a previously-generated, INACTIVE platform wallet from the registry ──
    // Guards: the wallet must exist, match the role, not be active, and be empty on-chain (verified live)
    // so funds are never orphaned. The encrypted seed in the Go service is left intact — only the
    // treasury registry row is removed.
    public async Task<object> DeleteWalletAsync(string id, string role, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var target = await conn.QuerySingleOrDefaultAsync<(Guid Id, string Role, string Address, string Network, bool IsActive)?>(new CommandDefinition(
            "select id, role, address, network, is_active from platform_wallets where id = @id::uuid", new { id }, cancellationToken: ct));
        if (target is null) throw new BadRequestException("Wallet not found in registry");
        var t = target.Value;
        if (t.Role != role) throw new BadRequestException("Role mismatch for that wallet");
        if (t.IsActive) throw new BadRequestException("Cannot delete the active wallet — set another wallet active first");

        // never orphan funds: confirm the wallet is empty on ITS network AND that we could actually reach
        // the chain to confirm it, before removing the row.
        var bal = await wallet.GetTreasuryBalanceStrictAsync(t.Address, t.Network, ct);
        if (bal.Usdt >= 0.01 || bal.Trx >= 1)
            throw new BadRequestException(
                $"Wallet still holds funds ({bal.Usdt.ToString("F2", CultureInfo.InvariantCulture)} USDT · {bal.Trx.ToString("F1", CultureInfo.InvariantCulture)} TRX). Move them out before deleting.");

        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "delete from platform_wallets where id = @id::uuid", new { id }, cancellationToken: ct));
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(e.MessageText);
        }
        logger.LogInformation("Deleted {Role} wallet {Address} from registry", role, t.Address);
        return new { ok = true };
    }

    // ── sweep platform-fee USDT to the configured cold wallet ──────────────────
    // Public wrapper returns the NestJS response shape { ok, tx_hash, amount_usdt, to } (snake_case);
    // the auto-sweep automation uses the typed SweepCoreAsync result directly.
    public async Task<object> SweepAsync(double? amountOverride, CancellationToken ct = default)
    {
        var r = await SweepCoreAsync(amountOverride, ct);
        return new { ok = true, tx_hash = r.TxHash, amount_usdt = r.Amount, to = r.Cold };
    }

    private async Task<SweepOutcome> SweepCoreAsync(double? amountOverride, CancellationToken ct)
    {
        var cfg = await GetSettingsMapAsync(ct);
        if (string.IsNullOrEmpty(cfg.Cold)) throw new BadRequestException("No cold wallet address configured (set one in Settings)");
        var cold = cfg.Cold;
        var reserve = cfg.Reserve;

        // Sweep runs on the platform's active network; resolve its native settlement coin (native-coin-only).
        var (network, nativeSymbol, nativeDecimals) = await ActiveNativeAsync(ct);

        var fee = await GetActiveAsync("platform_fee", network, ct);
        if (fee is null || fee.Value.WalletId is null) throw new BadRequestException("No active platform-fee wallet — generate one first");
        var (_, feeWalletId, feeAddress, _) = fee.Value;

        // Native-coin-only: fees accrue in the native coin, and a native transfer pays its own gas from the
        // same balance — there is no separate gas coin to top up. Keep a native burn-headroom behind (ON TOP
        // of the admin reserve) so the sweep never drains the wallet to exactly 0 and is then unable to pay
        // its own on-chain burn. The admin reserve defaults to 0, so it alone is not a safe guarantee; the
        // headroom = the per-transfer native gas budget (TRON: 5 native, covers bandwidth burn + a cold
        // wallet's one-time account-creation cost).
        var burnHeadroom = ChainGas.For(network).NativePerTransferSmallest / Math.Pow(10, nativeDecimals);
        var bal = await wallet.GetTreasuryBalanceAsync(feeAddress, network, ct);
        var available = bal.Trx - reserve - burnHeadroom;
        var amount = amountOverride ?? available;
        if (amount <= 0)
            throw new BadRequestException($"Nothing to sweep (balance {bal.Trx.ToString(CultureInfo.InvariantCulture)} {nativeSymbol}, reserve {reserve.ToString(CultureInfo.InvariantCulture)} + {burnHeadroom.ToString(CultureInfo.InvariantCulture)} gas headroom)");
        if (amount > available + 1e-9)
            throw new BadRequestException($"Amount {amount.ToString(CultureInfo.InvariantCulture)} exceeds available {available.ToString("F6", CultureInfo.InvariantCulture)} {nativeSymbol}");

        var amountSmallest = (long)Math.Round(amount * Math.Pow(10, nativeDecimals), MidpointRounding.AwayFromZero);
        var transferHash = await wallet.TreasuryPostAsync("/transfer/trx", new
        {
            from_wallet_id = feeWalletId!.Value,
            from_wallet_address = feeAddress,
            to_address = cold,
            amount_smallest = amountSmallest.ToString(CultureInfo.InvariantCulture),
            network,
        }, ct);
        await RecordTxAsync("sweep", feeWalletId.Value, amountSmallest, nativeSymbol, feeAddress, cold, transferHash, "Sweep platform fees to cold storage", ct);
        logger.LogInformation("Swept {Amount} {Sym} → {Cold} ({Tx})", amount, nativeSymbol, cold, transferHash);
        return new SweepOutcome(transferHash, amount, cold);
    }

    private sealed record SweepOutcome(string? TxHash, double Amount, string Cold);

    // ── manual TRX top-up from the gas wallet to any address (e.g. a stuck lottery wallet) ──
    public async Task<object> GasTopupAsync(string toAddress, double amountTrx, CancellationToken ct = default)
    {
        var gas = await GetActiveAsync("gas", null, ct);
        if (gas is null || gas.Value.WalletId is null) throw new BadRequestException("No active gas wallet");
        var (_, gasWalletId, gasAddress, _) = gas.Value;

        var amountSun = (long)Math.Round(amountTrx * Sun, MidpointRounding.AwayFromZero);
        var txHash = await wallet.TreasuryPostAsync("/transfer/trx", new
        {
            from_wallet_id = gasWalletId!.Value,
            from_wallet_address = gasAddress,
            to_address = toAddress,
            amount_sun = amountSun,
        }, ct);
        await RecordTxAsync("gas_topup", gasWalletId.Value, amountSun, "TRX", gasAddress, toAddress, txHash, "Manual gas top-up", ct);
        logger.LogInformation("Gas top-up {Amount} TRX → {To} ({Tx})", amountTrx, toAddress, txHash);
        return new { ok = true, tx_hash = txHash, amount_trx = amountTrx, to = toAddress };
    }

    // ── helpers ────────────────────────────────────────────────────────────────

    /// <summary>
    /// The active wallet for a role on a network, or null. Tuple = (id, wallet_id, address, label). When
    /// <paramref name="network"/> is null it resolves to the platform's active network — so with a chain
    /// activated there is exactly one active wallet per (role, network) and this never returns >1 row.
    /// TRON-only: always tron_nile, so the result is unchanged.
    /// </summary>
    private async Task<(Guid Id, Guid? WalletId, string Address, string? Label)?> GetActiveAsync(string role, string? network, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        var net = network ?? await ActiveNetworkAsync(conn, ct);
        return await conn.QuerySingleOrDefaultAsync<(Guid, Guid?, string, string?)?>(new CommandDefinition(
            "select id, wallet_id, address, label from platform_wallets where role = @role and network = @net and is_active = true",
            new { role, net }, cancellationToken: ct));
    }

    /// <summary>The platform's active network (chains.code, e.g. "tron_nile") — the same value the webapp
    /// and the rest of the backend read via <c>active_network_dbvalue()</c>.</summary>
    private static async Task<string> ActiveNetworkAsync(NpgsqlConnection conn, CancellationToken ct)
        => await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select active_network_dbvalue()", cancellationToken: ct)) ?? "tron_nile";

    /// <summary>The active network + its NATIVE settlement coin (symbol + decimals) for native-coin-only
    /// treasury flows. Falls back to TRON's 6-decimal TRX.</summary>
    private async Task<(string Network, string NativeSymbol, int NativeDecimals)> ActiveNativeAsync(CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        var row = await conn.QuerySingleOrDefaultAsync<(string? Network, string? Symbol, int? Decimals)?>(new CommandDefinition(
            """
            select active_network_dbvalue() as network, c.native_symbol, c.native_decimals
            from chains c where c.code = active_network_dbvalue()
            """, cancellationToken: ct));
        return (row?.Network ?? "tron_nile", row?.Symbol ?? "TRX", row?.Decimals ?? 6);
    }

    /// <summary>
    /// Treasury settings used by sweep + the automations: cold wallet, USDT reserve, sweep threshold,
    /// gas-low threshold, auto-sweep toggle. Values are stored as jsonb (string / number / bool literals),
    /// so each is parsed with its JSON type checked — mirroring the NestJS <c>str()</c>/<c>num()</c>/
    /// <c>bool()</c> typeof checks.
    /// </summary>
    private async Task<SettingsMap> GetSettingsMapAsync(CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        var rows = await conn.QueryAsync<(string Key, string? Value)>(new CommandDefinition(
            "select key, value::text from platform_settings", cancellationToken: ct));

        var elems = new Dictionary<string, JsonElement>();
        foreach (var (k, v) in rows)
        {
            if (string.IsNullOrEmpty(v)) continue;
            try { elems[k] = JsonDocument.Parse(v).RootElement.Clone(); } catch { /* skip unparseable */ }
        }

        string? Str(string k) =>
            elems.TryGetValue(k, out var e) && e.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(e.GetString())
                ? e.GetString()!.Trim() : null;

        double Num(string k, double d)
        {
            if (!elems.TryGetValue(k, out var e)) return d;
            if (e.ValueKind == JsonValueKind.Number && e.TryGetDouble(out var n)) return n;
            if (e.ValueKind == JsonValueKind.String &&
                double.TryParse(e.GetString(), NumberStyles.Any, CultureInfo.InvariantCulture, out var s)) return s;
            return d;
        }

        bool Bool(string k) => elems.TryGetValue(k, out var e) && e.ValueKind == JsonValueKind.True;

        return new SettingsMap(
            Cold: Str("cold_wallet_address"),
            Reserve: Num("sweep_reserve_usdt", 0),
            SweepThreshold: Num("sweep_threshold_usdt", 20000),
            GasLow: Num("gas_low_threshold_trx", 50),
            AutoSweep: Bool("auto_sweep_enabled"));
    }

    /* ───────────────── automation (driven by the worker's TreasuryScheduler) ───────────────── */

    /// <summary>
    /// Periodic treasury check. ALERTING is always on (low gas, wallet-service outage, fees ready to
    /// sweep — coalesced in <c>admin_alerts</c>); ACTIONS are opt-in (auto-sweep runs only when the admin
    /// enabled it). Port of NestJS <c>runAutomations</c>.
    /// </summary>
    public async Task RunAutomationsAsync(CancellationToken ct = default)
    {
        var s = await GetSettingsMapAsync(ct);
        var (_, nativeSymbol, _) = await ActiveNativeAsync(ct);

        await CheckGasAlertAsync(s, nativeSymbol, ct);
        await CheckTreasuryAlertAsync(s, nativeSymbol, ct);

        if (s.AutoSweep && !string.IsNullOrEmpty(s.Cold))
        {
            var fee = await GetActiveAsync("platform_fee", null, ct);
            if (fee is not null)
            {
                var bal = await wallet.GetTreasuryBalanceOrNullAsync(fee.Value.Address, ct: ct);
                if (bal is not null && bal.Trx >= s.SweepThreshold && bal.Trx - s.Reserve > 0)
                {
                    try
                    {
                        var r = await SweepCoreAsync(null, ct);
                        await alerts.RaiseAsync(new RaiseAlert
                        {
                            Level = "info", Category = "treasury", Title = "✅ Auto-sweep complete",
                            Detail = $"Swept {r.Amount.ToString(CultureInfo.InvariantCulture)} {nativeSymbol} to cold storage.",
                            Data = new { tx = r.TxHash, amount = r.Amount }, Source = "treasury",
                        }, ct);
                        await alerts.ResolveAsync("sweep_failed", ct);
                        logger.LogInformation("Auto-sweep: {Amount} USDT → cold", r.Amount);
                    }
                    catch (Exception e)
                    {
                        await alerts.RaiseAsync(new RaiseAlert
                        {
                            Level = "crit", Category = "treasury", Title = "❌ Auto-sweep failed",
                            Detail = $"Could not sweep platform fees to cold storage: {e.Message}",
                            DedupKey = "sweep_failed", Source = "treasury",
                        }, ct);
                        logger.LogError("Auto-sweep failed: {Message}", e.Message);
                    }
                }
            }
        }
    }

    /// <summary>Gas wallet health → <c>gas_low</c> (warn/crit) + <c>wallet_service_down</c> (crit), auto-resolved.
    /// The gas wallet funds native gas into buyer + lottery wallets, so its low-balance gate stays on the
    /// native (TRX) balance under native-coin-only.</summary>
    private async Task CheckGasAlertAsync(SettingsMap s, string nativeSymbol, CancellationToken ct)
    {
        var gas = await GetActiveAsync("gas", null, ct);
        if (gas is null) return;
        var bal = await wallet.GetTreasuryBalanceOrNullAsync(gas.Value.Address, ct: ct);
        if (bal is null)
        {
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "onchain", Title = "❌ Wallet service unreachable",
                Detail = "The Go wallet service did not answer a balance check. On-chain payouts and withdrawals are paused until it recovers.",
                DedupKey = "wallet_service_down", Source = "treasury",
            }, ct);
            return;
        }
        await alerts.ResolveAsync("wallet_service_down", ct);

        if (bal.Trx < s.GasLow)
        {
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = bal.Trx < s.GasLow / 2 ? "crit" : "warn", Category = "gas", Title = "⚠️ Gas wallet low",
                Detail = $"The gas wallet is at {bal.Trx.ToString("F1", CultureInfo.InvariantCulture)} {nativeSymbol} (threshold {s.GasLow.ToString(CultureInfo.InvariantCulture)}). Top it up so prizes and withdrawals keep settling on time.",
                Data = new { trx = bal.Trx, threshold = s.GasLow }, DedupKey = "gas_low", Source = "treasury",
            }, ct);
        }
        else
        {
            await alerts.ResolveAsync("gas_low", ct);
        }
    }

    /// <summary>Fee treasury → <c>sweep_needed</c> info nudge when auto-sweep is OFF and fees have piled up.
    /// Native-coin-only: fees accrue in the native coin, so the pile-up gate is on the native balance.</summary>
    private async Task CheckTreasuryAlertAsync(SettingsMap s, string nativeSymbol, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(s.Cold)) return; // treasury not configured yet — don't nag
        var fee = await GetActiveAsync("platform_fee", null, ct);
        if (fee is null) return;
        var bal = await wallet.GetTreasuryBalanceOrNullAsync(fee.Value.Address, ct: ct);
        if (bal is null) return; // outage already surfaced by CheckGasAlert
        if (!s.AutoSweep && bal.Trx >= s.SweepThreshold && bal.Trx - s.Reserve > 0)
        {
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "info", Category = "treasury", Title = "💰 Platform fees ready to sweep",
                Detail = $"{bal.Trx.ToString("F2", CultureInfo.InvariantCulture)} {nativeSymbol} in the fee wallet (threshold {s.SweepThreshold.ToString(CultureInfo.InvariantCulture)}). Sweep it to cold storage from Wallets & Fees.",
                Data = new { native = bal.Trx, threshold = s.SweepThreshold }, DedupKey = "sweep_needed", Source = "treasury",
            }, ct);
        }
        else
        {
            await alerts.ResolveAsync("sweep_needed", ct);
        }
    }

    /// <summary>
    /// Best-effort ledger row for a treasury movement, recorded against the system user. The network is
    /// stamped from the DB's own <c>active_network_dbvalue()</c> (same source the webapp + backend read),
    /// so the row is labelled with the network it actually settled on. Never throws — a failed insert is
    /// logged and swallowed, exactly like the NestJS <c>recordTx</c>.
    /// </summary>
    private async Task RecordTxAsync(
        string type, Guid walletId, long amountSun, string currency,
        string from, string to, string? txHash, string note, CancellationToken ct)
    {
        try
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into transactions (
                  user_id, wallet_id, type, status, amount, currency, network,
                  from_address, to_address, tx_hash, note, confirmed_at
                ) values (
                  @userId::uuid, @walletId::uuid, @type::tx_type, 'completed'::tx_status, @amount, @currency,
                  active_network_dbvalue(), @from, @to, @txHash, @note, @confirmedAt
                )
                """,
                new
                {
                    userId = SystemUserId, walletId, type, amount = amountSun, currency,
                    from, to, txHash, note, confirmedAt = DateTimeOffset.UtcNow,
                }, cancellationToken: ct));
        }
        catch (Exception e)
        {
            logger.LogWarning("Could not record {Type} tx: {Message}", type, e.Message);
        }
    }

    private sealed record SettingsMap(string? Cold, double Reserve, double SweepThreshold, double GasLow, bool AutoSweep);
}
