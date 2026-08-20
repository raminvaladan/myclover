using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/auctions/* — the auction surface. Marketplace A2.
///
/// <para><b>A1 shipped the engine with no HTTP face at all. This is it</b>, and it is deliberately
/// three routes: read the board, bid, retract. Everything else an auction does — proxy resolution, the
/// anti-snipe extension, the hold swap, the retraction guard, closing — is decided in SQL under a row
/// lock and must not be re-derived here. A controller that recomputed any of it would be a second
/// opinion about money, formed outside the lock the first one was formed inside.</para>
///
/// <para><b>Reads are anonymous, writes are not</b> — the shape <c>TournamentsController</c> already
/// uses. An auction is a public object: a stranger may look at one, watch the price move and decide
/// whether to sign up. Being asked to log in before you can see what is for sale is the opposite of a
/// marketplace. Bidding requires an account, because a bid is a claim on a wallet.</para>
///
/// <para><b>🩸 The whole surface is behind <c>auctions_enabled</c>, and the switch is asked FIRST —
/// before authentication.</b> While dark, all four routes answer <b>404 to everybody</b>: anonymous
/// visitor, signed-in member, either way, and with no auction data in the body. That uniformity is why
/// the write routes carry <c>[AllowAnonymous]</c> and resolve their caller by hand — the API's
/// <c>FallbackPolicy</c> is middleware and runs before any line of this file, so left in charge it
/// would decide the answer by session rather than by switch. It also gives the right answer once the
/// surface IS open: an anonymous bid is a 401, because the switch passed and the session did not.</para>
///
/// <para>⚠️ <b>What that 404 does NOT buy, stated so nobody re-derives it wrongly.</b> The obvious
/// claim — "404 makes a dark route look like one that does not exist" — is FALSE on this API, and it
/// was measured rather than assumed (2026-08-21): an anonymous request to a nonexistent
/// <c>/api/v1/…</c> path answers <b>401</b>, because the <c>FallbackPolicy</c> covers unmatched routes
/// too; only an authenticated caller gets 404. So a dark route here is, if anything, slightly MORE
/// distinguishable than an absent one. That is fine, and the reason is worth writing down: this
/// surface's existence was never secret. <c>/auction/[id]</c> is a deployed public page whose own
/// client bundle names these endpoints. The switch protects the auction DATA — the board, the bids,
/// the balances — not the fact that auctions are being built.</para>
///
/// <para>Admins bypass, which is what makes the surface testable on production before it is opened.
/// Note the asymmetry A1 already encodes and this preserves: <c>AuctionSweeper</c> reads NO switch,
/// because closing an auction somebody has bid on is an obligation, and an operator flipping a flag
/// must never be able to strand reserved coin. Rule 5 of this initiative.</para>
///
/// <para><b>Rate limiting — A6 answered the question A2 deferred.</b> Three named buckets now sit on
/// top of the global one: <c>auction-bid</c> (20/min/user), <c>auction-quote</c> (25/min/user) and
/// <c>auction-write</c> (10/min/user). Each number is justified in <c>RateLimitPolicies</c> against
/// the 300 s anti-snipe window, because a limit that refuses a genuine last-second bid does the same
/// harm sniping does.</para>
///
/// <para>🩸 <b>The read routes deliberately carry NO named policy, and that is not an oversight.</b>
/// <c>Board</c> is POLLED — every 2 s inside the anti-snipe window (<c>ENDGAME_MS</c>), which is
/// 30 requests a minute from a spectator who is doing nothing wrong. A named bucket there would
/// throttle watching an auction end, which is the one thing this surface exists to let people do. It
/// is also why A6 had to raise the GLOBAL ceiling: a named policy stacks on top of the global limiter
/// rather than replacing it, so at the old 60/min two open endgame tabs spent the entire budget on
/// polling and the bidder's own bid came back 429 — in the endgame, which is precisely the harm the
/// bid limit was chosen to avoid.</para>
/// </summary>
[ApiController]
[Route("auctions")]
public sealed class AuctionsController(AuctionService auctions, AuctionBoardService board) : ControllerBase
{
    /// <summary>
    /// The public list. Marketplace A3.
    ///
    /// <para>Anonymous, paged, and filtered by category, title and sort. While the surface is dark it
    /// answers an EMPTY page rather than 404 — a list of nothing is what a section nobody has opened
    /// looks like from outside, and it lets the listing page render its ordinary "nothing here yet"
    /// state instead of a special case.</para>
    ///
    /// <para>🩸 <paramref name="sort"/> is a NAME resolved against a closed set, never a column. It
    /// arrives from a query string, and a column name taken from a query string is an injection
    /// however carefully it is interpolated. An unrecognised value falls back to the default rather
    /// than 400: a crawler following a mangled link should get the list.</para>
    /// </summary>
    [HttpGet]
    [AllowAnonymous]
    public async Task<IActionResult> List(
        CancellationToken ct,
        [FromQuery] string? category = null,
        [FromQuery] string? q = null,
        [FromQuery] string? sort = null,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 24,
        [FromQuery] bool watching = false,
        // Marketplace A5. A seller's own listings, by username — this is what makes `/u/[username]`
        // a seller page without minting a second identity surface at `/seller/[id]`.
        [FromQuery] string? seller = null)
    {
        var order = sort?.Trim().ToLowerInvariant() switch
        {
            "new" or "newest"    => AuctionBoardService.AuctionSort.Newest,
            "price" or "price_low" => AuctionBoardService.AuctionSort.PriceLow,
            "price_high"         => AuctionBoardService.AuctionSort.PriceHigh,
            _                    => AuctionBoardService.AuctionSort.EndingSoon,
        };
        // `watching` is only meaningful for somebody with a session; for a stranger it is silently
        // ignored rather than refused, because it is a filter and not a permission.
        return RawJson.Ok(await board.ListJsonAsync(
            User.UserId(), category, q, order, page, pageSize,
            watching && User.UserId() is not null, seller, ct));
    }

    /// <summary>
    /// The board, the bid history and — when there is a session — this caller's own position in it.
    ///
    /// <para>Anonymous, and this is the endpoint the public page polls. What each viewer may see is
    /// decided in <see cref="AuctionBoardService"/>, not here: a controller that trimmed fields would
    /// be a second place for "may this person see the reserve" to be answered.</para>
    ///
    /// <para>404 covers all three of "no such auction", "still a draft" and "the surface is dark". They
    /// are one answer on purpose — distinguishing them would turn this into an oracle for which ids
    /// exist.</para>
    /// </summary>
    [HttpGet("{id:guid}")]
    [AllowAnonymous]
    public async Task<IActionResult> Board(Guid id, CancellationToken ct)
        => await board.GetJsonAsync(id, User.UserId(), ct) is { } json
            ? RawJson.Ok(json)
            : throw new NotFoundException();

    /// <summary>
    /// What a bidder sends. <c>max_sun</c> is an AUTHORISATION, not the board price.
    ///
    /// <para><b>🩸🩸 A6: EVERY <c>[FromBody]</c> PARAMETER ON THIS CONTROLLER IS NULLABLE, AND THAT IS
    /// THE SURFACE SWITCH TALKING.</b> A5 found this leak and fixed one half of it — it made
    /// <c>AskRequest.Body</c> nullable so a malformed value could not be told apart from a
    /// well-formed one. But a nullable PROPERTY does not make the PARAMETER optional: with no body at
    /// all, model binding still answered <c>"The body field is required."</c> as a <b>400 — before a
    /// line of the action ran, and so before the switch was ever consulted.</b> A6's own deploy probe
    /// caught it by sending an empty body to six routes and a control to three: <c>bid</c>,
    /// <c>second-chance</c>, <c>questions</c>, <c>answer</c>, <c>saved-searches</c> and the listing
    /// route all answered 400 while <c>buy-now</c>, <c>retract</c> and <c>dismiss</c> — which take no
    /// body — correctly answered 404. **A dark route that answers 400 to one probe and 404 to another
    /// is not dark.**</para>
    ///
    /// <para>🎯 Nullable here means binding ALWAYS succeeds, the switch ALWAYS decides, and dark is one
    /// answer for everybody. The service then refuses a missing field with a sentence a human can act
    /// on — which is a better 400 than the framework's anyway, and it arrives only once the surface is
    /// open.</para>
    /// </summary>
    public sealed record BidRequest(long MaxSun);

    /// <summary>
    /// Place or raise a bid.
    ///
    /// <para>🩸 The body carries the bidder's authorised MAXIMUM — the ceiling the platform may be
    /// asked to capture — and that is what gets held, not the price the board will show. The UI is
    /// written to say so in words, because a bidder who thinks they are reserving the visible number
    /// and finds their whole ceiling held is the single most likely support ticket this phase can
    /// create.</para>
    ///
    /// <para>The answer is always 200 with an <c>outcome</c> token, including for the refusals —
    /// <c>too_low:&lt;min&gt;</c>, <c>insufficient</c>, <c>own_auction</c>, <c>auction_ended</c>,
    /// <c>outbid_by_proxy</c>. These are DECISIONS the engine returned after doing real work (an
    /// outbid-by-proxy raises the board and writes a bid row), not errors, and P1b's scar is exactly
    /// this: signalling a decision by throwing would roll back the writes that decision consists of.
    /// The HTTP error codes stay for the things that genuinely are errors — no session, no such
    /// auction, no wallet.</para>
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionBid)]
    [HttpPost("{id:guid}/bid")]
    [AllowAnonymous]
    public async Task<IActionResult> Bid(Guid id, [FromBody] BidRequest? body, CancellationToken ct)
    {
        // 🩸 `[AllowAnonymous]` + a NULLABLE caller, on a route that plainly requires an account.
        // The FallbackPolicy runs in middleware, ahead of every line here, so left in charge it would
        // answer a dark route by SESSION (401 anonymous / 404 authenticated) instead of by SWITCH.
        // `BidAsync` asks the switch first and the session second, so dark is one answer for everyone
        // and 401 means what it should: the surface is open and you are not signed in.
        // 0 when there was no body. `BidAsync` asks the switch BEFORE it looks at the amount, so a
        // dark route still answers 404 and an open one answers "A bid has to be an amount."
        var r = await auctions.BidAsync(id, User.UserId(), body?.MaxSun ?? 0, ct);
        return Ok(new
        {
            outcome = r.Outcome,
            bid_id = r.BidId,
            // What the board shows now. On `outbid_by_proxy` this is the price the incumbent's standing
            // maximum pushed it to — the bidder lost, and the number still moved.
            bid_sun = r.BidSun,
            available_sun = r.AvailableSun,
        });
    }

    /// <summary>
    /// What this caller may authorise here, right now — their spendable balance, in this auction's own
    /// network and sun domain.
    ///
    /// <para>Its own route rather than a field on the board, because it reads the chain over HTTP and
    /// the board is polled by every spectator on the page. The bid box asks when it opens and after a
    /// bid lands; nothing asks it on a timer.</para>
    ///
    /// <para>Answering this to the caller about their OWN wallet reveals nothing they cannot already
    /// read on their dashboard — which is what settles the handoff's second open question in favour of
    /// pre-empting the refusal rather than letting <c>claim_auction_bid</c> deliver it after they have
    /// committed to a number.</para>
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionQuote)]
    [HttpGet("{id:guid}/affordability")]
    [AllowAnonymous]
    public async Task<IActionResult> Affordability(Guid id, CancellationToken ct)
    {
        var a = await auctions.AffordabilityAsync(id, User.UserId(), ct);
        return Ok(new
        {
            available_sun = a.AvailableSun,
            hold_sun = a.HoldSun,
            fee_buffer_sun = a.FeeBufferSun,
            network = a.Network,
        });
    }

    /// <summary>
    /// Withdraw a live bid, and hand the board back to the next standing bidder.
    ///
    /// <para>Refused inside the anti-snipe window (<c>too_late_to_retract</c>) — otherwise a bidder runs
    /// the price up, pulls out in the last seconds and leaves the item to a partner at the underbid.
    /// The window is <c>retract_bid</c>'s decision; this route only carries the token back.</para>
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpPost("{id:guid}/retract")]
    [AllowAnonymous]
    public async Task<IActionResult> Retract(Guid id, CancellationToken ct)
        => Ok(new { outcome = await auctions.RetractForUserAsync(id, User.UserId(), ct) });

    /* ═══════════════════════════ A4 ═══════════════════════════ */

    /// <summary>Whether the underbidder is taking the item. Sent by the second-chance panel.</summary>
    public sealed record SecondChanceRequest(bool Accept);

    /// <summary>
    /// Answer a second-chance offer — the item, after the auction's winner could not pay.
    /// Marketplace A4.
    ///
    /// <para><b>Accepting SPENDS money.</b> The caller's coin was never reserved (A1 holds only the top
    /// bidder's), so accepting re-reads their chain balance and takes a fresh hold before the auction
    /// is re-pointed at them. A refusal comes back as a token — <c>insufficient</c> with the figure
    /// they actually have, <c>offer_expired</c>, <c>no_offer</c> — and not as an HTTP error, because
    /// every one of those is an ANSWER rather than a fault, and rule 9 of this initiative is that a
    /// decision is returned rather than raised.</para>
    ///
    /// <para>🩸 <c>insufficient</c> deliberately leaves the offer STANDING. Their wallet may be funded
    /// ten minutes from now and the offer runs until its deadline; consuming it because somebody
    /// looked at it while short would take the item away for the crime of checking.</para>
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpPost("{id:guid}/second-chance")]
    [AllowAnonymous]
    public async Task<IActionResult> SecondChance(Guid id, [FromBody] SecondChanceRequest? body, CancellationToken ct)
    {
        // 🩸 `bool?`, not `?? false`. A missing body must NOT quietly read as "no, I decline" — that
        // would let a dropped request throw away somebody's claim on an item. The service refuses a
        // null answer with a 400, AFTER the switch has decided.
        var r = await auctions.RespondToSecondChanceAsync(id, User.UserId(), body?.Accept, ct);
        return Ok(new { outcome = r.Outcome, amount_sun = r.AmountSun, available_sun = r.AvailableSun });
    }

    /* ═══════════════════════════ A5 ═══════════════════════════ */

    /// <summary>
    /// Buy the item outright, ending the auction now. Marketplace A5.
    ///
    /// <para><b>🩸 There is no body, and that is deliberate.</b> The price is the seller's, on the
    /// auction row — a client that sent an amount would be a client that could send a different one,
    /// and the whole point of a Buy-It-Now is that the price is not negotiable. The confirmation the
    /// buyer sees comes from the board they were already reading.</para>
    ///
    /// <para><b>It is a CAPTURE, not a bid.</b> <c>auction_buy_now()</c> takes a hold, marks a bid
    /// <c>won</c>, sets <c>settling</c> and stops; A4's settlement sweeper collects on the next tick.
    /// Routing this through the bid route would have created a second way to close an auction.</para>
    ///
    /// <para>Every refusal comes back as a 200 with a token — <c>buy_now_closed</c> (somebody has
    /// bid, so the option is gone), <c>board_moved:&lt;bid&gt;</c>, <c>insufficient</c>,
    /// <c>no_buy_now</c>, <c>own_auction</c>, <c>auction_ended</c>,
    /// <c>below_settlement_floor:&lt;floor&gt;</c>. Rule 9: these are decisions the engine returned
    /// after doing real work, not faults.</para>
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpPost("{id:guid}/buy-now")]
    [AllowAnonymous]
    public async Task<IActionResult> BuyNow(Guid id, CancellationToken ct)
    {
        var r = await auctions.BuyNowAsync(id, User.UserId(), ct);
        return Ok(new { outcome = r.Outcome, amount_sun = r.AmountSun, available_sun = r.AvailableSun });
    }

    /// <summary>
    /// What somebody asks about a listing. Plain text; the API moderates it.
    ///
    /// <para>🩸 <b>NULLABLE, and that is the surface switch talking.</b> A required non-nullable
    /// string makes MODEL BINDING refuse an empty body with a 400 — and model binding runs before any
    /// line of the action, so a dark route would answer 400 to a malformed probe and 404 to a
    /// well-formed one. That is the switch leaking through the shape of a DTO. Nullable here means
    /// binding always succeeds, the switch always decides, and dark is one answer for everybody; the
    /// service then refuses an empty question with a sentence a human can act on, which is a better
    /// 400 than the framework's anyway. Caught by a deploy probe whose control was an A4 route.</para>
    /// </summary>
    public sealed record AskRequest(string? Body);

    /// <summary>
    /// Ask the seller a question. Marketplace A5.
    ///
    /// <para><b>🩸 The question is PRIVATE until the seller answers it</b>, and the asker is never
    /// named to anybody but an operator. A2 made bidders permanently anonymous so that naming losers
    /// beside what they were willing to pay could not publish somebody's budget; a Q&amp;A that showed a
    /// username on a page that also lists bids would let a reader align the two lists and undo it.</para>
    ///
    /// <para>Moderated with the platform's existing comment rules before it reaches the database — the
    /// same <c>platform_settings.comment_moderation</c> row the admin panel edits. A rejection is a
    /// 400 carrying the same sentence the lottery comment path uses.</para>
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpPost("{id:guid}/questions")]
    [AllowAnonymous]
    public async Task<IActionResult> Ask(Guid id, [FromBody] AskRequest? body, CancellationToken ct)
    {
        var r = await auctions.AskQuestionAsync(id, User.UserId(), body?.Body ?? "", ct);
        return Ok(new { outcome = r.Outcome, question_id = r.QuestionId });
    }

    /// <summary>
    /// The seller's answer. Moderated exactly as the question is — it is public text too.
    /// Nullable for <see cref="AskRequest"/>'s reason: the switch decides, not model binding.
    /// </summary>
    public sealed record AnswerRequest(string? Body);

    /// <summary>
    /// Answer a question, which is what PUBLISHES the question and the answer as a pair.
    /// Marketplace A5. Refused as a token (<c>not_the_seller</c>, <c>already_resolved:…</c>) rather
    /// than an HTTP error, because both are answers rather than faults.
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpPost("questions/{questionId:guid}/answer")]
    [AllowAnonymous]
    public async Task<IActionResult> Answer(Guid questionId, [FromBody] AnswerRequest? body, CancellationToken ct)
        => Ok(new { outcome = await auctions.AnswerQuestionAsync(questionId, User.UserId(), body?.Body ?? "", ct) });

    /// <summary>Decline to answer. It stays private for ever, and the asker is not told. Marketplace A5.</summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpPost("questions/{questionId:guid}/dismiss")]
    [AllowAnonymous]
    public async Task<IActionResult> Dismiss(Guid questionId, CancellationToken ct)
        => Ok(new { outcome = await auctions.DismissQuestionAsync(questionId, User.UserId(), ct) });

    /// <summary>
    /// What a member saves. The query as PARTS — a stored URL would break with the route.
    /// <c>Label</c> is nullable for <see cref="AskRequest"/>'s reason: the switch decides, not model
    /// binding.
    /// </summary>
    public sealed record SaveSearchRequest(string? Label, string? Q, string? Category, string? Sort);

    /// <summary>This member's saved searches. Marketplace A5.</summary>
    [HttpGet("saved-searches")]
    [AllowAnonymous]
    public async Task<IActionResult> SavedSearches(CancellationToken ct)
        => Ok(new
        {
            items = (await auctions.ListSavedSearchesAsync(User.UserId(), ct)).Select(s => new
            {
                id = s.Id, label = s.Label, q = s.Q, category = s.CategorySlug,
                sort = s.Sort, created_at = s.CreatedAt,
            }),
        });

    /// <summary>
    /// Save a search. Marketplace A5.
    ///
    /// <para>Idempotent by the QUERY: saving the same list twice renames the existing row rather than
    /// growing a second identical one. It notifies nobody — a saved search here is a bookmark, and
    /// "email me when something matches" is a sweeper, a digest and a delivery preference, which is
    /// its own phase rather than a field.</para>
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpPost("saved-searches")]
    [AllowAnonymous]
    public async Task<IActionResult> SaveSearch([FromBody] SaveSearchRequest? body, CancellationToken ct)
        => Ok(new
        {
            id = await auctions.SaveSearchAsync(
                User.UserId(), body?.Label ?? "", body?.Q, body?.Category, body?.Sort, ct),
        });

    /// <summary>Forget one. Scoped to its owner, so somebody else's id deletes nothing. Marketplace A5.</summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpDelete("saved-searches/{searchId:guid}")]
    [AllowAnonymous]
    public async Task<IActionResult> DeleteSavedSearch(Guid searchId, CancellationToken ct)
    {
        await auctions.DeleteSavedSearchAsync(searchId, User.UserId(), ct);
        return Ok(new { deleted = true });
    }

    /* ═══════════════════════════ A3 ═══════════════════════════ */

    /// <summary>What a seller posts to open an auction. Amounts in sun; the item already exists.</summary>
    public sealed record CreateRequest(
        Guid ProductId, long StartPriceSun, long? ReservePriceSun, long BidIncrementSun,
        int DurationHours, DateTimeOffset? StartsAt,
        /// <summary>Marketplace A5. NULL = no instant purchase — the default, and the norm.</summary>
        long? BuyNowPriceSun = null);

    /// <summary>
    /// List an auction over a product the caller already created. Marketplace A3.
    ///
    /// <para>The product comes first, through M2's <c>/api/products</c> — this puts terms on an
    /// existing draft. Creator-gated, exactly as hosting a lottery is: the platform's answer to "who
    /// may offer goods to strangers for money" is already "a verified creator", and a second answer
    /// here would be a second answer to one question.</para>
    /// </summary>
    [EnableRateLimiting(RateLimitPolicies.AuctionWrite)]
    [HttpPost]
    [AllowAnonymous]
    public async Task<IActionResult> Create([FromBody] CreateRequest? body, CancellationToken ct)
    {
        // An empty body becomes an all-zero input, which `CreateAsync` refuses on its own terms
        // (no such product, a start price below the floor) — after the switch and the creator gate.
        var id = await auctions.CreateAsync(User.UserId(), User.Role(), new AuctionService.CreateAuctionInput(
            body?.ProductId ?? Guid.Empty, body?.StartPriceSun ?? 0, body?.ReservePriceSun,
            body?.BidIncrementSun ?? 0, body?.DurationHours ?? 0, body?.StartsAt,
            body?.BuyNowPriceSun), ct);
        return RawJson.Created($$"""{"id":"{{id}}"}""");
    }

    /// <summary>
    /// Watch or unwatch. Marketplace A3.
    ///
    /// <para>Idempotent in both directions — pressing it twice on a flaky connection is not an error
    /// and does not produce two rows. Returns the new count so the button can settle on the server's
    /// number rather than on one the client incremented for itself.</para>
    ///
    /// <para>⚠️ <b>Left on the global bucket on purpose (A6).</b> Watching is a per-card toggle on a
    /// grid, so somebody working down a page of listings legitimately presses it a dozen times in a
    /// minute — the <c>auction-write</c> bucket is sized for acts a person performs once, and would
    /// turn ordinary browsing into a 429. It writes one row, holds no lock and calls nothing.</para>
    /// </summary>
    [HttpPost("{id:guid}/watch")]
    [AllowAnonymous]
    public async Task<IActionResult> Watch(Guid id, CancellationToken ct)
        => Ok(new { watching = true, watch_count = await auctions.WatchAsync(id, User.UserId(), true, ct) });

    /// <summary>Stop watching. See <see cref="Watch"/>.</summary>
    [HttpDelete("{id:guid}/watch")]
    [AllowAnonymous]
    public async Task<IActionResult> Unwatch(Guid id, CancellationToken ct)
        => Ok(new { watching = false, watch_count = await auctions.WatchAsync(id, User.UserId(), false, ct) });
}
