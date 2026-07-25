using System.Collections.Concurrent;

namespace Clover.Api.Games;

/// <summary>
/// Who is actually holding a socket, per match. Games Phase 3.
///
/// <para>Deliberately in memory and nowhere else. Presence is a fact about THIS process's open
/// connections and stops being true the moment it restarts; writing it to a row would produce a
/// database that confidently reports both players connected to a server that is no longer running.
/// The durable facts — the position, the clock, the transcript — are in Postgres, and this is not one
/// of them. It survives a restart the only way it honestly can: everyone reconnects and says so.</para>
///
/// <para><b>One connection per player per match, newest wins.</b> A second tab is the common case, and
/// two live sockets for one seat means the same move can be sent twice and the clock read twice.
/// <see cref="Join"/> hands back the connection it displaced so the caller can close it, which turns
/// "two tabs fighting" into "the old tab is told it was superseded".</para>
/// </summary>
public sealed class MatchPresence
{
    private readonly ConcurrentDictionary<Guid, ConcurrentDictionary<Guid, string>> _byMatch = new();

    /// <summary>
    /// Register a connection for a seat. Returns the connection id this one replaced, or null.
    /// </summary>
    public string? Join(Guid matchId, Guid userId, string connectionId)
    {
        var seats = _byMatch.GetOrAdd(matchId, _ => new ConcurrentDictionary<Guid, string>());
        string? superseded = null;
        seats.AddOrUpdate(userId, connectionId, (_, existing) =>
        {
            if (!string.Equals(existing, connectionId, StringComparison.Ordinal)) superseded = existing;
            return connectionId;
        });
        return superseded;
    }

    /// <summary>
    /// Drop a connection — but only if it is still the current one for that seat.
    ///
    /// <para>The conditional matters more than it looks. A reconnect commonly lands the new socket
    /// BEFORE the old one's disconnect callback runs, so an unconditional remove would delete the live
    /// connection and leave a present player marked absent — and in Phase 6, where absence starts
    /// mattering to the clock, that would forfeit games for people who are sitting right there.</para>
    /// </summary>
    public void Leave(Guid matchId, Guid userId, string connectionId)
    {
        if (!_byMatch.TryGetValue(matchId, out var seats)) return;
        // ICollection<KeyValuePair<,>>.Remove is the atomic compare-and-remove on ConcurrentDictionary.
        ((ICollection<KeyValuePair<Guid, string>>)seats).Remove(new KeyValuePair<Guid, string>(userId, connectionId));
        if (seats.IsEmpty) _byMatch.TryRemove(matchId, out _);
    }

    public bool IsPresent(Guid matchId, Guid? userId)
        => userId is { } id && _byMatch.TryGetValue(matchId, out var seats) && seats.ContainsKey(id);

    /// <summary>
    /// Who is holding a socket for this match right now. Games Phase 7 — the admin live-ops monitor.
    ///
    /// <para>The connection ids are deliberately NOT returned. An operator's question is "is this player
    /// actually here?", and a connection id answers a different one while being the handle you would
    /// need to interfere with someone's session from a read-only screen.</para>
    /// </summary>
    public IReadOnlyList<Guid> PresentIn(Guid matchId)
        => _byMatch.TryGetValue(matchId, out var seats) ? [.. seats.Keys] : [];

    /// <summary>Every match this connection was registered for — what a disconnect needs to clean up.</summary>
    public IReadOnlyList<(Guid MatchId, Guid UserId)> SeatsOf(string connectionId)
        => [.. _byMatch
            .SelectMany(m => m.Value.Select(s => (MatchId: m.Key, UserId: s.Key, Connection: s.Value)))
            .Where(s => string.Equals(s.Connection, connectionId, StringComparison.Ordinal))
            .Select(s => (s.MatchId, s.UserId))];
}
