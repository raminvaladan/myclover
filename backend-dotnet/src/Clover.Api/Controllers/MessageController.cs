using System.Text.Json.Serialization;
using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/messages/* — port of NestJS <c>MessageController</c> (10 routes). All JWT-authed (global
/// fallback policy). Read/insert/update responses ship JSON built in Postgres (byte-parity); bulk and
/// count endpoints return small scalar objects. HTTP codes match the NestJS decorators (send → 201;
/// the explicit @HttpCode(200) routes → 200). Message body DTOs are inline object types in NestJS
/// (no ValidationPipe), so unknown fields are ignored here too via [JsonUnmappedMemberHandling(Skip)].
/// </summary>
[ApiController]
[Route("messages")]
public sealed class MessageController(MessageService svc) : ControllerBase
{
    // GET /messages/conversations
    [HttpGet("conversations")]
    public async Task<IActionResult> GetConversations(CancellationToken ct)
        => RawJson.Ok(await svc.GetMyConversationsJsonAsync(User.RequireUserId(), ct));

    // POST /messages/conversations/:userId — start/get a conversation (200).
    [HttpPost("conversations/{userId}")]
    public async Task<IActionResult> StartConversation(string userId, CancellationToken ct)
        => RawJson.Ok(await svc.GetOrCreateConversationJsonAsync(User.RequireUserId(), userId, ct));

    // POST /messages/bulk/hide — "delete for me" (200).
    [HttpPost("bulk/hide")]
    public async Task<IActionResult> BulkHide([FromBody] BulkIdsDto? body, CancellationToken ct)
        => Ok(new { hidden = await svc.BulkHideAsync(User.RequireUserId(), body?.Ids, ct) });

    // POST /messages/bulk/unsend — "unsend for everyone" (200).
    [HttpPost("bulk/unsend")]
    public async Task<IActionResult> BulkUnsend([FromBody] BulkIdsDto? body, CancellationToken ct)
        => Ok(new { unsent = await svc.BulkUnsendAsync(User.RequireUserId(), body?.Ids, ct) });

    // POST /messages/bulk/clear-conversations — "delete chat" for me (200).
    [HttpPost("bulk/clear-conversations")]
    public async Task<IActionResult> ClearConversations([FromBody] BulkIdsDto? body, CancellationToken ct)
        => Ok(new { cleared = await svc.ClearConversationsAsync(User.RequireUserId(), body?.Ids, ct) });

    // GET /messages/:conversationId
    [HttpGet("{conversationId}")]
    public async Task<IActionResult> GetMessages(string conversationId, [FromQuery] string? cursor, CancellationToken ct)
        => RawJson.Ok(await svc.GetMessagesJsonAsync(User.RequireUserId(), conversationId, cursor, ct));

    // POST /messages/:conversationId (201).
    [HttpPost("{conversationId}")]
    public async Task<IActionResult> Send(string conversationId, [FromBody] MessageBodyDto body, CancellationToken ct)
        => RawJson.Created(await svc.SendMessageJsonAsync(User.RequireUserId(), conversationId, body.Body, ct));

    // PATCH /messages/msg/:messageId (200).
    [HttpPatch("msg/{messageId}")]
    public async Task<IActionResult> Edit(string messageId, [FromBody] MessageBodyDto body, CancellationToken ct)
        => RawJson.Ok(await svc.EditMessageJsonAsync(User.RequireUserId(), messageId, body.Body, ct));

    // DELETE /messages/msg/:messageId (200).
    [HttpDelete("msg/{messageId}")]
    public async Task<IActionResult> Delete(string messageId, CancellationToken ct)
        => RawJson.Ok(await svc.DeleteMessageJsonAsync(User.RequireUserId(), messageId, ct));

    // GET /messages/unread/count
    [HttpGet("unread/count")]
    public async Task<IActionResult> UnreadCount(CancellationToken ct)
        => Ok(new { count = await svc.GetUnreadCountAsync(User.RequireUserId(), ct) });
}

// NestJS message DTOs are inline object types (no class-validator) → extra fields are ignored, so
// override the global Disallow with Skip. Missing body → null field → the service returns the same
// "invalid text" / empty-list behaviour as NestJS's `body.body` / `body?.ids ?? []`.
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Skip)]
public sealed class MessageBodyDto
{
    public string? Body { get; set; }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Skip)]
public sealed class BulkIdsDto
{
    public string[]? Ids { get; set; }
}
