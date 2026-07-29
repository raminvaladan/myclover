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
        games_cfg as (
          -- The settings blob, read ONCE and never null: a section nobody has configured yet must
          -- answer every question below with a default rather than with no row at all.
          select coalesce(s.value, '{}'::jsonb) as v
            from (select 1) o
            left join public.platform_settings s on s.key = 'games_settings'
        ),
        settings as (
          select coalesce((v ->> 'enabled')::boolean, false) as section_enabled from games_cfg
        ),
        speed_standard as (
          -- 'standard' is the section's own clock and is NEVER read from `presets`, so "the default"
          -- and "the clock this platform plays" cannot drift into two numbers. Mirrors
          -- MatchSettings.StandardSpeed in C# — the two must agree, and the C# side is the one that
          -- decides what a match is actually created with.
          select coalesce(n.per_move, 20) as per_move, coalesce(n.reserve, 120) as reserve
            from games_cfg c
            cross join lateral (select
              case when jsonb_typeof(c.v #> '{clock,per_move_seconds}') = 'number'
                     and (c.v #>> '{clock,per_move_seconds}')::numeric > 0
                   then floor((c.v #>> '{clock,per_move_seconds}')::numeric)::int end as per_move,
              case when jsonb_typeof(c.v #> '{clock,reserve_seconds}') = 'number'
                     and (c.v #>> '{clock,reserve_seconds}')::numeric > 0
                   then floor((c.v #>> '{clock,reserve_seconds}')::numeric)::int end as reserve) n
        ),
        speeds as (
          -- The clocks a player may choose, fastest first. This is a PROJECTION of the same allow-list
          -- `MatchSettings.SpeedsFrom` enforces, published so the lobby states the clock that will
          -- actually be played instead of a copy of it — the clock decides when a staked match times
          -- out, so a UI saying 10s while the server plays 20s would be misquoting a term of the bet.
          --
          -- Every value is guarded by `jsonb_typeof`: a hand-edited blob with a string where a number
          -- belongs must degrade one preset to standard's numbers, not 500 the whole registry.
          select coalesce(json_agg(json_build_object(
                   'name', x.name, 'per_move_seconds', x.per_move, 'reserve_seconds', x.reserve
                 ) order by x.per_move, x.name), '[]'::json) as list
          from (
            select 'standard'::text as name, d.per_move, d.reserve from speed_standard d
            union all
            select p.key, coalesce(n.per_move, d.per_move), coalesce(n.reserve, d.reserve)
              from games_cfg c, speed_standard d,
                   lateral jsonb_each(case when jsonb_typeof(c.v #> '{clock,presets}') = 'object'
                                           then c.v #> '{clock,presets}' else '{}'::jsonb end) as p(key, value),
                   lateral (select
                     case when jsonb_typeof(p.value -> 'per_move_seconds') = 'number'
                            and (p.value ->> 'per_move_seconds')::numeric > 0
                          then floor((p.value ->> 'per_move_seconds')::numeric)::int end as per_move,
                     case when jsonb_typeof(p.value -> 'reserve_seconds') = 'number'
                            and (p.value ->> 'reserve_seconds')::numeric > 0
                          then floor((p.value ->> 'reserve_seconds')::numeric)::int end as reserve) n
             -- The reserved name, refused here as it is in C#. Without this a blob that redefines
             -- `standard` would emit it TWICE and the faster copy would sort first.
             where p.key <> 'standard'
          ) x
        ),
        match_lengths as (
          -- The lengths a player may choose, ascending. A PROJECTION of the allow-list
          -- `MatchSettings.MatchLengthsFrom` enforces — the lobby must not offer a length the server
          -- would refuse, because that is a control that only ever produces a 400.
          --
          -- 1 is unioned in unconditionally, exactly as 'standard' is above: it is the single game this
          -- platform played before match play existed and it is the one option that cannot be wrong.
          -- The defaults appear when the key is absent OR configured to nothing usable, matching the
          -- C# side field for field — a blob with `"lengths": []` is a mistake, not an instruction to
          -- offer one option.
          select coalesce(json_agg(n order by n), '[1]'::json) as list
          from (
            select distinct n from (
              select 1 as n
              union all
              select floor(e::numeric)::int
                from games_cfg c,
                     lateral jsonb_array_elements_text(
                       case when jsonb_typeof(c.v #> '{match,lengths}') = 'array'
                              and jsonb_array_length(c.v #> '{match,lengths}') > 0
                            then c.v #> '{match,lengths}'
                            else '[1,3,5,7,9,11,13,15]'::jsonb end) as e
               where e ~ '^[0-9]+(\.[0-9]+)?$'
            ) raw
            where n between 1 and 99
          ) x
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
    ///
    /// <para><c>speed_presets</c> is section-wide rather than per-game, and appears here because this is
    /// the payload a lobby already fetches to learn the terms of a match — the same place the stake
    /// bounds and the rake live. When a second game needs its own clock it moves onto the games row.</para>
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
          'speed_presets',   (select list from speeds),
          'match_lengths',   (select list from match_lengths),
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

    /// <summary>
    /// GET /games/{slug}/lobby — what a public visitor may be told about activity. Games Phase 8.
    ///
    /// <para><b>Counts only, and that is the whole design.</b> The marketing page wants to say "two
    /// people are waiting for an opponent" without naming them: a logged-out visitor has no business
    /// knowing who is playing, and a challenge carries a stake, which makes its owner a target. So
    /// nothing here identifies a person — no ids, no usernames, no amounts per match.</para>
    ///
    /// <para>The one id returned is <c>latest_verifiable_match</c>, and only for a FINISHED match:
    /// its verification page is already anonymous and public by design (Phase 4), so linking a real
    /// one is the honest way to show the fairness claim instead of describing it. A section with no
    /// finished matches yet returns null and the page says so rather than inventing an example.</para>
    ///
    /// <para>It reuses <see cref="ViewerCte"/>, so an invisible game 404s here for exactly the same
    /// reason it 404s above — the rule is not restated a fourth time.</para>
    /// </summary>
    public async Task<string> GetLobbyJsonAsync(string? userId, string slug, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(slug)) throw new NotFoundException("Game not found");

        await using var conn = await db.OpenAsync(ct);
        var json = await conn.ExecuteScalarAsync<string>(new CommandDefinition($"""
            {ViewerCte},
            game as (select v.id from visible v where v.slug = @slug)
            select json_build_object(
              'slug', @slug,
              -- Waiting for an opponent right now. The number a visitor can act on.
              'open_challenges', (
                select count(*) from public.game_matches m, game
                 where m.game_id = game.id and m.status = 'open_challenge'
              ),
              'in_progress', (
                select count(*) from public.game_matches m, game
                 where m.game_id = game.id and m.status in ('matched','staking','in_progress')
              ),
              'matches_24h', (
                select count(*) from public.game_matches m, game
                 where m.game_id = game.id and m.created_at > now() - interval '24 hours'
              ),
              -- Distinct people, counted across both seats. UNION (not UNION ALL) is what makes it
              -- "people", not "seats" — someone in two matches is one player.
              'players_24h', (
                select count(*) from (
                  select m.player_a as p from public.game_matches m, game
                    where m.game_id = game.id and m.created_at > now() - interval '24 hours'
                  union
                  select m.player_b from public.game_matches m, game
                    where m.game_id = game.id and m.player_b is not null
                      and m.created_at > now() - interval '24 hours'
                ) d
              ),
              'matches_total', (
                select count(*) from public.game_matches m, game
                 where m.game_id = game.id and m.status = 'finished'
              ),
              'latest_verifiable_match', (
                select m.id from public.game_matches m, game
                 where m.game_id = game.id and m.status = 'finished' and m.server_seed is not null
                 order by m.finished_at desc nulls last limit 1
              )
            )::text
            where exists (select 1 from game)
            """, new { userId, slug }, cancellationToken: ct));

        return json ?? throw new NotFoundException("Game not found");
    }
}
