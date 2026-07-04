using Microsoft.AspNetCore.Mvc;

namespace Clover.Api.Infrastructure;

/// <summary>
/// Returns a JSON string verbatim as the response body, bypassing the MVC serializer.
///
/// Why: PostgREST (what NestJS+supabase-js used) builds its response body with Postgres'
/// own JSON functions (<c>json_agg</c>/<c>to_json</c>/<c>row_to_json</c>). By producing the
/// same JSON in SQL (<c>json_build_object</c>, <c>json_agg</c>, <c>to_jsonb</c>) and shipping it
/// unchanged, timestamps, numerics and snake_case keys stay <b>byte-identical</b> to the NestJS
/// responses the shipped clients already parse — no per-field <c>[JsonPropertyName]</c> mapping,
/// no DateTime-format drift.
/// </summary>
public static class RawJson
{
    public static ContentResult Ok(string json)
        => new() { Content = json, ContentType = "application/json; charset=utf-8", StatusCode = 200 };

    /// <summary>201 Created variant — for POSTs NestJS marked <c>@HttpCode(HttpStatus.CREATED)</c>.</summary>
    public static ContentResult Created(string json)
        => new() { Content = json, ContentType = "application/json; charset=utf-8", StatusCode = 201 };
}
