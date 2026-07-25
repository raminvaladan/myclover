using System.Globalization;
using Clover.Api.Controllers;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Creator Access — Phase 5 (plans). A creator raises their monthly lottery cap by buying a native-TRX
/// PLAN (Growth / Pro / Elite / Unlimited). Plans are USD-priced (sticker in <c>creator_plans</c>); the
/// buyer pays the live-rate TRX equivalent at purchase (oracle) — UNLIKE the native-priced Path-2 invite.
/// The purchase reserves a <c>pending</c> creator_subscriptions row + enqueues the on-chain job; the
/// transfer (buyer → platform <c>pro</c> wallet) + the renewal-stacking activation run OFF the request
/// path in <see cref="CreatorPlanPaymentHandler"/>, mirroring ticket/invite buys. The active-plan cap is
/// read by <see cref="SubscriptionService"/> at create time (already wired in P2).
/// </summary>
public sealed class CreatorPlanService(Db db, WalletServiceClient wallet, QueueClient queue, PriceOracleService oracle)
{
    // GET /creator/plans — the pricing page bootstrap: the purchasable catalog (USD sticker + yearly
    // price), the caller's active plan + any pending purchase, and a best-effort live rate so the UI can
    // show the ≈ native estimate (a transient oracle outage hides the estimate, never breaks the page).
    public async Task<string> GetPlansJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);

        var net = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select active_network_dbvalue()", cancellationToken: ct)) ?? "tron_nile";
        var chain = await conn.QuerySingleOrDefaultAsync<(string? Symbol, int? Decimals)?>(new CommandDefinition(
            "select native_symbol, native_decimals from chains where code = @net", new { net }, cancellationToken: ct));
        var symbol = chain?.Symbol is { Length: > 0 } s ? s : "TRX";
        var decimals = chain?.Decimals ?? 6;

        // best-effort live rate for the ≈ native estimate (the oracle can fail-closed; the page still renders)
        decimal? usdPerNative = null;
        try { usdPerNative = await oracle.GetUsdPerNativeAsync(symbol, ct); } catch { /* estimate hidden */ }

        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            select json_build_object(
              'native_symbol', @symbol,
              'native_decimals', @decimals,
              'usd_per_native', @rate,
              'is_creator', coalesce((select role::text in ('creator','admin') from users where id = @uid::uuid), false),
              'starter', (select json_build_object('code', code, 'name', name, 'monthly_lottery_cap', monthly_lottery_cap)
                            from creator_plans where code = 'starter'),
              'plans', coalesce((
                 select json_agg(json_build_object(
                    'code', code, 'name', name, 'monthly_lottery_cap', monthly_lottery_cap,
                    'price_usd_monthly', price_usd_monthly,
                    'yearly_discount_percent', yearly_discount_percent,
                    'price_usd_yearly', round(price_usd_monthly * 12 * (1 - yearly_discount_percent / 100.0), 2)
                 ) order by sort_order)
                 from creator_plans where is_active and is_purchasable), '[]'::json),
              'current', (
                 select json_build_object(
                    'plan_code', cs.plan_code, 'plan_name', cp.name, 'billing_period', cs.billing_period,
                    'monthly_lottery_cap', cp.monthly_lottery_cap, 'started_at', cs.started_at, 'expires_at', cs.expires_at)
                 from creator_subscriptions cs join creator_plans cp on cp.code = cs.plan_code
                 where cs.user_id = @uid::uuid and cs.status = 'active' and cs.expires_at > now()
                 order by cs.expires_at desc limit 1),
              'pending', (
                 select json_build_object('id', id, 'plan_code', plan_code, 'billing_period', billing_period,
                    'price_sun', price_sun, 'created_at', created_at, 'payment_attempted_at', payment_attempted_at)
                 from creator_subscriptions
                 where user_id = @uid::uuid and status = 'pending'
                 order by created_at desc limit 1)
            )::text
            """,
            new { uid = userId, symbol, decimals, rate = usdPerNative }, cancellationToken: ct));
        return json ?? "{}";
    }

    // POST /creator/plans/purchase — reserve a pending purchase (live-rate TRX price locked now) + enqueue
    // the on-chain job. Validates: creator, plan purchasable, wallet + platform pro wallet present, funds.
    public async Task<object> PurchaseJsonAsync(string userId, PurchasePlanDto dto, CancellationToken ct = default)
    {
        var planCode = (dto.PlanCode ?? "").Trim();
        var period = (dto.BillingPeriod ?? "monthly").Trim().ToLowerInvariant();
        if (planCode.Length == 0) throw new BadRequestException("Choose a plan.");
        if (period is not ("monthly" or "yearly")) throw new BadRequestException("Choose a billing period.");

        await using var conn = await db.OpenAsync(ct);

        var role = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select role::text from users where id = @uid::uuid", new { uid = userId }, cancellationToken: ct));
        if (role is not ("creator" or "admin")) throw new BadRequestException("Only creators can buy a plan.");

        var plan = await conn.QuerySingleOrDefaultAsync<(string Code, decimal PriceMonthly, decimal YearlyDiscount, bool Active, bool Purchasable)?>(
            new CommandDefinition(
                "select code, price_usd_monthly, yearly_discount_percent, is_active, is_purchasable from creator_plans where code = @code",
                new { code = planCode }, cancellationToken: ct));
        if (plan is null || !plan.Value.Active || !plan.Value.Purchasable)
            throw new BadRequestException("That plan isn't available.");

        // USD total for the chosen period (yearly applies the plan's discount), then the on-chain duration.
        var usdTotal = period == "yearly"
            ? Math.Round(plan.Value.PriceMonthly * 12m * (1m - plan.Value.YearlyDiscount / 100m), 2, MidpointRounding.AwayFromZero)
            : plan.Value.PriceMonthly;
        if (usdTotal <= 0m) throw new BadRequestException("That plan isn't purchasable.");
        var durationDays = period == "yearly" ? 365 : 30;

        var net = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select active_network_dbvalue()", cancellationToken: ct)) ?? "tron_nile";
        var chain = await conn.QuerySingleOrDefaultAsync<(string? Symbol, int? Decimals)?>(new CommandDefinition(
            "select native_symbol, native_decimals from chains where code = @net", new { net }, cancellationToken: ct));
        var decimals = chain?.Decimals ?? 6;
        var symbol = chain?.Symbol is { Length: > 0 } s ? s : "TRX";
        var scale = Math.Pow(10, decimals);

        // USD → native smallest at the live rate (fail-closed if the oracle is down — unlike the invite,
        // which is natively priced). Native chains today are 6/9-dp (long-bounded); 18-dp EVM is gated off.
        var priceBig = await oracle.UsdToNativeSmallestAsync(usdTotal, symbol, decimals, ct);
        if (priceBig <= 0 || priceBig > long.MaxValue)
            throw new BadRequestException("Could not price this plan right now. Please try again.");
        var priceSun = (long)priceBig;

        var buyerWallet = await conn.QuerySingleOrDefaultAsync<(Guid Id, string Address)?>(new CommandDefinition(
            "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
            new { uid = userId, net }, cancellationToken: ct));
        if (buyerWallet is null) throw new BadRequestException("Your wallet isn't set up for this network yet.");

        var proAddress = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select address from platform_wallets where role = 'pro' and network = @net and is_active = true limit 1",
            new { net }, cancellationToken: ct));
        if (string.IsNullOrEmpty(proAddress))
            throw new BadRequestException("Plan purchases aren't available right now. Please try again later.");

        // insufficient-funds pre-check: price + a small native fee reserve for the buyer's own transfer burn,
        // + anything a live staked match is holding (games Phase 5 — see GameStakeHold). The same figure is
        // subtracted again at execution; it is repeated here so the buyer is refused with a message rather
        // than left with a pending purchase that quietly never settles.
        var feeReserveHuman = ChainGas.For(net).NativeFeeReserveSmallest / scale;
        var requiredNative = priceSun / scale + feeReserveHuman
                           + await GameStakeHold.NativeAsync(conn, userId, net, scale, ct);
        var balance = await wallet.CheckBalanceAsync(buyerWallet.Value.Address, requiredNative, net, symbol, ct);
        if (!balance.HasEnoughUsdt)
        {
            var have = (balance.UsdtBalance ?? 0d).ToString("F4", CultureInfo.InvariantCulture);
            var need = requiredNative.ToString("F4", CultureInfo.InvariantCulture);
            throw new BadRequestException($"Insufficient {symbol}: you have {have}, need {need} {symbol}.");
        }

        // reserve a pending purchase (the one-pending-per-user partial unique index blocks a double-click),
        // then enqueue the on-chain job (transfer + renewal-stacking activation run in the worker).
        string subId;
        try
        {
            var newId = await conn.ExecuteScalarAsync<Guid>(new CommandDefinition(
                """
                insert into creator_subscriptions (user_id, plan_code, status, billing_period, price_sun)
                values (@uid::uuid, @code, 'pending', @period, @price)
                returning id
                """,
                new { uid = userId, code = planCode, period, price = priceSun }, cancellationToken: ct));
            subId = newId.ToString();
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            throw new BadRequestException("You already have a purchase being processed. Cancel it first to start a new one.");
        }

        await queue.EnqueueAsync(new
        {
            type = "creator_plan_payment",
            subscription_id = subId,
            user_id = userId,
            buyer_wallet_id = buyerWallet.Value.Id.ToString(),
            buyer_wallet_address = buyerWallet.Value.Address,
            to_address = proAddress,
            price_sun = priceSun,
            duration_days = durationDays,
            plan_code = planCode,
            network = net,
            symbol,
        }, 0, ct);

        return new
        {
            status = "processing",
            subscription_id = subId,
            message = "Payment is being confirmed on-chain. Your new plan activates once it settles.",
        };
    }

    // POST /creator/plans/cancel — void a stuck pending purchase (never-attempted) so the buyer can retry.
    public async Task<string> CancelPendingJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var affected = await conn.ExecuteAsync(new CommandDefinition(
            """
            update creator_subscriptions set status = 'cancelled', updated_at = now()
            where user_id = @uid::uuid and status = 'pending' and payment_attempted_at is null
            """,
            new { uid = userId }, cancellationToken: ct));
        if (affected == 0) throw new BadRequestException("You have no cancellable purchase in progress.");
        return """{"ok":true}""";
    }
}
