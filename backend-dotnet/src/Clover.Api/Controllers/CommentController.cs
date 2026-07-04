using System.Text.Json.Serialization;
using Clover.Api.Auth;
using Clover.Api.Infrastructure;
using Clover.Api.Services;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/lotteries/{lotteryId}/comments/* — port of NestJS <c>CommentController</c>. All JWT-authed
/// (no <c>@Public()</c>). GET → 200, POST → 201 (created comment), DELETE → 200 { success:true }.
/// lotteryId/commentId are NOT UUID-validated (NestJS uses plain params) — a bad id becomes a 404,
/// never a 400. Body validation mirrors the NestJS ValidationPipe (message as an array).
/// </summary>
[ApiController]
[Route("lotteries/{lotteryId}/comments")]
public sealed class CommentController(CommentService comments) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Get(string lotteryId, CancellationToken ct)
        => RawJson.Ok(await comments.GetCommentsJsonAsync(lotteryId, ct));

    [HttpPost]
    public async Task<IActionResult> Create(string lotteryId, [FromBody] CreateCommentDto dto, CancellationToken ct)
    {
        ValidateDto(dto);
        var json = await comments.CreateCommentJsonAsync(lotteryId, User.RequireUserId(), dto.Body ?? "", NormalizeParent(dto.ParentId), ct);
        return RawJson.Created(json);
    }

    [HttpDelete("{commentId}")]
    public async Task<IActionResult> Delete(string commentId, CancellationToken ct)
    {
        await comments.DeleteCommentAsync(commentId, User.RequireUserId(), ct);
        return Ok(new { success = true });
    }

    // NestJS ValidationPipe: body @IsString @MinLength(1) @MaxLength(1000); parent_id @IsOptional @IsUUID.
    // Failures come back as { statusCode:400, message:[…], error:'Bad Request' } — reproduce the message array.
    private static void ValidateDto(CreateCommentDto dto)
    {
        var errors = new List<string>();
        if (dto.Body is null)
        {
            errors.Add("body must be a string");
            errors.Add("body must be longer than or equal to 1 characters");
            errors.Add("body must be shorter than or equal to 1000 characters");
        }
        else
        {
            if (dto.Body.Length < 1) errors.Add("body must be longer than or equal to 1 characters");
            if (dto.Body.Length > 1000) errors.Add("body must be shorter than or equal to 1000 characters");
        }
        if (!string.IsNullOrEmpty(dto.ParentId) && !Guid.TryParse(dto.ParentId, out _))
            errors.Add("parent_id must be a UUID");

        if (errors.Count > 0) throw new ValidationException([.. errors]);
    }

    // NestJS treats an absent/empty parent_id as "no parent"; only a present value is validated + used.
    private static string? NormalizeParent(string? parentId) => string.IsNullOrEmpty(parentId) ? null : parentId;
}

/// <summary>POST body: { body: string(1..1000), parent_id?: uuid }. Snake_case wire keys (parent_id).</summary>
public sealed class CreateCommentDto
{
    public string? Body { get; set; }

    [JsonPropertyName("parent_id")]
    public string? ParentId { get; set; }
}
