using System.Text;
using System.Text.Json;
using Clover.Core.Config;
using Microsoft.Extensions.Options;

namespace Clover.Api.Services;

/// <summary>
/// Fire-and-forget IndexNow pings (SEO Phase 4). Tells the IndexNow aggregator — and through it every
/// participating engine (Bing, Yandex, …) — that a URL changed, so they recrawl it in minutes instead of
/// waiting days for the sitemap. Called on lottery publish (→ /lottery/{id} + /browse) and draw-complete
/// (→ /verify/{id} + /lottery/{id}).
///
/// Contract: <see cref="SubmitAsync"/> is BEST-EFFORT and MUST NEVER disturb the money path. It swallows
/// every exception (log-only), and is a NO-OP when no key is configured — so dev/test and any environment
/// without the hosted key file simply skip it. It is designed to be called WITHOUT awaiting (fire-and-forget):
/// it uses <see cref="IHttpClientFactory"/> rather than a typed/scoped HttpClient, so the request survives
/// even after the caller's DI scope is disposed, and it never observes the caller's CancellationToken.
/// </summary>
public sealed class IndexNowClient(IHttpClientFactory httpFactory, IOptions<CloverOptions> options, ILogger<IndexNowClient> logger)
{
    /// <summary>Named HttpClient registered in DI (api Program.cs + WorkerServiceCollectionExtensions).</summary>
    public const string HttpClientName = "indexnow";

    private readonly CloverOptions.IndexNowOptions _cfg = options.Value.IndexNow;

    /// <summary>
    /// Submit the given site-relative paths (e.g. "/lottery/{id}", "/browse") to IndexNow. Safe to call
    /// without awaiting — it never throws. No-op if no key is configured or there is nothing to submit.
    /// </summary>
    public async Task SubmitAsync(IReadOnlyList<string> paths)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(_cfg.Key) || paths is null || paths.Count == 0)
                return;

            var site = _cfg.SiteUrl.TrimEnd('/');
            var host = new Uri(site).Host;
            var urlList = paths
                .Where(p => !string.IsNullOrWhiteSpace(p))
                .Select(p => site + (p.StartsWith('/') ? p : "/" + p))
                .Distinct()
                .ToArray();
            if (urlList.Length == 0) return;

            var body = JsonSerializer.Serialize(new
            {
                host,
                key = _cfg.Key,
                keyLocation = $"{site}/{_cfg.Key}.txt",
                urlList,
            });

            using var http = httpFactory.CreateClient(HttpClientName);
            using var content = new StringContent(body, Encoding.UTF8, "application/json");
            using var res = await http.PostAsync(_cfg.Endpoint, content);
            // 200 OK / 202 Accepted are both success (202 = received, key validation pending).
            logger.LogInformation("IndexNow ping → {Status} for {Count} url(s)", (int)res.StatusCode, urlList.Length);
        }
        catch (Exception e)
        {
            // Log-only: a failed ping must never disturb the caller (lottery publish / draw completion).
            logger.LogWarning("IndexNow ping failed (ignored): {Message}", e.Message);
        }
    }
}
