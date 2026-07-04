using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>WorkerHeartbeatMonitor</c> — runs in the API (a process that does NOT host the
/// worker) and every 3 minutes reads the age of <c>platform_settings.worker_heartbeat</c>. Stale
/// (&gt; <c>WORKER_HEARTBEAT_STALE_MS</c>, default 5 min) → a dedup-coalesced crit alert at /admin/alerts;
/// fresh again → auto-resolve. This closes the blind spot where the worker (which hosts every other
/// check) dies and the alarm dies with it. Age is measured with the API's own app clock against the
/// worker's app-clock stamp (both on the same host) → skew-immune.
/// </summary>
public sealed class WorkerHeartbeatMonitor(IServiceScopeFactory scopeFactory, ILogger<WorkerHeartbeatMonitor> logger)
    : IntervalService(TimeSpan.FromSeconds(180), TimeSpan.FromSeconds(45), logger)
{
    private const string DedupKey = "worker-heartbeat-stale";

    private static readonly long StaleMs =
        long.TryParse(Environment.GetEnvironmentVariable("WORKER_HEARTBEAT_STALE_MS"), out var v) ? v : 300_000;

    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<Db>();
        var alerts = scope.ServiceProvider.GetRequiredService<AlertsService>();

        // platform_settings.updated_at is `timestamp with time zone` → Npgsql returns a DateTime (Kind=Utc).
        // Reading it as DateTimeOffset throws InvalidCastException, so read DateTime and compare against the
        // API's own app clock in UTC (matches NestJS: Date.now() - new Date(updated_at)). The worker stamps
        // updated_at with its app clock on the same host, so this age stays skew-immune.
        DateTime? updatedAt;
        await using (var conn = await db.OpenAsync(ct))
        {
            updatedAt = await conn.ExecuteScalarAsync<DateTime?>(new CommandDefinition(
                "select updated_at from platform_settings where key = 'worker_heartbeat'", cancellationToken: ct));
        }

        var ageMs = updatedAt is not null ? (DateTime.UtcNow - updatedAt.Value).TotalMilliseconds : double.PositiveInfinity;
        if (ageMs > StaleMs)
        {
            var ageTxt = double.IsFinite(ageMs) ? $"{Math.Round(ageMs / 1000)}s old" : "missing";
            await alerts.RaiseAsync(new RaiseAlert
            {
                Level = "crit", Category = "health", Title = "⛔ Background worker not responding",
                Detail = $"Worker heartbeat is {ageTxt} (threshold {StaleMs / 1000}s). The on-chain queue "
                       + "(draws, payouts, ticket payments) and all schedulers are stalled. "
                       + "Check: pm2 ls / pm2 logs clover-worker / pm2 restart clover-worker.",
                DedupKey = DedupKey, Source = "monitor",
            }, ct);
        }
        else
        {
            await alerts.ResolveAsync(DedupKey, ct);
        }
    }
}
