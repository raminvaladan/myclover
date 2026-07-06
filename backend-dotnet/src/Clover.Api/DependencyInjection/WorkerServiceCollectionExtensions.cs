using Clover.Api.Services;
using Clover.Core.Config;
using Microsoft.Extensions.DependencyInjection;

namespace Clover.Api.DependencyInjection;

/// <summary>
/// Registers the domain services the background worker hosts (pgmq handlers, the draw engine, treasury
/// automations, alerts). Kept in Clover.Api so the same services also back the API's synchronous
/// manual-draw routes.
/// </summary>
public static class WorkerServiceCollectionExtensions
{
    public static IServiceCollection AddCloverWorkerServices(this IServiceCollection services, CloverOptions clover)
    {
        // Typed Go wallet client. LONGER timeout than the API's (60s vs 10s): the worker performs
        // on-chain USDT/TRX transfers (draw payouts, ticket/subscription payments), which can take
        // meaningfully longer than a balance read — and must not be aborted mid-broadcast.
        services.AddHttpClient<WalletServiceClient>(client =>
        {
            client.BaseAddress = new Uri(clover.WalletServiceUrl.TrimEnd('/') + "/");
            client.DefaultRequestHeaders.TryAddWithoutValidation("X-Internal-Key", clover.WalletInternalKey);
            client.Timeout = TimeSpan.FromSeconds(60);
        });

        // USD → native-coin price oracle — the worker's ticket-payment handler converts the lottery's USD
        // ticket price to the live native amount at purchase time.
        services.AddHttpClient<PriceOracleService>(client =>
        {
            client.BaseAddress = new Uri("https://api.coingecko.com/");
            client.Timeout = TimeSpan.FromSeconds(8);
        });

        services.AddSingleton<DrawLock>();
        services.AddScoped<NotificationService>();
        services.AddScoped<QueueClient>();
        services.AddScoped<AlertsService>();
        services.AddScoped<DrawService>();
        services.AddScoped<AdminFinanceService>();

        // pgmq job handlers (resolved as IEnumerable<IJobHandler> by the consumer).
        services.AddScoped<IJobHandler, TicketPaymentHandler>();
        services.AddScoped<IJobHandler, SubscriptionPaymentHandler>();
        services.AddScoped<IJobHandler, DrawJobHandler>();
        services.AddScoped<IJobHandler, HealthcheckJobHandler>();

        return services;
    }
}
