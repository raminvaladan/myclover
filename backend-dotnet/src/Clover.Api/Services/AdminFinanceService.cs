using System.Globalization;
using System.Text.Json;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of the REQUEST-PATH surface of NestJS <c>AdminFinanceService</c> — admin-invoked treasury
/// operations: generate / set-active / delete platform wallets, and sweep an accrued treasury wallet
/// to its cold-storage address. All on-chain signing is delegated to the Go wallet service via
/// <see cref="WalletServiceClient"/> (private keys never leave it). Platform-owned wallets live in
/// <c>platform_wallets</c>; their movements are recorded against the system user so they never surface
/// in user-facing feeds. audit_logs are written by the webapp Server Actions (as elsewhere in the admin
/// panel); this service only performs the work + records <c>transactions</c>.
///
/// SWEEP IS THE ONLY WAY MONEY LEAVES THE TREASURY. There is deliberately no "withdraw to an address
/// typed at request time" endpoint: a sweep can only ever pay the cold address that was registered in
/// <c>platform_settings</c> beforehand, so a compromised admin session cannot redirect funds in one
/// step. Each money-holding role (<c>platform_fee</c>, <c>pro</c>) carries its own cold address,
/// threshold, reserve and auto-sweep flag, keeping Pro income and platform fees separate on-chain.
///
/// The treasury automations (<see cref="RunAutomationsAsync"/> + treasury alert checks) are driven by
/// the worker's TreasuryScheduler and use <see cref="AlertsService"/>; auto-sweep is opt-in per role
/// while alerting is always on.
/// </summary>
public sealed class AdminFinanceService(Db db, WalletServiceClient wallet, AlertsService alerts, ILogger<AdminFinanceService> logger)
{
    private const string SystemUserId = "00000000-0000-0000-0000-000000000001";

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
                        ? role switch
                        {
                            "platform_fee" => "Platform fee wallet",
                            "pro" => "Pro wallet",
                            // A game wallet's role IS `{slug}_wallet`, so the readable label is the slug
                            // with the suffix put back in words — "backgammon_wallet" → "Backgammon wallet".
                            _ when role.EndsWith("_wallet", StringComparison.Ordinal) =>
                                char.ToUpperInvariant(role[0]) + role[1..^"_wallet".Length].Replace('_', ' ') + " wallet",
                            _ => $"{role} wallet",
                        }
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

    // ── sweep an accrued treasury wallet to ITS registered cold address ────────
    // `role` is platform_fee or pro; each has its own cold address / reserve in platform_settings. The
    // destination is NEVER taken from the request — only from the saved settings — which is what makes
    // this the sole outbound money path. Public wrapper returns the historical response shape
    // { ok, tx_hash, amount_usdt, to } (snake_case); auto-sweep uses the typed SweepCoreAsync result.
    public async Task<object> SweepAsync(string role, double? amountOverride, CancellationToken ct = default)
    {
        EnsureSweepableRole(role);
        var r = await SweepCoreAsync(role, amountOverride, ct);
        return new { ok = true, tx_hash = r.TxHash, amount_usdt = r.Amount, to = r.Cold, role };
    }

    private static void EnsureSweepableRole(string role)
    {
        if (role is not ("platform_fee" or "pro"))
            throw new BadRequestException("Sweep is only available for the platform_fee and pro wallets");
    }

    private static string RoleLabel(string role) => role == "pro" ? "Pro" : "platform-fee";

    private async Task<SweepOutcome> SweepCoreAsync(string role, double? amountOverride, CancellationToken ct)
    {
        var cfg = (await GetSettingsMapAsync(ct)).For(role);
        if (string.IsNullOrEmpty(cfg.Cold))
            throw new BadRequestException($"No cold wallet address configured for the {RoleLabel(role)} wallet (set one in Settings)");
        var cold = cfg.Cold;
        var reserve = cfg.Reserve;

        // Sweep runs on the platform's active network; resolve its native settlement coin (native-coin-only).
        var (network, nativeSymbol, nativeDecimals) = await ActiveNativeAsync(ct);

        var reg = await GetActiveAsync(role, network, ct);
        if (reg is null || reg.Value.WalletId is null)
            throw new BadRequestException($"No active {RoleLabel(role)} wallet — generate one first");
        var (_, walletId, address, _) = reg.Value;
        if (string.Equals(cold, address, StringComparison.Ordinal))
            throw new BadRequestException("The cold address is the wallet's own address — sweeping would be a no-op");

        // Native-coin-only: funds accrue in the native coin, and a native transfer pays its own gas from the
        // same balance — there is no separate gas coin to top up. Keep a native burn-headroom behind (ON TOP
        // of the admin reserve) so the sweep never drains the wallet to exactly 0 and is then unable to pay
        // its own on-chain burn. The admin reserve defaults to 0, so it alone is not a safe guarantee; the
        // headroom = the per-transfer native gas budget (TRON: 5 native, covers bandwidth burn + a cold
        // wallet's one-time account-creation cost).
        var burnHeadroom = ChainGas.For(network).NativePerTransferSmallest / Math.Pow(10, nativeDecimals);
        var bal = await wallet.GetTreasuryBalanceAsync(address, network, ct);
        var available = bal.Trx - reserve - burnHeadroom;
        var amount = amountOverride ?? available;
        if (amount <= 0)
            throw new BadRequestException($"Nothing to sweep (balance {bal.Trx.ToString(CultureInfo.InvariantCulture)} {nativeSymbol}, reserve {reserve.ToString(CultureInfo.InvariantCulture)} + {burnHeadroom.ToString(CultureInfo.InvariantCulture)} gas headroom)");
        if (amount > available + 1e-9)
            throw new BadRequestException($"Amount {amount.ToString(CultureInfo.InvariantCulture)} exceeds available {available.ToString("F6", CultureInfo.InvariantCulture)} {nativeSymbol}");

        var amountSmallest = (long)Math.Round(amount * Math.Pow(10, nativeDecimals), MidpointRounding.AwayFromZero);
        var transferHash = await wallet.TreasuryPostAsync("/transfer/trx", new
        {
            from_wallet_id = walletId!.Value,
            from_wallet_address = address,
            to_address = cold,
            amount_smallest = amountSmallest.ToString(CultureInfo.InvariantCulture),
            network,
        }, ct);
        await RecordTxAsync("sweep", walletId.Value, amountSmallest, nativeSymbol, address, cold, transferHash,
            $"Sweep {RoleLabel(role)} funds to cold storage", ct);
        logger.LogInformation("Swept {Amount} {Sym} from {Role} → {Cold} ({Tx})", amount, nativeSymbol, role, cold, transferHash);
        return new SweepOutcome(transferHash, amount, cold);
    }

    private sealed record SweepOutcome(string? TxHash, double Amount, string Cold);

    /* ═══════════════════ per-game wallet: accounting + the obligation-gated sweep ═══════════════════ */

    /// <summary>
    /// What a game's wallet holds, split into what the platform owns and what it owes. Every figure is in
    /// the chain's smallest unit; <see cref="GameWalletSplit"/> turns it into whole coins against a live
    /// balance.
    /// </summary>
    public sealed record GameWalletAccounting(
        long OwedToWinnersSun, int MatchesInFlight, long LiveHoldsSun,
        long RakeEarnedSun, long RakeSweptSun, long StakesCollectedSun, long PayoutsSentSun);

    /// <summary>
    /// The whole answer to "how much of this wallet is mine": a live balance, what it owes, the operating
    /// reserve, and what is therefore free to move.
    /// </summary>
    public sealed record GameWalletSplit(
        string GameSlug, string Role, string Address, string Network,
        double BalanceNative, double OwedToWinnersNative, double ReserveNative,
        double SweepableNative, double ThresholdNative, string? Destination,
        bool AutoSweepEnabled, GameWalletAccounting Ledger);

    public async Task<GameWalletAccounting> GetGameWalletAccountingAsync(string gameSlug, string network, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.QuerySingleAsync<GameWalletAccounting>(new CommandDefinition("""
            select owed_to_winners_sun  as OwedToWinnersSun,
                   matches_in_flight    as MatchesInFlight,
                   live_holds_sun       as LiveHoldsSun,
                   rake_earned_sun      as RakeEarnedSun,
                   rake_swept_sun       as RakeSweptSun,
                   stakes_collected_sun as StakesCollectedSun,
                   payouts_sent_sun     as PayoutsSentSun
              from public.game_wallet_accounting(@gameSlug, @network)
            """, new { gameSlug, network }, cancellationToken: ct));
    }

    /// <summary>Every game that has an active wallet on the active network, with its money split out.</summary>
    public async Task<IReadOnlyList<GameWalletSplit>> ListGameWalletsAsync(CancellationToken ct = default)
    {
        var (network, _, decimals) = await ActiveNativeAsync(ct);
        await using var conn = await db.OpenAsync(ct);
        var rows = (await conn.QueryAsync<(string GameSlug, string GameName, string Role, string Address, Guid? WalletId, string? Label)>(
            new CommandDefinition(
                "select game_slug, game_name, role, address, wallet_id, label from public.game_wallets_on_network(@network)",
                new { network }, cancellationToken: ct))).ToList();

        var settings = await GetSettingsMapAsync(ct);
        var scale = Math.Pow(10, decimals);
        var outp = new List<GameWalletSplit>();
        foreach (var r in rows)
        {
            var acct = await GetGameWalletAccountingAsync(r.GameSlug, network, ct);
            var cfg = settings.ForGame(r.Role);
            // A balance we could not read must not present as 0 — that would report the whole float as
            // "owed more than we hold" and, worse, could read as a healthy empty wallet. Null means unknown.
            var bal = await wallet.GetTreasuryBalanceOrNullAsync(r.Address, ct: ct);
            var owed = acct.OwedToWinnersSun / scale;
            var balance = bal?.Trx ?? double.NaN;
            outp.Add(new GameWalletSplit(
                r.GameSlug, r.Role, r.Address, network,
                balance, owed, cfg.Reserve,
                double.IsNaN(balance) ? double.NaN : Math.Max(0, balance - owed - cfg.Reserve),
                cfg.Threshold, cfg.Cold, cfg.AutoSweep, acct));
        }
        return outp;
    }

    /// <summary>
    /// Move a game wallet's accrued rake out — and NOTHING else.
    ///
    /// <para><b>The rule this enforces, stated once:</b> a game wallet is mixed. At any moment it can hold
    /// the platform's earned rake AND a loser's stake that is already owed to a winner who has not been
    /// paid. Phase 5 concluded from that "never sweep it", which was safe and left real revenue with no
    /// exit. The correct conclusion is that the wallet must be able to ANSWER the question — so this does
    /// not sweep a balance, it sweeps the part of the balance that is provably above what is owed.</para>
    ///
    /// <para>Three subtractions, and each one is load-bearing:</para>
    /// <list type="number">
    /// <item><c>owed_to_winners</c> from <c>game_wallet_accounting()</c> — every match settled but not yet
    /// disbursed, valued at the PRE-fee payout. Computed from the very rows the settlement path writes, so
    /// it cannot drift from what the winners are actually owed.</item>
    /// <item>the admin's operating reserve — a settlement landing one second after this transfer still has
    /// to pay its own network burn, and a wallet swept to exactly its obligations cannot.</item>
    /// <item>the chain's own burn headroom for THIS transfer, same as the treasury sweep.</item>
    /// </list>
    ///
    /// <para>The destination comes from <c>platform_settings</c>, never from the request — identical to the
    /// treasury sweep, and for the identical reason: a compromised admin session must not be able to name
    /// where money goes in a single call.</para>
    /// </summary>
    public async Task<object> SweepGameWalletAsync(string gameSlug, double? amountOverride, CancellationToken ct = default)
    {
        var r = await SweepGameCoreAsync(gameSlug, amountOverride, ct);
        return new { ok = true, tx_hash = r.TxHash, amount = r.Amount, to = r.Cold, game = gameSlug };
    }

    private async Task<SweepOutcome> SweepGameCoreAsync(string gameSlug, double? amountOverride, CancellationToken ct)
    {
        var role = GameEscrowService.RoleFor(gameSlug);
        var cfg = (await GetSettingsMapAsync(ct)).ForGame(role);
        if (string.IsNullOrEmpty(cfg.Cold))
            throw new BadRequestException($"No destination address configured for the {gameSlug} wallet (set one in Finance → Settings)");

        var (network, nativeSymbol, decimals) = await ActiveNativeAsync(ct);
        var reg = await GetActiveAsync(role, network, ct);
        if (reg is null || reg.Value.WalletId is null)
            throw new BadRequestException($"No active {gameSlug} wallet on {network} — generate one first");
        var (_, walletId, address, _) = reg.Value;
        if (string.Equals(cfg.Cold, address, StringComparison.Ordinal))
            throw new BadRequestException("The destination is the wallet's own address — sweeping would be a no-op");

        var acct = await GetGameWalletAccountingAsync(gameSlug, network, ct);
        var scale = Math.Pow(10, decimals);
        var owed = acct.OwedToWinnersSun / scale;

        // STRICT: an unreachable wallet service must not read as a zero balance. Zero would make
        // `available` negative and refuse — safe — but the error would blame the operator's reserve
        // settings for what is actually an outage.
        var bal = await wallet.GetTreasuryBalanceStrictAsync(address, network, ct);
        var burnHeadroom = ChainGas.For(network).NativePerTransferSmallest / scale;
        var available = bal.Trx - owed - cfg.Reserve - burnHeadroom;
        var amount = amountOverride ?? available;

        if (amount <= 0)
            throw new BadRequestException(
                $"Nothing the platform owns is free to move. Balance {bal.Trx.ToString("F6", CultureInfo.InvariantCulture)} {nativeSymbol}, " +
                $"owed to winners {owed.ToString("F6", CultureInfo.InvariantCulture)} ({acct.MatchesInFlight} match(es) settling), " +
                $"reserve {cfg.Reserve.ToString(CultureInfo.InvariantCulture)} + {burnHeadroom.ToString(CultureInfo.InvariantCulture)} gas headroom.");
        // An explicit amount is still bounded by the same figure — the override chooses how much of the
        // platform's own share to move, never whether the rule applies.
        if (amount > available + 1e-9)
            throw new BadRequestException(
                $"Amount {amount.ToString(CultureInfo.InvariantCulture)} exceeds the {available.ToString("F6", CultureInfo.InvariantCulture)} {nativeSymbol} " +
                $"the platform owns here ({owed.ToString("F6", CultureInfo.InvariantCulture)} is owed to winners and can never be swept).");

        var amountSmallest = (long)Math.Round(amount * scale, MidpointRounding.ToZero);
        var hash = await wallet.TreasuryPostAsync("/transfer/trx", new
        {
            from_wallet_id = walletId!.Value,
            from_wallet_address = address,
            to_address = cfg.Cold,
            amount_smallest = amountSmallest.ToString(CultureInfo.InvariantCulture),
            network,
        }, ct);
        await RecordTxAsync("sweep", walletId.Value, amountSmallest, nativeSymbol, address, cfg.Cold!, hash,
            $"Sweep {gameSlug} rake to cold storage", ct);
        logger.LogInformation("Swept {Amount} {Sym} of {Game} rake → {Cold} ({Tx}); {Owed} left owed to winners",
            amount, nativeSymbol, gameSlug, cfg.Cold, hash, owed);
        return new SweepOutcome(hash, amount, cfg.Cold!);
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
    /// Treasury settings used by sweep + the automations, resolved PER ROLE: cold wallet, native reserve,
    /// sweep threshold, auto-sweep toggle. Values are stored as jsonb (string / number / bool literals),
    /// so each is parsed with its JSON type checked — mirroring the NestJS <c>str()</c>/<c>num()</c>/
    /// <c>bool()</c> typeof checks. The platform-fee role keeps the original un-prefixed keys so existing
    /// rows keep working; the Pro role uses the same keys under a <c>pro_</c> prefix.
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

        // Game wallets are resolved by NAME rather than enumerated, because their set grows: the role is
        // `{slug}_wallet` and its four keys are `{role}_*`. Adding chess means four rows in
        // platform_settings and no change here — the same reason the role CHECK matches a shape.
        RoleSweep Game(string role) => new(
            Cold: Str($"{role}_cold_wallet_address"),
            Reserve: Num($"{role}_sweep_reserve", 5),
            Threshold: Num($"{role}_sweep_threshold", 50),
            AutoSweep: Bool($"{role}_auto_sweep_enabled"));

        return new SettingsMap(
            Fee: new RoleSweep(
                Cold: Str("cold_wallet_address"),
                Reserve: Num("sweep_reserve_usdt", 0),
                Threshold: Num("sweep_threshold_usdt", 20000),
                AutoSweep: Bool("auto_sweep_enabled")),
            Pro: new RoleSweep(
                Cold: Str("pro_cold_wallet_address"),
                Reserve: Num("pro_sweep_reserve_usdt", 0),
                Threshold: Num("pro_sweep_threshold_usdt", 20000),
                AutoSweep: Bool("pro_auto_sweep_enabled")),
            GameResolver: Game);
    }

    /* ───────────────── automation (driven by the worker's TreasuryScheduler) ───────────────── */

    /// <summary>
    /// Periodic treasury check, run for every sweepable role. ALERTING is always on (wallet-service outage,
    /// funds ready to sweep — coalesced in <c>admin_alerts</c>); ACTIONS are opt-in (auto-sweep runs only
    /// for a role whose toggle the admin enabled). Port of NestJS <c>runAutomations</c>.
    /// </summary>
    public async Task RunAutomationsAsync(CancellationToken ct = default)
    {
        var s = await GetSettingsMapAsync(ct);
        var (_, nativeSymbol, _) = await ActiveNativeAsync(ct);

        // One liveness probe for the whole treasury: if the wallet service is down there is nothing to
        // check or sweep for any role, and re-probing per role would just multiply the same failure.
        if (!await CheckWalletServiceAsync(ct)) return;

        foreach (var role in SweepableRoles)
        {
            var cfg = s.For(role);
            var reg = await GetActiveAsync(role, null, ct);
            if (reg is null) { await alerts.ResolveAsync(SweepNeededKey(role), ct); continue; }

            var bal = await wallet.GetTreasuryBalanceOrNullAsync(reg.Value.Address, ct: ct);
            var ready = bal is not null && !string.IsNullOrEmpty(cfg.Cold)
                        && bal.Trx >= cfg.Threshold && bal.Trx - cfg.Reserve > 0;

            if (!ready) { await alerts.ResolveAsync(SweepNeededKey(role), ct); continue; }

            if (!cfg.AutoSweep)
            {
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "info", Category = "treasury", Title = $"💰 {RoleTitle(role)} funds ready to sweep",
                    Detail = $"{bal!.Trx.ToString("F2", CultureInfo.InvariantCulture)} {nativeSymbol} in the {RoleLabel(role)} wallet (threshold {cfg.Threshold.ToString(CultureInfo.InvariantCulture)}). Sweep it to cold storage from Finance settings.",
                    Data = new { role, native = bal.Trx, threshold = cfg.Threshold },
                    DedupKey = SweepNeededKey(role), Source = "treasury",
                }, ct);
                continue;
            }

            await alerts.ResolveAsync(SweepNeededKey(role), ct);
            try
            {
                var r = await SweepCoreAsync(role, null, ct);
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "info", Category = "treasury", Title = "✅ Auto-sweep complete",
                    Detail = $"Swept {r.Amount.ToString(CultureInfo.InvariantCulture)} {nativeSymbol} from the {RoleLabel(role)} wallet to cold storage.",
                    Data = new { role, tx = r.TxHash, amount = r.Amount }, Source = "treasury",
                }, ct);
                await alerts.ResolveAsync(SweepFailedKey(role), ct);
                logger.LogInformation("Auto-sweep: {Amount} {Sym} from {Role} → cold", r.Amount, nativeSymbol, role);
            }
            catch (Exception e)
            {
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "crit", Category = "treasury", Title = "❌ Auto-sweep failed",
                    Detail = $"Could not sweep the {RoleLabel(role)} wallet to cold storage: {e.Message}",
                    DedupKey = SweepFailedKey(role), Source = "treasury",
                }, ct);
                logger.LogError("Auto-sweep failed for {Role}: {Message}", role, e.Message);
            }
        }

        await RunGameWalletAutomationsAsync(nativeSymbol, ct);
    }

    /// <summary>
    /// The same automation for every per-game wallet, with ONE difference that is the whole point: the
    /// threshold is compared against what the platform OWNS, not against the balance. A wallet holding
    /// 900 TRX of a winner's stake mid-settlement is not "ready to sweep", and a threshold read off the
    /// raw balance would say it is — every time a big match settles.
    ///
    /// <para>Discovered from the database, so a game added later is monitored without a code change.</para>
    /// </summary>
    private async Task RunGameWalletAutomationsAsync(string nativeSymbol, CancellationToken ct)
    {
        IReadOnlyList<GameWalletSplit> wallets;
        try { wallets = await ListGameWalletsAsync(ct); }
        catch (Exception e) { logger.LogWarning("Game wallet automations skipped: {Message}", e.Message); return; }

        foreach (var w in wallets)
        {
            var key = $"game_sweep_needed_{w.GameSlug}";
            // NaN = the balance could not be read. Neither "ready" nor "not ready" — leave the alert as it
            // is rather than resolving it on the strength of a number we do not have.
            if (double.IsNaN(w.SweepableNative)) continue;

            var ready = !string.IsNullOrEmpty(w.Destination) && w.SweepableNative >= w.ThresholdNative && w.SweepableNative > 0;
            if (!ready) { await alerts.ResolveAsync(key, ct); continue; }

            if (!w.AutoSweepEnabled)
            {
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "info", Category = "treasury", Title = $"💰 {w.GameSlug} rake ready to sweep",
                    Detail = $"{w.SweepableNative.ToString("F2", CultureInfo.InvariantCulture)} {nativeSymbol} of the {w.GameSlug} wallet is the platform's own (balance {w.BalanceNative.ToString("F2", CultureInfo.InvariantCulture)}, {w.OwedToWinnersNative.ToString("F2", CultureInfo.InvariantCulture)} owed to winners, {w.ReserveNative.ToString(CultureInfo.InvariantCulture)} reserve). Threshold {w.ThresholdNative.ToString(CultureInfo.InvariantCulture)}. Sweep it from Finance → Settings.",
                    Data = new { game = w.GameSlug, sweepable = w.SweepableNative, owed = w.OwedToWinnersNative, threshold = w.ThresholdNative },
                    DedupKey = key, Source = "treasury",
                }, ct);
                continue;
            }

            await alerts.ResolveAsync(key, ct);
            try
            {
                var r = await SweepGameCoreAsync(w.GameSlug, null, ct);
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "info", Category = "treasury", Title = "✅ Auto-sweep complete",
                    Detail = $"Swept {r.Amount.ToString("F6", CultureInfo.InvariantCulture)} {nativeSymbol} of {w.GameSlug} rake to cold storage. Nothing owed to a winner was touched.",
                    Data = new { game = w.GameSlug, tx = r.TxHash, amount = r.Amount }, Source = "treasury",
                }, ct);
                await alerts.ResolveAsync($"game_sweep_failed_{w.GameSlug}", ct);
            }
            catch (Exception e)
            {
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "crit", Category = "treasury", Title = "❌ Auto-sweep failed",
                    Detail = $"Could not sweep the {w.GameSlug} wallet: {e.Message}",
                    DedupKey = $"game_sweep_failed_{w.GameSlug}", Source = "treasury",
                }, ct);
                logger.LogError("Auto-sweep failed for {Game}: {Message}", w.GameSlug, e.Message);
            }
        }
    }

    private static readonly string[] SweepableRoles = ["platform_fee", "pro"];
    private static string RoleTitle(string role) => role == "pro" ? "Pro" : "Platform fee";
    // The platform-fee keys keep their original names so alerts raised before Pro sweeping existed
    // (dedup_key = 'sweep_needed' / 'sweep_failed') still coalesce into — and auto-resolve — the same row.
    private static string SweepNeededKey(string role) => role == "pro" ? "sweep_needed_pro" : "sweep_needed";
    private static string SweepFailedKey(string role) => role == "pro" ? "sweep_failed_pro" : "sweep_failed";

    /// <summary>Treasury liveness. Pings whichever treasury wallet exists: no answer →
    /// <c>wallet_service_down</c> (crit, auto-resolved), since on-chain payouts and sweeps are then paused.
    /// Returns false when the probe failed (or there is nothing to probe yet).</summary>
    private async Task<bool> CheckWalletServiceAsync(CancellationToken ct)
    {
        foreach (var role in SweepableRoles)
        {
            var reg = await GetActiveAsync(role, null, ct);
            if (reg is null) continue; // no wallet for this role — try the next
            var bal = await wallet.GetTreasuryBalanceOrNullAsync(reg.Value.Address, ct: ct);
            if (bal is null)
            {
                await alerts.RaiseAsync(new RaiseAlert
                {
                    Level = "crit", Category = "onchain", Title = "❌ Wallet service unreachable",
                    Detail = "The Go wallet service did not answer a balance check. On-chain payouts and withdrawals are paused until it recovers.",
                    DedupKey = "wallet_service_down", Source = "treasury",
                }, ct);
                return false;
            }
            await alerts.ResolveAsync("wallet_service_down", ct);
            return true;
        }
        return false; // no treasury wallet generated yet — nothing to monitor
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

    /// <summary>Cold-storage config for one sweepable role.</summary>
    private sealed record RoleSweep(string? Cold, double Reserve, double Threshold, bool AutoSweep);

    private sealed record SettingsMap(RoleSweep Fee, RoleSweep Pro, Func<string, RoleSweep> GameResolver)
    {
        public RoleSweep For(string role) => role == "pro" ? Pro : Fee;
        /// <summary>Sweep policy for a per-game wallet role (e.g. <c>backgammon_wallet</c>).</summary>
        public RoleSweep ForGame(string role) => GameResolver(role);
    }
}
