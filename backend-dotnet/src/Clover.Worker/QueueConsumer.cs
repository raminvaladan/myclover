using Clover.Api.Services;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker;

/// <summary>
/// Single in-process consumer for the pgmq <c>onchain_ops</c> queue — port of NestJS
/// <c>QueueWorker</c>. Polls every <see cref="PollMs"/> and dispatches up to <see cref="MaxInflight"/>
/// jobs concurrently WITHOUT awaiting them (a slow draw never holds up a fast ticket payment, while
/// the cap still bounds load on the wallet service). Delivery is at-least-once (visibility timeout +
/// crash recovery), so handlers MUST be idempotent; failures retry with exponential backoff up to
/// <see cref="MaxAttempts"/>, then dead-letter to the archive.
/// </summary>
public sealed class QueueConsumer(IServiceScopeFactory scopeFactory, ILogger<QueueConsumer> logger) : BackgroundService
{
    private const int PollMs = 2_000;         // how often to check the queue
    private const int VtSeconds = 90;         // how long a job stays hidden while a worker holds it
    private const int MaxInflight = 4;        // concurrency cap on simultaneous on-chain jobs
    private const int MaxAttempts = 5;        // after this many reads a job is archived as a dead-letter
    private const int ReadRetryMs = 300;      // wait before a single immediate retry of a failed read
    private const int ReadFailEscalate = 5;   // consecutive read failures before a WARN becomes an ERROR

    private int _inFlight;
    private int _consecutiveReadFailures;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        logger.LogInformation("on-chain queue worker started (poll {Poll}ms · vt {Vt}s · max {Max} in-flight)", PollMs, VtSeconds, MaxInflight);
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(PollMs));
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
                await TickAsync(stoppingToken);
        }
        catch (OperationCanceledException) { /* shutting down */ }
    }

    private async Task TickAsync(CancellationToken ct)
    {
        var capacity = MaxInflight - Volatile.Read(ref _inFlight);
        if (capacity <= 0) return;

        IReadOnlyList<QueueMessage> msgs;
        try
        {
            msgs = await ReadWithRetryAsync(capacity, ct);
            _consecutiveReadFailures = 0;
        }
        catch (Exception e)
        {
            OnReadFailure(e);
            return;
        }

        foreach (var msg in msgs)
        {
            Interlocked.Increment(ref _inFlight);
            // fire-and-forget: do NOT await, so fast jobs aren't stuck behind slow ones.
            _ = ProcessAsync(msg, ct).ContinueWith(_ => Interlocked.Decrement(ref _inFlight), TaskScheduler.Default);
        }
    }

    // Read the queue, retrying once after a short delay — an isolated `read failed` against the remote
    // Supabase link is almost always a transient blip the immediate retry clears (keeps logs clean).
    private async Task<IReadOnlyList<QueueMessage>> ReadWithRetryAsync(int qty, CancellationToken ct)
    {
        try { return await ReadOnceAsync(qty, ct); }
        catch
        {
            await Task.Delay(ReadRetryMs, ct);
            return await ReadOnceAsync(qty, ct); // a second failure propagates to TickAsync
        }
    }

    private async Task<IReadOnlyList<QueueMessage>> ReadOnceAsync(int qty, CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var queue = scope.ServiceProvider.GetRequiredService<QueueClient>();
        return await queue.ReadAsync(VtSeconds, qty, ct);
    }

    // A read failure is self-healing: pgmq keeps the messages and the next tick retries, so an isolated
    // failure is a WARN. Only a sustained run (Supabase genuinely unreachable) escalates to ERROR.
    private void OnReadFailure(Exception e)
    {
        _consecutiveReadFailures++;
        var detail = $"queue read failed ({_consecutiveReadFailures}× in a row): {DescribeCause(e)}";
        if (_consecutiveReadFailures >= ReadFailEscalate)
            logger.LogError("{Detail} — Supabase may be unreachable", detail);
        else
            logger.LogWarning("{Detail} — self-healing, retrying next tick", detail);
    }

    // Process one message. Never throws — success removes it, failure retries (backoff) or dead-letters.
    private async Task ProcessAsync(QueueMessage msg, CancellationToken ct)
    {
        try
        {
            await using var scope = scopeFactory.CreateAsyncScope();
            var queue = scope.ServiceProvider.GetRequiredService<QueueClient>();
            var type = msg.Type;
            var handler = type is null ? null : scope.ServiceProvider.GetServices<IJobHandler>().FirstOrDefault(h => h.JobType == type);
            if (handler is null)
            {
                logger.LogWarning("no handler for \"{Type}\" — archiving msg #{MsgId}", type, msg.MsgId);
                await queue.ArchiveAsync(msg.MsgId, ct);
                return;
            }

            try
            {
                await handler.HandleAsync(msg, ct);
                await queue.RemoveAsync(msg.MsgId, ct);
                logger.LogInformation("✓ {Type} (msg #{MsgId})", type, msg.MsgId);
            }
            catch (Exception e)
            {
                if (msg.ReadCt >= MaxAttempts)
                {
                    logger.LogError("✗ {Type} (msg #{MsgId}) failed {Ct}× — dead-lettering: {Message}", type, msg.MsgId, msg.ReadCt, e.Message);
                    await queue.ArchiveAsync(msg.MsgId, ct);
                }
                else
                {
                    var backoff = Math.Min(60, (int)Math.Pow(2, msg.ReadCt)); // 2, 4, 8, 16, 32, 60s
                    logger.LogWarning("retry {Type} (msg #{MsgId}, read {Ct}) in {Backoff}s: {Message}", type, msg.MsgId, msg.ReadCt, backoff, e.Message);
                    await queue.SetVisibilityAsync(msg.MsgId, backoff, ct);
                }
            }
        }
        catch (Exception e)
        {
            // A failure in the dispatch scaffolding itself must never crash the consumer.
            logger.LogError("queue dispatch error for msg #{MsgId}: {Message}", msg.MsgId, e.Message);
        }
    }

    private static string DescribeCause(Exception e)
        => e.InnerException is not null ? $"{e.Message} → {e.InnerException.Message}" : e.Message;
}
