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
/// <para><b>🩸 The bot-guard half, and the promise it CANNOT keep.</b> The Bot API documents that "bots
/// generally cannot see messages from other bots", and that holds even for an admin bot, which otherwise
/// receives every message in its group. <b>A message genuinely sent by a third-party bot never reaches
/// this code and cannot be deleted by it.</b> No implementation changes that. What the guard does catch
/// is bot-authored content a HUMAN pushes into the chat through an inline bot — which is most of what
/// group ad-spam is in practice, because a plain account cannot attach the inline keyboard those join
/// buttons sit on. The admin panel states the limit rather than implying a blanket block.</para>
///
/// <para><b>What it still cannot read.</b> <see cref="TelegramMessage"/> has no `text` field, so this code
/// cannot see a single word of what anybody writes — it can tell a bot's post from a person's, and keeps
/// neither. That is the privacy property worth defending, and it is unconditional.</para>
///
/// <para>⚠️ Two weaker guarantees that used to be claimed here are corrected rather than repeated:
/// privacy mode does NOT keep member messages away from a bot that is a group ADMIN (Telegram exempts
/// admin bots, and ours is one), and "message" was always among the update kinds requested. The absence
/// of a `text` field is the reason that actually holds on its own.</para>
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
        public bool GuardBots { get; set; }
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
                   guard_bots    as GuardBots,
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

        // Discover the group even when every switch is off, so it can be turned on from the panel later.
        if (!managed.TryGetValue(msg.Chat.Id, out var group))
        {
            await UpsertGroupAsync(msg.Chat.Id, msg.Chat.Title, null, ct);
            return;
        }

        if (msg.IsJoinOrLeaveNotice)
        {
            if (!group.CleanupJoins) return;
            var tidied = await telegram.DeleteMessageAsync(msg.Chat.Id, msg.MessageId, ct);
            logger.LogInformation("Join/leave notice in {Title} ({ChatId}) message {MessageId}: {Outcome}",
                msg.Chat.Title, msg.Chat.Id, msg.MessageId, tidied ? "deleted" : "could not delete");
            return;
        }

        if (!group.GuardBots) return;

        // Bot-authored, and not ours. `via_bot` is checked first and matters more: a plain account cannot
        // attach the inline keyboard that group ad-spam is built on, so a human pushing a bot's payload
        // into the chat arrives with a HUMAN `from` and only `via_bot` gives it away.
        var culprit = Culprit(msg, telegram.BotId);
        if (culprit is null) return;

        var deleted = await telegram.DeleteMessageAsync(msg.Chat.Id, msg.MessageId, ct);
        // The label is a username or a numeric id. Never any part of what the message said.
        logger.LogInformation("Bot post by {Culprit} in {Title} ({ChatId}) message {MessageId}: {Outcome}",
            culprit, msg.Chat.Title, msg.Chat.Id, msg.MessageId, deleted ? "deleted" : "could not delete");
    }

    /// <summary>
    /// Which bot authored this, or null when nothing did — and null for our own bot, always.
    ///
    /// <para>Our own id is compared before anything else because getting it wrong is the one failure that
    /// matters here: a guard that deleted MY CLOVER's own announcements would be worse than no guard.
    /// <see cref="TelegramClient.BotId"/> is 0 when unconfigured, and 0 never equals a real sender id, so
    /// an unconfigured bot deletes nothing rather than everything.</para>
    /// </summary>
    /// <remarks>Public and static so the contract tests can hold it to the cases above without a poller,
    /// a token or a database — the decision is pure, and that is the point.</remarks>
    public static string? Culprit(TelegramMessage msg, long ourBotId)
    {
        if (ourBotId == 0) return null;
        if (msg.ViaBot is { } via) return via.Id == ourBotId ? null : via.Label;
        if (msg.From is { IsBot: true } from) return from.Id == ourBotId ? null : from.Label;
        return null;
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
