using System.Text.Json;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Port of NestJS <c>NotificationService</c> — writes rows to <c>notifications</c>. Only the two
/// members the ported modules need in Phase 1 are implemented: <see cref="SendAsync"/> (used by
/// follow → "new_follower") and <see cref="MarkAllReadAsync"/> (used by the controller). The many
/// typed <c>notify*</c> helpers in NestJS are called from not-yet-ported modules (wallet/lottery/
/// subscription/draw) and are added as those modules land.
/// </summary>
public sealed class NotificationService(Db db)
{
    /// <summary>Payload mirroring the NestJS <c>NotifyPayload</c> (data defaults to <c>{}</c>).</summary>
    public sealed record Payload(string UserId, string Type, string Title, string Body, string? DataJson = null);

    /// <summary>
    /// Insert one notification. Best-effort like NestJS: DB errors are swallowed (logged) rather
    /// than thrown, so a failed notification never breaks the originating action (e.g. a follow).
    /// </summary>
    public async Task SendAsync(Payload p, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                """
                insert into notifications (user_id, type, title, body, data)
                values (@UserId::uuid, @Type::notification_type, @Title, @Body, @Data::jsonb)
                """,
                new { p.UserId, p.Type, p.Title, p.Body, Data = p.DataJson ?? "{}" },
                cancellationToken: ct));
        }
        catch (Exception)
        {
            // NestJS logs and continues; never surface a notification failure to the caller.
        }
    }

    // 60-char preview used by the comment notifications (mirrors NestJS: >60 → slice(0,60)+'...').
    private static string Preview(string body) => body.Length > 60 ? body[..60] + "..." : body;

    /// <summary>Port of NestJS <c>notifyCommentPosted</c> — creator gets "🗨️ New Comment".</summary>
    public Task NotifyCommentPostedAsync(string creatorId, string commenterUsername, string lotteryTitle,
        string lotteryId, string commentId, string commentBody, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: creatorId,
            Type: "comment_posted",
            Title: "🗨️ New Comment",
            Body: $"@{commenterUsername} commented on \"{lotteryTitle}\": \"{Preview(commentBody)}\"",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId, comment_id = commentId })), ct);

    /// <summary>Port of NestJS <c>notifyCommentReply</c> — parent author gets "💬 New Reply" (lottery title unused, per source).</summary>
    public Task NotifyCommentReplyAsync(string parentUserId, string replierUsername, string lotteryId,
        string commentId, string replyBody, CancellationToken ct = default)
        => SendAsync(new Payload(
            UserId: parentUserId,
            Type: "comment_reply",
            Title: "💬 New Reply",
            Body: $"@{replierUsername} replied to your comment: \"{Preview(replyBody)}\"",
            DataJson: JsonSerializer.Serialize(new { lottery_id = lotteryId, comment_id = commentId })), ct);

    /// <summary>Mark every unread notification of a user as read.</summary>
    public async Task MarkAllReadAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition(
            "update notifications set is_read = true where user_id = @userId::uuid and is_read = false",
            new { userId }, cancellationToken: ct));
    }
}
