using System.Globalization;
using Clover.Api.Infrastructure;
using Clover.Core.Config;
using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>SubscriptionService</c> — Pro plan status/history + the queue-driven Pro purchase
/// (Phase 3d). The fast in-request path (validate wallet + USDT balance, reserve a <c>pending</c> row,
/// enqueue) is ported here; the slow on-chain payment handler (<c>processSubscriptionPayment</c>) is
/// WORKER code and is deferred to the last batch — until then the still-running NestJS worker drains
/// the shared pgmq queue. Reads build their JSON in Postgres (parity technique).
/// </summary>
public sealed class SubscriptionService(Db db, WalletServiceClient wallet, QueueClient queue, IOptions<CloverOptions> options)
{
    private const int FreeLotteryLimit = 5;
    private const decimal ProPriceUsdt = 20m;

    private readonly CloverOptions _cfg = options.Value;

    // GET /subscription/status → { plan, is_pro, subscription, lottery_count_this_month, lottery_limit,
    // can_create_lottery, lotteries_remaining }. Built in one query: the active sub (embedded via
    // to_jsonb for row parity) + the lottery_count_this_month RPC.
    public async Task<string> GetStatusJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select json_build_object(
              'plan', case when s.id is not null then 'pro' else 'free' end,
              'is_pro', s.id is not null,
              -- row_to_json (json, keeps column order) not to_jsonb (jsonb, length-sorts keys) so the
              -- embedded row's key order matches PostgREST's select('*') exactly.
              'subscription', case when s.id is not null then row_to_json(s) else null end,
              'lottery_count_this_month', cnt,
              'lottery_limit', case when s.id is not null then null else 5 end,
              'can_create_lottery', (s.id is not null) or (cnt < 5),
              'lotteries_remaining', case when s.id is not null then null else greatest(0, 5 - cnt) end
            )::text
            from (select coalesce(lottery_count_this_month(@uid::uuid), 0) as cnt) c
            left join lateral (
              select * from subscriptions
              where user_id = @uid::uuid and status = 'active' and expires_at > @now::timestamptz
              order by expires_at desc
              limit 1
            ) s on true
            """,
            new { uid = userId, now = DateTimeOffset.UtcNow }, cancellationToken: ct));
        return json ?? """{"plan":"free","is_pro":false,"subscription":null,"lottery_count_this_month":0,"lottery_limit":5,"can_create_lottery":true,"lotteries_remaining":5}""";
    }

    // Used by the lottery publish flow (ported in a later batch): throws the same 400 when a free user
    // has hit the monthly limit. Kept here since the rule lives in the subscription module.
    public async Task EnsureCanCreateLotteryAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var canCreate = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(
            """
            select exists(
                     select 1 from subscriptions
                     where user_id = @uid::uuid and status = 'active' and expires_at > @now::timestamptz
                   )
                   or (coalesce(lottery_count_this_month(@uid::uuid), 0) < 5)
            """,
            new { uid = userId, now = DateTimeOffset.UtcNow }, cancellationToken: ct));
        if (!canCreate)
            throw new BadRequestException(
                $"You've reached the {FreeLotteryLimit} lottery limit for this month. Upgrade to Pro for unlimited lotteries. /pro");
    }

    // POST /subscription/purchase-pro (200) → { status:'processing', subscription_id, message }.
    // Fast gate + reservation + enqueue; the on-chain payment runs on the queue (NestJS worker for now).
    public async Task<object> PurchaseProAsync(string userId, CancellationToken ct = default)
    {
        // ⛔ Pro purchases are disabled while the plan is reworked for native-coin-only settlement (the old
        // flow charged a fixed 20 USDT). The free monthly lottery limit still applies. The original flow is
        // retained below (behind this guard) for when Pro returns with a native pricing model. The guard uses
        // a non-constant local so the retained body stays reachable to the compiler (no dead-code warning).
        var proPurchaseEnabled = false;
        if (!proPurchaseEnabled)
            throw new BadRequestException("Pro subscriptions are temporarily unavailable.");

        // 1) Pro income → active platform_fee wallet (env fallback for back-compat).
        string? feeAddress;
        await using (var conn = await db.OpenAsync(ct))
        {
            feeAddress = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
                "select address from platform_wallets where role = 'platform_fee' and is_active = true limit 1",
                cancellationToken: ct));
        }
        var feeWalletAddress = !string.IsNullOrEmpty(feeAddress) ? feeAddress : _cfg.PlatformFeeWalletAddress;
        if (string.IsNullOrEmpty(feeWalletAddress))
            throw new BadRequestException("Platform wallet not configured");

        // 2) The buyer's active wallet.
        (Guid Id, string DepositAddress)? userWallet;
        await using (var conn = await db.OpenAsync(ct))
        {
            userWallet = await conn.QuerySingleOrDefaultAsync<(Guid Id, string DepositAddress)?>(new CommandDefinition(
                "select id, deposit_address from wallets where user_id = @userId::uuid and is_active = true",
                new { userId }, cancellationToken: ct));
        }
        if (userWallet is null)
            throw new BadRequestException("Wallet not found");
        var (walletId, depositAddress) = userWallet.Value;

        // 3) Fast USDT pre-check so "not enough" fails instantly (no processing→delayed-failure).
        var balance = await wallet.CheckBalanceAsync(depositAddress, 20, ct: ct);
        if (!balance.HasEnoughUsdt)
        {
            var current = balance.UsdtBalance?.ToString("F2", CultureInfo.InvariantCulture) ?? "0";
            throw new BadRequestException($"Insufficient balance. You need 20 USDT. Current balance: {current} USDT");
        }

        // 4) Reserve a pending purchase. The partial unique index (one pending per user) turns a
        // double-click / concurrent POST into a clean 400 instead of a double charge.
        Guid pendingId;
        try
        {
            await using var conn = await db.OpenAsync(ct);
            pendingId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                insert into subscriptions (user_id, plan, status, price_usdt, expires_at)
                values (@userId::uuid, 'pro', 'pending', 20, now())
                returning id
                """,
                new { userId }, cancellationToken: ct));
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            throw new BadRequestException("A Pro purchase is already being processed — please wait a moment.");
        }
        catch (PostgresException e)
        {
            throw new BadRequestException(string.IsNullOrEmpty(e.MessageText)
                ? "Could not start the Pro purchase — please try again" : e.MessageText);
        }

        // 5) Enqueue the on-chain payment. On failure free the reservation (nothing moved) then rethrow.
        try
        {
            await queue.EnqueueAsync(new
            {
                type = "subscription_payment",
                subscription_id = pendingId.ToString(),
                user_id = userId,
                user_wallet_id = walletId.ToString(),
                user_wallet_address = depositAddress,
            }, 0, ct);
        }
        catch (Exception)
        {
            try
            {
                await using var conn = await db.OpenAsync(ct);
                await conn.ExecuteAsync(new CommandDefinition(
                    "delete from subscriptions where id = @pendingId", new { pendingId }, cancellationToken: ct));
            }
            catch { /* best-effort */ }
            throw;
        }

        return new
        {
            status = "processing",
            subscription_id = pendingId.ToString(),
            message = "Payment is being confirmed on-chain. Your Pro plan activates once it settles.",
        };
    }

    // GET /subscription/purchase-status/:id → { status:'gone'|'active'(+expires_at)|'processing' }.
    // Bad uuid or missing/other-user row → 'gone' (NestJS swallows the read error → data null → gone).
    public async Task<string> GetPurchaseStatusJsonAsync(string userId, string subscriptionId, CancellationToken ct = default)
    {
        if (!Guid.TryParse(subscriptionId, out _))
            return """{"status":"gone"}""";

        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select (case
              when s.id is null       then json_build_object('status', 'gone')
              when s.status = 'active' then json_build_object('status', 'active', 'expires_at', s.expires_at)
              when s.status = 'pending' then json_build_object('status', 'processing')
              else json_build_object('status', 'gone')
            end)::text
            from (select @id::uuid as id) q
            left join subscriptions s on s.id = q.id and s.user_id = @uid::uuid
            """,
            new { id = subscriptionId, uid = userId }, cancellationToken: ct));
        return json ?? """{"status":"gone"}""";
    }

    // GET /subscription/history → all of the user's subscription rows, newest first ([] when none).
    public async Task<string> GetHistoryJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            return await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                select coalesce(json_agg(s order by s.created_at desc), '[]'::json)::text
                from subscriptions s
                where s.user_id = @uid::uuid
                """,
                new { uid = userId }, cancellationToken: ct)) ?? "[]";
        }
        catch (PostgresException)
        {
            throw new BadRequestException("Error fetching subscription history");
        }
    }
}
