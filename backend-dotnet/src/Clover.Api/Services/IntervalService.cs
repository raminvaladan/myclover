namespace Clover.Api.Services;

/// <summary>
/// Base for the periodic background drivers — the C# stand-in for the NestJS
/// <c>setTimeout(first) + setInterval(period)</c> scheduler pattern. Runs a first tick after
/// <c>firstDelay</c>, then every <c>interval</c>. A tick that throws is logged and swallowed (the next
/// tick still runs), so one bad cycle never stops the scheduler. Cancellation (host shutdown) ends the
/// loop cleanly.
/// </summary>
public abstract class IntervalService(TimeSpan interval, TimeSpan firstDelay, ILogger logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            if (firstDelay > TimeSpan.Zero) await Task.Delay(firstDelay, stoppingToken);
            using var timer = new PeriodicTimer(interval);
            do
            {
                await SafeTickAsync(stoppingToken);
            }
            while (await timer.WaitForNextTickAsync(stoppingToken));
        }
        catch (OperationCanceledException) { /* shutting down */ }
    }

    private async Task SafeTickAsync(CancellationToken ct)
    {
        try
        {
            await TickAsync(ct);
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception e)
        {
            logger.LogError("{Name} tick failed: {Message}", GetType().Name, e.Message);
        }
    }

    protected abstract Task TickAsync(CancellationToken ct);
}
