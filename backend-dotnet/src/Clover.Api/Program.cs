using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using Clover.Api.Auth;
using Clover.Api.Games;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Clover.Core.Config;
using Clover.Core.DependencyInjection;
using Microsoft.AspNetCore.Authorization;

var builder = WebApplication.CreateBuilder(args);

// Bind Clover config once for wiring that needs values at startup (auth authority, CORS).
var clover = builder.Configuration.GetSection(CloverOptions.SectionName).Get<CloverOptions>() ?? new CloverOptions();

// ── Core (config + Npgsql data source + Db accessor) ─────────────────────────
builder.Services.AddCloverCore(builder.Configuration);

// ── Ported module services (Phase 1) ────────────────────────────────────────
builder.Services.AddScoped<NotificationService>();
builder.Services.AddScoped<BlockService>();
builder.Services.AddScoped<FollowService>();
builder.Services.AddScoped<CommentService>();
builder.Services.AddScoped<WalletService>();
builder.Services.AddScoped<LotteryReadService>();
builder.Services.AddScoped<UsersService>();
builder.Services.AddScoped<AuthService>();
builder.Services.AddScoped<MessageService>();
builder.Services.AddScoped<QueueClient>();
builder.Services.AddScoped<SubscriptionService>();
builder.Services.AddScoped<CreatorAccessService>();
builder.Services.AddScoped<CreatorInviteService>();
builder.Services.AddScoped<CreatorPlanService>();
builder.Services.AddScoped<LotteryWriteService>();
builder.Services.AddScoped<AdminAccessService>();
builder.Services.AddScoped<AlertsService>();
builder.Services.AddScoped<AdminFinanceService>();
// Games section — the registry (Phase 0), the live match loop (Phase 3), the money path (Phase 5).
builder.Services.AddScoped<GamesService>();
builder.Services.AddScoped<GameMatchService>();
builder.Services.AddScoped<GameEscrowService>();
// Creator-hosted tournaments (Phase 1): create, publish, register, withdraw, cancel. No engine and no
// money yet — the bracket is Phase 3 and prize settlement is Phase 4, which is why the surface ships
// dark and `games_settings.tournaments.max_buy_in_sun` is 0.
builder.Services.AddScoped<TournamentService>();
// Phase 2: the provably-fair bracket draw. Seal and draw are separate calls because the commitment
// must be published BEFORE the anchor block exists — see TournamentDrawService.
builder.Services.AddScoped<TournamentDrawService>();
// Phase 3: the engine that PLAYS the bracket — rounds, boards, presence windows, walkovers,
// placements. It teaches the table nothing; a tournament match is an ordinary free match.
builder.Services.AddScoped<TournamentEngineService>();
// Phase 4: the money at the two edges — the buy-in in, the prizes/host fee/refunds out, both through
// the game wallet. The arithmetic lives in settle_game_tournament/refund_game_tournament, which assert
// Σ(in) = Σ(out) before committing; this service only moves coin.
builder.Services.AddScoped<TournamentMoneyService>();
// Phase 6: the scheduled (deadline) type's mutual-agreement rescheduling. Its appointment defaults to
// the round deadline; this is how the two players bring it forward, and only forward.
builder.Services.AddScoped<TournamentScheduleService>();
// Presence and hub tickets are facts about THIS process's open sockets, so they are singletons and are
// deliberately not persisted — see MatchPresence/HubTicketStore for why writing either to a row would
// produce a database that lies after a restart.
builder.Services.AddSingleton<MatchPresence>();
builder.Services.AddSingleton<HubTicketStore>();
// The clock sweeper is one object with two registrations: the hub calls Observe() on it, and the host
// runs it. Registering AddHostedService<T>() separately would construct a SECOND instance, and the one
// the hub talked to would be the one that never ticks — a clock that only ever runs out when the loser
// happens to send a message, which is exactly the bug it exists to prevent.
builder.Services.AddSingleton<MatchClockSweeper>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<MatchClockSweeper>());
// The settlement sweeper needs no such trick — nothing calls into it, it only reads the database. It is
// what pays winners, so a deploy that forgets this line settles nothing and says nothing.
builder.Services.AddHostedService<GameSettlementSweeper>();
// And the recovery sweeper is what stops a match holding money from sitting still forever: it expires
// stale challenges, rebuilds unreadable positions from the transcript, and voids what it cannot.
builder.Services.AddHostedService<GameRecoverySweeper>();
// The tournament clock (Phase 3): seal at the deadline, draw once the beacon block is final, then
// advance the bracket round by round. A field of sixty-four cannot depend on the host being awake, so
// a deploy that forgets this line leaves every tournament frozen wherever it stood.
builder.Services.AddHostedService<TournamentSweeper>();
// Marketplace M3: the escrow clock. It confirms escrow legs and expires fulfilment deadlines, and it
// is what makes "the creator is paid only after confirmed delivery" a promise rather than a way for a
// pot to sit for ever if the winner stops answering. Registered BEFORE the first real escrow can
// exist, on purpose — a clock added after somebody's money is already held is a clock that was missing
// when it mattered. Until P1 there is nothing to sweep and every tick finds zero rows.
builder.Services.AddScoped<MarketplaceEscrowService>();
builder.Services.AddHostedService<MarketplaceEscrowSweeper>();
// Marketplace A1: the auction hold engine's clock. Same reasoning one phase later — the sweeper that
// closes an auction ships BEFORE the surface that creates one, because a hold nothing releases is
// indistinguishable from taking the money. It ticks every TEN SECONDS rather than every minute: every
// other deadline on this platform is measured in days, but the last ten seconds of an auction are the
// whole event. `auctions_enabled` is false and nothing creates a row yet, so every tick finds zero.
builder.Services.AddScoped<AuctionService>();
builder.Services.AddScoped<AuctionBoardService>();   // marketplace A2 — the public projection
builder.Services.AddScoped<AuctionSettlementService>();  // marketplace A4 — the capture leg
builder.Services.AddHostedService<AuctionSweeper>();
// Draw engine — the API runs it synchronously for the manual creator/admin draw routes (the worker
// runs the same service for queued draws). DrawLock is the process-wide in-flight guard (singleton).
builder.Services.AddSingleton<DrawLock>();
builder.Services.AddScoped<DrawService>();
builder.Services.AddScoped<DrawShowService>();

// Watch the worker's liveness heartbeat from this (non-worker) process and alert if it goes stale.
builder.Services.AddHostedService<WorkerHeartbeatMonitor>();

// Typed outbound client for the Go crypto-wallet-service (base URL + shared X-Internal-Key here;
// X-User-ID is set per-request). Short timeout so a hung Go service degrades to zero balances.
builder.Services.AddHttpClient<WalletServiceClient>(client =>
{
    client.BaseAddress = new Uri(clover.WalletServiceUrl.TrimEnd('/') + "/");
    client.DefaultRequestHeaders.TryAddWithoutValidation("X-Internal-Key", clover.WalletInternalKey);
    client.Timeout = TimeSpan.FromSeconds(10);
});

// Typed client for the TRON public-randomness beacon (provably-fair draw): reads a committed future
// block's hash to seed the reveal. No fixed base address (the node URL is per-network); short timeout.
builder.Services.AddHttpClient<TronBeaconClient>(client => client.Timeout = TimeSpan.FromSeconds(15));

// Typed outbound client for the Supabase GoTrue REST API (auth module). Base = {SupabaseUrl}/auth/v1/;
// apikey/Authorization headers are per-request (anon vs service-role differ by call).
builder.Services.AddHttpClient<GoTrueClient>(client =>
{
    client.BaseAddress = new Uri(clover.SupabaseAuthAuthority.TrimEnd('/') + "/");
    client.Timeout = TimeSpan.FromSeconds(15);
});

// USD → native-coin price oracle (native-coin-only settlement). CoinGecko public API; short timeout so a
// hung oracle fails closed (the buy is rejected) rather than hanging the purchase path.
builder.Services.AddHttpClient<PriceOracleService>(client =>
{
    client.BaseAddress = new Uri("https://api.coingecko.com/");
    // CoinGecko sits behind Cloudflare, which 403s requests with NO User-Agent (the .NET HttpClient
    // default). A plain product UA is enough to be served — without it every price lookup fails and the
    // buy is rejected with "Price oracle unavailable".
    client.DefaultRequestHeaders.UserAgent.ParseAdd("MyClover/1.0 (+https://myclover.win)");
    // Optional Demo API key → dedicated rate limit / stabler than the shared-IP public tier. Demo keys use
    // the public host above + this header (the pro-api host rejects them).
    if (!string.IsNullOrWhiteSpace(clover.CoinGeckoApiKey))
        client.DefaultRequestHeaders.TryAddWithoutValidation("x-cg-demo-api-key", clover.CoinGeckoApiKey);
    client.Timeout = TimeSpan.FromSeconds(8);
});

// IndexNow live-ping (SEO Phase 4): best-effort URL submission on publish/draw. Named client (used via
// IHttpClientFactory so a fire-and-forget call survives the request scope). Short timeout — a slow/down
// IndexNow must never hold the caller; IndexNowClient swallows the failure either way.
builder.Services.AddHttpClient(Clover.Api.Services.IndexNowClient.HttpClientName, client =>
{
    client.DefaultRequestHeaders.UserAgent.ParseAdd("MyClover/1.0 (+https://myclover.win)");
    client.Timeout = TimeSpan.FromSeconds(8);
});
builder.Services.AddScoped<IndexNowClient>();

// Telegram channel publishing (@mycloverwin). RemoveAllLoggers() is not tidiness — it is the security
// control: the Bot API carries the token in the URL PATH, and IHttpClientFactory's default logger writes
// the full request URI at Information level, which would publish the credential into every pm2 log and
// crash report. TelegramClient logs method names and Telegram's own error text, never a URL.
// Short timeout — the caller is an admin waiting on a button, and later a best-effort announcement on the
// draw path; neither may be held by a slow social network.
builder.Services.AddHttpClient<Clover.Api.Telegram.TelegramClient>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(15);
}).RemoveAllLoggers();

// The founding-creator directory's composer. The admin panel's preview and the worker's scheduler both
// resolve this same service, so the preview an admin reads is byte-identical to what gets published.
builder.Services.AddScoped<Clover.Api.Telegram.SocialDirectoryService>();

// Group cleanup: the API resolves this to LIST groups for the admin panel. It must never run the
// polling loop — that lives in the worker, which is the one process guaranteed to be a single instance.
builder.Services.AddScoped<Clover.Api.Telegram.TelegramUpdateService>();
// Its cache of group admin ids and pushed permissions. Registered here only because the scoped service
// above declares it as a dependency; nothing in the API path reads or fills it.
builder.Services.AddSingleton<Clover.Api.Telegram.TelegramGuardState>();

// ── MVC controllers: /api/v1 prefix + strict JSON parity with NestJS ─────────
builder.Services
    .AddControllers(options => options.Conventions.Add(new GlobalRoutePrefixConvention("api/v1")))
    .AddJsonOptions(o =>
    {
        o.JsonSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        // Reject unknown JSON body fields (NestJS ValidationPipe forbidNonWhitelisted → 400).
        o.JsonSerializerOptions.UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow;
        // Emit non-ASCII (Persian) verbatim like Express/NestJS, not \uXXXX — keeps message strings
        // byte-identical to the shipped clients' expectations (matters for embedded UTF-8 payloads).
        o.JsonSerializerOptions.Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping;
    });

// ── SignalR: the realtime game transport (Games Phase 3) ────────────────────
// The server side ships in the ASP.NET Core shared framework, so this adds no package reference.
// camelCase + relaxed escaping to match the REST tier above: one JSON convention across both, so a
// client parses a match snapshot the same way whether it arrived over the socket or over HTTP.
builder.Services.AddSignalR().AddJsonProtocol(o =>
{
    o.PayloadSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
    o.PayloadSerializerOptions.Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping;
});

// Model-binding / deserialization failures (malformed JSON, unmapped members, type mismatch) →
// the NestJS ValidationPipe body shape { statusCode, message:[…], error:'Bad Request' } instead of
// ASP.NET's default RFC7807 ProblemDetails. Field-level rules we enforce ourselves throw
// ValidationException (same shape); this covers the binding-layer failures we can't intercept.
builder.Services.Configure<Microsoft.AspNetCore.Mvc.ApiBehaviorOptions>(options =>
{
    options.InvalidModelStateResponseFactory = context =>
    {
        var messages = context.ModelState
            .SelectMany(kv => kv.Value!.Errors.Select(e => string.IsNullOrEmpty(e.ErrorMessage) ? "Invalid request" : e.ErrorMessage))
            .ToArray();
        return new Microsoft.AspNetCore.Mvc.ObjectResult(new { statusCode = 400, message = messages, error = "Bad Request" })
        {
            StatusCode = 400,
        };
    };
});

// ── Auth: validate Supabase GoTrue JWTs (unchanged client contract) ──────────
builder.Services.AddSupabaseJwtAuth(clover);
builder.Services.AddAuthorization(options =>
{
    // Auth-by-default (NestJS global JwtAuthGuard). Public routes opt out with [AllowAnonymous].
    options.FallbackPolicy = new AuthorizationPolicyBuilder()
        .RequireAuthenticatedUser()
        .Build();
});

// ── CORS (ALLOWED_ORIGINS; credentials only with an explicit allowlist) ──────
builder.Services.AddCors(o => o.AddDefaultPolicy(policy =>
{
    if (clover.AllowedOrigins.Length > 0)
        policy.WithOrigins(clover.AllowedOrigins).AllowAnyHeader().AllowAnyMethod().AllowCredentials();
    else
        policy.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();
}));

// ── Rate limiting (pre-launch hardening — restores the NestJS throttler on auth + buyTicket) ──
// Policies are always registered so the [EnableRateLimiting] attributes resolve; enforcement is
// gated on Throttle.Enabled below (UseRateLimiter).
builder.Services.AddCloverRateLimiting(clover);

var app = builder.Build();

app.UseMiddleware<ExceptionHandlingMiddleware>();
app.UseMiddleware<SecurityHeadersMiddleware>();

app.UseRouting();
app.UseCors();
app.UseAuthentication();
// Rate limiting runs AFTER authentication (so buckets can key by the authenticated user) and before
// authorization/endpoints (reject over-limit requests early). Off entirely when Throttle.Enabled=false.
if (clover.Throttle.Enabled) app.UseRateLimiter();
app.UseAuthorization();

// ── the platform system user must exist before any money moves ──────────────
//
// 🩸 Every platform-owned ledger row (platform fee, residual sweep, treasury sweep) is booked against
// the system user 000…001, and `transactions.user_id` has a FOREIGN KEY to `users`. When that row is
// missing, the insert throws AFTER the on-chain transfer has already gone out — and on 2026-07-22 the
// self-host data migration removed it, which paid a platform fee twice on two lotteries before the
// lottery wallet ran dry and stranded both creator fees for five days.
//
// A migration already existed to create it (20260713120100) and a comment already warned that any wipe
// must re-run it. That warning was addressed to a human, and the human it needed to reach was doing a
// database migration eight days later. So it is enforced HERE instead: the process that spends the
// money checks, at startup, that it can book what it spends. Idempotent, and a failure is logged
// loudly rather than thrown — a database that is briefly unreachable at boot must not stop the API,
// but it must not do so quietly either.
try
{
    await using var scope = app.Services.CreateAsyncScope();
    var startupDb = scope.ServiceProvider.GetRequiredService<Clover.Core.Data.Db>();
    await using var startupConn = await startupDb.OpenAsync();
    await Dapper.SqlMapper.ExecuteAsync(startupConn, "select public.ensure_system_user()");
    app.Logger.LogInformation("System user ensured — platform fee/sweep ledger rows can be booked");
}
catch (Exception e)
{
    app.Logger.LogError(e,
        "Could not ensure the platform system user at startup. Platform-fee and sweep ledger writes may fail their FK — which, mid-payout, is how a fee gets sent twice. Run: select public.ensure_system_user();");
}

// Liveness probe (not under /api/v1; mirrors the Go service /health).
app.MapGet("/health", () => Results.Ok(new { status = "ok", service = "clover-api" })).AllowAnonymous();

// Every /api/v1/* route is served from here. The NestJS migration is complete, so the YARP
// strangler that used to forward un-migrated routes to it is gone. An unknown route now falls to
// the FallbackPolicy above (401 anonymous, 404 authenticated) instead of being proxied to a port
// nothing has listened on since the NestJS backend was deleted — which returned a 502.
app.MapControllers();

// The backgammon table's socket (Games Phase 3). Under /api/v1 because nginx routes that prefix here
// and everything else to Next.js — the path constant is shared with the auth layer's ticket exchange so
// the two cannot drift. SignalR negotiates its own transport, so this works over plain HTTP if the
// proxy is not passing Upgrade headers; it just falls back to SSE/long-polling until it is.
app.MapHub<GameHub>($"{SupabaseAuthExtensions.HubPathPrefix}/game");

app.Run();
