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
    /// Long enough to cover negotiate → connect → an immediate automatic reconnect, short enough that a
    /// leaked log line is worthless by the time anyone reads it. Reconnects mint a fresh ticket.
    /// </summary>
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(2);

    /// <summary>
    /// A ceiling on the store's own memory. A credential cache that grows without bound is a denial of
    /// service wearing a lanyard — the same lesson the webapp's rate limiter records at length.
    /// </summary>
    private const int MaxTickets = 20_000;

    private readonly ConcurrentDictionary<string, Entry> _tickets = new(StringComparer.Ordinal);

    private sealed record Entry(string Jwt, DateTimeOffset ExpiresAt);

    /// <summary>Mint a ticket for an already-authenticated caller's token.</summary>
    public (string Ticket, int ExpiresInSeconds) Issue(string jwt, DateTimeOffset now)
    {
        Prune(now);

        // Under the cap, refuse rather than evict. Evicting somebody else's live ticket to make room
        // would let a flood of connection attempts knock real players off the board.
        if (_tickets.Count >= MaxTickets)
            throw new InvalidOperationException("Too many active game connections; try again shortly.");

        var ticket = Base64Url(RandomNumberGenerator.GetBytes(32));
        _tickets[ticket] = new Entry(jwt, now + Lifetime);
        return (ticket, (int)Lifetime.TotalSeconds);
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
        if (entry.ExpiresAt <= now)
        {
            _tickets.TryRemove(ticket, out _);
            return null;
        }
        return entry.Jwt;
    }

    private void Prune(DateTimeOffset now)
    {
        foreach (var (ticket, entry) in _tickets)
            if (entry.ExpiresAt <= now) _tickets.TryRemove(ticket, out _);
    }

    /// <summary>Base64url without padding — safe in a query string with no escaping.</summary>
    private static string Base64Url(byte[] bytes)
        => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
