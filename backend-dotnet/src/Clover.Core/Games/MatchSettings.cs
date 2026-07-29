using System.Text.Json;
using System.Text.Json.Serialization;

namespace Clover.Core.Games;

/// <summary>
/// The clock and rake terms a match is played under, SNAPSHOTTED into <c>game_matches.settings</c> when
/// the match is created.
///
/// <para><b>Why snapshot instead of reading the live settings.</b> An admin retuning
/// <c>games_settings</c> — shortening the clock, raising the rake — must not change the terms of a game
/// already in flight. A player who sat down to a 20-second clock finishing on a 10-second one is being
/// asked to honour an agreement they never made, and on a staked match a rake change mid-game is worse
/// than that. The lottery does the same with its draw settings, for the same reason.</para>
/// </summary>
public sealed record MatchSettings
{
    /// <summary>
    /// Bumped when the serialized shape changes. v2 appended <see cref="Speed"/>; a v1 blob — a match
    /// created before speed presets existed — reads back as <see cref="StandardSpeed"/>, which is
    /// exactly right, because the only clock on offer then was the platform's. v3 appends
    /// <see cref="Cube"/> the same way: a v1 or v2 blob reads back with the cube OFF, which is what
    /// every match created before Phase 7 was in fact played without.
    ///
    /// <para>Appending is the whole discipline here — see <c>SettingsDto</c>. Note that
    /// <see cref="FromJson"/> deliberately does not compare this number: an unknown version reads
    /// field by field and falls back, rather than throwing. That is the opposite of
    /// <c>BackgammonMatchState</c>, whose reader throws, and the contrast is intentional — terms that
    /// degrade gracefully are better than a match nobody can open.</para>
    /// </summary>
    public const int Version = 3;

    /// <summary>
    /// The preset every match played under until Speed shipped, and the one a player who chooses
    /// nothing still gets. It is a RESERVED name: it never comes out of the settings blob, it IS the
    /// platform clock, so "the default" and "the section's clock" cannot drift into two numbers.
    /// </summary>
    public const string StandardSpeed = "standard";

    /// <summary>Free thinking time per turn, before the reserve is touched.</summary>
    public required int PerMoveMs { get; init; }
    /// <summary>The reserve bank each player starts with.</summary>
    public required long ReserveMs { get; init; }
    /// <summary>Reserve below this arms the one-time reconnection floor (Phase 6 enforces it).</summary>
    public required int GraceTriggerMs { get; init; }
    /// <summary>How long that floor gives a dropped player to return (Phase 6).</summary>
    public required int GraceFloorMs { get; init; }
    /// <summary>Basis points of the pot taken on a staked match (Phase 5 spends it; recorded from day one).</summary>
    public required int RakeBps { get; init; }

    /// <summary>
    /// Which speed preset these terms came from. Recorded rather than derived: a match tells you the
    /// name it was created under even after an operator has retuned what that name means.
    /// </summary>
    public string Speed { get; init; } = StandardSpeed;

    /// <summary>
    /// Whether this match is played with the doubling cube. A PLATFORM setting snapshotted here, not a
    /// lobby choice: the reference dialog has no cube toggle, and a third control on a two-control step
    /// earns nothing. Snapshotted for the same reason the clock is — an operator switching the cube on
    /// must not change the rules of a match already in flight.
    ///
    /// <para><b>Off by default</b>, which is what makes Phase 7 inert: the engine understands the cube
    /// from this phase, and no match plays with one until an operator writes
    /// <c>{"match":{"cube":true}}</c> into <c>games_settings</c>. A default of true would have turned
    /// the cube on for every live match the moment the server learned to accept a double, with no UI to
    /// answer one.</para>
    /// </summary>
    public bool Cube { get; init; }

    /// <summary>
    /// Sane terms for a match created before anyone configured anything. Deliberately identical to the
    /// values the Phase 0 migration seeds, so a missing settings row plays the same game as a present
    /// one instead of a subtly different one nobody notices.
    /// </summary>
    public static MatchSettings Defaults => new()
    {
        PerMoveMs = 20_000,
        ReserveMs = 120_000,
        GraceTriggerMs = 15_000,
        GraceFloorMs = 30_000,
        RakeBps = 0,
    };

    /// <summary>
    /// Read the platform's <c>games_settings</c> blob (seconds, snake_case — an operator-facing shape)
    /// and turn it into this one (milliseconds, camelCase — a machine-facing one). Anything missing or
    /// nonsensical falls back to <see cref="Defaults"/> field by field, so a half-edited settings row
    /// degrades one knob rather than the whole match.
    /// </summary>
    public static MatchSettings FromPlatform(string? platformJson, int rakeBps)
    {
        var d = Defaults;
        if (string.IsNullOrWhiteSpace(platformJson)) return d with { RakeBps = rakeBps };

        try
        {
            var dto = JsonSerializer.Deserialize<PlatformDto>(platformJson);
            var c = dto?.Clock;
            return new MatchSettings
            {
                PerMoveMs = Seconds(c?.PerMoveSeconds, d.PerMoveMs),
                ReserveMs = Seconds(c?.ReserveSeconds, (int)d.ReserveMs),
                GraceTriggerMs = Seconds(c?.GraceTriggerSeconds, d.GraceTriggerMs),
                GraceFloorMs = Seconds(c?.GraceFloorSeconds, d.GraceFloorMs),
                RakeBps = rakeBps,
                Cube = dto?.Match?.Cube ?? false,
            };
        }
        catch (JsonException)
        {
            return d with { RakeBps = rakeBps };
        }
    }

    /// <summary>A non-positive or absent value is not a valid clock — it is a missing one.</summary>
    private static int Seconds(int? value, int fallbackMs) => value is > 0 ? value.Value * 1000 : fallbackMs;

    /* ───────────────────────── speed presets (lobby redesign Phase 4) ───────────────────────── */

    /// <summary>One choosable clock, by name. Seconds, because that is the shape the operator types.</summary>
    public sealed record SpeedOption(string Name, int PerMoveSeconds, int ReserveSeconds);

    /// <summary>
    /// Every speed this platform offers, fastest first: <see cref="StandardSpeed"/> — which is the
    /// section's own clock — followed by whatever <c>clock.presets</c> defines.
    ///
    /// <para><b>This is the allow-list.</b> The client sends a NAME and the server looks it up here; a
    /// client-supplied number would be a client-supplied stake term, because the clock is what decides
    /// when a STAKED match times out. It is also what the registry endpoint projects to the browser, so
    /// the lobby states the clock that will actually be played rather than a copy of it.</para>
    ///
    /// <para>A preset's missing or nonsensical field falls back to standard's, field by field — the same
    /// posture as <see cref="FromPlatform"/>, so a half-edited preset degrades one knob rather than
    /// offering a one-millisecond clock. A blob that tries to redefine <c>standard</c> is ignored.</para>
    /// </summary>
    public static IReadOnlyList<SpeedOption> SpeedsFrom(string? platformJson)
    {
        var standardSettings = FromPlatform(platformJson, 0);
        var standard = new SpeedOption(StandardSpeed,
            standardSettings.PerMoveMs / 1000, (int)(standardSettings.ReserveMs / 1000));

        var options = new List<SpeedOption> { standard };

        if (!string.IsNullOrWhiteSpace(platformJson))
        {
            try
            {
                var presets = JsonSerializer.Deserialize<PlatformDto>(platformJson)?.Clock?.Presets;
                if (presets is not null)
                {
                    foreach (var (name, values) in presets)
                    {
                        var key = name.Trim().ToLowerInvariant();
                        if (key.Length == 0 || key == StandardSpeed) continue;
                        options.Add(new SpeedOption(key,
                            values?.PerMoveSeconds is > 0 ? values.PerMoveSeconds.Value : standard.PerMoveSeconds,
                            values?.ReserveSeconds is > 0 ? values.ReserveSeconds.Value : standard.ReserveSeconds));
                    }
                }
            }
            catch (JsonException)
            {
                // An unreadable blob offers standard alone. It is the one clock that cannot be wrong,
                // because it is the clock every match on this platform has already been played on.
            }
        }

        // Fastest first, by the number that actually differs. A dictionary's key order is not an
        // ordering anyone chose, and the browser must not have to invent one either.
        return options.OrderBy(o => o.PerMoveSeconds).ThenBy(o => o.Name, StringComparer.Ordinal).ToList();
    }

    /// <summary>
    /// These terms, re-cut to a named speed. <b>Null when the name is not on the allow-list</b> — the
    /// caller turns that into a refusal, so nothing in the core has to know what an HTTP status is.
    ///
    /// <para>Null, empty and <see cref="StandardSpeed"/> all mean "the section's clock", which is what
    /// <c>this</c> already carries: the only thing that changes is that the choice gets recorded.</para>
    /// </summary>
    public MatchSettings? WithSpeed(string? platformJson, string? speed)
    {
        var wanted = (speed ?? "").Trim().ToLowerInvariant();
        if (wanted.Length == 0 || wanted == StandardSpeed) return this with { Speed = StandardSpeed };

        var option = SpeedsFrom(platformJson).FirstOrDefault(o => o.Name == wanted);
        if (option is null) return null;

        // Grace is untouched on purpose: it is a fair-play knob, not a speed dial. A dropped player's
        // one rescue should not be shorter because their opponent liked a faster game.
        return this with
        {
            PerMoveMs = option.PerMoveSeconds * 1000,
            ReserveMs = option.ReserveSeconds * 1000L,
            Speed = option.Name,
        };
    }

    /* ───────────────────────── match lengths (match play, Phase 4) ───────────────────────── */

    /// <summary>
    /// The lengths a player may choose, ascending. Ramin's ladder, and deliberately identical to what
    /// the settings blob is seeded with, so a platform nobody has configured offers the same choices as
    /// one that has been — the same posture as <see cref="Defaults"/>.
    /// </summary>
    public static readonly IReadOnlyList<int> DefaultMatchLengths = [1, 3, 5, 7, 9, 11, 13, 15];

    /// <summary>A match to this many points is a single game — the only length that existed before
    /// match play, and the one every choosable ladder must contain.</summary>
    public const int SingleGame = 1;

    /// <summary>A sanity ceiling, matching the CHECK the Phase 1 migration put on <c>match_to</c>.</summary>
    public const int MaxMatchTo = 99;

    /// <summary>
    /// Every match length this platform offers, ascending and deduplicated.
    ///
    /// <para><b>This is the allow-list</b>, and it works exactly like <see cref="SpeedsFrom"/>: the
    /// client sends a value and the server looks it up here. The difference is that a length IS its own
    /// value rather than a name for one, so the lookup is what stops a player from inventing a
    /// ninety-nine-point match — on a staked game the length decides how long a stake stays held.</para>
    ///
    /// <para><see cref="SingleGame"/> is always present, for the same reason
    /// <see cref="StandardSpeed"/> always is: it is what this platform played before any of this
    /// existed, and it is the one option that cannot be wrong. An absent or unreadable blob therefore
    /// offers <see cref="DefaultMatchLengths"/>; a blob with an explicit list offers that list plus 1.</para>
    /// </summary>
    public static IReadOnlyList<int> MatchLengthsFrom(string? platformJson)
    {
        if (string.IsNullOrWhiteSpace(platformJson)) return DefaultMatchLengths;

        int[]? configured;
        try
        {
            configured = JsonSerializer.Deserialize<PlatformDto>(platformJson)?.Match?.Lengths;
        }
        catch (JsonException)
        {
            // An unreadable blob offers the defaults rather than nothing. Refusing to offer any length
            // would take the whole lobby down over a mis-typed key.
            return DefaultMatchLengths;
        }

        if (configured is null) return DefaultMatchLengths;

        var usable = configured
            .Where(n => n >= SingleGame && n <= MaxMatchTo)
            .Append(SingleGame)
            .Distinct()
            .OrderBy(n => n)
            .ToList();

        // A list that contained nothing usable is a mistake, not an instruction to offer one option.
        return usable.Count > 1 ? usable : DefaultMatchLengths;
    }

    /// <summary>
    /// The length a match should be created at. <b>Null when the value is not on the allow-list</b> —
    /// the caller turns that into a refusal, the same contract <see cref="WithSpeed"/> keeps.
    ///
    /// <para>Null and absent both mean <see cref="SingleGame"/>: a client that has never heard of match
    /// play gets the match it has always got, which is what keeps the quick-match path and every older
    /// client working untouched.</para>
    /// </summary>
    public static int? ResolveMatchTo(string? platformJson, int? requested)
    {
        if (requested is null) return SingleGame;
        return MatchLengthsFrom(platformJson).Contains(requested.Value) ? requested.Value : null;
    }

    /* ───────────────────────── the cube (match play, Phase 7) ───────────────────────── */

    /// <summary>
    /// Does this platform play with the doubling cube? <c>games_settings.match.cube</c>, absent or
    /// unreadable meaning <b>no</b>.
    ///
    /// <para>Unlike the speeds and the lengths this is not an allow-list — there is nothing for a
    /// client to choose from, because the cube is not a term either player sets. It is here so the
    /// registry can tell the lobby what the section plays, and so a match created while it is on
    /// records that it was.</para>
    /// </summary>
    public static bool CubeEnabledFrom(string? platformJson)
    {
        if (string.IsNullOrWhiteSpace(platformJson)) return false;
        try
        {
            return JsonSerializer.Deserialize<PlatformDto>(platformJson)?.Match?.Cube ?? false;
        }
        catch (JsonException)
        {
            // An unreadable blob plays the game this platform has always played: without a cube.
            return false;
        }
    }

    public string ToJson() => GameJson.Serialize(new SettingsDto(
        Version, PerMoveMs, ReserveMs, GraceTriggerMs, GraceFloorMs, RakeBps, Speed, Cube));

    public static MatchSettings FromJson(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json == "{}") return Defaults;
        try
        {
            var dto = GameJson.Deserialize<SettingsDto>(json);
            if (dto is null || dto.PerMoveMs <= 0) return Defaults;
            return new MatchSettings
            {
                PerMoveMs = dto.PerMoveMs,
                ReserveMs = dto.ReserveMs,
                GraceTriggerMs = dto.GraceTriggerMs,
                GraceFloorMs = dto.GraceFloorMs,
                RakeBps = dto.RakeBps,
                Speed = string.IsNullOrWhiteSpace(dto.Speed) ? StandardSpeed : dto.Speed,
                Cube = dto.Cube,
            };
        }
        catch (JsonException)
        {
            return Defaults;
        }
    }

    /// <summary>
    /// The stored shape. <c>Speed</c> is APPENDED, so a match created before Phase 4 deserializes with
    /// it at its default and reads as standard — which is the clock it was in fact played on. Adding it
    /// anywhere but the end would change how an existing row reads. <c>Cube</c> follows the same rule
    /// and for the same reason: a v1 or v2 blob has no such field, defaults to false, and reads as the
    /// cubeless match it was.
    ///
    /// <para>It works in the other direction too, which matters on a rollback: this is a JSON object,
    /// so a build that predates a field simply ignores it. A v3 blob read by the Phase 6 binary is a
    /// perfectly good v2 match.</para>
    /// </summary>
    private sealed record SettingsDto(
        int V, int PerMoveMs, long ReserveMs, int GraceTriggerMs, int GraceFloorMs, int RakeBps,
        string Speed = StandardSpeed, bool Cube = false);

    /// <summary>
    /// The operator-facing blob at <c>platform_settings['games_settings']</c>. Its keys are snake_case
    /// and named in seconds because a human types them; they are mapped explicitly rather than by a
    /// naming policy so renaming one there is a compile-visible change here.
    /// </summary>
    private sealed record PlatformDto
    {
        [JsonPropertyName("clock")] public ClockDto? Clock { get; init; }

        /// <summary>Match play's operator knobs. Absent is legitimate and means the defaults.</summary>
        [JsonPropertyName("match")] public MatchDto? Match { get; init; }
    }

    private sealed record MatchDto
    {
        /// <summary>The lengths the lobby offers — <c>[1,3,5,7,9,11,13,15]</c>. See
        /// <see cref="MatchLengthsFrom"/> for what a nonsensical entry does (it is dropped, not fatal).</summary>
        [JsonPropertyName("lengths")] public int[]? Lengths { get; init; }

        /// <summary>
        /// Whether the section plays with the doubling cube. Absent means no — the state every match
        /// on this platform has been played in, and the state Phase 7 deliberately leaves it in.
        /// </summary>
        [JsonPropertyName("cube")] public bool? Cube { get; init; }
    }

    private sealed record ClockDto
    {
        [JsonPropertyName("per_move_seconds")] public int? PerMoveSeconds { get; init; }
        [JsonPropertyName("reserve_seconds")] public int? ReserveSeconds { get; init; }
        [JsonPropertyName("grace_trigger_seconds")] public int? GraceTriggerSeconds { get; init; }
        [JsonPropertyName("grace_floor_seconds")] public int? GraceFloorSeconds { get; init; }

        /// <summary>
        /// The alternative clocks, by name — <c>{"speed":{"per_move_seconds":10,…}}</c>. Absent is a
        /// legitimate state and means this platform offers standard alone; see
        /// <see cref="SpeedsFrom"/>. Grace is deliberately not per-preset.
        /// </summary>
        [JsonPropertyName("presets")] public Dictionary<string, PresetDto?>? Presets { get; init; }
    }

    private sealed record PresetDto
    {
        [JsonPropertyName("per_move_seconds")] public int? PerMoveSeconds { get; init; }
        [JsonPropertyName("reserve_seconds")] public int? ReserveSeconds { get; init; }
    }
}
