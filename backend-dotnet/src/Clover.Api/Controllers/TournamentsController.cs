using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/games/tournaments/* — creator-hosted tournaments. Tournaments Phase 1.
///
/// <para><b>Reads are anonymous, writes are not.</b> A tournament is a public object like a lottery:
/// a stranger can look at one, see who is in it and watch it run, and being asked to sign in before
/// you can even see what is on offer is the opposite of what this section decided. So the read routes
/// opt out of the global auth-by-default policy and resolve the caller from whatever identity is
/// present — no JWT is a guest, not an error. Everything that changes something requires an account.</para>
///
/// <para>The whole surface is dark until an operator sets <c>games_settings.tournaments.enabled</c>,
/// with admins bypassing it so it can be operated and tested first. That filtering happens in
/// <see cref="TournamentService"/>, not here — a dark surface must look absent from outside, and an
/// empty list is what that looks like.</para>
/// </summary>
[ApiController]
[Route("games/tournaments")]
public sealed class TournamentsController(
    TournamentService tournaments,
    TournamentDrawService draw,
    TournamentScheduleService schedule) : ControllerBase
{
    /// <summary>
    /// The public record of a tournament's draw: the commitment, the field it was taken over, the
    /// chain anchor, and — once the draw has run — the seed. For anyone: no account, no session.
    ///
    /// <para>This is the endpoint the verify page runs on, and it is deliberately the only place the
    /// draw seed is ever served. Before the draw the query does not select the seed at all, so there
    /// is no branch anywhere that could be edited into revealing a sealed tournament's bracket.</para>
    ///
    /// <para>Declared before <c>{idOrCode}</c> — five segments, so it cannot be swallowed by it.</para>
    /// </summary>
    [HttpGet("{id:guid}/verify")]
    [AllowAnonymous]
    public async Task<IActionResult> Verify(Guid id, CancellationToken ct)
        => RawJson.Ok(await draw.GetProofJsonAsync(id, ct));

    /// <summary>
    /// Close registration and commit: publish the hash of a secret seed, hash the field so nobody can
    /// be added or removed, and pick a TRON block height that has not been produced. Below
    /// <c>min_players</c> this cancels and refunds instead.
    ///
    /// <para>Sealing and drawing are separate calls on purpose — see <see cref="TournamentDrawService"/>.
    /// Phase 3's sweeper will call both on a timer; until then the host does it.</para>
    /// </summary>
    [HttpPost("{id:guid}/seal")]
    public async Task<IActionResult> Seal(Guid id, CancellationToken ct)
        => RawJson.Ok(await draw.SealAsync(User.RequireUserId(), id, ct));

    /// <summary>
    /// Fold in the committed block and write the bracket. Refuses while that block is not yet final —
    /// that refusal is the guarantee, not an inconvenience.
    ///
    /// <para>Authenticated but not owner-gated, and that is deliberate: the draw is deterministic from
    /// values already published, so whoever presses it cannot change its outcome. Letting any signed-in
    /// player push a stalled tournament forward is strictly better than making a waiting field depend
    /// on the host being awake.</para>
    /// </summary>
    [HttpPost("{id:guid}/draw")]
    public async Task<IActionResult> Draw(Guid id, CancellationToken ct)
        => RawJson.Ok(await draw.DrawAsync(id, ct));

    /// <summary>
    /// The tournaments for one game this caller may see. Open registration first.
    ///
    /// <para><c>q</c> matches the title or the host's username; <c>country</c> is the host's ISO
    /// 3166-1 alpha-2 code. Both are applied in SQL, and the response carries a <c>countries</c>
    /// facet so a client can offer only the countries that actually host something rather than a
    /// list of 249 mostly-empty options.</para>
    /// </summary>
    /// <para><paramref name="mine"/> narrows the list to tournaments this caller HOSTS. It is a
    /// server-side filter for the same reason the search is: the room's tabs must not each become a
    /// download of the whole table. An anonymous caller asking for <c>mine=true</c> gets an empty
    /// list rather than everything — the safe direction for a filter that is about ownership.</para>
    [HttpGet]
    [AllowAnonymous]
    public async Task<IActionResult> List(
        [FromQuery] string slug = "backgammon", [FromQuery] int limit = 20, [FromQuery] int offset = 0,
        [FromQuery] string? q = null, [FromQuery] string? country = null, [FromQuery] bool mine = false,
        CancellationToken ct = default)
        => RawJson.Ok(await tournaments.ListJsonAsync(User.UserId(), slug, limit, offset, q, country, mine, ct));

    /// <summary>
    /// <b>The players this section has actually produced.</b>
    ///
    /// <para>Ranked from FINISHED tournaments only, and from the entries' own <c>placement</c> — the
    /// column the engine writes when a bracket resolves. Nothing here is a rating, an estimate or a
    /// running score: every number is a count of something that provably happened, which is the only
    /// kind of leaderboard this platform can put its name to.</para>
    ///
    /// <para>Anonymous-readable, and declared before <c>{idOrCode}</c> so a tournament whose share
    /// code is "top-players" cannot shadow it — the same route-order trap <c>options</c> has.</para>
    /// </summary>
    [HttpGet("top-players")]
    [AllowAnonymous]
    public async Task<IActionResult> TopPlayers(
        [FromQuery] string slug = "backgammon", [FromQuery] int limit = 20,
        CancellationToken ct = default)
        => RawJson.Ok(await tournaments.ListTopPlayersJsonAsync(User.UserId(), slug, limit, ct));

    /// <summary>
    /// Change a tournament that is still a draft. Creator-only; refused once it is published.
    ///
    /// <para>This is what makes the draft state worth having. Until now a creator could create, look,
    /// and then only publish or cancel — a typo in the title meant cancelling and starting again. The
    /// database has always permitted it: the terms lock fires only once a row has LEFT draft.</para>
    /// </summary>
    [HttpPatch("{id:guid}")]
    public async Task<IActionResult> UpdateDraft(Guid id, [FromBody] CreateTournamentInput body,
        CancellationToken ct)
        => RawJson.Ok(await tournaments.UpdateDraftAsync(User.RequireUserId(), id, body, ct));

    /// <summary>
    /// What a creator may choose from. Declared before <c>{idOrCode}</c> or it would be read as a
    /// tournament whose share code is "options" — the same route-order trap <c>/games/rate</c> has.
    /// </summary>
    [HttpGet("options")]
    public async Task<IActionResult> Options(CancellationToken ct)
        => Ok(await tournaments.GetOptionsAsync(User.RequireUserId(), ct));

    /// <summary>
    /// The tournament money behind this caller's wallet rows: their buy-ins, and every payout with
    /// what it ACTUALLY was. Entry-receipt Phase 1, widened in Phase 4.
    ///
    /// <para>Two things the wallet history cannot work out for itself. It labels a row by its
    /// <c>tx_type</c>, and all three tournament payouts — prize, host fee, refund — are written as
    /// <c>tournament_prize</c>, so a player whose tournament was cancelled saw their refund described
    /// as winnings; the kind here comes from <c>game_ledger</c>. And a <c>tournament_entry</c>
    /// transaction names no tournament anywhere, so without the entries half there is no way to open
    /// the receipt for the row a player is most likely to click.</para>
    ///
    /// <para>Declared before <c>{idOrCode}</c> for the same reason <c>options</c> is.</para>
    /// </summary>
    [HttpGet("my-transactions")]
    public async Task<IActionResult> MyTournamentTransactions(CancellationToken ct)
        => RawJson.Ok(await tournaments.ListMyTournamentTransactionsJsonAsync(User.RequireUserId(), ct));

    /// <summary>
    /// <b>Where this player is expected, right now — or 204.</b>
    ///
    /// <para>Every other tournament read answers a question about a tournament. This one answers a
    /// question about the PLAYER, and it is the only one that can be asked from a page that has nothing
    /// to do with tournaments — which is the entire point. A registrant closes the tab, comes back an
    /// hour later on the dashboard, and the app has to be the thing that knows a board is dealt and a
    /// forfeit window is running. Until this route, the only two places that knew were the tournament's
    /// own page and a bell the player has to decide to open.</para>
    ///
    /// <para><b>204, not an empty object.</b> Every authed page in the app asks this on load, on every
    /// return to a backgrounded tab, and after every notification push. "Nothing is expected of you" is
    /// the overwhelmingly common answer and it should cost a status line, not a parse. Declared before
    /// <c>{idOrCode}</c> for the same reason <c>options</c> and <c>my-transactions</c> are.</para>
    /// </summary>
    [HttpGet("my-call")]
    public async Task<IActionResult> MyCall(CancellationToken ct)
    {
        var json = await tournaments.GetMyCallJsonAsync(User.RequireUserId(), ct);
        return json is null ? NoContent() : RawJson.Ok(json);
    }

    /// <summary>One tournament, by id or share code. 404 for anything this caller may not see.</summary>
    [HttpGet("{idOrCode}")]
    [AllowAnonymous]
    public async Task<IActionResult> Get(string idOrCode, CancellationToken ct)
        => RawJson.Ok(await tournaments.GetJsonAsync(User.UserId(), idOrCode, ct));

    /// <summary>
    /// YOUR entry: its status, the buy-in transaction that paid for it, and anything paid back out.
    /// Entry-receipt Phase 1, and the thing the purchase modal polls while the coin is moving.
    ///
    /// <para><b>Signed in only</b> — the one read on this controller that is, because there is no such
    /// thing as a guest's entry. <b>404 means you have no entry</b>, which is also how a reverted
    /// buy-in reads: the entry row is deleted, so "gone" plus a failed transaction is the complete
    /// record of a payment that did not go through, not a fault.</para>
    /// </summary>
    [HttpGet("{id:guid}/entry")]
    public async Task<IActionResult> MyEntry(Guid id, CancellationToken ct)
        => RawJson.Ok(await tournaments.GetMyEntryJsonAsync(User.RequireUserId(), id, ct));

    /// <summary>The confirmed field, in seed order once the draw has run. A separate call on purpose.</summary>
    [HttpGet("{id:guid}/entries")]
    [AllowAnonymous]
    public async Task<IActionResult> Entries(Guid id, CancellationToken ct)
        => RawJson.Ok(await tournaments.ListEntriesJsonAsync(User.UserId(), id, ct));

    /// <summary>
    /// The bracket — every round, every node, with live scores. Tournaments Phase 3.
    ///
    /// <para>Anonymous, like every other read here: the tree is the public record of a provably-fair
    /// draw being played out, and requiring an account to look at it would make the transparency claim
    /// conditional on signing up. The visibility rule still applies — a dark surface serves nothing.</para>
    /// </summary>
    [HttpGet("{id:guid}/bracket")]
    [AllowAnonymous]
    public async Task<IActionResult> Bracket(Guid id, CancellationToken ct)
        => RawJson.Ok(await tournaments.GetBracketJsonAsync(User.UserId(), id, ct));

    /// <summary>
    /// Host one. Creator-only, and created as a DRAFT — publishing is a second, deliberate press, so a
    /// creator can look at what they built before a stranger can enter it and before the database
    /// freezes its terms.
    /// </summary>
    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateTournamentInput body, CancellationToken ct)
        => RawJson.Ok(await tournaments.CreateAsync(User.RequireUserId(), body, ct));

    /// <summary>Draft → registration. From here the advertised terms are locked by a DB trigger.</summary>
    [HttpPost("{id:guid}/open")]
    public async Task<IActionResult> Open(Guid id, CancellationToken ct)
        => RawJson.Ok(await tournaments.OpenAsync(User.RequireUserId(), id, ct));

    /// <summary>Take a seat. Capacity is decided under a row lock — see TournamentService.</summary>
    [HttpPost("{id:guid}/register")]
    public async Task<IActionResult> Register(Guid id, CancellationToken ct)
        => RawJson.Ok(await tournaments.RegisterAsync(User.RequireUserId(), id, ct));

    /// <summary>Give the seat back while registration is still open.</summary>
    [HttpPost("{id:guid}/withdraw")]
    public async Task<IActionResult> Withdraw(Guid id, CancellationToken ct)
        => RawJson.Ok(await tournaments.WithdrawAsync(User.RequireUserId(), id, ct));

    /// <summary>Call it off and release the field. The host may, until the draw runs.</summary>
    [HttpPost("{id:guid}/cancel")]
    public async Task<IActionResult> Cancel(Guid id, [FromBody] CancelTournamentRequest? body, CancellationToken ct)
        => RawJson.Ok(await tournaments.CancelAsync(User.RequireUserId(), id, body?.Reason, ct));

    /* ── the scheduled type's mutual-agreement rescheduling. Tournaments Phase 6 ──────────────────
     *
     * Three presses on ONE pairing, and all three are a PLAYER's — never the host's. A creator who
     * could move somebody's match would be a creator who could decide when a player is available to
     * be forfeited, which is the one thing the provably-fair draw exists to keep out of their hands.
     * The service checks participation under the node's row lock and answers 404, not 403, to anyone
     * else: a stranger asking about a pairing should not learn that it exists. */

    /// <summary>Offer your opponent an earlier start. Replaces any proposal already standing.</summary>
    [HttpPost("{id:guid}/nodes/{nodeId:guid}/propose")]
    public async Task<IActionResult> Propose(
        Guid id, Guid nodeId, [FromBody] ProposeStartRequest? body, CancellationToken ct)
        => RawJson.Ok(await schedule.ProposeAsync(User.RequireUserId(), id, nodeId, body?.StartAt, ct));

    /// <summary>Accept the standing proposal. Only the player who did not make it may.</summary>
    [HttpPost("{id:guid}/nodes/{nodeId:guid}/accept")]
    public async Task<IActionResult> AcceptProposal(Guid id, Guid nodeId, CancellationToken ct)
        => RawJson.Ok(await schedule.AcceptAsync(User.RequireUserId(), id, nodeId, ct));

    /// <summary>Withdraw your proposal, or decline theirs. Either player, either direction.</summary>
    [HttpPost("{id:guid}/nodes/{nodeId:guid}/decline")]
    public async Task<IActionResult> DeclineProposal(Guid id, Guid nodeId, CancellationToken ct)
        => RawJson.Ok(await schedule.ClearAsync(User.RequireUserId(), id, nodeId, ct));
}

/// <summary>Optional, and shown to the field — so it is trimmed rather than trusted.</summary>
public sealed record CancelTournamentRequest(string? Reason);

/// <summary>An instant, always earlier than the appointment the round already gave this pairing.</summary>
public sealed record ProposeStartRequest(DateTimeOffset? StartAt);
