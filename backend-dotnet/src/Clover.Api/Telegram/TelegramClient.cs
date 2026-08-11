using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Clover.Core.Config;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Clover.Api.Telegram;

/// <summary>
/// Typed client for the Telegram Bot API — the one place MY CLOVER talks to the public channel.
///
/// <para><b>Nothing here throws.</b> Every method returns a result object carrying Telegram's own error
/// text. The caller is either an admin who pressed a button (and needs to read "not enough rights"
/// verbatim) or, later, an announcement hook on the draw path — which must never be able to fail a draw
/// because a social network was unreachable.</para>
///
/// <para><b>Two properties of the Bot API this class exists to absorb:</b></para>
/// <list type="number">
///   <item>The token is part of the URL PATH (<c>/bot{token}/{method}</c>), not a header. That makes the
///   request URI a secret — see the <c>RemoveAllLoggers()</c> note at the DI registration, without which
///   the default IHttpClientFactory logger writes the full token into the process log at Information
///   level. Nothing in this file logs a URL.</item>
///   <item>A logical failure still answers <b>HTTP 200</b>. <c>ok:false</c> in the body is the only
///   reliable verdict, so <see cref="CallAsync{T}"/> reads the envelope rather than the status code.</item>
/// </list>
/// </summary>
public sealed class TelegramClient(HttpClient http, IOptions<CloverOptions> options, ILogger<TelegramClient> logger)
{
    private readonly CloverOptions.TelegramOptions _cfg = options.Value.Telegram;

    /// <summary>Explicit, minimal serializer: payload properties are already written in Telegram's snake_case.</summary>
    private static readonly JsonSerializerOptions Json = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>True when this environment has a token and a target channel; false ⇒ every call is a no-op.</summary>
    public bool Configured => _cfg.Configured;

    /// <summary>Public channel link (https://t.me/…), or empty when no username is configured.</summary>
    public string ChannelUrl => _cfg.ChannelUrl;

    /// <summary>
    /// Our own bot's user id — the digits before the colon in the token, which is exactly what
    /// <c>getMe</c> would return.
    ///
    /// <para>Taken from the token rather than fetched because the guard below compares against it on
    /// every message: a network call would need caching, and a cache that failed to fill would leave
    /// <c>BotId</c> at 0, where "is this our bot?" answers no and the bot starts deleting its OWN posts.
    /// A value derived from the secret cannot be missing while the secret is present.</para>
    ///
    /// <para>0 when unconfigured or malformed, and every caller treats 0 as "do not act".</para>
    /// </summary>
    public long BotId =>
        long.TryParse(_cfg.BotToken.Split(':', 2)[0], out var id) ? id : 0;

    /* ───────────────────────────── transport ───────────────────────────── */

    /// <summary>
    /// POST one Bot API method and return its envelope. Network failures, timeouts and malformed bodies are
    /// folded into the same <c>ok:false</c> shape as an API-level rejection, so callers have exactly one
    /// failure path to handle.
    /// </summary>
    private async Task<TelegramEnvelope<T>> CallAsync<T>(string method, object? payload, CancellationToken ct)
    {
        try
        {
            // The token lives in the path. This string is a credential — never log it, never put it in an
            // exception message, never surface it to an admin panel.
            var url = $"{_cfg.ApiBaseUrl.TrimEnd('/')}/bot{_cfg.BotToken}/{method}";
            using var res = await http.PostAsJsonAsync(url, payload ?? new { }, Json, ct);
            var env = await res.Content.ReadFromJsonAsync<TelegramEnvelope<T>>(cancellationToken: ct);
            if (env is null)
                return new TelegramEnvelope<T> { Ok = false, Description = $"{method}: empty response from Telegram" };
            if (!env.Ok)
                // Description is Telegram's, not ours, and contains no credential — safe to log and to show.
                logger.LogWarning("Telegram {Method} rejected: {Code} {Description}", method, env.ErrorCode, env.Description);
            return env;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw; // caller-initiated cancellation is not a Telegram failure
        }
        catch (Exception e)
        {
            // Message only — an inner exception can carry the request URI, and the URI carries the token.
            logger.LogWarning("Telegram {Method} failed: {Message}", method, e.Message);
            return new TelegramEnvelope<T> { Ok = false, Description = $"Telegram unreachable ({e.GetType().Name})" };
        }
    }

    /* ───────────────────────────── read-only probe ───────────────────────────── */

    /// <summary>
    /// Verify the connection <b>without publishing anything</b>: who the token belongs to, which channel it
    /// resolves to, how many subscribers are on the other side, and whether the bot may post.
    ///
    /// <para>This is the only sanctioned way to test the integration. The channel is live with thousands of
    /// real members, so a throwaway "test post" is not a diagnostic — it is a message to an audience. Every
    /// call below is a read.</para>
    ///
    /// <para>Runs sequentially and stops at the first failure: each step depends on the previous one
    /// having resolved, and a single first error attributes the problem far better than four parallel ones.</para>
    /// </summary>
    public async Task<TelegramStatus> ProbeAsync(CancellationToken ct = default)
    {
        var status = new TelegramStatus
        {
            Configured = _cfg.Configured,
            ChannelUrl = string.IsNullOrEmpty(_cfg.ChannelUrl) ? null : _cfg.ChannelUrl,
            ChannelUsername = string.IsNullOrWhiteSpace(_cfg.ChannelUsername) ? null : _cfg.ChannelUsername.TrimStart('@'),
        };
        if (!_cfg.Configured)
        {
            status.Error = "No bot token configured in this environment.";
            return status;
        }

        var me = await CallAsync<TelegramBotIdentity>("getMe", null, ct);
        if (!me.Ok || me.Result is null) { status.Error = me.Description ?? "getMe failed"; return status; }
        status.BotId = me.Result.Id;
        status.BotUsername = me.Result.Username;

        var chat = await CallAsync<TelegramChat>("getChat", new { chat_id = _cfg.ChannelId }, ct);
        if (!chat.Ok || chat.Result is null) { status.Error = chat.Description ?? "getChat failed"; return status; }
        status.ChatId = chat.Result.Id;
        status.ChannelTitle = chat.Result.Title;
        if (!string.IsNullOrWhiteSpace(chat.Result.Username)) status.ChannelUsername = chat.Result.Username;

        // Subscriber count is informational — a failure here must not mask an otherwise healthy connection.
        var count = await CallAsync<int>("getChatMemberCount", new { chat_id = _cfg.ChannelId }, ct);
        if (count.Ok) status.MemberCount = count.Result;

        var member = await CallAsync<TelegramChatMember>(
            "getChatMember", new { chat_id = _cfg.ChannelId, user_id = me.Result.Id }, ct);
        if (!member.Ok || member.Result is null) { status.Error = member.Description ?? "getChatMember failed"; return status; }
        status.BotStatus = member.Result.Status;
        status.CanPostMessages = member.Result.CanPostMessages;
        status.CanEditMessages = member.Result.CanEditMessages;
        status.CanDeleteMessages = member.Result.CanDeleteMessages;

        // "administrator" alone is not enough — an admin without can_post_messages fails every send with a
        // 400 that reads like a bug. Report the real capability, not the title.
        if (!string.Equals(member.Result.Status, "administrator", StringComparison.OrdinalIgnoreCase))
            status.Error = $"The bot is '{member.Result.Status}' in the channel, not an administrator.";
        else if (!member.Result.CanPostMessages)
            status.Error = "The bot is an administrator but lacks the 'Post messages' right.";
        else
            status.Ready = true;

        return status;
    }

    /* ───────────────────────────── publishing ───────────────────────────── */

    /// <summary>
    /// Publish a text post. <paramref name="body"/> is author text — it is escaped and re-opened against the
    /// formatting allowlist by <see cref="TelegramText.ToHtml"/>, so a stray <c>&amp;</c> can never reject
    /// the post.
    /// </summary>
    /// <param name="body">Author text, up to <see cref="TelegramText.MessageLimit"/> visible characters.</param>
    /// <param name="linkPreview">Let Telegram render a preview card for the first link in the body.</param>
    /// <param name="silent">Post without a notification sound — for low-value updates on a large channel.</param>
    /// <param name="buttonText">Optional inline button label; requires <paramref name="buttonUrl"/>.</param>
    /// <param name="buttonUrl">Optional inline button target (http/https only).</param>
    public async Task<TelegramPostResult> SendMessageAsync(
        string body,
        bool linkPreview = true,
        bool silent = false,
        string? buttonText = null,
        string? buttonUrl = null,
        CancellationToken ct = default)
    {
        if (!_cfg.Configured) return new TelegramPostResult { Ok = false, Error = "Telegram is not configured in this environment." };
        if (string.IsNullOrWhiteSpace(body)) return new TelegramPostResult { Ok = false, Error = "The post is empty." };

        var visible = TelegramText.VisibleLength(body);
        if (visible > TelegramText.MessageLimit)
            return new TelegramPostResult { Ok = false, Error = $"Too long — {visible} characters, Telegram allows {TelegramText.MessageLimit}." };

        var env = await CallAsync<TelegramMessage>("sendMessage", new
        {
            chat_id = _cfg.ChannelId,
            text = TelegramText.ToHtml(body),
            parse_mode = "HTML",
            link_preview_options = new { is_disabled = !linkPreview },
            disable_notification = silent,
            reply_markup = BuildButton(buttonText, buttonUrl),
        }, ct);

        return ToResult(env);
    }

    /// <summary>
    /// Publish a photo with a caption. Telegram fetches <paramref name="photoUrl"/> itself, so the image must
    /// be reachable from the public internet — a localhost or private-network URL fails with "wrong file
    /// identifier/HTTP URL specified", which reads like a bad-image error but is a reachability one.
    ///
    /// <para>The caption limit is <see cref="TelegramText.CaptionLimit"/> — a quarter of a text post's. A
    /// body written for <see cref="SendMessageAsync"/> will usually not fit here, which is why the caller
    /// is told the number rather than silently truncated.</para>
    /// </summary>
    public async Task<TelegramPostResult> SendPhotoAsync(
        string photoUrl,
        string? caption = null,
        bool silent = false,
        string? buttonText = null,
        string? buttonUrl = null,
        CancellationToken ct = default)
    {
        if (!_cfg.Configured) return new TelegramPostResult { Ok = false, Error = "Telegram is not configured in this environment." };
        if (!IsHttpUrl(photoUrl)) return new TelegramPostResult { Ok = false, Error = "The image URL must be a public http(s) address." };

        var visible = TelegramText.VisibleLength(caption);
        if (visible > TelegramText.CaptionLimit)
            return new TelegramPostResult { Ok = false, Error = $"Caption too long — {visible} characters, Telegram allows {TelegramText.CaptionLimit} on a photo." };

        var env = await CallAsync<TelegramMessage>("sendPhoto", new
        {
            chat_id = _cfg.ChannelId,
            photo = photoUrl,
            caption = string.IsNullOrWhiteSpace(caption) ? null : TelegramText.ToHtml(caption),
            parse_mode = "HTML",
            disable_notification = silent,
            reply_markup = BuildButton(buttonText, buttonUrl),
        }, ct);

        return ToResult(env);
    }

    /* ───────────────────────────── receiving ───────────────────────────── */

    /// <summary>
    /// Long-poll for updates. Telegram holds the request open until something happens or
    /// <paramref name="timeoutSeconds"/> elapses, so this is one idle connection rather than a busy loop.
    ///
    /// <para><b>Polling, not a webhook — on purpose.</b> A webhook is a public endpoint anyone can POST
    /// to, which then has to prove every caller is really Telegram. This is the worker making the same
    /// outbound call it already makes for sending. Nothing new listens on the box, so the platform's
    /// "Telegram cannot reach in" property is unchanged by adding this.</para>
    ///
    /// <para><b>Exactly one process may call this.</b> Telegram answers 409 Conflict if two pollers share
    /// a token, so this belongs to the worker — which runs as a single instance — and never to the API,
    /// which does not.</para>
    ///
    /// <para><paramref name="allowedUpdates"/> is a real privacy control, not an optimisation: Telegram
    /// will not send the types we do not ask for. Combined with the bot's privacy mode (which we leave
    /// ON), that means ordinary member conversation never reaches this platform at all.</para>
    /// </summary>
    /// <param name="offset">One past the last update id handled. 0 ⇒ whatever is queued.</param>
    /// <param name="timeoutSeconds">
    /// How long Telegram holds the request open. MUST stay comfortably under this client's own 15-second
    /// timeout, or every poll is aborted by us mid-wait and no update is ever seen — a failure that looks
    /// like "the bot receives nothing" rather than like a misconfigured timeout. Ten seconds leaves room
    /// for the round trip; the send path keeps the short timeout it wants.
    /// </param>
    public async Task<TelegramEnvelope<List<TelegramUpdate>>> GetUpdatesAsync(
        long offset, string[] allowedUpdates, int timeoutSeconds = 10, CancellationToken ct = default)
    {
        return await CallAsync<List<TelegramUpdate>>("getUpdates", new
        {
            offset = offset > 0 ? offset : (long?)null,
            timeout = timeoutSeconds,
            limit = 100,
            allowed_updates = allowedUpdates,
        }, ct);
    }

    /// <summary>
    /// Delete one message. Returns true only when Telegram confirms it — a failure here is expected and
    /// ordinary (the message may already be gone, or older than the 48 hours Telegram allows a bot to
    /// delete within), so the caller treats false as "nothing to do" rather than as an error.
    /// </summary>
    public async Task<bool> DeleteMessageAsync(long chatId, long messageId, CancellationToken ct = default)
    {
        if (!_cfg.Configured) return false;
        var env = await CallAsync<bool>("deleteMessage", new { chat_id = chatId, message_id = messageId }, ct);
        return env is { Ok: true, Result: true };
    }

    /* ───────────────────────────── group moderation ───────────────────────────── */

    /// <summary>
    /// Who administers a group. The link guard reads this so a moderator posting a link on purpose is not
    /// treated as a spammer — the caller caches it, because this is a network call and messages arrive far
    /// faster than an admin list changes.
    /// </summary>
    /// <returns>An empty list on any failure, which the caller must read as "assume nobody is exempt"
    /// rather than "assume everybody is": failing the other way would switch the guard off silently.</returns>
    public async Task<List<TelegramChatMember>> GetChatAdministratorsAsync(long chatId, CancellationToken ct = default)
    {
        if (!_cfg.Configured) return [];
        var env = await CallAsync<List<TelegramChatMember>>("getChatAdministrators", new { chat_id = chatId }, ct);
        return env.Result ?? [];
    }

    /// <summary>
    /// Rewrite a group's <b>default member permissions</b> — what an ordinary, unrestricted member may do.
    ///
    /// <para>⚠️ <b>This method replaces the whole set, every time.</b> Telegram has no "change one right"
    /// call: any right absent from the payload is stored as <i>false</i>. Sending
    /// <c>{can_change_info:false}</c> alone therefore does not lock the group's name — it MUTES the group,
    /// for everyone, permanently, until someone notices. Every right is written explicitly below and the
    /// two arguments are the only ones that vary; do not "optimise" the rest away.</para>
    ///
    /// <para><c>use_independent_chat_permissions</c> is true so each right means what it says. With it
    /// false, Telegram derives the media rights from <c>can_send_messages</c>, which makes the payload
    /// read one way and behave another.</para>
    ///
    /// <para>Admins are unaffected by any of this — default permissions apply to ordinary members only.
    /// An administrator can still rename the group, which is why the title guard also watches for the
    /// rename itself.</para>
    /// </summary>
    /// <param name="chatId">The group.</param>
    /// <param name="allowChangeInfo">May a member change the group's name, photo and description?</param>
    /// <param name="allowInvites">May a member add other users — including bots — to the group?</param>
    public async Task<TelegramEnvelope<bool>> SetChatPermissionsAsync(
        long chatId, bool allowChangeInfo, bool allowInvites, CancellationToken ct = default)
    {
        if (!_cfg.Configured) return new TelegramEnvelope<bool> { Ok = false, Description = "Telegram is not configured in this environment." };

        return await CallAsync<bool>("setChatPermissions", new
        {
            chat_id = chatId,
            use_independent_chat_permissions = true,
            permissions = new
            {
                // Ordinary conversation — untouched. This group is being locked down, not silenced.
                can_send_messages = true,
                can_send_audios = true,
                can_send_documents = true,
                can_send_photos = true,
                can_send_videos = true,
                can_send_video_notes = true,
                can_send_voice_notes = true,
                can_send_polls = true,
                can_send_other_messages = true,
                can_add_web_page_previews = true,
                can_pin_messages = true,

                // The two that this call exists to set.
                can_change_info = allowChangeInfo,
                can_invite_users = allowInvites,

                // Forum topics are group structure, not conversation — they follow the info lock.
                can_manage_topics = allowChangeInfo,
            },
        }, ct);
    }

    /// <summary>
    /// Remove a member from a group and keep them out. Used on a bot a member added — a plain removal is
    /// a ban followed by an unban, and unbanning is exactly what makes the next "add" succeed.
    ///
    /// <para><c>revoke_messages</c> is deliberately false: it would delete the target's entire history in
    /// the chat, which is a far bigger action than "this bot should not be here" and not what was asked.</para>
    /// </summary>
    public async Task<TelegramEnvelope<bool>> BanChatMemberAsync(long chatId, long userId, CancellationToken ct = default)
    {
        if (!_cfg.Configured) return new TelegramEnvelope<bool> { Ok = false, Description = "Telegram is not configured in this environment." };
        return await CallAsync<bool>("banChatMember", new { chat_id = chatId, user_id = userId, revoke_messages = false }, ct);
    }

    /// <summary>Put a group's name back. Requires the bot to hold "Change group info" as an administrator.</summary>
    public async Task<TelegramEnvelope<bool>> SetChatTitleAsync(long chatId, string title, CancellationToken ct = default)
    {
        if (!_cfg.Configured) return new TelegramEnvelope<bool> { Ok = false, Description = "Telegram is not configured in this environment." };
        return await CallAsync<bool>("setChatTitle", new { chat_id = chatId, title }, ct);
    }

    /* ───────────────────────────── helpers ───────────────────────────── */

    /// <summary>A single-button inline keyboard, or null when no valid button was asked for.</summary>
    private static object? BuildButton(string? text, string? url)
    {
        if (string.IsNullOrWhiteSpace(text) || !IsHttpUrl(url)) return null;
        return new { inline_keyboard = new[] { new[] { new { text = text.Trim(), url = url!.Trim() } } } };
    }

    private static bool IsHttpUrl(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var u) && (u.Scheme == Uri.UriSchemeHttp || u.Scheme == Uri.UriSchemeHttps);

    /// <summary>Envelope → caller-facing result, adding the public permalink when the channel has a username.</summary>
    private TelegramPostResult ToResult(TelegramEnvelope<TelegramMessage> env)
    {
        if (!env.Ok || env.Result is null)
            return new TelegramPostResult { Ok = false, Error = env.Description ?? "Telegram rejected the post." };

        var user = _cfg.ChannelUsername.TrimStart('@');
        return new TelegramPostResult
        {
            Ok = true,
            MessageId = env.Result.MessageId,
            Url = string.IsNullOrWhiteSpace(user) ? null : $"https://t.me/{user}/{env.Result.MessageId}",
        };
    }
}
