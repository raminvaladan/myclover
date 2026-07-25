using Clover.Api.Auth;
using Clover.Api.Games;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/admin/games/* — the ONE thing the Games admin panel cannot read from Postgres. Games Phase 7.
///
/// <para>Every other admin read in this product is served straight from the database by the webapp's
/// service-role data layer (see <see cref="AdminDrawController"/> for the same note), and the Games panel
/// follows that: the registry, the matches, the ledger and the audit all come from SQL. Presence does
/// not, because presence is not a durable fact. <see cref="MatchPresence"/> is a dictionary of the
/// sockets THIS process is holding; it stops being true the instant the process restarts, and writing it
/// to a row would produce a database that confidently reports both players connected to a server that is
/// no longer running.</para>
///
/// <para>So the "connected?" column on the live-ops monitor has to be asked of the API, and this is the
/// route that answers. It is read-only, it returns user ids and nothing else, and it is gated on
/// <c>games.view</c> — the same capability the page itself requires.</para>
/// </summary>
[ApiController]
[Route("admin/games")]
public sealed class AdminGamesController(AdminAccessService access, MatchPresence presence) : ControllerBase
{
    /// <summary>
    /// GET /api/v1/admin/games/presence?ids=guid,guid — who is holding a socket, per match.
    ///
    /// <para>Answers only about the matches asked for. A "list every match with someone connected" shape
    /// would leak the in-memory map's whole key set to any admin page, and the caller always knows which
    /// matches it is showing.</para>
    /// </summary>
    [HttpGet("presence")]
    public async Task<IActionResult> Presence([FromQuery] string? ids, CancellationToken ct)
    {
        await access.EnsureAdminAsync(User.UserId(), User.Role(), ct);
        await access.EnsureCapabilityAsync(User.UserId(), "games.view", ct);

        var result = new Dictionary<string, string[]>();
        if (string.IsNullOrWhiteSpace(ids)) return Ok(result);

        // A cap, because this is a query-string list and the page shows a page of matches, not a table.
        // Anything unparseable is skipped rather than 400'd: a partial answer is the useful one here.
        foreach (var raw in ids.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Take(200))
        {
            if (!Guid.TryParse(raw, out var matchId)) continue;
            result[matchId.ToString()] = [.. presence.PresentIn(matchId).Select(u => u.ToString())];
        }

        return Ok(result);
    }
}
