using Clover.Api.DependencyInjection;
using Clover.Core.Config;
using Clover.Core.DependencyInjection;
using Clover.Worker;
using Clover.Worker.Schedulers;

// The MY CLOVER background worker (scale-topology APP_ROLE=worker). Hosts the pgmq on-chain consumer +
// the periodic schedulers (draw / alerts / treasury) + the liveness heartbeat. Runs exactly ONE
// instance (the queue handlers + draw are idempotent, but the schedulers should not run redundantly).
// Reuses the money/domain services from Clover.Api. Set DOTNET_ENVIRONMENT=Development so the
// gitignored appsettings.Development.json (connection string + wallet key) loads.
var builder = Host.CreateApplicationBuilder(args);

var clover = builder.Configuration.GetSection(CloverOptions.SectionName).Get<CloverOptions>() ?? new CloverOptions();

builder.Services.AddCloverCore(builder.Configuration);
builder.Services.AddCloverWorkerServices(clover);

builder.Services.AddHostedService<QueueConsumer>();
builder.Services.AddHostedService<LotteryDrawScheduler>();
// Completes what LotteryDrawScheduler starts: a payout is only recorded as SENT at draw time, and this is
// what asks the chain whether it landed and stamps it paid. Without it, no prize is ever marked paid.
builder.Services.AddHostedService<PayoutReconcilerScheduler>();
builder.Services.AddHostedService<DrawShowPacer>();
builder.Services.AddHostedService<AlertsSchedulerService>();
builder.Services.AddHostedService<TreasurySchedulerService>();
builder.Services.AddHostedService<CreatorSubscriptionScheduler>();
// Publishes the founding-creator roundup to the Telegram channel on the admin's interval. Inert until
// BOTH a bot token is configured for this process AND an admin enables it in /admin/social.
builder.Services.AddHostedService<SocialDirectoryScheduler>();
// The bot's only ear: long-polls Telegram and deletes group join/leave notices. Inert until a token
// is configured AND an admin enables it. Belongs here and nowhere else — see the class comment.
builder.Services.AddHostedService<TelegramUpdatePoller>();
builder.Services.AddHostedService<WorkerHeartbeat>();

var host = builder.Build();
host.Run();
