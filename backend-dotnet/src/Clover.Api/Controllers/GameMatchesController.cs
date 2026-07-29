using Clover.Api.Auth;
using Clover.Api.Games;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/games/matches/* — everything about a match that happens BEFORE (or outside) the socket.
/// Games Phase 3.
///
/// <para>The split is deliberate. Finding an opponent, resuming a game after a refresh and minting a
/// connection ticket are one-shot request/response operations; making them hub calls would mean opening
/// a socket in order to find out whether there is anything to open a socket for. Once a match exists,
/// everything that happens IN it is realtime and lives on <see cref="GameHub"/>.</para>
///
/// <para>Authenticated throughout — the global fallback policy covers it, and unlike the registry there
/// is no guest story here: playing requires an account by product decision.</para>
/// </summary>
[ApiController]
[Route("games/matches")]
public sealed class GameMatchesController(GameMatchService matches, HubTicketStore tickets) : ControllerBase
{
    /// <summary>
    /// Find a game: resume the one in progress, take an open challenge, or post one.
    ///
    /// <para>One endpoint rather than create/list/join, because from the player's side it is one
    /// intention — "play" — and splitting it would put the matchmaking race in the client, where it
    /// cannot be won. The server decides which of the three happened and says so in <c>status</c>.</para>
    /// </summary>
    [HttpPost("quick")]
    public async Task<ActionResult<MatchSnapshot>> Quick([FromBody] QuickMatchRequest body, CancellationToken ct)
        => Ok(await matches.QuickMatchAsync(User.RequireUserId(), body.Slug, body.StakeSun ?? 0, body.ClientSeed, ct));

    /// <summary>
    /// Post a challenge that is not for whoever arrives first — a share link, or one named player.
    /// Games Phase 9. See <c>GameMatchService.ChallengeAsync</c> for why this is not <c>quick</c> with a
    /// flag: it deliberately does not resume an existing match.
    /// </summary>
    [HttpPost("challenge")]
    public async Task<ActionResult<MatchSnapshot>> Challenge([FromBody] ChallengeRequest body, CancellationToken ct)
        => Ok(await matches.ChallengeAsync(
            User.RequireUserId(), body.Slug, body.StakeSun ?? 0,
            body.Visibility, body.InvitedUsername, body.ClientSeed, body.Speed, body.MatchTo, ct));

    /// <summary>
    /// Take one named challenge: the lobby's join button, a shared link, an accepted rematch.
    /// 404 for a challenge this caller may not take — never 403, which would confirm the id is real.
    /// </summary>
    [HttpPost("{id:guid}/join")]
    public async Task<ActionResult<MatchSnapshot>> Join(Guid id, [FromBody] JoinRequest? body, CancellationToken ct)
        => Ok(await matches.JoinAsync(User.RequireUserId(), id, body?.ClientSeed, ct));

    /// <summary>
    /// The challenges this caller may act on: public ones from other people, ones addressed to them,
    /// and their own. Named people, so authenticated only — the anonymous counts a logged-out visitor
    /// gets live on <c>GET /games/{slug}/lobby</c> instead.
    /// </summary>
    [HttpGet("lobby")]
    public async Task<IActionResult> Lobby([FromQuery] string slug, CancellationToken ct)
        => RawJson.Ok(await matches.ListChallengesJsonAsync(User.RequireUserId(), slug, ct));

    /// <summary>This caller's own played matches, newest first.</summary>
    [HttpGet("history")]
    public async Task<IActionResult> History(
        [FromQuery] string slug, [FromQuery] int limit = 20, [FromQuery] int offset = 0,
        CancellationToken ct = default)
        => RawJson.Ok(await matches.ListHistoryJsonAsync(User.RequireUserId(), slug, limit, offset, ct));

    /// <summary>This caller's tally for one game — played, won, and what it did to their balance.</summary>
    [HttpGet("stats")]
    public async Task<IActionResult> Stats([FromQuery] string slug, CancellationToken ct)
        => RawJson.Ok(await matches.GetStatsJsonAsync(User.RequireUserId(), slug, ct));

    /// <summary>
    /// The public record of a finished match: the seeds, the chain anchor and every ply, for anyone —
    /// no account, no session. This is the endpoint the verify page runs on, and it is deliberately the
    /// only place the server seed is ever served.
    ///
    /// <para>404 while the match is still playable. Not "403", and not "200 with the seed removed":
    /// the query does not match a live row at all, so there is no branch anywhere that could be edited
    /// into returning a running match's seed.</para>
    /// </summary>
    [HttpGet("{id:guid}/verify")]
    [AllowAnonymous]
    public async Task<IActionResult> Verify(Guid id, CancellationToken ct)
        => RawJson.Ok(await matches.GetVerificationJsonAsync(id, ct));

    /// <summary>The match this player is in for a game, or 204. What a page load asks before anything else.</summary>
    [HttpGet("active")]
    public async Task<ActionResult<MatchSnapshot>> Active([FromQuery] string slug, CancellationToken ct)
    {
        var snapshot = await matches.GetActiveAsync(User.RequireUserId(), slug, ct);
        return snapshot is null ? NoContent() : Ok(snapshot);
    }

    /// <summary>One match. 404 — not 403 — for anyone who is not a player in it; see GameMatchService.</summary>
    [HttpGet("{id:guid}")]
    public async Task<ActionResult<MatchSnapshot>> Get(Guid id, CancellationToken ct)
        => Ok(await matches.GetAsync(id, User.RequireUserId(), ct));

    /// <summary>Withdraw an open challenge. Anything past that is a game and ends by resigning.</summary>
    [HttpPost("{id:guid}/cancel")]
    public async Task<ActionResult<MatchSnapshot>> Cancel(Guid id, CancellationToken ct)
        => Ok(await matches.CancelAsync(id, User.RequireUserId(), ct));

    /// <summary>
    /// A short-lived stand-in for this caller's access token, for the WebSocket URL.
    ///
    /// <para>Called with the ordinary <c>Authorization</c> header, which is why it can hand one out: the
    /// token has already been validated by the time this method runs, and the ticket is a reference to
    /// the token presented on THIS request. See <see cref="HubTicketStore"/> for why the real JWT must
    /// not go in the query string.</para>
    /// </summary>
    [HttpPost("hub-ticket")]
    public ActionResult<HubTicketResponse> HubTicket()
    {
        var header = Request.Headers.Authorization.ToString();
        if (!header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            return Unauthorized();

        var (ticket, expiresIn) = tickets.Issue(header["Bearer ".Length..].Trim(), DateTimeOffset.UtcNow);
        return Ok(new HubTicketResponse(ticket, expiresIn));
    }
}

/// <summary>
/// `stakeSun` is accepted so the shape does not change in Phase 5; anything but 0 is refused today.
/// `clientSeed` is this player's own contribution to the dice — optional, and a fresh random one is
/// used when it is absent, so a player who does not care still gets bytes nobody chose for them.
///
/// <para>Deliberately NO `speed`: quick match posts a `public` challenge, which is claimed by whoever
/// presses play next, and two strangers cannot have agreed a clock. See `GameMatchService.QuickMatchAsync`.</para>
/// </summary>
public sealed record QuickMatchRequest(string Slug, long? StakeSun, string? ClientSeed);

/// <summary>
/// `Visibility` is `link` or `direct` — `public` is refused, because that is what `quick` already posts.
/// `InvitedUsername` is required for `direct` and ignored otherwise. Games Phase 9.
///
/// <para>`Speed` is a preset NAME — never milliseconds — resolved server-side against the platform's
/// allow-list; absent means standard. Lobby redesign Phase 4.</para>
/// </summary>
/// <param name="MatchTo">
/// Points that win the match — 1 is a single game. APPENDED, and optional, so a client that has never
/// heard of match play keeps getting exactly the match it always got. Validated against the platform's
/// allow-list server-side; an unoffered value is refused, never rounded to the nearest one.
/// </param>
public sealed record ChallengeRequest(
    string Slug, long? StakeSun, string Visibility, string? InvitedUsername, string? ClientSeed,
    string? Speed, int? MatchTo);

/// <summary>The joiner's own contribution to the dice, exactly as on `quick`. Optional.</summary>
public sealed record JoinRequest(string? ClientSeed);

public sealed record HubTicketResponse(string Ticket, int ExpiresIn);
