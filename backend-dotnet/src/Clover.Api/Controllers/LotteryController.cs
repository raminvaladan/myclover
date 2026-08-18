using System.Globalization;
using System.Text.Json.Serialization;
using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Clover.Core.Data;
using Dapper;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/lottery/* — the full NestJS LotteryController: read surface + creator-write / ticket-purchase
/// + admin cancel + the manual creator/admin DRAW routes (which run <see cref="DrawService"/> synchronously,
/// exactly like NestJS). Nothing in this module is proxied to NestJS anymore.
/// </summary>
[ApiController]
[Route("lottery")]
public sealed partial class LotteryController(Db db, LotteryReadService lottery, LotteryWriteService write, AdminAccessService admin, DrawService draws, DrawShowService show) : ControllerBase
{
    /// <summary>GET /api/v1/lottery/categories — public (Phase 0). Bare JSON array of active categories.</summary>
    [HttpGet("categories")]
    [AllowAnonymous]
    public async Task<IEnumerable<LotteryCategory>> GetCategories(CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.QueryAsync<LotteryCategory>(
            "select id, name, slug, icon from lottery_categories where is_active = true order by name");
    }

    // GET /lottery — public, filtered/paginated list → { data, total, page, limit }.
    [HttpGet]
    [AllowAnonymous]
    public async Task<IActionResult> GetLotteries(
        [FromQuery] string? status, [FromQuery] string? category,
        [FromQuery] string? page, [FromQuery] string? limit, CancellationToken ct)
    {
        var p = int.TryParse(page, out var pp) ? pp : 1;              // NestJS: page ?? 1
        var l = Math.Min(int.TryParse(limit, out var ll) ? ll : 20, 50); // NestJS: Math.min(limit ?? 20, 50)
        return RawJson.Ok(await lottery.GetLotteriesJsonAsync(
            string.IsNullOrEmpty(status) ? null : status,
            string.IsNullOrEmpty(category) ? null : category, p, l, ct));
    }

    // GET /lottery/:id — public single lottery. Bad/missing id → 404 (never 400).
    [HttpGet("{id}")]
    [AllowAnonymous]
    public async Task<IActionResult> GetLottery(string id, CancellationToken ct)
        => RawJson.Ok(await lottery.GetLotteryJsonAsync(id, ct));

    // GET /lottery/:id/quote — live USD→native ticket-price quote (public; oracle-cached ~60s). Powers the
    // "you'll pay ≈ X TRX" line in the buy-confirm dialog. Optional ?quantity multiplies the total (the buy
    // popup lets a user pick how many tickets). 400 if the oracle is momentarily unavailable.
    [HttpGet("{id}/quote")]
    [AllowAnonymous]
    public async Task<IActionResult> QuoteTicket(string id, [FromQuery] int? quantity, CancellationToken ct)
        => Ok(await write.QuoteTicketAsync(id, quantity ?? 1, ct));

    // GET /lottery/:id/draw — public live-draw state: the countdown + the provably-fair panel + the show
    // events emitted so far (the client subscribes to Realtime for new ones). Secrets stay hidden until done.
    [HttpGet("{id}/draw")]
    [AllowAnonymous]
    public async Task<IActionResult> DrawState(string id, CancellationToken ct)
        => Ok(await show.GetDrawStateAsync(id, ct));

    // GET /lottery/:id/verify — public verification bundle for a COMPLETED draw: the frozen weighted line,
    // the transcript, the revealed seeds, the beacon block + the resolved settings, so anyone can recompute
    // the outcome independently with the open-source checker (Phase 5). Non-completed → { verifiable:false }.
    [HttpGet("{id}/verify")]
    [AllowAnonymous]
    public async Task<IActionResult> VerifyState(string id, CancellationToken ct)
        => Ok(await show.GetVerifyBundleAsync(id, ct));

    // GET /lottery/:id/payments?offset=&limit= — page through the on-chain purchase transactions behind a
    // completed draw's entries (the verify bundle embeds only a bounded preview; a draw can have hundreds of
    // thousands of entries). Returns { total, offset, limit, items }.
    [HttpGet("{id}/payments")]
    [AllowAnonymous]
    public async Task<IActionResult> DrawPayments(string id, CancellationToken ct, int offset = 0, int limit = 50)
        => Ok(await show.GetPaymentsPageAsync(id, offset, limit, ct));

    // GET /lottery/me/tickets — the caller's tickets.
    [HttpGet("me/tickets")]
    public async Task<IActionResult> GetMyTickets(CancellationToken ct)
        => RawJson.Ok(await lottery.GetMyTicketsJsonAsync(User.RequireUserId(), ct));

    // GET /lottery/ticket/:ticketId/status — poll a "processing" purchase.
    [HttpGet("ticket/{ticketId}/status")]
    public async Task<IActionResult> GetTicketStatus(string ticketId, CancellationToken ct)
        => Ok(await lottery.GetTicketStatusAsync(User.RequireUserId(), ticketId, ct));

    // NOTE: the free POST /lottery/upgrade-to-creator self-promotion was removed under the Creator
    // Access policy — a regular user can no longer become a creator just by hosting. Creator status is
    // granted only via an approved application (P3), an invite (P4), or an admin; the CreatorGuard
    // (EnsureCreatorAsync) on every create endpoint below now blocks non-creators.

    // GET /lottery/creator/my-lotteries — creator-only (JWT + CreatorGuard).
    [HttpGet("creator/my-lotteries")]
    public async Task<IActionResult> GetMyLotteries(CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        return RawJson.Ok(await lottery.GetMyLotteriesJsonAsync(uid, ct));
    }

    // GET /lottery/creator/:id/tickets — creator-only + owns the lottery (assertOwner).
    [HttpGet("creator/{id}/tickets")]
    public async Task<IActionResult> GetLotteryTickets(string id, CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        return RawJson.Ok(await lottery.GetLotteryTicketsJsonAsync(uid, id, ct));
    }

    // ── Write / money (guards run before the handler, matching NestJS guard→pipe→handler order) ──

    // POST /lottery/:id/tickets (201) — buy a ticket (JWT only). Atomic reserve → pre-check → enqueue.
    // Rate-limited per user (abuse/DoS guard on the money path).
    [EnableRateLimiting(RateLimitPolicies.BuyTicket)]
    [HttpPost("{id}/tickets")]
    public async Task<IActionResult> BuyTicket(string id, [FromBody] BuyTicketDto? dto, CancellationToken ct)
        => StatusCode(201, await write.BuyTicketAsync(User.RequireUserId(), id, dto?.ReferralCode, dto?.Quantity ?? 1, dto?.RecipientId, ct));

    // GET /lottery/:id/recipient?q= — resolve a username or referral code to the one account a gift would go
    // to, before the buyer commits to anything. Authenticated + rate-limited: it is an exact-match lookup on
    // two UNIQUE columns, never a prefix search, so it answers "does this person exist" without being a
    // directory anyone can walk.
    [EnableRateLimiting(RateLimitPolicies.BuyTicket)]
    [HttpGet("{id}/recipient")]
    public async Task<IActionResult> ResolveRecipient(string id, [FromQuery] string? q, CancellationToken ct)
        => Ok(await write.ResolveRecipientAsync(User.RequireUserId(), id, q, ct));

    // POST /lottery/:id/reserve — 3-step popup STEP 1: reserve N tickets (assign 16-digit numbers) + return a
    // live price quote, WITHOUT paying. Held 'reserved' until pay/release. Rate-limited per user (money path).
    [EnableRateLimiting(RateLimitPolicies.BuyTicket)]
    [HttpPost("{id}/reserve")]
    public async Task<IActionResult> ReserveTickets(string id, [FromBody] ReserveTicketsDto? dto, CancellationToken ct)
        => Ok(await write.ReserveTicketsAsync(User.RequireUserId(), id, dto?.Quantity ?? 1, dto?.RecipientId, ct));

    // POST /lottery/tickets/pay — STEP 2: pay for already-reserved tickets → { status:'processing', tickets }.
    [EnableRateLimiting(RateLimitPolicies.BuyTicket)]
    [HttpPost("tickets/pay")]
    public async Task<IActionResult> PayReservedTickets([FromBody] PayReservedTicketsDto? dto, CancellationToken ct)
        => Ok(await write.PayReservedTicketsAsync(User.RequireUserId(), dto?.TicketIds ?? [], dto?.ReferralCode, ct));

    // POST /lottery/tickets/release — free reserved-but-unpaid tickets (popup cancel/close).
    [HttpPost("tickets/release")]
    public async Task<IActionResult> ReleaseReservedTickets([FromBody] PayReservedTicketsDto? dto, CancellationToken ct)
        => Ok(await write.ReleaseReservedTicketsAsync(User.RequireUserId(), dto?.TicketIds ?? [], ct));

    // POST /lottery/creator/step1 (201) — create a draft lottery (JWT + CreatorGuard).
    [HttpPost("creator/step1")]
    public async Task<IActionResult> CreateStep1([FromBody] CreateLotteryStep1Dto dto, CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        ValidateStep1(dto);
        return RawJson.Created(await write.CreateStep1JsonAsync(uid, dto, ct));
    }

    // PATCH /lottery/creator/:id/step2 — configure a draft (JWT + CreatorGuard).
    [HttpPatch("creator/{id}/step2")]
    public async Task<IActionResult> CreateStep2(string id, [FromBody] CreateLotteryConfigDto dto, CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        ValidateStep2(dto);
        return RawJson.Ok(await write.CreateStep2JsonAsync(uid, id, dto, ct));
    }

    // POST /lottery/creator/:id/publish (200) — go live (JWT + CreatorGuard).
    [HttpPost("creator/{id}/publish")]
    public async Task<IActionResult> Publish(string id, CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        return RawJson.Ok(await write.PublishJsonAsync(uid, id, ct));
    }

    // POST /lottery/creator/:id/cancel (200) — cancel a draft / empty-active lottery (JWT + CreatorGuard).
    [HttpPost("creator/{id}/cancel")]
    public async Task<IActionResult> Cancel(string id, CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        return Ok(await write.CancelLotteryAsync(uid, id, ct));
    }

    // POST /lottery/creator/:id/draw (200) — creator triggers the draw (JWT + CreatorGuard; runs the
    // idempotent DrawService synchronously, exactly like NestJS creatorDraw).
    [HttpPost("creator/{id}/draw")]
    public async Task<IActionResult> CreatorDraw(string id, CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await lottery.EnsureCreatorAsync(uid, User.Role(), ct);
        // EnsureCreatorAsync only proves the caller is *a* creator, so it must not stand alone here:
        // sealing is irreversible, and without an ownership check one POST per id let any creator seal
        // every other creator's lottery — force-drawing target-based ones on a fraction of their pool and
        // destroying their buyers' refund right. NestJS omitted this too; the omission came across in the
        // port and is corrected here rather than preserved for parity.
        await write.AssertOwnsLotteryAsync(uid, id, ct);
        // Provably-fair "Live Glass Draw": a manual draw SEALS the lottery and starts the live countdown
        // (freeze participants + publish the commitment + pick the beacon block); the reveal fires
        // automatically when the countdown elapses. Idempotent + atomic. CancellationToken.None so a client
        // disconnect can't cancel a mid-write seal.
        return Ok(await draws.SealAsync(id, CancellationToken.None));
    }

    // ── Admin (JwtAuthGuard + AdminGuard + CapabilityGuard('lotteries.lifecycle')) ──

    // POST /lottery/admin/:id/draw (200) — admin force-draws ANY lottery (same idempotent engine).
    [HttpPost("admin/{id}/draw")]
    public async Task<IActionResult> AdminDraw(string id, CancellationToken ct)
    {
        await admin.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        await admin.EnsureCapabilityAsync(User.UserId(), "lotteries.lifecycle", ct);
        // Seals the lottery and starts the live countdown (see CreatorDraw); the reveal fires when it elapses.
        return Ok(await draws.SealAsync(id, CancellationToken.None));
    }

    // POST /lottery/admin/:id/cancel (200) — cancel any non-terminal, empty lottery (admin-only).
    [HttpPost("admin/{id}/cancel")]
    public async Task<IActionResult> AdminCancel(string id, CancellationToken ct)
    {
        await admin.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        await admin.EnsureCapabilityAsync(User.UserId(), "lotteries.lifecycle", ct);
        return Ok(await write.AdminCancelLotteryAsync(id, ct));
    }

    // ── DTO validation: mirror class-validator messages (property → decorator order) ──
    private static void ValidateStep1(CreateLotteryStep1Dto dto)
    {
        var errors = new List<string>();
        if (dto.Title is null)
        {
            errors.Add("title must be a string");
            errors.Add("title must be longer than or equal to 3 characters");
            errors.Add("title must be shorter than or equal to 200 characters");
        }
        else
        {
            if (dto.Title.Length < 3) errors.Add("title must be longer than or equal to 3 characters");
            if (dto.Title.Length > 200) errors.Add("title must be shorter than or equal to 200 characters");
        }
        if (dto.Description is { Length: > 2000 }) errors.Add("description must be shorter than or equal to 2000 characters");
        if (!string.IsNullOrEmpty(dto.CategoryId) && !Guid.TryParse(dto.CategoryId, out _)) errors.Add("category_id must be a UUID");
        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    private static void ValidateStep2(CreateLotteryConfigDto dto)
    {
        var errors = new List<string>();
        if (dto.TicketPrice is null)
        {
            errors.Add("ticket_price must be an integer number");
            errors.Add("ticket_price must not be less than 1");
        }
        else if (dto.TicketPrice < 1) errors.Add("ticket_price must not be less than 1");

        if (dto.MaxTickets is < 1) errors.Add("max_tickets must not be less than 1");

        // Lottery type (default time_based). Read BEFORE winner_count, because a product lottery's
        // winner count is not the creator's to choose — there is one parcel.
        var type = dto.Type ?? "time_based";
        if (type is not ("time_based" or "target_based" or "product_prize"))
            errors.Add("type must be 'time_based', 'target_based' or 'product_prize'");

        if (dto.WinnerCount is null)
        {
            errors.Add("winner_count must be an integer number");
            errors.Add("winner_count must not be less than 1");
        }
        else
        {
            if (dto.WinnerCount < 1) errors.Add("winner_count must not be less than 1");
            if (dto.WinnerCount > 50) errors.Add("winner_count must not be greater than 50");
            // Marketplace P1. The DB says the same thing (`lotteries_product_single_winner`); this is
            // here so the creator is told which field is wrong rather than shown a constraint name.
            if (type == "product_prize" && dto.WinnerCount != 1)
                errors.Add("winner_count must be 1 for a product-prize lottery — there is one item to send");
        }

        if (dto.WinnersConfig is null) errors.Add("winners_config must be an array");

        DateTimeOffset? parsedEnds = null;
        if (dto.EndsAt is null || !DateTimeOffset.TryParse(dto.EndsAt, CultureInfo.InvariantCulture,
                DateTimeStyles.RoundtripKind, out var endsVal))
            errors.Add("ends_at must be a valid ISO 8601 date string");
        else parsedEnds = endsVal;

        if (type == "target_based")
        {
            if (dto.TargetAmount is null or <= 0)
                errors.Add("target_amount must be a positive amount for a target-based lottery");
            // The deadline is a refund fallback, capped at 1 year out.
            if (parsedEnds is not null && parsedEnds.Value > DateTimeOffset.UtcNow.AddYears(1))
                errors.Add("ends_at (deadline) must be within 1 year for a target-based lottery");
        }

        // Marketplace P1 — the product arm.
        //
        // A product lottery draws on its end date exactly like a time-based one; the whole difference
        // is what happens after the winner is known. So it takes no target, and it MUST name the
        // product it is promising: `product_id` is what the escrow, the fulfilment and every shipping
        // rule are resolved from, and a product lottery without one is a promise with nothing behind
        // it. `lotteries_product_shape` says the same in the schema, for the two other writers of
        // this table.
        if (type == "product_prize")
        {
            if (string.IsNullOrWhiteSpace(dto.ProductId) || !Guid.TryParse(dto.ProductId, out _))
                errors.Add("product_id must be the UUID of the product being given away");
            if (dto.TargetAmount is > 0)
                errors.Add("target_amount does not apply to a product-prize lottery");
        }
        else if (!string.IsNullOrWhiteSpace(dto.ProductId))
        {
            // Refused rather than ignored. A creator who attached a product and then switched the type
            // back would otherwise publish a cash lottery while believing they had listed their item —
            // and their item would sit in a `listed` state nothing ever resolves.
            errors.Add("product_id is only valid on a product-prize lottery");
        }

        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }
}

/// <summary>Shape returned to clients: { id, name, slug, icon }.</summary>
public sealed record LotteryCategory(Guid Id, string Name, string Slug, string? Icon);

/// <summary>
/// POST /lottery/:id/tickets body — optional referral code + how many tickets to buy (default 1), and
/// optionally who the tickets are FOR. Omitting <c>recipient_id</c> is an ordinary purchase, which is why
/// every existing caller (mobile, direct API) keeps working untouched.
/// </summary>
public sealed class BuyTicketDto
{
    [JsonPropertyName("referral_code")] public string? ReferralCode { get; set; }
    [JsonPropertyName("quantity")] public int? Quantity { get; set; }
    [JsonPropertyName("recipient_id")] public string? RecipientId { get; set; }
}

/// <summary>POST /lottery/:id/reserve body — how many tickets to reserve (default 1) and, for a gift, the
/// id returned by GET /lottery/:id/recipient. Null → the caller is buying for themselves.</summary>
public sealed class ReserveTicketsDto
{
    [JsonPropertyName("quantity")] public int? Quantity { get; set; }
    [JsonPropertyName("recipient_id")] public string? RecipientId { get; set; }
}

/// <summary>POST /lottery/tickets/pay | /release body — the reserved ticket ids (+ optional referral on pay).</summary>
public sealed class PayReservedTicketsDto
{
    [JsonPropertyName("ticket_ids")] public List<string>? TicketIds { get; set; }
    [JsonPropertyName("referral_code")] public string? ReferralCode { get; set; }
}

/// <summary>POST /lottery/creator/step1 body — basic draft info (title required, rest optional).</summary>
public sealed class CreateLotteryStep1Dto
{
    public string? Title { get; set; }
    public string? Description { get; set; }

    [JsonPropertyName("cover_image")] public string? CoverImage { get; set; }
    [JsonPropertyName("category_id")] public string? CategoryId { get; set; }
    public string[]? Tags { get; set; }

    // Multi-chain: the settlement (network, token) chosen by the creator. Both optional — when
    // omitted the service falls back to the active network + USDT (byte-identical to pre-multichain
    // behavior). Validated against the chains/tokens registry in CreateStep1JsonAsync.
    [JsonPropertyName("network")] public string? Network { get; set; }
    [JsonPropertyName("token")] public string? Token { get; set; }
}

/// <summary>PATCH /lottery/creator/:id/step2 body — time-based, target-based OR product-prize config.</summary>
public sealed class CreateLotteryConfigDto
{
    // "time_based" (draws at ends_at), "target_based" (draws when total_collected hits target_amount,
    // with ends_at as a <1-year refund deadline), or "product_prize" (marketplace P1 — draws at
    // ends_at, pays nobody, and escrows the pot until a physical item is delivered).
    // Null/omitted → time_based (back-compat).
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("ticket_price")] public int? TicketPrice { get; set; }
    [JsonPropertyName("max_tickets")] public int? MaxTickets { get; set; }
    [JsonPropertyName("winner_count")] public int? WinnerCount { get; set; }
    [JsonPropertyName("winners_config")] public List<WinnerConfigDto>? WinnersConfig { get; set; }
    [JsonPropertyName("ends_at")] public string? EndsAt { get; set; }
    // Creator's canonical IANA timezone (e.g. "Asia/Tehran") for DISPLAYING ends_at (Model B).
    // The stored instant is UTC (ends_at::timestamptz); this is display metadata only. Optional —
    // null falls back to viewer-local display.
    [JsonPropertyName("timezone")] public string? Timezone { get; set; }
    // Native-coin target in smallest units (e.g. sun for TRON) — required for target_based, else ignored.
    [JsonPropertyName("target_amount")] public long? TargetAmount { get; set; }
    // Marketplace P1: the product being given away. Required for product_prize, REFUSED otherwise —
    // see ValidateStep2 for why silently ignoring it would strand a seller's item.
    [JsonPropertyName("product_id")] public string? ProductId { get; set; }
}

/// <summary>One winners_config entry — { place, percent } (both rounded/normalized server-side).</summary>
public sealed class WinnerConfigDto
{
    public double? Place { get; set; }
    public double? Percent { get; set; }
}
