using System.Globalization;
using System.Text;
using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Telegram;

/// <summary>
/// The founding-creator directory and the recurring Telegram roundup composed from it.
///
/// <para>The channel promised approved founders that their group would be featured "every week", and a
/// promise that depends on somebody remembering to write a post is one that quietly stops being kept.
/// This is that post, on a timer.</para>
///
/// <para><b>One composer, two callers.</b> The worker publishes on schedule and the admin panel renders a
/// preview, and both go through <see cref="ComposeAsync"/>. That is deliberate: a preview built by a
/// second implementation would start lying about what actually goes out the moment the two drifted, and
/// the drift is invisible until someone compares a screenshot to a live channel.</para>
/// </summary>
public sealed class SocialDirectoryService(Db db, TelegramClient telegram, ILogger<SocialDirectoryService> logger)
{
    /// <summary>The page a reader is sent to. Named once here so the post and the panel cannot disagree.</summary>
    public const string BecomeCreatorUrl = "https://myclover.win/become-creator";

    /// <summary>platform_settings key holding the schedule.</summary>
    private const string SettingsKey = "social_directory";

    /// <summary>
    /// Cap on entries in one post. Telegram's text limit is 4096 and each line costs ~60 characters, so
    /// this stops well short of it. Anything beyond is summarised rather than truncated mid-list — a post
    /// that stops in the middle of a country reads like a bug.
    /// </summary>
    private const int MaxEntriesInPost = 50;

    /* ───────────────────────────── model ───────────────────────────── */

    public sealed class Channel
    {
        public Guid Id { get; set; }
        public string Url { get; set; } = "";
        public string Title { get; set; } = "";
        public string CountryCode { get; set; } = "";
        public string? Note { get; set; }
        public bool IsActive { get; set; }
        public int SortOrder { get; set; }
        public DateTimeOffset CreatedAt { get; set; }
    }

    public sealed class Schedule
    {
        public bool Enabled { get; set; }
        public int IntervalDays { get; set; } = 7;
        public DateTimeOffset? LastPostedAt { get; set; }
        /// <summary>When the next automatic post is due. Null when never posted (⇒ due immediately) or disabled.</summary>
        public DateTimeOffset? NextDueAt { get; set; }
    }

    public sealed class Snapshot
    {
        public Schedule Schedule { get; set; } = new();
        public List<Channel> Channels { get; set; } = [];
        /// <summary>Active channels per country code — the five-per-country cap, counted rather than remembered.</summary>
        public Dictionary<string, int> CountryCounts { get; set; } = [];
        /// <summary>The post exactly as it would be published right now.</summary>
        public string Preview { get; set; } = "";
        /// <summary>True when the bot could actually publish (token present, admin rights, ≥1 active channel).</summary>
        public bool CanPublish { get; set; }
        public string? BlockedReason { get; set; }
    }

    /* ───────────────────────────── reads ───────────────────────────── */

    public async Task<List<Channel>> ListChannelsAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var rows = await conn.QueryAsync<Channel>(new CommandDefinition("""
            select id           as Id,
                   url          as Url,
                   title        as Title,
                   country_code as CountryCode,
                   note         as Note,
                   is_active    as IsActive,
                   sort_order   as SortOrder,
                   created_at   as CreatedAt
            from public.social_channels
            order by country_code, sort_order, created_at
            """, cancellationToken: ct));
        return [.. rows];
    }

    public async Task<Schedule> GetScheduleAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select value::text from public.platform_settings where key = @k", new { k = SettingsKey }, cancellationToken: ct));

        var s = new Schedule();
        if (!string.IsNullOrWhiteSpace(json))
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            s.Enabled = root.TryGetProperty("enabled", out var e) && e.ValueKind == JsonValueKind.True;
            // Clamped, not trusted: a 0 here would make the scheduler post on every tick.
            s.IntervalDays = root.TryGetProperty("interval_days", out var i) && i.TryGetInt32(out var d)
                ? Math.Clamp(d, 1, 365) : 7;
            if (root.TryGetProperty("last_posted_at", out var l) && l.ValueKind == JsonValueKind.String
                && DateTimeOffset.TryParse(l.GetString(), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var when))
                s.LastPostedAt = when;
        }
        // Never posted ⇒ due now. Otherwise last + interval.
        s.NextDueAt = s.LastPostedAt?.AddDays(s.IntervalDays);
        return s;
    }

    /// <summary>Everything the admin panel needs in one round trip, including the exact post text.</summary>
    public async Task<Snapshot> GetSnapshotAsync(CancellationToken ct = default)
    {
        var channels = await ListChannelsAsync(ct);
        var schedule = await GetScheduleAsync(ct);
        var active = channels.Where(c => c.IsActive).ToList();

        var snap = new Snapshot
        {
            Schedule = schedule,
            Channels = channels,
            CountryCounts = active.GroupBy(c => c.CountryCode).ToDictionary(g => g.Key, g => g.Count()),
            Preview = Compose(active),
        };

        if (!telegram.Configured) { snap.BlockedReason = "This environment has no bot token configured."; return snap; }
        if (active.Count == 0) { snap.BlockedReason = "No active channels yet — there is nothing to publish."; return snap; }
        snap.CanPublish = true;
        return snap;
    }

    /// <summary>Compose the post from the current directory, without publishing anything.</summary>
    public async Task<string> ComposeAsync(CancellationToken ct = default)
        => Compose((await ListChannelsAsync(ct)).Where(c => c.IsActive).ToList());

    /* ───────────────────────────── composition ───────────────────────────── */

    /// <summary>
    /// Build the roundup. Text-only by design: this post is a directory, and an image above a list of
    /// links pushes the links themselves below the fold on a phone for no gain.
    ///
    /// <para>Channel names are emitted as anchors rather than bare URLs — a line reading
    /// "Crypto Türkiye" is scannable in a way "https://t.me/cryptotr" is not, and Telegram renders both
    /// as one tap.</para>
    ///
    /// <para>Public and static so it can be tested without a database. This text reaches every
    /// subscriber of the channel; "it looked right when I ran it" is not a standard worth holding it to.</para>
    /// </summary>
    public static string Compose(List<Channel> active)
    {
        var sb = new StringBuilder();
        sb.Append("🍀 <b>Where to get an invitation</b>\n\n");

        if (active.Count == 0)
        {
            // Never published (PublishAsync refuses), but a preview should show what the emptiness means
            // rather than render a headline with nothing under it.
            sb.Append("No founding creators have been approved yet.\n\n");
            sb.Append($"<a href=\"{BecomeCreatorUrl}\">Become a creator →</a>");
            return sb.ToString();
        }

        sb.Append("Hosting a lottery on MY CLOVER takes a channel with 50,000+ followers — or an invitation from a creator who is already in.\n\n");
        sb.Append("These founding creators can send invitations. Ask them, or apply yourself.\n");

        var shown = active.Take(MaxEntriesInPost).ToList();
        string? lastCountry = null;

        foreach (var c in shown)
        {
            if (c.CountryCode != lastCountry)
            {
                sb.Append('\n').Append(Flag(c.CountryCode)).Append(' ')
                  .Append("<b>").Append(TelegramText.Escape(CountryName(c.CountryCode))).Append("</b>\n");
                lastCountry = c.CountryCode;
            }
            // The title is author-supplied, so it is escaped; the URL is CHECK-constrained to t.me at the
            // database, which is what makes it safe to place in an href here.
            sb.Append("   • <a href=\"").Append(c.Url).Append("\">")
              .Append(TelegramText.Escape(c.Title)).Append("</a>\n");
        }

        var hidden = active.Count - shown.Count;
        if (hidden > 0)
            sb.Append("\n<i>…and ").Append(hidden).Append(" more.</i>\n");

        sb.Append('\n').Append($"<a href=\"{BecomeCreatorUrl}\">Become a creator →</a>");
        return sb.ToString();
    }

    /// <summary>
    /// ISO alpha-2 → regional-indicator flag. Pure arithmetic on the code points, so it needs no culture
    /// data — which matters because this project builds with InvariantGlobalization.
    /// </summary>
    private static string Flag(string code)
    {
        if (code.Length != 2) return "🏳";
        var sb = new StringBuilder();
        foreach (var ch in code.ToUpperInvariant())
        {
            if (ch is < 'A' or > 'Z') return "🏳";
            sb.Append(char.ConvertFromUtf32(0x1F1E6 + (ch - 'A')));
        }
        return sb.ToString();
    }

    /// <summary>
    /// English country name, falling back to the code. <see cref="RegionInfo"/> is unreliable under
    /// InvariantGlobalization — it can hand back "Invariant Country" — so the result is sanity-checked
    /// rather than trusted, and the flag beside it carries the meaning either way.
    /// </summary>
    private static string CountryName(string code)
    {
        try
        {
            var name = new RegionInfo(code).EnglishName;
            if (!string.IsNullOrWhiteSpace(name) && !name.Contains("Invariant", StringComparison.OrdinalIgnoreCase))
                return name;
        }
        catch (ArgumentException) { /* not a region this runtime knows */ }
        return code;
    }

    /* ───────────────────────────── publishing ───────────────────────────── */

    /// <summary>
    /// Publish the roundup now and stamp the schedule. Refuses when there is nothing to say — an empty
    /// directory post would tell thousands of subscribers that nobody has been approved, which is the
    /// opposite of what this campaign is for.
    /// </summary>
    /// <param name="actorId">Admin who pressed the button, or null when the scheduler ran it.</param>
    public async Task<TelegramPostResult> PublishAsync(string? actorId, CancellationToken ct = default)
    {
        var active = (await ListChannelsAsync(ct)).Where(c => c.IsActive).ToList();
        if (active.Count == 0)
            return new TelegramPostResult { Ok = false, Error = "No active channels — nothing to publish." };

        var text = Compose(active);
        // Link preview off: the post already ends in a deliberate call to action, and a preview card for
        // become-creator would repeat it at twice the height.
        var result = await telegram.SendMessageAsync(text, linkPreview: false, silent: false, ct: ct);

        if (result.Ok)
        {
            await StampPostedAsync(ct);
            logger.LogInformation(
                "Social directory roundup published ({Count} channels, by {Actor}): message {MessageId}",
                active.Count, actorId ?? "scheduler", result.MessageId);
        }
        else
        {
            // Deliberately NOT stamped on failure: leaving last_posted_at alone means the next tick
            // retries instead of silently skipping a week because one send timed out.
            logger.LogWarning("Social directory roundup failed: {Error}", result.Error);
        }
        return result;
    }

    /// <summary>
    /// The scheduler's entry point: publish only if enabled, due, and there is something to publish.
    /// Every exit is silent by design — this runs every hour and an idle tick is the normal case.
    /// </summary>
    public async Task PublishIfDueAsync(CancellationToken ct = default)
    {
        if (!telegram.Configured) return;

        var schedule = await GetScheduleAsync(ct);
        if (!schedule.Enabled) return;
        if (schedule.NextDueAt is { } due && DateTimeOffset.UtcNow < due) return;

        await PublishAsync(actorId: null, ct);
    }

    /// <summary>Write last_posted_at, preserving whatever else the settings blob holds.</summary>
    private async Task StampPostedAsync(CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition("""
            update public.platform_settings
               set value = jsonb_set(coalesce(value, '{}'::jsonb), '{last_posted_at}', to_jsonb(now()))
             where key = @k
            """, new { k = SettingsKey }, cancellationToken: ct));
    }
}
