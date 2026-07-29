using System.Text;
using System.Text.Json;
using Clover.Api.Games;
using Xunit;

namespace Clover.ContractTests;

/// <summary>
/// The hub's credential swap:
///   dotnet test --filter "FullyQualifiedName~HubTicketStoreTests"
///
/// <para><b>Written after a live failure, and the first test is that failure.</b> The ticket used to
/// have a flat two-minute lifetime. Redemption happens on EVERY request to the hub path, and on any
/// transport but WebSocket SignalR presents its token on every send — so every connection started
/// 401-ing at exactly the two-minute mark, died, reconnected and did it again for the whole match.
/// Ramin lost a real game to it on 2026-07-29.</para>
///
/// <para>The fix is a SLIDING window, and what has to be tested is both halves of it: a connection
/// being used must never expire, and one nobody is using must — otherwise the fix is just a longer
/// leak. The third half, the one that is easy to lose later, is that sliding can never carry a ticket
/// past the expiry of the JWT it stands for.</para>
/// </summary>
public class HubTicketStoreTests
{
    private static readonly DateTimeOffset T0 = new(2026, 7, 29, 12, 0, 0, TimeSpan.Zero);

    /// <summary>A structurally real JWT — header.payload.signature — carrying only an `exp`.</summary>
    private static string JwtExpiring(DateTimeOffset at)
    {
        static string Seg(object o) => Convert
            .ToBase64String(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(o)))
            .TrimEnd('=').Replace('+', '-').Replace('/', '_');

        return $"{Seg(new { alg = "ES256", typ = "JWT" })}.{Seg(new { exp = at.ToUnixTimeSeconds() })}.sig";
    }

    /* ═══════════════════ the regression: a match outlives two minutes ═══════════════════ */

    [Fact]
    public void A_ticket_in_continuous_use_survives_far_past_the_idle_window()
    {
        // The shape of a real match: a message every few seconds for a quarter of an hour. Under the old
        // flat lifetime this stopped resolving at exactly 120s, which is what took the game away.
        var store = new HubTicketStore();
        var (ticket, _) = store.Issue(JwtExpiring(T0.AddHours(1)), T0);

        for (var second = 5; second <= 15 * 60; second += 5)
        {
            var jwt = store.Redeem(ticket, T0.AddSeconds(second));
            Assert.True(jwt is not null, $"the ticket stopped resolving {second}s in — a match cannot survive that");
        }
    }

    [Fact]
    public void The_two_minute_cliff_that_broke_a_live_match_is_gone()
    {
        var store = new HubTicketStore();
        var (ticket, _) = store.Issue(JwtExpiring(T0.AddHours(1)), T0);

        // Walked forward the way a connection actually is — in use throughout — and checked at 120, 123
        // and 128 specifically, because those are the three points at which nginx recorded the first 401
        // of a dead connection during the real match.
        foreach (var second in new[] { 30, 60, 90, 119, 120, 123, 128, 150, 200, 260, 300 })
            Assert.NotNull(store.Redeem(ticket, T0.AddSeconds(second)));
    }

    [Fact]
    public void A_gap_longer_than_the_idle_window_still_ends_it()
    {
        // The other half, and it must stay true: sliding is not immortality. Four hundred idle seconds
        // is not a connection that is being played, and the ticket does not survive it.
        var store = new HubTicketStore();
        var (ticket, _) = store.Issue(JwtExpiring(T0.AddHours(1)), T0);

        Assert.NotNull(store.Redeem(ticket, T0.AddSeconds(100)));
        Assert.Null(store.Redeem(ticket, T0.AddSeconds(500)));
    }

    /* ═══════════════════ and the half that keeps it a short-lived secret ═══════════════════ */

    [Fact]
    public void A_ticket_nobody_uses_still_dies_in_the_idle_window()
    {
        // The whole reason the lifetime is short: this value rides in the query string, so a leaked one
        // must be worthless quickly. A leaked ticket is by definition one nobody is using.
        var store = new HubTicketStore();
        var (ticket, expiresIn) = store.Issue(JwtExpiring(T0.AddHours(1)), T0);

        Assert.Equal(120, expiresIn);
        Assert.NotNull(store.Redeem(ticket, T0.AddSeconds(119)));

        var idle = new HubTicketStore();
        var (cold, _) = idle.Issue(JwtExpiring(T0.AddHours(1)), T0);
        Assert.Null(idle.Redeem(cold, T0.AddSeconds(121)));
    }

    [Fact]
    public void Sliding_can_never_carry_a_ticket_past_the_token_it_stands_for()
    {
        // The invariant the whole design rests on. The bearer pipeline would refuse the expired JWT
        // anyway, but a ticket that outlived its token would be a lie even if nothing acted on it.
        var store = new HubTicketStore();
        var (ticket, _) = store.Issue(JwtExpiring(T0.AddSeconds(300)), T0);

        // Used continuously the whole way — so the idle window is never what stops it.
        foreach (var second in new[] { 60, 120, 180, 240, 290, 299 })
            Assert.NotNull(store.Redeem(ticket, T0.AddSeconds(second)));

        // And it stops anyway, at the token's own expiry, mid-use.
        Assert.Null(store.Redeem(ticket, T0.AddSeconds(301)));
    }

    [Fact]
    public void A_token_with_no_readable_expiry_still_gets_a_ceiling()
    {
        // Never trusted indefinitely just because it could not be parsed. Kept in continuous use so the
        // idle window is not what ends it — the CAP is.
        var store = new HubTicketStore();
        var (ticket, _) = store.Issue("not-a-jwt-at-all", T0);

        for (var minute = 1; minute <= 119; minute++)
            Assert.NotNull(store.Redeem(ticket, T0.AddMinutes(minute)));

        Assert.Null(store.Redeem(ticket, T0.AddMinutes(121)));
    }

    /* ═══════════════════ the ordinary contract ═══════════════════ */

    [Fact]
    public void A_ticket_returns_the_token_it_was_issued_for_and_nothing_else()
    {
        var store = new HubTicketStore();
        var jwt = JwtExpiring(T0.AddHours(1));
        var (ticket, _) = store.Issue(jwt, T0);

        Assert.Equal(jwt, store.Redeem(ticket, T0.AddSeconds(1)));
        Assert.Null(store.Redeem("some-other-ticket", T0.AddSeconds(1)));
        Assert.Null(store.Redeem(null, T0.AddSeconds(1)));
        Assert.Null(store.Redeem("", T0.AddSeconds(1)));
    }

    [Fact]
    public void Two_tickets_never_collide()
    {
        var store = new HubTicketStore();
        var a = store.Issue(JwtExpiring(T0.AddHours(1)), T0).Ticket;
        var b = store.Issue(JwtExpiring(T0.AddHours(1)), T0).Ticket;
        Assert.NotEqual(a, b);
    }

    [Fact]
    public void A_ticket_stays_redeemable_more_than_once()
    {
        // SignalR presents it at negotiate and again on the transport, and again on every send when the
        // transport is long polling. Single-use would turn an ordinary connection into a failed one.
        var store = new HubTicketStore();
        var (ticket, _) = store.Issue(JwtExpiring(T0.AddHours(1)), T0);

        Assert.NotNull(store.Redeem(ticket, T0.AddSeconds(1)));
        Assert.NotNull(store.Redeem(ticket, T0.AddSeconds(2)));
        Assert.NotNull(store.Redeem(ticket, T0.AddSeconds(3)));
    }
}
