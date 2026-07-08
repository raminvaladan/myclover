using Clover.Api.Services;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Worker.Schedulers;

/// <summary>
/// Drives the live "Glass Draw" show. Every second it (a) promptly triggers the reveal for a sealed lottery
/// whose countdown just elapsed (so the show starts within ~1s of zero, not up to 60s), and (b) emits the
/// paced show events (show_start → per-place spin/result → show_complete) as each moment arrives, so every
/// viewer watches the same synchronized reveal over Supabase Realtime. All work is idempotent, so a crash or
/// restart resumes the show exactly where it left off. Runs on the single worker instance.
/// </summary>
public sealed class DrawShowPacer(IServiceScopeFactory scopeFactory, ILogger<DrawShowPacer> logger)
    : IntervalService(TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(4), logger)
{
    protected override async Task TickAsync(CancellationToken ct)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var show = scope.ServiceProvider.GetRequiredService<DrawShowService>();
        await show.AdvanceShowsAsync(ct);
    }
}
