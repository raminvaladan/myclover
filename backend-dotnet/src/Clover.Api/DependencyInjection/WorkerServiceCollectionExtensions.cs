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
            // CoinGecko is behind Cloudflare, which 403s a request with NO User-Agent (the .NET HttpClient
            // default). A plain product UA is enough; without it the worker's settlement conversion fails.
            client.DefaultRequestHeaders.UserAgent.ParseAdd("MyClover/1.0 (+https://myclover.win)");
            // Optional Demo API key → dedicated rate limit; Demo keys use the public host above + this header.
            if (!string.IsNullOrWhiteSpace(clover.CoinGeckoApiKey))
                client.DefaultRequestHeaders.TryAddWithoutValidation("x-cg-demo-api-key", clover.CoinGeckoApiKey);
            client.Timeout = TimeSpan.FromSeconds(8);
        });

        // TRON public-randomness beacon reader for the provably-fair draw (per-network node URL, set per call).
        services.AddHttpClient<TronBeaconClient>(client => client.Timeout = TimeSpan.FromSeconds(15));

        // IndexNow live-ping (SEO Phase 4): the worker's draw handler pings /verify/{id} + /lottery/{id} on
        // completion. Named client (used via IHttpClientFactory); best-effort, non-blocking, log-only failure.
        services.AddHttpClient(IndexNowClient.HttpClientName, client =>
        {
            client.DefaultRequestHeaders.UserAgent.ParseAdd("MyClover/1.0 (+https://myclover.win)");
            client.Timeout = TimeSpan.FromSeconds(8);
        });
        services.AddScoped<IndexNowClient>();

        // Telegram channel client. Registered here even though nothing in the worker posts YET: the
        // draw/tournament announcement hooks are the reason this module exists, and they will run in this
        // process. It is inert until a BotToken is configured (the worker's gitignored appsettings
        // deliberately has none today) — see the note in Clover.Worker/appsettings.json.
        // RemoveAllLoggers(): the token is in the request URI, so the default HttpClient logger would
        // write it into the worker's pm2 log. Same reasoning as the API registration.
        services.AddHttpClient<Clover.Api.Telegram.TelegramClient>(client =>
        {
            client.Timeout = TimeSpan.FromSeconds(15);
        }).RemoveAllLoggers();

        // Composes and publishes the founding-creator roundup. Registered for the worker (the scheduler
        // resolves it) and separately in the API's Program.cs (the admin panel's preview + "post now").
        services.AddScoped<Clover.Api.Telegram.SocialDirectoryService>();
        // Reads Telegram updates and enforces each group's switched-on house rules. The POLLER that drives
        // it is registered in Clover.Worker only — two pollers on one token get 409 from Telegram.
        services.AddScoped<Clover.Api.Telegram.TelegramUpdateService>();
        // SINGLETON on purpose: the service above is rebuilt every poll cycle, so the cached admin lists
        // and the record of which groups have had their permissions written have to live outside it.
        services.AddSingleton<Clover.Api.Telegram.TelegramGuardState>();

        services.AddSingleton<DrawLock>();
        services.AddScoped<NotificationService>();
        services.AddScoped<QueueClient>();
        services.AddScoped<AlertsService>();
        services.AddScoped<DrawService>();
        services.AddScoped<DrawShowService>();
        services.AddScoped<RefundService>();
        services.AddScoped<AdminFinanceService>();

        // pgmq job handlers (resolved as IEnumerable<IJobHandler> by the consumer).
        services.AddScoped<IJobHandler, TicketPaymentHandler>();
        // Creator Access Path-2: the invitee's on-chain payment for a PAID creator invite.
        services.AddScoped<IJobHandler, CreatorInvitePaymentHandler>();
        // Creator Access P5: a creator's on-chain payment for a native-TRX PLAN purchase.
        services.AddScoped<IJobHandler, CreatorPlanPaymentHandler>();
        // SubscriptionPaymentHandler removed under the Creator Access policy (old USDT Pro purchase gone).
        services.AddScoped<IJobHandler, DrawJobHandler>();
        services.AddScoped<IJobHandler, RefundJobHandler>();
        services.AddScoped<IJobHandler, HealthcheckJobHandler>();

        return services;
    }
}
