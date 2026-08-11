using System.Text.Json.Serialization;

namespace Clover.Api.Telegram;

/// <summary>
/// The slice of the Telegram Bot API's response shapes MY CLOVER actually reads.
///
/// <para>Every field carries an explicit <see cref="JsonPropertyNameAttribute"/> rather than relying on a
/// naming policy. Telegram's payloads are snake_case while the API project's global JSON convention is
/// camelCase, and a silently-unmapped property here would not throw — it would arrive as null/false and be
/// reported as "the bot has no rights", which is a lie that looks like a permissions bug. Naming the wire
/// key at every field makes that failure impossible.</para>
/// </summary>
public static class TelegramTypes
{
    // Marker type only — the records below are the payload.
}

/// <summary>
/// The Bot API envelope. EVERY method returns this shape: <c>{"ok":true,"result":…}</c> on success and
/// <c>{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}</c> on failure — and it
/// answers <b>HTTP 200 for plenty of logical failures</b>, so the HTTP status alone must never be read as
/// success. <see cref="Ok"/> is the only trustworthy verdict.
/// </summary>
/// <typeparam name="T">The method's result payload.</typeparam>
public sealed class TelegramEnvelope<T>
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("result")] public T? Result { get; set; }
    [JsonPropertyName("error_code")] public int? ErrorCode { get; set; }
    [JsonPropertyName("description")] public string? Description { get; set; }
}

/// <summary>Who the token belongs to (<c>getMe</c>) — and, on an incoming message, who sent it.</summary>
public sealed class TelegramBotIdentity
{
    [JsonPropertyName("id")] public long Id { get; set; }
    [JsonPropertyName("username")] public string? Username { get; set; }
    [JsonPropertyName("first_name")] public string? FirstName { get; set; }
    /// <summary>Telegram's own answer to "is this account a bot". The guard's whole input.</summary>
    [JsonPropertyName("is_bot")] public bool IsBot { get; set; }

    /// <summary>For logs. A username when there is one, the numeric id otherwise — never a message.</summary>
    public string Label => Username is { Length: > 0 } u ? $"@{u}" : Id.ToString();
}

/// <summary>The target channel (<c>getChat</c>).</summary>
public sealed class TelegramChat
{
    [JsonPropertyName("id")] public long Id { get; set; }
    [JsonPropertyName("title")] public string? Title { get; set; }
    [JsonPropertyName("username")] public string? Username { get; set; }
    [JsonPropertyName("type")] public string? Type { get; set; }
    [JsonPropertyName("description")] public string? Description { get; set; }
}

/// <summary>
/// The bot's own membership in the channel (<c>getChatMember</c>). Only the rights that decide whether a
/// post can succeed are modelled: <see cref="Status"/> must be "administrator" and
/// <see cref="CanPostMessages"/> must be true, or every send will come back 400 "not enough rights".
/// </summary>
public sealed class TelegramChatMember
{
    [JsonPropertyName("status")] public string? Status { get; set; }
    [JsonPropertyName("can_post_messages")] public bool CanPostMessages { get; set; }
    [JsonPropertyName("can_edit_messages")] public bool CanEditMessages { get; set; }
    [JsonPropertyName("can_delete_messages")] public bool CanDeleteMessages { get; set; }

    /// <summary>
    /// Who this membership belongs to. Only read from <c>getChatAdministrators</c>, where the answer is a
    /// list and the ids are the whole point — the link guard needs to know which senders are the group's
    /// own staff so it does not delete a moderator posting a link on purpose.
    /// </summary>
    [JsonPropertyName("user")] public TelegramBotIdentity? User { get; set; }
}

/// <summary>A message the bot placed in the channel (<c>sendMessage</c> / <c>sendPhoto</c>).</summary>
public sealed class TelegramMessage
{
    [JsonPropertyName("message_id")] public long MessageId { get; set; }
    /// <summary>Unix seconds. Telegram sends an integer — never a string — so this stays a long.</summary>
    [JsonPropertyName("date")] public long Date { get; set; }

    /// <summary>Which chat this arrived in. Present on received messages; absent on our own send results.</summary>
    [JsonPropertyName("chat")] public TelegramChat? Chat { get; set; }

    /* ── who sent it ──
       WHO, and — since 2026-08-11 — as little of WHAT as the rules can be enforced with. Nothing below is
       persisted: it is read, acted on, and dropped.

       ⚠️ This DOES narrow one of the three privacy reasons stated on TelegramUpdateService. The bot is an
       administrator of the group, and an admin bot receives every message regardless of privacy mode, so
       "Telegram never sends us member messages" was already only true for groups where it is not an
       admin. The absence of `text` used to be the reason that held without qualification. It no longer
       holds — see the note on Text — so the property that replaces it is enforced in code instead: only
       the spans Telegram itself marked as links are ever looked at, and LinkTargets is the only reader. */

    /// <summary>The sender. Absent on channel posts and on messages sent by an anonymous admin.</summary>
    [JsonPropertyName("from")] public TelegramBotIdentity? From { get; set; }

    /// <summary>
    /// Set when a human sent this through an INLINE bot (@gif and friends). The sender in
    /// <see cref="From"/> is then a person, so a guard that only looked at `from.is_bot` would wave
    /// bot-authored content through — which is most of what group ad-spam actually is.
    /// </summary>
    [JsonPropertyName("via_bot")] public TelegramBotIdentity? ViaBot { get; set; }

    /* ── the shape of the message, and the link spans inside it ──
       🩸 THIS CLASS USED TO HAVE NO `text` FIELD AT ALL, and a test asserted it never would. That changed
       on 2026-08-11, and the reason is worth writing down because the old comment here argued the opposite
       case well: Ramin asked that links to MY CLOVER's own site survive the link guard while every other
       link is deleted. An allowlist is a statement about WHERE a link points, so a guard that cannot see a
       destination cannot implement one. There is no clever way around it — for a bare pasted address
       Telegram puts the URL in the message text and only tells us its offset, so the text is the only
       place the destination exists.

       What replaces the old guarantee: `Text` and `Caption` exist so that TelegramUpdateService.LinkTargets
       can cut the marked link spans out of them. Nothing else reads them, nothing logs them, nothing
       stores them, and a test feeds an ordinary sentence through and asserts only the URL comes back. */

    /// <summary>
    /// The message text. Present ONLY so a <c>url</c> entity's span can be cut out of it — Telegram sends
    /// a bare address as an offset into this string rather than as a value.
    ///
    /// <para>⚠️ Read exclusively by <see cref="TelegramUpdateService.LinkTargets"/>. Do not log it, persist
    /// it, put it in an exception message, or take a decision on any part of it that Telegram did not mark
    /// as a link.</para>
    /// </summary>
    [JsonPropertyName("text")] public string? Text { get; set; }

    /// <summary>A photo or video caption. Same purpose and the same restriction as <see cref="Text"/>.</summary>
    [JsonPropertyName("caption")] public string? Caption { get; set; }

    /// <summary>
    /// The formatting markers Telegram found in the text — the kinds, and for links the destination, see
    /// <see cref="TelegramMessageEntity"/>. This is how the link guard knows both that a message contains
    /// a link and whether that link is one of ours.
    /// </summary>
    [JsonPropertyName("entities")] public List<TelegramMessageEntity>? Entities { get; set; }

    /// <summary>The same markers for a photo/video caption, indexing into <see cref="Caption"/>.</summary>
    [JsonPropertyName("caption_entities")] public List<TelegramMessageEntity>? CaptionEntities { get; set; }

    /* ── the service-message markers ── */

    /// <summary>Present on "X joined the group". Non-null ⇒ this is a join service message.</summary>
    [JsonPropertyName("new_chat_members")] public List<TelegramBotIdentity>? NewChatMembers { get; set; }

    /// <summary>Present on "X left the group".</summary>
    [JsonPropertyName("left_chat_member")] public TelegramBotIdentity? LeftChatMember { get; set; }

    /// <summary>
    /// Present on "X changed the group name to …", and carrying the new name.
    ///
    /// <para>This is the ONE piece of message content this class reads, and it is not a member's writing —
    /// it is the group's own title, which <see cref="TelegramChat.Title"/> already records on every
    /// sighting. The title guard needs it to answer "is the name still the one that was locked?" without
    /// a round trip to <c>getChat</c> on every rename.</para>
    /// </summary>
    [JsonPropertyName("new_chat_title")] public string? NewChatTitle { get; set; }

    /// <summary>True when this message is one of the service notices we are asked to tidy away.</summary>
    [JsonIgnore]
    public bool IsJoinOrLeaveNotice => (NewChatMembers is { Count: > 0 }) || LeftChatMember is not null;
}

/// <summary>
/// One entity Telegram parsed out of a message: its kind, where it sits, and — for a <c>text_link</c> —
/// where it points.
///
/// <para>🩸 <b>This type used to model <c>type</c> and nothing else</b>, so that the guard could learn
/// "there is a link here" and was structurally unable to learn which link. That property was given up
/// deliberately on 2026-08-11: an allowlist for MY CLOVER's own links is a rule about destinations, and it
/// cannot be written by code that cannot see one. The two fields below are the smallest addition that
/// makes it possible — a span to cut out of the text, and the target of a link hidden behind words.</para>
///
/// <para>⚠️ <see cref="Url"/> is the <b>real</b> destination of a <c>text_link</c>, which is exactly why
/// the allowlist must read it and never the words it is hidden behind: "myclover.win" as visible text
/// pointing at somewhere else is the ordinary shape of a phishing post, not an edge case.</para>
/// </summary>
public sealed class TelegramMessageEntity
{
    /// <summary>"url", "text_link", "mention", "bold", … — Telegram's own vocabulary.</summary>
    [JsonPropertyName("type")] public string? Type { get; set; }

    /// <summary>Start of the entity in the message text, in UTF-16 code units — the same units C# indexes
    /// a string in, so the span can be taken with no conversion.</summary>
    [JsonPropertyName("offset")] public int Offset { get; set; }

    /// <summary>Length of the entity, in the same units as <see cref="Offset"/>.</summary>
    [JsonPropertyName("length")] public int Length { get; set; }

    /// <summary>The target of a <c>text_link</c> — a link written behind other words. Null for a bare
    /// <c>url</c>, whose address lives in the message text at <see cref="Offset"/>.</summary>
    [JsonPropertyName("url")] public string? Url { get; set; }
}

/// <summary>One entry from <c>getUpdates</c>. Only the update kinds this platform acts on are modelled.</summary>
public sealed class TelegramUpdate
{
    [JsonPropertyName("update_id")] public long UpdateId { get; set; }
    [JsonPropertyName("message")] public TelegramMessage? Message { get; set; }

    /// <summary>
    /// A message that was edited after it was sent. Asked for because the guards would otherwise have an
    /// obvious hole: post a clean message, wait for it to pass, then edit the link in. An edit is handled
    /// exactly like the original — same guards, same deletion.
    /// </summary>
    [JsonPropertyName("edited_message")] public TelegramMessage? EditedMessage { get; set; }

    /// <summary>The bot's own membership changing — how a group is discovered, and how removal is noticed.</summary>
    [JsonPropertyName("my_chat_member")] public TelegramChatMemberUpdate? MyChatMember { get; set; }
}

/// <summary>The bot's status in a chat changed (<c>my_chat_member</c>).</summary>
public sealed class TelegramChatMemberUpdate
{
    [JsonPropertyName("chat")] public TelegramChat? Chat { get; set; }
    [JsonPropertyName("new_chat_member")] public TelegramChatMember? NewChatMember { get; set; }
}

/// <summary>
/// A read-only health snapshot of the channel connection, assembled by
/// <see cref="TelegramClient.ProbeAsync"/> out of getMe + getChat + getChatMemberCount + getChatMember.
///
/// <para>This is the <b>connection test that does not post</b>. The channel has thousands of real
/// subscribers; "send a test message and see if it lands" is not an acceptable way to check a credential
/// here, and this type exists so nobody is ever tempted to write one.</para>
/// </summary>
public sealed class TelegramStatus
{
    /// <summary>False when this environment holds no bot token — everything below is then unset.</summary>
    public bool Configured { get; set; }

    /// <summary>True only when the bot answered, the channel resolved, and it may post there.</summary>
    public bool Ready { get; set; }

    /// <summary>Why <see cref="Ready"/> is false — Telegram's own description, verbatim, or null when ready.</summary>
    public string? Error { get; set; }

    public string? BotUsername { get; set; }
    public long? BotId { get; set; }

    public long? ChatId { get; set; }
    public string? ChannelTitle { get; set; }
    public string? ChannelUsername { get; set; }
    public string? ChannelUrl { get; set; }

    /// <summary>Live subscriber count. Shown in the admin panel so the blast radius of a post is never abstract.</summary>
    public int? MemberCount { get; set; }

    /// <summary>The bot's membership status in the channel, e.g. "administrator".</summary>
    public string? BotStatus { get; set; }
    public bool CanPostMessages { get; set; }
    public bool CanEditMessages { get; set; }
    public bool CanDeleteMessages { get; set; }
}

/// <summary>
/// The outcome of a publish attempt. A failure carries Telegram's own <see cref="Error"/> text because it
/// is genuinely diagnostic ("chat not found", "not enough rights", "can't parse entities at byte offset N")
/// and the admin who pressed the button is the person who can act on it.
/// </summary>
public sealed class TelegramPostResult
{
    public bool Ok { get; set; }
    public string? Error { get; set; }
    public long? MessageId { get; set; }
    /// <summary>Permalink to the published post, when the channel has a public username.</summary>
    public string? Url { get; set; }
}
