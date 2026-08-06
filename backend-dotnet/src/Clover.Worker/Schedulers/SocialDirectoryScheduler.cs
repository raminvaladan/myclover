using Clover.Api.Services;
using Clover.Api.Telegram;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Publishes the founding-creator roundup to the Telegram channel when it falls due.
///
/// <para>Ticks hourly rather than daily. The interval that matters is the admin's (default seven days,
/// held in <c>platform_settings.social_directory</c>), and this only asks "is it due yet?" — so an hourly
/// tick costs one cheap settings read and means a schedule the admin shortens to one day starts behaving
/// within the hour instead of on some fixed midnight the worker happened to pick.</para>
///
/// <para>Silent when idle, and that is the healthy state: <see cref="SocialDirectoryService.PublishIfDueAsync"/>
/// returns without logging when the feature is off, nothing is due, or no token is configured. A quiet
/// worker log here means the scheduler is working.</para>
/// </summary>
public sealed class SocialDirectoryScheduler(IServiceScopeFactory scopeFactory, ILogger<SocialDirectoryScheduler> logger)
    : IntervalService(TimeSpan.FromHours(1), TimeSpan.FromMinutes(2), logger)
{
    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var svc = scope.ServiceProvider.GetRequiredService<SocialDirectoryService>();
        await svc.PublishIfDueAsync(ct);
    }
}
