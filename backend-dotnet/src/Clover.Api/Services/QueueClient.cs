using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Enqueue-only client for the Supabase pgmq <c>onchain_ops</c> queue (via the <c>queue_send</c>
/// wrapper RPC) — the ASP.NET counterpart to the NestJS <c>QueueService.enqueue</c>. Only the produce
/// side is ported here; the consume loop + job handlers are the worker's job (deferred to the LAST
/// batch). Until then the still-running NestJS worker drains the shared queue, so a job enqueued here
/// must match the NestJS job envelope byte-for-byte (a discriminating <c>type</c> + payload fields).
/// </summary>
public sealed class QueueClient(Db db)
{
    private const string Queue = "onchain_ops";

    // Serialize the job with property names verbatim (no camelCase policy) so snake_case payload keys
    // like subscription_id / user_wallet_address reach pgmq exactly as the NestJS worker expects.
    private static readonly JsonSerializerOptions JobJson = new();

    /// <summary>Enqueue an on-chain job; returns the pgmq message id. Throws on failure (caller compensates).</summary>
    public async Task<long> EnqueueAsync(object job, int delaySeconds = 0, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var msg = JsonSerializer.Serialize(job, JobJson);
        return await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            "select queue_send(@queue, @msg::jsonb, @delay)",
            new { queue = Queue, msg, delay = delaySeconds }, cancellationToken: ct));
    }
}
