using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Client for the Supabase pgmq <c>onchain_ops</c> queue via the <c>queue_*</c> wrapper RPCs — the
/// ASP.NET counterpart to the NestJS <c>QueueService</c>. The PRODUCE side (<see cref="EnqueueAsync"/>)
/// is used by the API (subscription / lottery-write); the CONSUME side (read/remove/archive/set-vt) is
/// used by the worker's queue consumer. Job envelopes must match the NestJS shape byte-for-byte so the
/// same queue is drainable by either runtime during the strangler window.
/// </summary>
public sealed class QueueClient(Db db, ILogger<QueueClient> logger)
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

    /// <summary>
    /// Read up to <paramref name="qty"/> messages, hiding each for <paramref name="vtSeconds"/> while it
    /// is processed. THROWS on failure so the consumer's read-retry / escalation logic can react (mirrors
    /// the NestJS <c>read</c> which rejects on error).
    /// </summary>
    public async Task<IReadOnlyList<QueueMessage>> ReadAsync(int vtSeconds, int qty, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var rows = await conn.QueryAsync<(long MsgId, int ReadCt, string Message)>(new CommandDefinition(
            "select msg_id, read_ct, message::text as message from queue_read(@queue, @vt, @qty)",
            new { queue = Queue, vt = vtSeconds, qty }, cancellationToken: ct));

        var list = new List<QueueMessage>();
        foreach (var (msgId, readCt, message) in rows)
            list.Add(new QueueMessage(msgId, readCt, JsonDocument.Parse(message).RootElement.Clone()));
        return list;
    }

    /// <summary>Remove a completed message from the queue. Best-effort — logs on failure, never throws.</summary>
    public Task RemoveAsync(long msgId, CancellationToken ct = default)
        => RunBestEffortAsync("queue_delete", "select queue_delete(@queue, @id)", msgId, ct);

    /// <summary>Move a message to the archive — the dead-letter sink for permanently-failed jobs.</summary>
    public Task ArchiveAsync(long msgId, CancellationToken ct = default)
        => RunBestEffortAsync("queue_archive", "select queue_archive(@queue, @id)", msgId, ct);

    /// <summary>Re-hide a message for <paramref name="offsetSeconds"/> from now (retry backoff).</summary>
    public async Task SetVisibilityAsync(long msgId, int offsetSeconds, CancellationToken ct = default)
    {
        try
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition(
                "select queue_set_vt(@queue, @id, @off)",
                new { queue = Queue, id = msgId, off = offsetSeconds }, cancellationToken: ct));
        }
        catch (Exception e)
        {
            logger.LogError("queue_set_vt #{MsgId} failed: {Message}", msgId, e.Message);
        }
    }

    private async Task RunBestEffortAsync(string op, string sql, long msgId, CancellationToken ct)
    {
        try
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition(sql, new { queue = Queue, id = msgId }, cancellationToken: ct));
        }
        catch (Exception e)
        {
            logger.LogError("{Op} #{MsgId} failed: {Message}", op, msgId, e.Message);
        }
    }
}

/// <summary>A message read back from pgmq (subset of the queue_read row we consume).</summary>
public sealed record QueueMessage(long MsgId, int ReadCt, JsonElement Message)
{
    /// <summary>The discriminating job <c>type</c> (null when the envelope lacks one).</summary>
    public string? Type => Message.ValueKind == JsonValueKind.Object
        && Message.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String
        ? t.GetString() : null;

    /// <summary>Read a string field from the job envelope (null when absent/non-string).</summary>
    public string? Str(string key) => Message.ValueKind == JsonValueKind.Object
        && Message.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String
        ? v.GetString() : null;

    /// <summary>Read a numeric field from the job envelope (null when absent/non-number).</summary>
    public long? Num(string key) => Message.ValueKind == JsonValueKind.Object
        && Message.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Number
        && v.TryGetInt64(out var n) ? n : null;

    /// <summary>Read a string-array field from the job envelope (empty list when absent/non-array).</summary>
    public IReadOnlyList<string> StrArray(string key)
    {
        if (Message.ValueKind == JsonValueKind.Object
            && Message.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Array)
        {
            var list = new List<string>(v.GetArrayLength());
            foreach (var el in v.EnumerateArray())
                if (el.ValueKind == JsonValueKind.String && el.GetString() is { } s) list.Add(s);
            return list;
        }
        return [];
    }
}
