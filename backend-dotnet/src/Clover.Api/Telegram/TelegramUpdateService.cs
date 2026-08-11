using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Telegram;

/// <summary>
/// The bot's only ear: long-polls Telegram and enforces, per group, the handful of house rules an admin
/// has switched on — clearing join/leave notices, deleting what a bot posts, deleting a member's links,
/// removing a bot somebody added, and keeping the group's name from being changed.
///
/// <para><b>Why this exists at all.</b> Telegram has settings for almost none of it. Join notices are
/// service messages the client writes into the history and only an admin can delete; there is no
/// "members may invite people but not bots" permission; and nothing stops a bot that has been made an
/// administrator from posting. Each guard below is the workaround for a missing switch.</para>
///
/// <para><b>🩸 The bot-guard half, and the promise it CANNOT keep.</b> The Bot API documents that "bots
/// generally cannot see messages from other bots", and that holds even for an admin bot, which otherwise
/// receives every message in its group. <b>A message genuinely sent by a third-party bot never reaches
/// this code and cannot be deleted by it.</b> No implementation changes that — including making our bot an
/// administrator, which changes what it may do and not what it is shown. What the guard does catch is
/// bot-authored content a HUMAN pushes into the chat through an inline bot — which is most of what group
/// ad-spam is in practice, because a plain account cannot attach the inline keyboard those join buttons
/// sit on. <see cref="AddedBots"/> is the honest answer to the rest: a bot that cannot be silenced can
/// still be removed the moment it is added.</para>
///
/// <para><b>What it reads, and what it still does not.</b> 🩸 This paragraph used to say the message type
/// had no `text` field at all, so not a word of anybody's writing could be seen. <b>That stopped being
/// true on 2026-08-11</b>, and pretending otherwise in a comment is how a privacy claim becomes a lie:
/// links to MY CLOVER's own site now survive the link guard, an allowlist is a rule about where a link
/// POINTS, and a bare pasted address exists nowhere except inside the message text. So `text` and
/// `caption` are modelled — and read by exactly one method, <see cref="LinkTargets"/>, which returns only
/// the spans Telegram itself marked as links. The words around them are never returned, never logged and
/// never stored, and a contract test feeds a sentence containing a name and a phone number through it to
/// prove only the URL comes back. Two other exceptions are stated rather than buried:
/// <see cref="TelegramMessage.NewChatTitle"/>, the group's own name for the title lock, and a
/// <c>text_link</c>'s target, which must be read INSTEAD of its visible words — "myclover.win" written
/// over a link to somewhere else is the ordinary shape of phishing.</para>
///
/// <para>⚠️ Two weaker guarantees that used to be claimed here are corrected rather than repeated:
/// privacy mode does NOT keep member messages away from a bot that is a group ADMIN (Telegram exempts
/// admin bots, and ours is one), and "message" was always among the update kinds requested. The absence
/// of message text used to be the reason that held on its own; now that it is gone, the guarantee is
/// enforced in code and by test — one reader, link spans only — instead of by a missing field.</para>
///
/// <para><b>One poller, ever.</b> Telegram answers 409 Conflict when two processes poll the same token,
/// so this runs in the worker — a single instance — and never in the API, which runs behind a load
/// balancer's worth of assumptions it does not meet.</para>
/// </summary>
public sealed class TelegramUpdateService(
    Db db,
    TelegramClient telegram,
    TelegramGuardState guards,
    ILogger<TelegramUpdateService> logger)
{
    private const string SettingsKey = "telegram_updates";

    /// <summary>
    /// The only update kinds we ask Telegram for. Anything absent from this list is never sent — which is
    /// why it is a privacy boundary and not a filter we apply after the fact.
    ///
    /// <para><c>edited_message</c> is here because the guards would otherwise be trivially defeated:
    /// send something harmless, let it pass, then edit the link in. An edit arrives as its own update and
    /// is judged by the same rules as the original.</para>
    /// </summary>
    private static readonly string[] AllowedUpdates = ["message", "edited_message", "my_chat_member"];

    /// <summary>
    /// The entity kinds that mean "there is a link in here". <c>url</c> is a bare address Telegram parsed
    /// out of the text; <c>text_link</c> is one hidden behind words.
    ///
    /// <para><c>mention</c> (@someone) is deliberately NOT in this list. It is technically a t.me link,
    /// but it is also how members address each other, and a guard that deleted every message where one
    /// person tagged another would be read as the group being broken.</para>
    /// </summary>
    private static readonly HashSet<string> LinkEntities =
        new(StringComparer.OrdinalIgnoreCase) { "url", "text_link" };

    /// <summary>
    /// The hosts a member's link may point at and survive: MY CLOVER's own site, and nothing else.
    ///
    /// <para>Ramin's ask, 2026-08-11: "any link starting with <c>https://myclover.win/</c> must not be
    /// deleted, the rest must be." Members share their own lottery and match links constantly, and a guard
    /// that ate those was deleting the traffic the group exists to carry.</para>
    ///
    /// <para>🩸 <b>Matched on the parsed HOST, never as a string prefix.</b> <c>https://myclover.win.evil.com/x</c>
    /// starts with our address and belongs to somebody else; so does <c>https://evil.com/?go=https://myclover.win/</c>.
    /// A prefix test waves both through, and an allowlist that can be walked past is worse than none because
    /// it is trusted. Subdomains are deliberately NOT included — <c>stats.myclover.win</c> is the analytics
    /// console, not something a member has any reason to post.</para>
    /// </summary>
    private static readonly HashSet<string> OurHosts =
        new(StringComparer.OrdinalIgnoreCase) { "myclover.win", "www.myclover.win" };

    public sealed class Group
    {
        public long ChatId { get; set; }
        public string? Title { get; set; }
        public string? BotStatus { get; set; }
        public bool CleanupJoins { get; set; }
        public bool GuardBots { get; set; }
        public bool GuardLinks { get; set; }
        public bool GuardBotAdds { get; set; }
        public bool LockTitle { get; set; }
        public string? LockedTitle { get; set; }
        public bool BlockMemberInvites { get; set; }
        public DateTimeOffset DiscoveredAt { get; set; }

        /// <summary>True when Telegram itself has to be told something about this group's permissions.</summary>
        [System.Text.Json.Serialization.JsonIgnore]
        public bool WantsPermissionLock => LockTitle || BlockMemberInvites;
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
            select chat_id              as ChatId,
                   title                as Title,
                   bot_status           as BotStatus,
                   cleanup_joins        as CleanupJoins,
                   guard_bots           as GuardBots,
                   guard_links          as GuardLinks,
                   guard_bot_adds       as GuardBotAdds,
                   lock_title           as LockTitle,
                   locked_title         as LockedTitle,
                   block_member_invites as BlockMemberInvites,
                   discovered_at        as DiscoveredAt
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

        // Telegram-side permissions are pushed on a timer rather than on an update, because the groups
        // that most need locking are the quiet ones — waiting for somebody to speak before enforcing
        // "members may not rename this group" would leave the lock off for as long as nobody spoke.
        if (guards.DueForSync(DateTimeOffset.UtcNow))
            await SyncPermissionsAsync(ct);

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

    /// <summary>
    /// Write each locked group's default member permissions to Telegram, for the groups where that has
    /// not already been done with these exact settings.
    ///
    /// <para>Idempotent and re-run after every restart, because the alternative — recording "done" in the
    /// database — would quietly stop enforcing if someone changed the permissions in the Telegram client
    /// afterwards. Re-sending an unchanged permission set costs one API call per group per process.</para>
    /// </summary>
    private async Task SyncPermissionsAsync(CancellationToken ct)
    {
        List<Group> groups;
        try { groups = await ListGroupsAsync(ct); }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            logger.LogWarning("Telegram permission sync could not read groups: {Message}", e.Message);
            return;
        }

        foreach (var g in groups)
        {
            if (!g.WantsPermissionLock) continue;

            var allowChangeInfo = !g.LockTitle;
            var allowInvites = !g.BlockMemberInvites;
            if (!guards.NeedsPermissionPush(g.ChatId, allowChangeInfo, allowInvites)) continue;

            var res = await telegram.SetChatPermissionsAsync(g.ChatId, allowChangeInfo, allowInvites, ct);
            if (res.Ok)
            {
                guards.PermissionsPushed(g.ChatId, allowChangeInfo, allowInvites);
                logger.LogInformation(
                    "Telegram permissions applied to {Title} ({ChatId}): members may change info = {Info}, may invite = {Invite}",
                    g.Title, g.ChatId, allowChangeInfo, allowInvites);
            }
            else
            {
                // Not recorded ⇒ retried on the next sync. The usual cause is the bot not being an
                // administrator with "Change group info", and that is worth reading verbatim.
                logger.LogWarning("Telegram permissions rejected for {Title} ({ChatId}): {Description}",
                    g.Title, g.ChatId, res.Description);
            }
        }
    }

    private async Task HandleAsync(TelegramUpdate u, Dictionary<long, Group> managed, CancellationToken ct)
    {
        // The bot was added to, promoted in, or removed from a chat. Recording it is what lets the admin
        // panel offer a group by name instead of asking someone to find its numeric id.
        if (u.MyChatMember?.Chat is { } chat)
        {
            await UpsertGroupAsync(chat.Id, chat.Title, u.MyChatMember.NewChatMember?.Status, ct);
            // A membership change is also the moment other promotions and demotions tend to happen.
            guards.ForgetAdmins(chat.Id);
            logger.LogInformation("Telegram membership change in {Title} ({ChatId}): now {Status}",
                chat.Title, chat.Id, u.MyChatMember.NewChatMember?.Status);
            return;
        }

        // An edit is judged exactly like the message it replaces — see AllowedUpdates.
        var msg = u.Message ?? u.EditedMessage;
        if (msg?.Chat is null) return;

        // Discover the group even when every switch is off, so it can be turned on from the panel later.
        if (!managed.TryGetValue(msg.Chat.Id, out var group))
        {
            await UpsertGroupAsync(msg.Chat.Id, msg.Chat.Title, null, ct);
            return;
        }

        if (await HandleServiceMessageAsync(msg, group, ct)) return;

        // Bot-authored, and not ours. Checked BEFORE the link guard and without regard to whether the
        // author is an administrator: "no bot but ours posts here" is the rule, and an admin badge on a
        // bot does not change it. `via_bot` is checked first inside Culprit and matters more — a plain
        // account cannot attach the inline keyboard that group ad-spam is built on, so a human pushing a
        // bot's payload into the chat arrives with a HUMAN `from` and only `via_bot` gives it away.
        if (group.GuardBots && Culprit(msg, telegram.BotId) is { } culprit)
        {
            var deleted = await telegram.DeleteMessageAsync(msg.Chat.Id, msg.MessageId, ct);
            // The label is a username or a numeric id. Never any part of what the message said.
            logger.LogInformation("Bot post by {Culprit} in {Title} ({ChatId}) message {MessageId}: {Outcome}",
                culprit, msg.Chat.Title, msg.Chat.Id, msg.MessageId, deleted ? "deleted" : "could not delete");
            return;
        }

        if (group.GuardLinks) await GuardLinkAsync(msg, ct);
    }

    /// <summary>
    /// The service notices — somebody joined, somebody left, somebody renamed the group. Returns true when
    /// this message was one of them and no further guard should look at it.
    /// </summary>
    private async Task<bool> HandleServiceMessageAsync(TelegramMessage msg, Group group, CancellationToken ct)
    {
        var chatId = msg.Chat!.Id;

        if (msg.NewChatTitle is { } renamed)
        {
            if (!group.LockTitle) return true;

            // Restore first, delete second: the restore itself produces another rename notice, and doing
            // it in this order means the group spends no time carrying the name it was given.
            if (group.LockedTitle is { Length: > 0 } locked && !string.Equals(renamed, locked, StringComparison.Ordinal))
            {
                var restored = await telegram.SetChatTitleAsync(chatId, locked, ct);
                logger.LogInformation("Group {ChatId} was renamed; restoring the locked name: {Outcome}",
                    chatId, restored.Ok ? "restored" : restored.Description);
            }

            await telegram.DeleteMessageAsync(chatId, msg.MessageId, ct);
            return true;
        }

        if (!msg.IsJoinOrLeaveNotice) return false;

        // A bot somebody added. Removing it is the only thing that works: Telegram will not show us its
        // messages to delete, and there is no permission that allows member invites but forbids bots.
        List<TelegramBotIdentity> intruders = group.GuardBotAdds ? AddedBots(msg, telegram.BotId) : [];
        foreach (var bot in intruders)
        {
            var banned = await telegram.BanChatMemberAsync(chatId, bot.Id, ct);
            logger.LogInformation("Bot {Label} was added to {Title} ({ChatId}) and is being removed: {Outcome}",
                bot.Label, msg.Chat.Title, chatId, banned.Ok ? "removed" : banned.Description);
        }

        // The notice goes when the admin asked for a tidy chat, and also whenever we just removed a bot —
        // leaving "X added @spam_bot" behind would advertise exactly what was being kept out.
        if (group.CleanupJoins || intruders.Count > 0)
        {
            var tidied = await telegram.DeleteMessageAsync(chatId, msg.MessageId, ct);
            logger.LogInformation("Join/leave notice in {Title} ({ChatId}) message {MessageId}: {Outcome}",
                msg.Chat.Title, chatId, msg.MessageId, tidied ? "deleted" : "could not delete");
        }

        return true;
    }

    /// <summary>
    /// Delete a member's message that carries a link — unless every link in it points at MY CLOVER's own
    /// site, the sender administers the group, or the sender is us.
    ///
    /// <para>The site allowlist is <see cref="OurHosts"/> and the reasoning is there. It is what makes the
    /// guard usable in a community group: members post their own lottery and match links all day, and those
    /// are the messages the group is for.</para>
    ///
    /// <para>The admin exemption is the difference between a spam guard and a broken group: moderators
    /// post links on purpose, and this is a community whose own channel link is the point. It costs one
    /// <c>getChatAdministrators</c> per group per five minutes, cached in
    /// <see cref="TelegramGuardState"/>.</para>
    ///
    /// <para>When that lookup fails the guard does nothing at all. Failing the other way would delete a
    /// moderator's post because Telegram was briefly unreachable, and an over-eager delete cannot be
    /// undone — a link that survives can always be removed by hand.</para>
    /// </summary>
    private async Task GuardLinkAsync(TelegramMessage msg, CancellationToken ct)
    {
        if (!HasForeignLink(msg)) return;

        // Our own announcements are links, and they are the reason the channel exists.
        var senderId = msg.From?.Id;
        if (senderId is null || senderId == telegram.BotId) return;

        var chatId = msg.Chat!.Id;
        var admins = await AdminsAsync(chatId, ct);
        if (admins is null || admins.Count == 0) return;   // unknown ⇒ do nothing, see the note above
        if (admins.Contains(senderId.Value)) return;

        var deleted = await telegram.DeleteMessageAsync(chatId, msg.MessageId, ct);
        // Who and where — never the link itself. The code CAN name it now (that is what the allowlist
        // reads), which is exactly why it must not be logged: a log line is where message content leaks
        // out of a module that is otherwise careful with it.
        logger.LogInformation("Link from {Sender} in {Title} ({ChatId}) message {MessageId}: {Outcome}",
            msg.From!.Label, msg.Chat.Title, chatId, msg.MessageId, deleted ? "deleted" : "could not delete");
    }

    /// <summary>The group's admin ids, from cache when fresh. Null when Telegram could not be asked.</summary>
    private async Task<HashSet<long>?> AdminsAsync(long chatId, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        if (guards.TryGetAdmins(chatId, now) is { } cached) return cached;

        var members = await telegram.GetChatAdministratorsAsync(chatId, ct);
        if (members.Count == 0) return null;

        var ids = members.Where(m => m.User is not null).Select(m => m.User!.Id).ToHashSet();
        guards.RememberAdmins(chatId, ids, now);
        return ids;
    }

    /* ───────────────────────────── the pure decisions ───────────────────────────── */

    /// <summary>
    /// Which bot authored this, or null when nothing did — and null for our own bot, always.
    ///
    /// <para>Our own id is compared before anything else because getting it wrong is the one failure that
    /// matters here: a guard that deleted MY CLOVER's own announcements would be worse than no guard.
    /// <see cref="TelegramClient.BotId"/> is 0 when unconfigured, and 0 never equals a real sender id, so
    /// an unconfigured bot deletes nothing rather than everything.</para>
    ///
    /// <para>Nothing here consults the sender's status in the group. That is the point: a bot that has
    /// been made an administrator is still a bot, and still may not post.</para>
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
    /// Does this message contain a link? Answered from the entity <i>types</i> Telegram sends alongside the
    /// text, in both the text and a caption — never from the text, which this platform does not receive.
    /// </summary>
    /// <remarks>Public and static for the same reason as <see cref="Culprit"/>.</remarks>
    public static bool HasLink(TelegramMessage msg)
        => Contains(msg.Entities) || Contains(msg.CaptionEntities);

    private static bool Contains(List<TelegramMessageEntity>? entities)
        => entities is not null && entities.Any(e => e.Type is not null && LinkEntities.Contains(e.Type));

    /// <summary>
    /// Does this message carry a link that is not MY CLOVER's own? This is what the guard deletes on.
    ///
    /// <para>One foreign link condemns the whole message, because the message is what gets deleted and
    /// "our link plus a spam link" is the shape spam takes the moment an allowlist exists. A member who
    /// only posted our own addresses keeps their message.</para>
    ///
    /// <para>⚠️ A link whose destination cannot be established counts as foreign. The alternative — treat
    /// what we failed to parse as ours — makes the allowlist opt-out, and anything unparseable becomes the
    /// way through it. Note this is the opposite default from the admin lookup in
    /// <see cref="GuardLinkAsync"/>, which does nothing when it fails: there, uncertainty is about WHO and
    /// the risk is deleting a moderator; here it is about WHERE, and the message is already known to carry
    /// a link a member posted.</para>
    /// </summary>
    /// <remarks>Public and static for the same reason as <see cref="Culprit"/>.</remarks>
    public static bool HasForeignLink(TelegramMessage msg)
        => LinkTargets(msg).Any(t => !IsOurLink(t));

    /// <summary>
    /// The destination of every link in the message — and nothing else out of what was written.
    ///
    /// <para>This is the ONLY code that reads <see cref="TelegramMessage.Text"/> or
    /// <see cref="TelegramMessage.Caption"/>, and it reads only the spans Telegram itself marked as links.
    /// A <c>text_link</c> carries its target directly; a bare <c>url</c> is an offset into the text, so the
    /// span is cut out. Words around the link are never returned, and a test asserts it.</para>
    ///
    /// <para>An entity that points outside the string it indexes yields <c>""</c> rather than throwing —
    /// unverifiable, and therefore foreign. Telegram's offsets are UTF-16 code units, the same units C#
    /// indexes with, but a caption entity paired with a null caption is still reachable.</para>
    /// </summary>
    /// <remarks>Public and static for the same reason as <see cref="Culprit"/>.</remarks>
    public static List<string> LinkTargets(TelegramMessage msg)
    {
        var targets = new List<string>();
        Collect(msg.Entities, msg.Text, targets);
        Collect(msg.CaptionEntities, msg.Caption, targets);
        return targets;

        static void Collect(List<TelegramMessageEntity>? entities, string? source, List<string> into)
        {
            if (entities is null) return;
            foreach (var e in entities)
            {
                if (e.Type is null || !LinkEntities.Contains(e.Type)) continue;

                // text_link: Telegram hands us the target, and the visible words are irrelevant.
                if (e.Url is { Length: > 0 }) { into.Add(e.Url); continue; }

                // url: the address is the span itself.
                if (source is null || e.Offset < 0 || e.Length <= 0 || e.Offset + e.Length > source.Length)
                {
                    into.Add("");            // cannot be read ⇒ cannot be ours
                    continue;
                }
                into.Add(source.Substring(e.Offset, e.Length));
            }
        }
    }

    /// <summary>
    /// Does this destination belong to MY CLOVER? Parsed, then compared on <see cref="Uri.Host"/> against
    /// <see cref="OurHosts"/> — never with <c>StartsWith</c>, see the note there.
    ///
    /// <para>A bare address ("myclover.win/browse") has no scheme and will not parse as absolute, so one is
    /// assumed — Telegram marks it as a link either way. Anything that is not http(s) after that is
    /// foreign: a <c>tg://</c> or <c>javascript:</c> target is not our website whatever it says.</para>
    /// </summary>
    /// <remarks>Public and static for the same reason as <see cref="Culprit"/>.</remarks>
    public static bool IsOurLink(string? target)
    {
        if (string.IsNullOrWhiteSpace(target)) return false;

        var candidate = target.Trim();
        if (!candidate.Contains("://", StringComparison.Ordinal)) candidate = "https://" + candidate;

        if (!Uri.TryCreate(candidate, UriKind.Absolute, out var uri)) return false;
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return false;

        return OurHosts.Contains(uri.Host);
    }

    /// <summary>
    /// The bots in a join notice, ours excluded — the accounts to remove when a member adds a bot.
    ///
    /// <para>Empty when the platform has no token (<paramref name="ourBotId"/> is 0), so an unconfigured
    /// deployment removes nobody rather than everybody, exactly as <see cref="Culprit"/> does.</para>
    /// </summary>
    /// <remarks>Public and static for the same reason as <see cref="Culprit"/>.</remarks>
    public static List<TelegramBotIdentity> AddedBots(TelegramMessage msg, long ourBotId)
    {
        if (ourBotId == 0 || msg.NewChatMembers is not { Count: > 0 } joined) return [];
        return [.. joined.Where(m => m.IsBot && m.Id != ourBotId)];
    }

    /* ───────────────────────────── persistence ───────────────────────────── */

    /// <summary>
    /// Record or refresh a group. The title is refreshed on every sighting (groups get renamed) but no
    /// switch is ever touched here — those are the admin's, and a rediscovery must not turn one back off.
    ///
    /// <para><c>locked_title</c> is filled in on the first sighting after the title lock is switched on,
    /// and never overwritten afterwards: it is the name the group is being held to, so a rename must not
    /// be allowed to become the new baseline.</para>
    /// </summary>
    private async Task UpsertGroupAsync(long chatId, string? title, string? status, CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition("""
            insert into public.telegram_groups (chat_id, title, bot_status, locked_title)
            values (@chatId, @title, @status, @title)
            on conflict (chat_id) do update
               set title        = coalesce(excluded.title, public.telegram_groups.title),
                   bot_status   = coalesce(excluded.bot_status, public.telegram_groups.bot_status),
                   locked_title = case
                                    when public.telegram_groups.lock_title
                                     and public.telegram_groups.locked_title is null
                                    then coalesce(excluded.title, public.telegram_groups.title)
                                    else public.telegram_groups.locked_title
                                  end,
                   updated_at   = now()
            """, new { chatId, title, status }, cancellationToken: ct));
    }
}
