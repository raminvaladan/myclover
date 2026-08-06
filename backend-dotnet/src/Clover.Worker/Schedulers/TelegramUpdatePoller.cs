using Clover.Api.Telegram;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Runs the Telegram long-poll loop.
///
/// <para>Not an <c>IntervalService</c>, because there is no interval: each cycle is a single request
/// Telegram holds open for up to 25 seconds and answers the moment something happens. The 2-second gap
/// below is not a poll rate — it is the pause before reconnecting, and it only matters when the previous
/// call returned early or failed.</para>
///
/// <para><b>This must exist in exactly one process.</b> Telegram answers 409 Conflict when two pollers
/// share a token, and the visible symptom is not an error but cleanup that works half the time, as two
/// processes split the update stream. The worker is the single-instance process; this belongs nowhere
/// else.</para>
///
/// <para>Inert unless a bot token is configured AND an admin has enabled polling. Both off by default.</para>
/// </summary>
public sealed class TelegramUpdatePoller(IServiceScopeFactory scopeFactory, ILogger<TelegramUpdatePoller> logger)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Let the rest of the worker come up first; nothing here is urgent.
        try { await Task.Delay(TimeSpan.FromSeconds(20), stoppingToken); }
        catch (OperationCanceledException) { return; }

        logger.LogInformation("Telegram update poller started");

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await using var scope = scopeFactory.CreateAsyncScope();
                var svc = scope.ServiceProvider.GetRequiredService<TelegramUpdateService>();
                await svc.PollOnceAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break; // shutting down
            }
            catch (Exception e)
            {
                // Never let one bad cycle kill the loop: a poller that dies silently looks exactly like
                // a feature that was never switched on.
                logger.LogWarning("Telegram poll cycle failed: {Message}", e.Message);
            }

            try { await Task.Delay(TimeSpan.FromSeconds(2), stoppingToken); }
            catch (OperationCanceledException) { break; }
        }

        logger.LogInformation("Telegram update poller stopped");
    }
}
