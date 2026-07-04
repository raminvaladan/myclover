namespace Clover.Api.Services;

/// <summary>
/// Process-wide in-flight guard for draws — the C# stand-in for the NestJS <c>DrawService.drawing</c>
/// Set (NestJS providers are singletons; a scoped C# <see cref="DrawService"/> can't hold shared state,
/// so the guard lives here as a SINGLETON). Blocks a concurrent/duplicate draw of the same lottery in
/// this process (a duplicate queue job, or a visibility-timeout re-read of a long draw). Durable
/// cross-restart safety still comes from the DB (<c>claim_lottery_for_draw</c> + the payout markers).
/// </summary>
public sealed class DrawLock
{
    private readonly HashSet<string> _drawing = [];
    private readonly Lock _gate = new();

    /// <summary>Try to claim the in-process lock for a lottery; false if a draw is already running here.</summary>
    public bool TryAcquire(string lotteryId)
    {
        lock (_gate) return _drawing.Add(lotteryId);
    }

    /// <summary>Release the in-process lock (always call from a finally).</summary>
    public void Release(string lotteryId)
    {
        lock (_gate) _drawing.Remove(lotteryId);
    }
}
