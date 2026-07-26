using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/games/* — the Games section registry (Phase 0).
///
/// <para><b>Anonymous by design.</b> A locked product decision: guests SEE the games section and are
/// asked to register in order to play. So these routes opt out of the global auth-by-default policy
/// and resolve the caller's visibility group from whatever identity is present — a valid JWT gives
/// authenticated/creator/admin, no JWT gives guest. Sending an expired or junk token is not an
/// error here; it simply lands the caller in the guest group.</para>
///
/// <para>Everything is filtered server-side by <see cref="GamesService"/>. Until an admin turns the
/// section on, this endpoint returns an empty list to everyone but admins — which is exactly what a
/// dark launch should look like from outside.</para>
/// </summary>
[ApiController]
[Route("games")]
[AllowAnonymous]
public sealed class GamesController(GamesService games, PriceOracleService oracle) : ControllerBase
{
    // GET /games — the visible registry + the section master switch + the caller's resolved group.
    [HttpGet]
    public async Task<IActionResult> GetRegistry(CancellationToken ct)
        => RawJson.Ok(await games.GetRegistryJsonAsync(User.UserId(), ct));

    /// <summary>
    /// GET /games/rate — what one native coin is worth in USD right now.
    ///
    /// <para>Games are priced in TRX, not USD — unlike a lottery ticket, whose price IS a dollar figure
    /// converted at purchase. So this is the opposite direction to the lottery's quote: the stake is the
    /// truth and the dollar figure is the gloss, shown so a player picking a number knows what they are
    /// actually risking. It is <b>never</b> used for arithmetic that decides money.</para>
    ///
    /// <para>Answers 200 with <c>usdPerNative: null</c> rather than failing when the oracle is
    /// momentarily unavailable: a missing hint should cost the player nothing, and every path that
    /// really depends on a price still fails closed on its own.</para>
    ///
    /// <para>Route order: a literal segment, declared before <c>{slug}</c>, or it would be read as a
    /// game called "rate".</para>
    /// </summary>
    [HttpGet("rate")]
    public async Task<IActionResult> GetRate([FromQuery] string? symbol, CancellationToken ct)
    {
        var sym = string.IsNullOrWhiteSpace(symbol) ? "TRX" : symbol.Trim().ToUpperInvariant();
        try
        {
            return Ok(new { symbol = sym, usdPerNative = await oracle.GetUsdPerNativeAsync(sym, ct) });
        }
        catch (Exception)
        {
            return Ok(new { symbol = sym, usdPerNative = (decimal?)null });
        }
    }

    // GET /games/{slug} — one game (404 when it does not exist OR is not visible to this caller).
    [HttpGet("{slug}")]
    public async Task<IActionResult> GetGame(string slug, CancellationToken ct)
        => RawJson.Ok(await games.GetGameJsonAsync(User.UserId(), slug, ct));

    /// <summary>
    /// GET /games/{slug}/lobby — anonymized activity counts for the public landing page (Phase 8).
    ///
    /// <para>Counts only: how many people are waiting, how many matches are running, how many played
    /// in the last day. Nobody is named. The single id it returns belongs to a FINISHED match, whose
    /// verification page is public and anonymous anyway — so the page can link a real proof instead
    /// of describing one.</para>
    ///
    /// <para>Route order matters: this is `{slug}/lobby`, three segments, so it cannot be swallowed by
    /// the `{slug}` route above.</para>
    /// </summary>
    [HttpGet("{slug}/lobby")]
    public async Task<IActionResult> GetLobby(string slug, CancellationToken ct)
        => RawJson.Ok(await games.GetLobbyJsonAsync(User.UserId(), slug, ct));
}
