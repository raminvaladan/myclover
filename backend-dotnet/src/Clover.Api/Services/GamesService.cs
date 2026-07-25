using Clover.Api.Infrastructure;
using Clover.Core.Data;
using Dapper;

namespace Clover.Api.Services;

/// <summary>
/// Games registry reads (Phase 0). The registry is the only thing this serves — matches, moves and
/// money arrive in later phases.
///
/// <para><b>Why the visibility rule is re-stated in SQL here.</b> The DB has RLS policies expressing
/// exactly this rule, but every backend tier connects as <c>postgres</c>, which owns these tables and
/// therefore bypasses RLS entirely. Those policies protect the BROWSER (PostgREST as anon /
/// authenticated); they do nothing for this code path. So the filter below is not a duplicate for
/// convenience — without it, this endpoint would happily serve hidden games to the public. The rule
/// is mirrored deliberately in three places (migration policies, here, and
/// <c>webapp/lib/games/registry.ts</c>) and any change must land in all three.</para>
///
/// <para>The rule: a viewer in group G sees a game iff the section master switch is on, the game's
/// status is not <c>hidden</c>, and <c>hidden_for_groups</c> does not contain G. Admins bypass all
/// three so the panel can operate a dark game.</para>
///
/// Response JSON is built in Postgres (<c>json_build_object</c>/<c>json_agg</c>) and returned
/// verbatim, matching the convention the rest of this API uses.
/// </summary>
public sealed class GamesService(Db db)
{
    /// <summary>
    /// Resolves the caller's group and the section switch, then filters the registry.
    /// `@userId` is null for a logged-out visitor — that is the 'guest' group, not an error.
    /// </summary>
    private const string ViewerCte = """
        with viewer as (
          select (select u.role::text from public.users u where u.id = @userId::uuid) as role
        ),
        resolved as (
          select
            coalesce(role = 'admin', false) as is_admin,
            case
              when @userId::uuid is null then 'guest'
              when role = 'creator'       then 'creator'
              when role = 'admin'         then 'admin'
              else                             'authenticated'
            end as grp
          from viewer
        ),
        settings as (
          select coalesce(
            (select (value ->> 'enabled')::boolean from public.platform_settings where key = 'games_settings'),
            false
          ) as section_enabled
        ),
        visible as (
          select g.*
          from public.games g, resolved r, settings s
          where r.is_admin
             or (
                  s.section_enabled
                  and g.status <> 'hidden'
                  and not (g.hidden_for_groups @> to_jsonb(r.grp))
                )
        )
        """;

    /// <summary>
    /// The per-game payload. <c>hidden_for_groups</c> is deliberately NOT exposed — it is admin
    /// configuration, and the Phase 7 panel reads it with the service-role client. The derived
    /// <c>playable</c>/<c>free_play</c>/<c>staking</c> flags exist so no client has to re-implement
    /// what a status means; adding a status later changes this projection and nothing else.
    /// </summary>
    private const string GameJson = """
        json_build_object(
          'id',              v.id,
          'slug',            v.slug,
          'name',            v.name_i18n,
          'description',     v.description_i18n,
          'icon',            v.icon,
          'cover_image_url', v.cover_image_url,
          'status',          v.status,
          'playable',        v.status in ('free_only','live'),
          'free_play',       v.status in ('free_only','live'),
          'staking',         v.status = 'live',
          'min_stake_sun',   v.min_stake_sun,
          'max_stake_sun',   v.max_stake_sun,
          'rake_bps',        v.rake_bps,
          'sort_order',      v.sort_order,
          'meta',            v.meta
        )
        """;

    /// <summary>GET /games — the registry as this caller may see it, plus the section switch.</summary>
    public async Task<string> GetRegistryJsonAsync(string? userId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            {ViewerCte}
            select json_build_object(
              'section_enabled', (select section_enabled from settings),
              'viewer_group',    (select grp from resolved),
              'games', coalesce(
                (select json_agg({GameJson} order by v.sort_order, v.slug) from visible v),
                '[]'::json
              )
            )::text
            """, new { userId }, cancellationToken: ct));

        return json ?? """{"section_enabled":false,"viewer_group":"guest","games":[]}""";
    }

    /// <summary>
    /// GET /games/{slug} — one game, or 404. A game the caller may not see is reported as absent
    /// rather than forbidden: "this exists but you can't have it" would leak the roadmap from a
    /// section whose whole purpose is to be dark-launchable.
    /// </summary>
    public async Task<string> GetGameJsonAsync(string? userId, string slug, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(slug)) throw new NotFoundException("Game not found");

        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            {ViewerCte}
            select {GameJson}::text from visible v where v.slug = @slug
            """, new { userId, slug }, cancellationToken: ct));

        return json ?? throw new NotFoundException("Game not found");
    }
}
