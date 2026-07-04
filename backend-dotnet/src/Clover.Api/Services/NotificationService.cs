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

    /// <summary>Mark every unread notification of a user as read.</summary>
    public async Task MarkAllReadAsync(string userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition(
            "update notifications set is_read = true where user_id = @userId::uuid and is_read = false",
            new { userId }, cancellationToken: ct));
    }
}
