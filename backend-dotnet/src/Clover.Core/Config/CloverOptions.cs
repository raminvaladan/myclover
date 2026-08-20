namespace Clover.Core.Config;

/// <summary>
/// Strongly-typed configuration for the MY CLOVER backend (ASP.NET port of the NestJS service).
/// Bound from the "Clover" configuration section. Secrets (DB connection string, service-role key,
/// wallet internal key) come from appsettings.Development.json (gitignored) or environment variables —
/// NEVER from a committed file.
/// </summary>
public sealed class CloverOptions
{
    public const string SectionName = "Clover";

    /// <summary>
    /// Public origin of the Supabase stack — <c>https://db.myclover.win</c>, the SELF-HOSTED stack on
    /// the OVH box. Used to build the GoTrue/JWKS issuer.
    ///
    /// <para>🩸 Not a <c>*.supabase.co</c> address, and it must never become one again: the managed
    /// project was retired at the 2026-07-29 cutover. Because this value is what
    /// <see cref="SupabaseAuthAuthority"/> validates tokens against, pointing it at the wrong origin
    /// does not fail loudly — it rejects every real user's token as unsigned.</para>
    /// </summary>
    public string SupabaseUrl { get; set; } = "";

    /// <summary>Supabase anon key (used by the auth module in Phase 1 for GoTrue password sign-in).</summary>
    public string SupabaseAnonKey { get; set; } = "";

    /// <summary>Supabase service-role key (used by the auth module in Phase 1 for GoTrue admin API).</summary>
    public string SupabaseServiceRoleKey { get; set; } = "";

    public DatabaseOptions Database { get; set; } = new();

    /// <summary>Go crypto-wallet-service base URL (unchanged by this migration).</summary>
    public string WalletServiceUrl { get; set; } = "http://localhost:8080";

    /// <summary>Shared secret sent to the Go wallet service as X-Internal-Key.</summary>
    public string WalletInternalKey { get; set; } = "";

    /// <summary>
    /// Back-compat env fallback for the platform-fee wallet address (Pro income) when the
    /// <c>platform_wallets</c> registry has no active <c>platform_fee</c> row. Mirrors the NestJS
    /// <c>PLATFORM_FEE_WALLET_ADDRESS</c>. The registry is the primary source; this is rarely hit.
    /// </summary>
    public string PlatformFeeWalletAddress { get; set; } = "";

    /// <summary>
    /// Back-compat env fallback for the platform-fee/gas wallet id (used by the draw + payment handlers
    /// for gas top-ups and fee transfers when the <c>platform_wallets</c> registry has no active row).
    /// Mirrors the NestJS <c>PLATFORM_FEE_WALLET_ID</c>. The registry is the primary source.
    /// </summary>
    public string PlatformFeeWalletId { get; set; } = "";

    /// <summary>Optional Redis/Garnet URL for shared rate-limit buckets (graceful in-memory fallback if unset).</summary>
    public string? RedisUrl { get; set; }

    /// <summary>
    /// Optional CoinGecko <b>Demo</b> API key for the price oracle. Sent as the <c>x-cg-demo-api-key</c>
    /// header against the public <c>api.coingecko.com</c> base URL (a Demo key rejects the pro-api host).
    /// A key raises the shared-IP rate limit and stabilises the buy path; without one the public endpoint
    /// still works (just rate-limited). Secret ⇒ appsettings.Development.json / env, never a committed file.
    /// </summary>
    public string CoinGeckoApiKey { get; set; } = "";

    /// <summary>Frontend base URL (password-reset redirect target).</summary>
    public string FrontendUrl { get; set; } = "http://localhost:3001";

    /// <summary>CORS allowlist. Empty ⇒ allow any origin (no credentials), mirroring NestJS ALLOWED_ORIGINS fallback.</summary>
    public string[] AllowedOrigins { get; set; } = [];

    public ThrottleOptions Throttle { get; set; } = new();

    /// <summary>Strangler upstream: where un-migrated /api/v1/* routes are proxied (the live NestJS backend).</summary>
    public NestOptions Nest { get; set; } = new();

    /// <summary>IndexNow live-ping settings (SEO Phase 4). Empty <see cref="IndexNowOptions.Key"/> ⇒ disabled.</summary>
    public IndexNowOptions IndexNow { get; set; } = new();

    /// <summary>
    /// Telegram channel publishing. Empty <see cref="TelegramOptions.BotToken"/> ⇒ the whole module is a
    /// no-op, so an environment without the secret simply cannot post.
    /// </summary>
    public TelegramOptions Telegram { get; set; } = new();

    /// <summary>The Supabase GoTrue issuer / JWKS authority: {SupabaseUrl}/auth/v1.</summary>
    public string SupabaseAuthAuthority => $"{SupabaseUrl.TrimEnd('/')}/auth/v1";

    public sealed class DatabaseOptions
    {
        /// <summary>Npgsql connection string to the (currently Supabase) Postgres via the session pooler.</summary>
        public string ConnectionString { get; set; } = "";
    }

    /// <summary>
    /// Rate-limit buckets (per <see cref="TtlMs"/> window). Mirrors the limits the NestJS
    /// <c>@nestjs/throttler</c> enforced before the .NET cutover. <see cref="Enabled"/>=false turns the
    /// middleware off entirely (dev/tests). Sensitive endpoints get their own tighter buckets on top of
    /// the global one; auth (anonymous) buckets key by client IP, the rest by the authenticated user.
    /// </summary>
    public sealed class ThrottleOptions
    {
        public bool Enabled { get; set; } = true;
        /// <summary>
        /// Global default — max requests per window per user (or per IP when anonymous).
        ///
        /// <para><b>🩸 Raised from 60 to 180 by A6, and the arithmetic is the justification.</b> A
        /// named policy STACKS ON TOP of this bucket rather than replacing it, so the global ceiling
        /// is what a request actually hits first. The auction board polls every <b>2 s</b> inside the
        /// anti-snipe window (<c>ENDGAME_MS</c> in <c>auctions-client.ts</c>) — 30 requests a minute
        /// per open auction, from a spectator doing nothing wrong. At 60 that meant <b>two endgame
        /// tabs consumed the entire budget on polling and the bidder's own bid came back 429</b>, in
        /// the endgame, which is exactly the harm the bid limit exists to prevent.</para>
        ///
        /// <para>180 covers three simultaneous endgames (90/min) plus ordinary dashboard and wallet
        /// traffic with headroom, and is still 3 requests a second — a bar a runaway client loop
        /// clears instantly. The real protection did not move: every route that costs something (a
        /// lock, a chain read, an email, a moderation pass) carries a named bucket far tighter than
        /// this, and those numbers are unchanged.</para>
        /// </summary>
        public int Limit { get; set; } = 180;
        /// <summary>Window length in ms, shared by every bucket.</summary>
        public int TtlMs { get; set; } = 60_000;
        /// <summary>POST /auth/register — per client IP, per window.</summary>
        public int Register { get; set; } = 5;
        /// <summary>POST /auth/login — per client IP, per window.</summary>
        public int Login { get; set; } = 10;
        /// <summary>POST /auth/forgot-password — per client IP, per window.</summary>
        public int Forgot { get; set; } = 3;
        /// <summary>POST /lottery/:id/tickets — per authenticated user, per window.</summary>
        public int BuyTicket { get; set; } = 10;

        /* ═══════════════════════ Marketplace A6 ═══════════════════════ */

        /// <summary>
        /// POST /auctions/:id/bid — per authenticated user, per window. Justified against the 300 s
        /// anti-snipe window; see <c>RateLimitPolicies.AuctionBid</c> for the reasoning, which is the
        /// part §3l.2 of the handoff required to be written down rather than guessed.
        /// </summary>
        public int AuctionBid { get; set; } = 20;

        /// <summary>
        /// GET /auctions/:id/affordability — per authenticated user, per window. The route that reads
        /// the chain over HTTP on every call, and so the one that most needed a bucket of its own.
        /// </summary>
        public int AuctionQuote { get; set; } = 25;

        /// <summary>
        /// The auction writes that are not a bid (buy-now, retract, second-chance, Q&amp;A, listing,
        /// saved search) — per authenticated user, per window.
        /// </summary>
        public int AuctionWrite { get; set; } = 10;

        /// <summary>
        /// The header carrying the true client address, for the per-IP buckets. Default
        /// <c>X-Real-IP</c>, which this deployment's nginx sets with <c>$remote_addr</c> — it
        /// OVERWRITES anything the caller sent, so it cannot be spoofed, and Cloudflare real-ip is
        /// already resolved into it.
        ///
        /// <para>🩸 Empty means "use the connection address", which on this box is the LOOPBACK
        /// address for every request — one shared bucket for every anonymous caller on the platform.
        /// A6 found production in exactly that state and proved it. Only empty this if the api stops
        /// sitting behind a proxy that sets the header.</para>
        /// </summary>
        public string RealIpHeader { get; set; } = "X-Real-IP";

        /// <summary>
        /// Fall back to X-Forwarded-For when <see cref="RealIpHeader"/> is absent. Enable ONLY behind a
        /// trusted reverse proxy / CDN. 🩸 The RIGHTMOST hop is read, not the leftmost: nginx APPENDS
        /// with <c>$proxy_add_x_forwarded_for</c>, so the leftmost entry is whatever the client chose
        /// to send and keying on it hands an attacker a fresh bucket per request.
        /// </summary>
        public bool TrustForwardedFor { get; set; } = false;
    }

    public sealed class NestOptions
    {
        public string UpstreamUrl { get; set; } = "http://localhost:3000";
    }

    /// <summary>
    /// IndexNow live-ping settings (SEO Phase 4). On lottery publish + draw-complete the backend POSTs the
    /// changed URLs to the IndexNow aggregator so participating engines (Bing, Yandex, …) recrawl in minutes.
    /// Best-effort and non-blocking. <see cref="Key"/> is empty by default so it is a NO-OP everywhere until a
    /// key is configured — set it only in the environment whose <see cref="SiteUrl"/> hosts the matching
    /// <c>{Key}.txt</c> file (production), so dev/test never ping. The key is public (it is served at
    /// <c>{SiteUrl}/{Key}.txt</c>), so it is not a secret.
    /// </summary>
    public sealed class IndexNowOptions
    {
        /// <summary>The IndexNow key. Must match the file hosted at <c>{SiteUrl}/{Key}.txt</c>. Empty ⇒ pings off.</summary>
        public string Key { get; set; } = "";
        /// <summary>Canonical public origin used to build submitted URLs + the keyLocation. e.g. https://myclover.win</summary>
        public string SiteUrl { get; set; } = "https://myclover.win";
        /// <summary>IndexNow submission endpoint (the shared aggregator fans out to all participating engines).</summary>
        public string Endpoint { get; set; } = "https://api.indexnow.org/indexnow";
    }

    /// <summary>
    /// Telegram Bot API settings for publishing to the public MY CLOVER channel (@mycloverwin).
    ///
    /// <para>The split here is deliberate: everything that is <b>public knowledge</b> — which channel we post
    /// to, where the API lives — is committed in appsettings.json, and the ONE secret, the bot token, lives
    /// only in the gitignored appsettings.Development.json (or the environment). The token is a full
    /// credential: anyone holding it can post to a channel with thousands of real subscribers, so it is
    /// treated exactly like the wallet internal key — never in a committed file, never in a log line.</para>
    ///
    /// <para><see cref="ChannelId"/> is stored as the numeric chat id rather than "@mycloverwin" because a
    /// channel's username can be changed or transferred while its id cannot; posting by id means a rename
    /// can never silently redirect our announcements at someone else's channel.</para>
    /// </summary>
    public sealed class TelegramOptions
    {
        /// <summary>Bot token from @BotFather ("&lt;id&gt;:&lt;secret&gt;"). SECRET. Empty ⇒ the module is off.</summary>
        public string BotToken { get; set; } = "";

        /// <summary>Target chat id — the numeric channel id (e.g. -1002915598752), not the @username.</summary>
        public string ChannelId { get; set; } = "";

        /// <summary>Public @username of the channel, without the @. Used only to build human-facing t.me links.</summary>
        public string ChannelUsername { get; set; } = "";

        /// <summary>Bot API origin. Overridable so a self-hosted Bot API server can be pointed at later.</summary>
        public string ApiBaseUrl { get; set; } = "https://api.telegram.org";

        /// <summary>True when this environment holds both the secret and a target — i.e. it can actually post.</summary>
        public bool Configured => !string.IsNullOrWhiteSpace(BotToken) && !string.IsNullOrWhiteSpace(ChannelId);

        /// <summary>Public channel link, e.g. https://t.me/mycloverwin. Empty when no username is configured.</summary>
        public string ChannelUrl =>
            string.IsNullOrWhiteSpace(ChannelUsername) ? "" : $"https://t.me/{ChannelUsername.TrimStart('@')}";
    }
}
