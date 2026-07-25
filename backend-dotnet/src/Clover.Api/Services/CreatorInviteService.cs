using System.Globalization;
using Clover.Api.Controllers;
using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;
using Npgsql;

namespace Clover.Api.Services;

/// <summary>
/// Creator Access — Path 2 (invitations). An established creator can invite an existing user to become a
/// creator, either FREE (instant grant) or PAID-in-native-TRX (an invoice the invitee pays from their own
/// wallet; 100% goes to the inviter). Target is resolved by the invitee's email AND their own referral
/// code — both must point to the same existing user (anti-spam). The paid transfer + grant run OFF the
/// request path via the pgmq worker (<see cref="CreatorInvitePaymentHandler"/>), mirroring ticket buys.
/// </summary>
public sealed class CreatorInviteService(
    Db db, WalletServiceClient wallet, QueueClient queue, NotificationService notifications)
{
    /// <summary>
    /// Ceiling on a paid invite's price, in whole native coin. Deliberately far above any honest price
    /// (the platform's own top creator plan is $85/month) — it exists to reject a mistyped or predatory
    /// number, not to set the market rate.
    /// </summary>
    private const decimal MaxInvitePriceNative = 100_000m;

    // GET /creator/invites/context — bootstrap the inviter UI: am I an established creator, my monthly
    // quota + usage, the price currency, and my recently-sent invites.
    public async Task<string> GetInviterContextJsonAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
            """
            with cfg as (select value from platform_settings where key = 'creator_invites'),
            me as (select role::text as role, creator_verified_at, created_at from users where id = @uid::uuid),
            net as (select active_network_dbvalue() as code),
            sym as (select coalesce((select native_symbol from chains where code = (select code from net)), 'TRX') as symbol),
            used as (select count(*)::int as n from creator_invitations
                     where inviter_id = @uid::uuid and created_at >= date_trunc('month', now())),
            est as (
              select (
                (select role from me) = 'admin'
                or coalesce((select creator_verified_at from me), (select created_at from me))
                     <= now() - make_interval(days => coalesce(((select value from cfg)->>'established_min_days')::int, 7))
                or (select count(*) from lotteries where creator_id = @uid::uuid)
                     >= coalesce(((select value from cfg)->>'established_min_lotteries')::int, 1)
              ) as ok
            )
            select json_build_object(
              'is_creator', (select role from me) in ('creator','admin'),
              'established', (select ok from est),
              'monthly_quota', coalesce(((select value from cfg)->>'monthly_quota')::int, 5),
              'invites_used', (select n from used),
              'invites_remaining', greatest(0, coalesce(((select value from cfg)->>'monthly_quota')::int, 5) - (select n from used)),
              'expiry_days', coalesce(((select value from cfg)->>'invite_expiry_days')::int, 7),
              'fee_percent', coalesce(((select value from cfg)->>'paid_platform_fee_percent')::numeric, 0),
              'native_symbol', (select symbol from sym),
              'native_decimals', coalesce((select native_decimals from chains where code = (select code from net)), 6),
              'sent', coalesce((
                 select json_agg(json_build_object(
                    'id', ci.id, 'invitee_email', ci.invitee_email, 'invitee_username', u.username,
                    'mode', ci.mode, 'status', ci.status, 'price_sun', ci.price_sun,
                    'created_at', ci.created_at, 'expires_at', ci.expires_at
                 ) order by ci.created_at desc)
                 from creator_invitations ci left join users u on u.id = ci.invitee_id
                 where ci.inviter_id = @uid::uuid), '[]'::json)
            )::text
            """,
            new { uid = userId }, cancellationToken: ct));
        return json ?? "{}";
    }

    // POST /creator/invites — send a free (instant) or paid (pending invoice) invitation.
    public async Task<string> SendInviteJsonAsync(string userId, SendInviteDto dto, CancellationToken ct = default)
    {
        var mode = (dto.Mode ?? "").Trim().ToLowerInvariant();
        if (mode is not ("free" or "paid")) throw new BadRequestException("Choose a free or paid invite.");
        var email = (dto.InviteeEmail ?? "").Trim().ToLowerInvariant();
        var refCode = (dto.InviteeReferralCode ?? "").Trim();
        if (email.Length == 0 || refCode.Length == 0)
            throw new BadRequestException("Enter the invitee's email and referral code.");

        await using var conn = await db.OpenAsync(ct);

        // caller: role + username + establishment inputs
        var me = await conn.QuerySingleOrDefaultAsync<(string Role, string? Username, DateTime? Verified, DateTime Created, int Lotteries)?>(
            new CommandDefinition(
                """
                select role::text, username, creator_verified_at, created_at,
                       (select count(*) from lotteries where creator_id = @uid::uuid)::int
                from users where id = @uid::uuid
                """, new { uid = userId }, cancellationToken: ct));
        if (me is null) throw new BadRequestException("Account not found.");
        if (me.Value.Role is not ("creator" or "admin")) throw new BadRequestException("Only creators can send invites.");

        // config
        var quota = await CfgInt(conn, "monthly_quota", 5, ct);
        var minDays = await CfgInt(conn, "established_min_days", 7, ct);
        var minLotteries = await CfgInt(conn, "established_min_lotteries", 1, ct);
        var feePct = await CfgDec(conn, "paid_platform_fee_percent", 0m, ct);
        var expiryDays = await CfgInt(conn, "invite_expiry_days", 7, ct);

        // established creator (admins always qualify)
        var established = me.Value.Role == "admin"
            || (me.Value.Verified ?? me.Value.Created) <= DateTime.UtcNow.AddDays(-minDays)
            || me.Value.Lotteries >= minLotteries;
        if (!established)
            throw new BadRequestException("You need to be an established creator to send invites (host a lottery or wait a few days first).");

        // monthly quota
        var used = await conn.ExecuteScalarAsync<int>(new CommandDefinition(
            "select count(*)::int from creator_invitations where inviter_id = @uid::uuid and created_at >= date_trunc('month', now())",
            new { uid = userId }, cancellationToken: ct));
        if (used >= quota) throw new BadRequestException($"You've used all {quota} of your invites this month.");

        // resolve the target: email AND referral code must point to the SAME existing user
        var target = await conn.QuerySingleOrDefaultAsync<(Guid Id, string Role)?>(new CommandDefinition(
            "select id, role::text from users where lower(email) = @email and referral_code = @ref",
            new { email, @ref = refCode }, cancellationToken: ct));
        if (target is null) throw new BadRequestException("No user matches that email and referral code.");
        if (target.Value.Id.ToString() == userId) throw new BadRequestException("You can't invite yourself.");
        if (target.Value.Role is "creator" or "admin") throw new BadRequestException("That user is already a creator.");

        var inviterHandle = string.IsNullOrEmpty(me.Value.Username) ? "A creator" : "@" + me.Value.Username;

        if (mode == "free")
        {
            // atomic: create the accepted invitation + grant creator in ONE statement
            var res = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with ins as (
                  insert into creator_invitations
                    (inviter_id, invitee_id, invitee_email, invitee_referral_code, mode, status, expires_at, accepted_at)
                  values (@uid::uuid, @tid, @email, @ref, 'free', 'accepted', now() + make_interval(days => @exp), now())
                  returning id, invitee_id
                ),
                granted as (
                  update users u set
                    role = 'creator'::user_role, creator_source = 'invite_free',
                    creator_verified_at = coalesce(u.creator_verified_at, now()), updated_at = now()
                  from ins where u.id = ins.invitee_id and u.role not in ('creator','admin')
                  returning u.id
                )
                select json_build_object('id', (select id from ins), 'mode', 'free',
                  'status', 'accepted', 'granted', exists(select 1 from granted))::text
                """,
                new { uid = userId, tid = target.Value.Id, email, @ref = refCode, exp = expiryDays }, cancellationToken: ct));

            await notifications.SendAsync(new NotificationService.Payload(
                UserId: target.Value.Id.ToString(), Type: "creator_invited_free",
                Title: "🎉 You're a Creator!",
                Body: $"{inviterHandle} invited you to MY CLOVER — you can now host your own lotteries.",
                DataJson: """{"source":"invite_free"}"""), ct);

            // Promo: bonus lotteries for a brand-new creator (no-op when disabled or already gifted).
            // Has to be its own statement — a data-modifying CTE's effects aren't visible to the rest
            // of the statement that runs it, so the function would still see the pre-grant role.
            // Best-effort: the invite is already accepted and the role already granted, so a promo
            // failure must not fail the request. The paid branch fires it inside
            // finalize_creator_invite_payment instead, where it shares the payment's transaction.
            await TryGrantWelcomeBonusAsync(conn, target.Value.Id, ct);

            return res ?? """{"mode":"free","status":"accepted","granted":true}""";
        }

        // paid — v1 pays 100% to the inviter; a platform fee split isn't wired yet, so guard against it.
        if (feePct > 0)
            throw new BadRequestException("Paid invites with a platform fee aren't enabled yet.");
        var priceTrx = dto.PriceTrx ?? 0m;
        if (priceTrx <= 0) throw new BadRequestException("Enter a price greater than 0.");

        var net = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select active_network_dbvalue()", cancellationToken: ct)) ?? "tron_nile";
        var chain = await conn.QuerySingleOrDefaultAsync<(string? Symbol, int? Decimals)?>(new CommandDefinition(
            "select native_symbol, native_decimals from chains where code = @net", new { net }, cancellationToken: ct));
        var decimals = chain?.Decimals ?? 6;
        var symbol = chain?.Symbol is { Length: > 0 } s ? s : "TRX";

        // Upper bound. The invitee is shown the price and chooses, so this is a footgun/scam guard rather
        // than a hole: it stops a fat-fingered 100000-for-100 and a price no honest invite would ever carry
        // (the platform's own top creator plan is $85/month). It also keeps the conversion below in range —
        // uncapped, a large price overflows the decimal multiply or the (long) cast, and BOTH of those throw,
        // so an absurd input answered 500 instead of "that price is too high".
        if (priceTrx > MaxInvitePriceNative)
            throw new BadRequestException($"Price must be at most {MaxInvitePriceNative:N0} {symbol}.");

        var priceSunDec = Math.Round(priceTrx * (decimal)Math.Pow(10, decimals), MidpointRounding.AwayFromZero);
        // A chain with 18 native decimals overflows int64 well inside the cap above (100k × 1e18 ≫ 9.2e18);
        // those chains are still gated off, and this answers 400 rather than throwing on the cast if one lands.
        if (priceSunDec > long.MaxValue)
            throw new BadRequestException("Price is too large for this network.");
        var priceSun = (long)priceSunDec;
        if (priceSun <= 0) throw new BadRequestException("Price is too small.");

        try
        {
            var res = await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                """
                with ins as (
                  insert into creator_invitations
                    (inviter_id, invitee_id, invitee_email, invitee_referral_code, mode, price_sun,
                     platform_fee_percent, status, expires_at)
                  values (@uid::uuid, @tid, @email, @ref, 'paid', @price, 0, 'pending',
                          now() + make_interval(days => @exp))
                  returning *
                )
                select to_jsonb(ins)::text from ins
                """,
                new { uid = userId, tid = target.Value.Id, email, @ref = refCode, price = priceSun, exp = expiryDays },
                cancellationToken: ct));

            await notifications.SendAsync(new NotificationService.Payload(
                UserId: target.Value.Id.ToString(), Type: "creator_invite_received",
                Title: "📨 You've been invited!",
                Body: $"{inviterHandle} invited you to become a creator for {priceTrx.ToString("0.######", CultureInfo.InvariantCulture)} {symbol}. Open your invites to accept.",
                DataJson: System.Text.Json.JsonSerializer.Serialize(new { mode = "paid", price_sun = priceSun })), ct);
            return res!;
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            throw new BadRequestException("You already have a pending invite to that user.");
        }
    }

    // POST /creator/invites/:id/pay — the invitee pays a pending paid invite. Validates + balance-checks,
    // then enqueues the on-chain job (the transfer + grant + finalize run in the worker). Mirrors the
    // ticket reserve→pay producer.
    public async Task<object> PayInviteJsonAsync(string userId, string inviteId, CancellationToken ct = default)
    {
        if (!Guid.TryParse(inviteId, out _)) throw new BadRequestException("Invitation not found.");
        await using var conn = await db.OpenAsync(ct);

        var role = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select role::text from users where id = @uid::uuid", new { uid = userId }, cancellationToken: ct));
        if (role is "creator" or "admin") throw new BadRequestException("You're already a creator.");

        var inv = await conn.QuerySingleOrDefaultAsync<(Guid InviterId, Guid? InviteeId, string Mode, string Status, long? PriceSun, DateTime ExpiresAt, DateTime? Attempted)?>(
            new CommandDefinition(
                "select inviter_id, invitee_id, mode, status::text, price_sun, expires_at, payment_attempted_at from creator_invitations where id = @id::uuid",
                new { id = inviteId }, cancellationToken: ct));
        if (inv is null) throw new BadRequestException("Invitation not found.");
        if (inv.Value.InviteeId?.ToString() != userId) throw new BadRequestException("This invitation isn't for you.");
        if (inv.Value.Mode != "paid") throw new BadRequestException("This invitation doesn't require payment.");
        if (inv.Value.Status == "paid") throw new BadRequestException("This invitation is already paid.");
        if (inv.Value.Status != "pending") throw new BadRequestException($"This invitation is {inv.Value.Status}.");
        if (inv.Value.ExpiresAt < DateTime.UtcNow) throw new BadRequestException("This invitation has expired.");
        if (inv.Value.Attempted is not null)
            return new { status = "processing", message = "Your payment is already being confirmed on-chain." };
        var priceSun = inv.Value.PriceSun ?? 0;
        if (priceSun <= 0) throw new BadRequestException("This invitation has no price set.");

        var net = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select active_network_dbvalue()", cancellationToken: ct)) ?? "tron_nile";
        var chain = await conn.QuerySingleOrDefaultAsync<(string? Symbol, int? Decimals)?>(new CommandDefinition(
            "select native_symbol, native_decimals from chains where code = @net", new { net }, cancellationToken: ct));
        var decimals = chain?.Decimals ?? 6;
        var symbol = chain?.Symbol is { Length: > 0 } s ? s : "TRX";
        var scale = Math.Pow(10, decimals);

        var inviteeWallet = await conn.QuerySingleOrDefaultAsync<(Guid Id, string Address)?>(new CommandDefinition(
            "select id, deposit_address from wallets where user_id = @uid::uuid and network = @net and is_active = true",
            new { uid = userId, net }, cancellationToken: ct));
        if (inviteeWallet is null) throw new BadRequestException("Your wallet isn't set up for this network yet.");

        var inviterAddress = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select deposit_address from wallets where user_id = @iid::uuid and network = @net and is_active = true",
            new { iid = inv.Value.InviterId, net }, cancellationToken: ct));
        if (string.IsNullOrEmpty(inviterAddress))
            throw new BadRequestException("The inviter's wallet isn't available right now. Please try again later.");

        // Insufficient-funds pre-check: price + a small native fee reserve for the invitee's own transfer
        // burn, + anything a live staked match is holding (games Phase 5 — see GameStakeHold).
        var feeReserveHuman = ChainGas.For(net).NativeFeeReserveSmallest / scale;
        var requiredNative = priceSun / scale + feeReserveHuman
                           + await GameStakeHold.NativeAsync(conn, userId, net, scale, ct);
        var balance = await wallet.CheckBalanceAsync(inviteeWallet.Value.Address, requiredNative, net, symbol, ct);
        if (!balance.HasEnoughUsdt)
        {
            var have = (balance.UsdtBalance ?? 0d).ToString("F4", CultureInfo.InvariantCulture);
            var need = requiredNative.ToString("F4", CultureInfo.InvariantCulture);
            throw new BadRequestException($"Insufficient {symbol}: you have {have}, need {need} {symbol}.");
        }

        await queue.EnqueueAsync(new
        {
            type = "creator_invite_payment",
            invitation_id = inviteId,
            invitee_id = userId,
            inviter_id = inv.Value.InviterId.ToString(),
            invitee_wallet_id = inviteeWallet.Value.Id.ToString(),
            invitee_wallet_address = inviteeWallet.Value.Address,
            inviter_address = inviterAddress,
            price_sun = priceSun,
            network = net,
            symbol,
        }, 0, ct);

        return new
        {
            status = "processing",
            message = "Payment is being confirmed on-chain. You'll become a creator once it settles.",
        };
    }

    // POST /creator/invites/:id/cancel — the inviter withdraws, or the invitee declines, a PENDING invite.
    public async Task<string> CancelInviteJsonAsync(string userId, string inviteId, CancellationToken ct = default)
    {
        if (!Guid.TryParse(inviteId, out _)) throw new BadRequestException("Invitation not found.");
        await using var conn = await db.OpenAsync(ct);
        var affected = await conn.ExecuteAsync(new CommandDefinition(
            """
            update creator_invitations set status = 'cancelled', updated_at = now()
            where id = @id::uuid and status = 'pending'
              and (inviter_id = @uid::uuid or invitee_id = @uid::uuid)
              and payment_attempted_at is null
            """,
            new { id = inviteId, uid = userId }, cancellationToken: ct));
        if (affected == 0) throw new BadRequestException("This invitation can no longer be cancelled.");
        return """{"ok":true}""";
    }

    // Config lives in platform_settings.creator_invites (jsonb, seeded in P1). Read one key with a
    // safe fallback — a missing/NULL value yields the fallback, not 0. `key` is a fixed literal (never
    // user input), so interpolating it into the JSON path is safe.
    private static async Task<int> CfgInt(NpgsqlConnection conn, string key, int fallback, CancellationToken ct)
        => await conn.ExecuteScalarAsync<int?>(new CommandDefinition(
               $"select (value->>'{key}')::int from platform_settings where key = 'creator_invites'",
               cancellationToken: ct)) ?? fallback;

    private static async Task<decimal> CfgDec(NpgsqlConnection conn, string key, decimal fallback, CancellationToken ct)
        => await conn.ExecuteScalarAsync<decimal?>(new CommandDefinition(
               $"select (value->>'{key}')::numeric from platform_settings where key = 'creator_invites'",
               cancellationToken: ct)) ?? fallback;

    // Fire the automatic new-creator welcome bonus. The function reads its own on/off + amounts from
    // platform_settings.creator_welcome_bonus and enforces one-per-user itself, so there is nothing to
    // check here. Swallowing is deliberate: the caller has already granted creator access, and a promo
    // must never be the reason a creator grant reports failure.
    private static async Task TryGrantWelcomeBonusAsync(NpgsqlConnection conn, Guid userId, CancellationToken ct)
    {
        try
        {
            await conn.ExecuteScalarAsync<string>(new CommandDefinition(
                "select grant_creator_welcome_bonus(@uid)::text", new { uid = userId }, cancellationToken: ct));
        }
        catch { /* promo is best-effort — the creator grant itself already succeeded */ }
    }
}
