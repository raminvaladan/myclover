using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Clover.Core.Data;
using Dapper;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/notifications/* — port of NestJS <c>NotificationController</c>. All routes JWT-authed
/// (global fallback policy). Response shapes are byte-parity with the NestJS/PostgREST originals.
/// </summary>
[ApiController]
[Route("notifications")]
public sealed class NotificationController(Db db, NotificationService notifications) : ControllerBase
{
    // GET /notifications — 20 most-recent for the user, wrapped as { data: [...] }. On error → { data: [] }.
    [HttpGet]
    public async Task<IActionResult> GetNotifications(CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.QuerySingleAsync<string>(new CommandDefinition(
            """
            select json_build_object(
              'data', coalesce(json_agg(t order by t.created_at desc), '[]'::json)
            )
            from (
              select * from notifications where user_id = @uid::uuid order by created_at desc limit 20
            ) t
            """,
            new { uid }, cancellationToken: ct));
        return RawJson.Ok(json);
    }

    // GET /notifications/unread-count → { count }.
    [HttpGet("unread-count")]
    public async Task<IActionResult> GetUnreadCount(CancellationToken ct)
    {
        var uid = User.RequireUserId();
        await using var conn = await db.OpenAsync(ct);
        var count = await conn.ExecuteScalarAsync<long>(new CommandDefinition(
            "select count(*) from notifications where user_id = @uid::uuid and is_read = false",
            new { uid }, cancellationToken: ct));
        return Ok(new { count });
    }

    // POST /notifications/mark-all-read → { success: true }.
    [HttpPost("mark-all-read")]
    public async Task<IActionResult> MarkAllRead(CancellationToken ct)
    {
        await notifications.MarkAllReadAsync(User.RequireUserId(), ct);
        return Ok(new { success = true });
    }

    // POST /notifications/:id/read → { success: true }. Like NestJS, always succeeds: an unknown or
    // malformed id simply updates nothing (the original swallows the PostgREST error and returns success).
    [HttpPost("{id}/read")]
    public async Task<IActionResult> MarkOneRead(string id, CancellationToken ct)
    {
        var uid = User.RequireUserId();
        if (Guid.TryParse(id, out var notifId))
        {
            await using var conn = await db.OpenAsync(ct);
            await conn.ExecuteAsync(new CommandDefinition(
                "update notifications set is_read = true where id = @notifId and user_id = @uid::uuid",
                new { notifId, uid }, cancellationToken: ct));
        }
        return Ok(new { success = true });
    }
}
