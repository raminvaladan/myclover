namespace Clover.Api.Services;

/// <summary>
/// One pgmq job handler for a single job <see cref="JobType"/> — the C# equivalent of a NestJS
/// <c>registerHandler(type, fn)</c>. Handlers MUST be idempotent: delivery is at-least-once (a job may
/// be seen again after a crash, or after the visibility timeout lapses on a long job), so a handler must
/// detect prior completion before any irreversible on-chain effect — never move money twice. Resolved
/// per-message inside a fresh DI scope by the worker's queue consumer.
/// </summary>
public interface IJobHandler
{
    /// <summary>The discriminating job <c>type</c> this handler processes (e.g. <c>ticket_payment</c>).</summary>
    string JobType { get; }

    /// <summary>Process one job. Throwing triggers the consumer's retry/backoff; returning removes it.</summary>
    Task HandleAsync(QueueMessage msg, CancellationToken ct);
}

/// <summary>Handles <c>draw_execute</c> — delegates to the (idempotent) <see cref="DrawService"/>.</summary>
public sealed class DrawJobHandler(DrawService draws) : IJobHandler
{
    public string JobType => "draw_execute";

    public async Task HandleAsync(QueueMessage msg, CancellationToken ct)
    {
        var lotteryId = msg.Str("lottery_id");
        if (string.IsNullOrEmpty(lotteryId)) throw new InvalidOperationException("draw_execute job missing lottery_id");
        // enqueueDraw already won the atomic claim before queuing → the worker must not re-claim.
        await draws.ExecuteDrawAsync(lotteryId, alreadyClaimed: true, ct);
    }
}

/// <summary>Handles <c>refund_execute</c> — delegates to the (idempotent) <see cref="RefundService"/>.</summary>
public sealed class RefundJobHandler(RefundService refunds) : IJobHandler
{
    public string JobType => "refund_execute";

    public async Task HandleAsync(QueueMessage msg, CancellationToken ct)
    {
        var lotteryId = msg.Str("lottery_id");
        if (string.IsNullOrEmpty(lotteryId)) throw new InvalidOperationException("refund_execute job missing lottery_id");
        // EnqueueRefundAsync already won the atomic claim before queuing → the worker must not re-claim.
        await refunds.ExecuteRefundAsync(lotteryId, alreadyClaimed: true, ct);
    }
}

/// <summary>Handles <c>healthcheck</c> — a no-op liveness probe (the consumer logs the ✓).</summary>
public sealed class HealthcheckJobHandler : IJobHandler
{
    public string JobType => "healthcheck";
    public Task HandleAsync(QueueMessage msg, CancellationToken ct) => Task.CompletedTask;
}
