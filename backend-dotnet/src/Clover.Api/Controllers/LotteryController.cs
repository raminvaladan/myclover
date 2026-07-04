using Clover.Core.Data;
using Dapper;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Controllers;

/// <summary>
/// /api/v1/lottery/* — public read endpoints ported first (lowest risk). Mirrors the NestJS
/// LotteryController. Only <c>categories</c> is implemented in Phase 0 as the end-to-end proof
/// (routing + prefix + Npgsql + Supabase connection + JSON shape); the rest still fall through
/// to NestJS via the YARP strangler until ported in Phase 1.
/// </summary>
[ApiController]
[Route("lottery")]
public sealed class LotteryController(Db db) : ControllerBase
{
    /// <summary>
    /// GET /api/v1/lottery/categories — public. Byte-parity with NestJS
    /// lottery.service.getCategories(): <c>select id,name,slug,icon from lottery_categories
    /// where is_active = true order by name</c>, returned as a bare JSON array.
    /// </summary>
    [HttpGet("categories")]
    [AllowAnonymous]
    public async Task<IEnumerable<LotteryCategory>> GetCategories(CancellationToken ct)
    {
        await using var conn = await db.OpenAsync(ct);
        return await conn.QueryAsync<LotteryCategory>(
            "select id, name, slug, icon from lottery_categories where is_active = true order by name");
    }
}

/// <summary>Shape returned to clients: { id, name, slug, icon }.</summary>
public sealed record LotteryCategory(Guid Id, string Name, string Slug, string? Icon);
