using Clover.Core.Data;
using Dapper;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Port of NestJS <c>WorkerHeartbeat</c> — stamps <c>platform_settings.worker_heartbeat</c> every 60s
/// so an independent monitor (the API-side <c>WorkerHeartbeatMonitor</c>) can detect a dead/wedged
/// worker. Best-effort: a failed beat only logs (the monitor tells the admin). Each attempt is capped at
/// 10s (a hung socket must not stall the stamp) and a failed one gets ONE quick retry.
///
/// <c>updated_at</c> is stamped with the APP clock (not DB <c>now()</c>) so the monitor — which measures
/// age with its own app clock on the same host — stays skew-immune even if this machine's clock drifts
/// from the DB's.
/// </summary>
public sealed class WorkerHeartbeat(IServiceScopeFactory scopeFactory, ILogger<WorkerHeartbeat> logger) : BackgroundService
{
    private const int BeatMs = 60_000;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        logger.LogInformation("Worker heartbeat started ({Sec}s interval)", BeatMs / 1000);
        try
        {
            using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(BeatMs));
            do
            {
                await BeatAsync(stoppingToken); // first stamp immediately so the monitor never false-alarms on deploy
            }
            while (await timer.WaitForNextTickAsync(stoppingToken));
        }
        catch (OperationCanceledException) { /* shutting down */ }
    }

    private async Task BeatAsync(CancellationToken ct)
    {
        if (await TryWriteAsync(ct)) return;
        try { await Task.Delay(2000, ct); } catch (OperationCanceledException) { return; }
        if (!await TryWriteAsync(ct)) logger.LogWarning("heartbeat write failed twice — skipping this beat");
    }

    private async Task<bool> TryWriteAsync(CancellationToken ct)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(10));
            await using var scope = scopeFactory.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<Db>();
            await using var conn = await db.OpenAsync(cts.Token);
            var now = DateTimeOffset.UtcNow;
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into platform_settings (key, value, updated_at)
                values ('worker_heartbeat', to_jsonb(@nowText), @now)
                on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at
                """,
                new { nowText = now.ToString("o"), now }, cancellationToken: cts.Token));
            return true;
        }
        catch
        {
            return false;
        }
    }
}
