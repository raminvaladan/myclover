using System.Collections.Concurrent;
using System.Security.Cryptography;

namespace Clover.Api.Games;

/// <summary>
/// Short-lived, hub-only stand-ins for the caller's access token. Games Phase 3.
///
/// <para><b>The problem this exists to solve.</b> A browser cannot set an <c>Authorization</c> header on
/// a WebSocket handshake — the API simply has no such argument — so every SignalR client in the world
/// puts the token in the query string instead. On this box that string lands in
/// <c>/var/log/nginx/access.log</c>, because the default <c>combined</c> format logs <c>$request</c>,
/// query included. Doing the usual thing would therefore write a one-hour, full-account Supabase JWT
/// into a plaintext file on every connection — for a free game, and for reasons that have nothing to do
/// with games. That is a whole-account credential leaked by a feature that needed a per-match one.</para>
///
/// <para><b>What goes in the URL instead.</b> A random 32-byte token that means nothing anywhere else:
/// it is swapped back for the real JWT only on the hub path (see
/// <c>SupabaseAuthExtensions.AddSupabaseJwtAuth</c>), it expires in minutes rather than an hour, and it
/// dies with the process. The JWT itself never leaves the <c>Authorization</c> header, where nginx does
/// not log it.</para>
///
/// <para><b>The JWT is stored, not the identity.</b> Keeping the token and handing it back to the normal
/// bearer pipeline means signature, issuer, audience and — the one that matters — EXPIRY are still
/// checked at the moment of connection. Caching a resolved <c>ClaimsPrincipal</c> instead would have
/// quietly invented a way to hold a session open past the end of its token.</para>
/// </summary>
public sealed class HubTicketStore
{
    /// <summary>
    /// How long a ticket survives WITHOUT being used. It slides forward on every redemption, so this is
    /// an idle timeout rather than a total lifetime.
    ///
    /// <para>🩸 It used to be a flat total lifetime, and that was a live bug — read this before
    /// shortening it again. The redemption in <c>SupabaseAuthExtensions</c> runs on EVERY request to the
    /// hub path, and on any transport other than WebSocket (this deployment falls back to long polling)
    /// SignalR presents its token on every single send. So a flat two-minute ticket meant every
    /// connection began failing at exactly the two-minute mark, died, reconnected, and did it again —
    /// all match. Ramin hit it in a real game on 2026-07-29: nginx recorded the first 401 at 120, 123
    /// and 128 seconds after each connection opened, 42 of them across six connection ids, and the match
    /// ended on a clock he could not reach.</para>
    ///
    /// <para>Sliding keeps what the short life was FOR — a ticket that leaks is worthless within minutes
    /// because a leaked ticket is, by definition, one nobody is using — while an actively played
    /// connection never trips over it.</para>
    /// </summary>
    private static readonly TimeSpan IdleLifetime = TimeSpan.FromMinutes(2);

    /// <summary>
    /// The ceiling when a token's own expiry cannot be read. Never used as an extension: the hard limit
    /// is always the JWT's <c>exp</c> when there is one.
    /// </summary>
    private static readonly TimeSpan MaxLifetime = TimeSpan.FromHours(2);

    /// <summary>
    /// A ceiling on the store's own memory. A credential cache that grows without bound is a denial of
    /// service wearing a lanyard — the same lesson the webapp's rate limiter records at length.
    /// </summary>
    private const int MaxTickets = 20_000;

    private readonly ConcurrentDictionary<string, Entry> _tickets = new(StringComparer.Ordinal);

    /// <param name="ExpiresAt">The sliding deadline — pushed forward on every redemption.</param>
    /// <param name="NotAfter">
    /// The wall the sliding deadline can never pass: the expiry of the JWT this ticket stands for. It is
    /// what keeps the invariant that mattered all along — <b>a ticket can never outlive the token it is a
    /// stand-in for</b>. Sliding buys a live connection time; it cannot buy it a session.
    /// </param>
    private sealed record Entry(string Jwt, DateTimeOffset ExpiresAt, DateTimeOffset NotAfter);

    /// <summary>Mint a ticket for an already-authenticated caller's token.</summary>
    public (string Ticket, int ExpiresInSeconds) Issue(string jwt, DateTimeOffset now)
    {
        Prune(now);

        // Under the cap, refuse rather than evict. Evicting somebody else's live ticket to make room
        // would let a flood of connection attempts knock real players off the board.
        if (_tickets.Count >= MaxTickets)
            throw new InvalidOperationException("Too many active game connections; try again shortly.");

        var notAfter = ExpiryOf(jwt) ?? now + MaxLifetime;
        var ticket = Base64Url(RandomNumberGenerator.GetBytes(32));
        _tickets[ticket] = new Entry(jwt, Earliest(now + IdleLifetime, notAfter), notAfter);
        return (ticket, (int)IdleLifetime.TotalSeconds);
    }

    /// <summary>
    /// Swap a ticket back for the token it stands for, or null if it is unknown or expired.
    ///
    /// <para>Deliberately NOT single-use. SignalR presents its token more than once per connection
    /// (negotiate, then the transport), and burning the ticket on the first of those turns an ordinary
    /// connection into a failed one. The protection here is the short life and the single endpoint, not
    /// a use count — and a use count that has to be relaxed to work is not protection anyway.</para>
    /// </summary>
    public string? Redeem(string? ticket, DateTimeOffset now)
    {
        if (string.IsNullOrEmpty(ticket) || !_tickets.TryGetValue(ticket, out var entry)) return null;
        if (entry.ExpiresAt <= now || entry.NotAfter <= now)
        {
            _tickets.TryRemove(ticket, out _);
            return null;
        }

        // Slide. A connection that is being played keeps its ticket alive; one nobody is using does not.
        // Bounded by NotAfter, so this can never extend past the JWT — the bearer pipeline would refuse
        // it anyway, and a ticket outliving its token would be a lie even if nothing acted on it.
        var extended = Earliest(now + IdleLifetime, entry.NotAfter);
        if (extended > entry.ExpiresAt) _tickets[ticket] = entry with { ExpiresAt = extended };

        return entry.Jwt;
    }

    private void Prune(DateTimeOffset now)
    {
        foreach (var (ticket, entry) in _tickets)
            if (entry.ExpiresAt <= now || entry.NotAfter <= now) _tickets.TryRemove(ticket, out _);
    }

    private static DateTimeOffset Earliest(DateTimeOffset a, DateTimeOffset b) => a < b ? a : b;

    /// <summary>
    /// The <c>exp</c> of a JWT, read without validating it — the caller was already authenticated by the
    /// ordinary bearer pipeline before this token reached us, and every redemption hands it straight back
    /// to that same pipeline, which checks the signature and the expiry again for real.
    ///
    /// <para>Parsed by hand rather than with a token handler because this type deliberately knows nothing
    /// about token types (see the class remarks), and because a malformed string here must be a
    /// <c>null</c> — falling back to <see cref="MaxLifetime"/> — rather than an exception on a path that
    /// authenticates every message of every live match.</para>
    /// </summary>
    private static DateTimeOffset? ExpiryOf(string jwt)
    {
        try
        {
            var parts = jwt.Split('.');
            if (parts.Length < 2) return null;

            var payload = parts[1].Replace('-', '+').Replace('_', '/');
            var json = Convert.FromBase64String(payload.PadRight((payload.Length + 3) / 4 * 4, '='));

            using var doc = System.Text.Json.JsonDocument.Parse(json);
            return doc.RootElement.TryGetProperty("exp", out var exp) && exp.TryGetInt64(out var seconds)
                ? DateTimeOffset.FromUnixTimeSeconds(seconds)
                : null;
        }
        catch (Exception e) when (e is FormatException or System.Text.Json.JsonException or ArgumentException)
        {
            return null;
        }
    }

    /// <summary>Base64url without padding — safe in a query string with no escaping.</summary>
    private static string Base64Url(byte[] bytes)
        => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
