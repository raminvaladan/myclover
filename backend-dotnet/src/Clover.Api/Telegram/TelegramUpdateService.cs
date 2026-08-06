using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Telegram;

/// <summary>
/// The bot's only ear: long-polls Telegram and deletes the "X joined the group" / "X left the group"
/// notices in groups an admin has asked it to tidy.
///
/// <para><b>Why this exists at all.</b> Telegram has no setting for it. Those notices are service
/// messages the client writes into the history, and the only way to be rid of them is for an admin to
/// delete each one — which is a bot's job or nobody's.</para>
///
/// <para><b>What it deliberately cannot do.</b> The bot's privacy mode stays ON, so Telegram never sends
/// it ordinary member conversation; it asks for only two update kinds, so Telegram sends nothing else;
/// and <see cref="TelegramMessage"/> has no `text` field, so even a future change to either of those
/// could not make this code start reading what people write. Three independent reasons the platform
/// cannot see the group's chat, rather than one setting somebody might flip.</para>
///
/// <para><b>One poller, ever.</b> Telegram answers 409 Conflict when two processes poll the same token,
/// so this runs in the worker — a single instance — and never in the API, which runs behind a load
/// balancer's worth of assumptions it does not meet.</para>
/// </summary>
public sealed class TelegramUpdateService(Db db, TelegramClient telegram, ILogger<TelegramUpdateService> logger)
{
    private const string SettingsKey = "telegram_updates";

    /// <summary>
    /// The only update kinds we ask Telegram for. Anything absent from this list is never sent — which is
    /// why it is a privacy boundary and not a filter we apply after the fact.
    /// </summary>
    private static readonly string[] AllowedUpdates = ["message", "my_chat_member"];

    public sealed class Group
    {
        public long ChatId { get; set; }
        public string? Title { get; set; }
        public string? BotStatus { get; set; }
        public bool CleanupJoins { get; set; }
        public DateTimeOffset DiscoveredAt { get; set; }
    }

    /* ───────────────────────────── state ───────────────────────────── */

    public async Task<(bool Enabled, long Offset)> GetStateAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string?>(new CommandDefinition(
            "select value::text from public.platform_settings where key = @k", new { k = SettingsKey }, cancellationToken: ct));
        if (string.IsNullOrWhiteSpace(json)) return (false, 0);

        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        var enabled = root.TryGetProperty("enabled", out var e) && e.ValueKind == JsonValueKind.True;
        var offset = root.TryGetProperty("offset", out var o) && o.TryGetInt64(out var v) ? v : 0;
        return (enabled, offset);
    }

    private async Task SaveOffsetAsync(long offset, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition("""
            update public.platform_settings
               set value = jsonb_set(coalesce(value, '{}'::jsonb), '{offset}', to_jsonb(@offset::bigint))
             where key = @k
            """, new { k = SettingsKey, offset }, cancellationToken: ct));
    }

    public async Task<List<Group>> ListGroupsAsync(CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var rows = await conn.QueryAsync<Group>(new CommandDefinition("""
            select chat_id       as ChatId,
                   title         as Title,
                   bot_status    as BotStatus,
                   cleanup_joins as CleanupJoins,
                   discovered_at as DiscoveredAt
            from public.telegram_groups
            order by discovered_at
            """, cancellationToken: ct));
        return [.. rows];
    }

    /* ───────────────────────────── the loop's body ───────────────────────────── */

    /// <summary>
    /// One long-poll cycle. Returns when Telegram has something or the poll times out — the caller loops.
    ///
    /// <para>The offset advances even for updates whose handling failed. A delete can fail for ordinary
    /// reasons (the message is already gone, or older than the 48 hours Telegram lets a bot delete
    /// within), and retrying it forever would pin the poller on one update and stop every later one from
    /// ever being seen.</para>
    /// </summary>
    public async Task PollOnceAsync(CancellationToken ct)
    {
        if (!telegram.Configured) return;

        var (enabled, offset) = await GetStateAsync(ct);
        if (!enabled) return;

        // 10s, not 25: the shared HttpClient aborts at 15, and a long poll that outlives its own client
        // never returns an update at all. See the note on GetUpdatesAsync.
        var env = await telegram.GetUpdatesAsync(offset, AllowedUpdates, timeoutSeconds: 10, ct: ct);
        if (!env.Ok)
        {
            // 409 means a second poller exists — worth saying loudly, because the symptom otherwise is
            // "cleanup works intermittently" as two processes split the update stream between them.
            if (env.ErrorCode == 409)
                logger.LogError("Telegram getUpdates conflict — another process is polling this bot token. {Description}", env.Description);
            return;
        }

        var updates = env.Result;
        if (updates is null || updates.Count == 0) return;

        // Read the groups once per batch rather than per update: a batch is up to 100 updates and they
        // are nearly always all from the same chat.
        var managed = (await ListGroupsAsync(ct)).ToDictionary(g => g.ChatId);

        foreach (var u in updates)
        {
            try { await HandleAsync(u, managed, ct); }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                logger.LogWarning("Telegram update {Id} failed: {Message}", u.UpdateId, e.Message);
            }
            offset = Math.Max(offset, u.UpdateId + 1);
        }

        await SaveOffsetAsync(offset, ct);
    }

    private async Task HandleAsync(TelegramUpdate u, Dictionary<long, Group> managed, CancellationToken ct)
    {
        // The bot was added to, promoted in, or removed from a chat. Recording it is what lets the admin
        // panel offer a group by name instead of asking someone to find its numeric id.
        if (u.MyChatMember?.Chat is { } chat)
        {
            await UpsertGroupAsync(chat.Id, chat.Title, u.MyChatMember.NewChatMember?.Status, ct);
            logger.LogInformation("Telegram membership change in {Title} ({ChatId}): now {Status}",
                chat.Title, chat.Id, u.MyChatMember.NewChatMember?.Status);
            return;
        }

        var msg = u.Message;
        if (msg?.Chat is null) return;

        // Everything that is not a join/leave notice is ignored without being looked at any further.
        if (!msg.IsJoinOrLeaveNotice) return;

        // Discover the group even if cleanup is off, so it can be switched on from the panel later.
        if (!managed.TryGetValue(msg.Chat.Id, out var group))
        {
            await UpsertGroupAsync(msg.Chat.Id, msg.Chat.Title, null, ct);
            return;
        }
        if (!group.CleanupJoins) return;

        var deleted = await telegram.DeleteMessageAsync(msg.Chat.Id, msg.MessageId, ct);
        logger.LogInformation("Join/leave notice in {Title} ({ChatId}) message {MessageId}: {Outcome}",
            msg.Chat.Title, msg.Chat.Id, msg.MessageId, deleted ? "deleted" : "could not delete");
    }

    /// <summary>
    /// Record or refresh a group. The title is refreshed on every sighting (groups get renamed) but
    /// <c>cleanup_joins</c> is never touched here — that is the admin's switch, and a rediscovery must
    /// not turn it back off.
    /// </summary>
    private async Task UpsertGroupAsync(long chatId, string? title, string? status, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition("""
            insert into public.telegram_groups (chat_id, title, bot_status)
            values (@chatId, @title, @status)
            on conflict (chat_id) do update
               set title      = coalesce(excluded.title, public.telegram_groups.title),
                   bot_status = coalesce(excluded.bot_status, public.telegram_groups.bot_status),
                   updated_at = now()
            """, new { chatId, title, status }, cancellationToken: ct));
    }
}
